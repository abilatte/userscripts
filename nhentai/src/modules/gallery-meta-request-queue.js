    // 请求队列统一接管画廊元数据请求，优先走 /api/v2/galleries/{id}，保留旧接口回退。
    const RequestQueue = {
        queue: [],
        queuedMap: new Map(),
        lookups: new Map(),
        storeReads: new Map(),
        inFlight: new Map(),
        processing: false,
        lastRequestTime: 0,
        baseInterval: 300,
        minInterval: 300,
        maxInterval: 1500,
        requestTimeoutMs: 10000,
        requestWindowMs: 60 * 1000,
        maxRequestsPerWindow: 120,
        recentRequests: [],
        maxQueueSize: 240,
        abortCount: 0,
        lastAbortAt: 0,
        last429At: 0,
        lastErrorAt: 0,
        lastErrorType: '',
        last429WarnAt: 0,
        warn429IntervalMs: 15 * 1000,
        rateLimitedUntil: 0,
        lastRateLimitDelayMs: 0,
        maxHeaderBackoffMs: 10 * 60 * 1000,

        pruneRecentRequests(now = GalleryMetaTransport.now()) {
            const threshold = now - this.requestWindowMs;
            while (this.recentRequests.length && this.recentRequests[0] < threshold) {
                this.recentRequests.shift();
            }
        },

        trimQueue() {
            if (this.queue.length <= this.maxQueueSize) return;
            const visibleIds = new Set();
            for (const gallery of PrefetchManager.activeGalleries) {
                visibleIds.add(PrefetchManager.getGalleryId(gallery));
            }
            const droppedIds = GalleryMetaQueuePolicy.trimOverflow(this.queue, this.maxQueueSize, visibleIds);
            for (const id of droppedIds) {
                const pending = this.queuedMap.get(id);
                if (pending) {
                    pending.resolve(null);
                    this.queuedMap.delete(id);
                }
            }
        },

        getRateLimitRemainingMs() {
            return Math.max(0, this.rateLimitedUntil - GalleryMetaTransport.now());
        },

        isRateLimited() {
            return this.getRateLimitRemainingMs() > 0;
        },

        async waitForWindowSlot() {
            // 等待窗口期间列表或热门接口仍可能延长冷却，唤醒后重新判断。
            while (true) {
                const now = GalleryMetaTransport.now();
                this.pruneRecentRequests(now);
                const windowEnd = this.recentRequests.length >= this.maxRequestsPerWindow
                    ? this.recentRequests[0] + this.requestWindowMs + 10 : 0;
                const until = Math.max(windowEnd, this.rateLimitedUntil, this.lastRequestTime + this.minInterval);
                if (until <= now) return;
                await GalleryMetaTransport.sleep(until - now);
            }
        },

        // 冷却期的列表预热只读本地，和角标、详情请求共享 IDB 查询。
        readStored(id) {
            const storeGeneration = GalleryMetaStore.generation;
            const pending = this.storeReads.get(id);
            if (pending?.storeGeneration === storeGeneration) return pending.promise;
            const generation = PageMetaResolver.generation;
            const privateSession = PageMetaResolver.isPrivateFavorites() ? currentPageSession() : null;
            const promise = GalleryMetaStore.get(id).then(stored => {
                const current = cache.get(id);
                if (current) return current;
                if (!stored || storeGeneration !== GalleryMetaStore.generation) return null;
                if (privateSession && (privateSession !== currentPageSession()
                    || PageMetaResolver.isPrivateAccessBlocked(privateSession))) return null;
                // 旧版 IDB 记录可能含有其他账号的屏蔽状态。
                const { blacklisted, ...meta } = stored;
                cache.set(id, meta);
                PageMetaResolver.rememberResolvedMeta(id, meta, generation);
                RuntimeMetrics.storeHit++;
                return meta;
            }).finally(() => {
                if (this.storeReads.get(id)?.promise === promise) this.storeReads.delete(id);
            });
            this.storeReads.set(id, { promise, storeGeneration });
            return promise;
        },

        // 视口预取直接调用 enqueue。公开 get 显式传入 normal 或 interactive。
        enqueue(id, { priority = 'prefetch' } = {}) {
            const session = currentPageSession();
            const privateFavorites = PageMetaResolver.isPrivateFavorites();
            if (priority === 'prefetch' && PageMetaResolver.blocksPassiveDetail(session, privateFavorites)) {
                return Promise.resolve(null);
            }
            const pending = this.lookups.get(id) || this.queuedMap.get(id);
            const active = this.inFlight.get(id);
            const cached = cache.get(id);
            const decision = GalleryMetaQueuePolicy.decideEnqueue(id, {
                cached,
                pageCached: !cached && PageMetaResolver.resolveLocal(id),
                inFlight: active?.promise,
                queued: pending?.promise
            });

            if (decision.action === 'cached' || decision.action === 'page-cached') {
                RuntimeMetrics.cacheHit++;
                if (!cached) cache.set(id, decision.value);
                return Promise.resolve(decision.value);
            }
            if (decision.action === 'share-inflight' || decision.action === 'share-queued') {
                if (priority !== 'prefetch') (active || pending).passive = false;
                if (priority === 'interactive') this.prioritize(id);
                else if (priority === 'normal' && pending?.priority === 'prefetch') pending.priority = priority;
                return decision.promise;
            }

            const task = { id, priority, passive: priority === 'prefetch', session, privateFavorites,
                storeGeneration: GalleryMetaStore.generation };
            this.lookups.set(id, task);
            task.promise = this.resolveOrQueue(task);
            return task.promise;
        },

        // 本地查询按 id 共享，不占用网络队列、窗口额度或 429 休眠时间。
        async resolveOrQueue(task) {
            const { id } = task;
            try {
                const stored = await this.readStored(id);
                if (stored) return stored;
                if (this.shouldSkip(task)) return null;
                // 预取已执行 prewarm。429 期间的详情未命中直接排队，不旁路发起列表请求。
                if (!task.passive && !this.isRateLimited()) {
                    const meta = await PageMetaResolver.resolve(id);
                    if (this.shouldSkip(task)) return null;
                    if (isCompleteMeta(meta, id)) {
                        RuntimeMetrics.cacheHit++;
                        cache.set(id, meta);
                        return meta;
                    }
                }
            } finally {
                this.lookups.delete(id);
            }

            RuntimeMetrics.cacheMiss++;
            return new Promise(resolve => {
                task.resolve = resolve;
                this.queuedMap.set(id, task);
                if (task.priority === 'interactive') this.queue.unshift(task);
                else this.queue.push(task);
                this.trimQueue();
                this.process();
            });
        },

        shouldSkip(task) {
            return task.session !== currentPageSession()
                || (task.passive && (isViewportNetworkPaused()
                    || PageMetaResolver.blocksPassiveDetail(task.session, task.privateFavorites)));
        },

        prioritize(id) {
            const lookup = this.lookups.get(id);
            if (lookup) lookup.priority = 'interactive';
            GalleryMetaQueuePolicy.prioritizeBatch(
                this.queue,
                id,
                GalleryMetaQueuePolicy.PRIORITY_BATCH_SIZE
            );
            this.process();
        },

        logRateLimitWarning(now = GalleryMetaTransport.now()) {
            if (now - this.last429WarnAt < this.warn429IntervalMs) return;
            this.last429WarnAt = now;
            console.warn('[nHentai Pro] Gallery meta requests are being rate-limited (HTTP 429), queue has slowed down.');
        },

        handleRateLimitedResponse(res, now = GalleryMetaTransport.now(), maxHeaderBackoffMs = this.maxHeaderBackoffMs) {
            if (res?.rateLimitNoted) return;
            RuntimeMetrics.fetch429++;
            RuntimeMetrics.recordFailure(now);
            this.last429At = now;
            const next = GalleryMetaQueuePolicy.applyRateLimitedBackoff({
                now,
                headers: res?.headers,
                minInterval: this.minInterval,
                maxInterval: this.maxInterval,
                rateLimitedUntil: this.rateLimitedUntil,
                maxHeaderBackoffMs
            });
            this.minInterval = next.minInterval;
            this.lastRateLimitDelayMs = next.lastRateLimitDelayMs || 5000;
            this.rateLimitedUntil = Math.max(next.rateLimitedUntil, now + this.lastRateLimitDelayMs);
            this.logRateLimitWarning(now);
        },

        async fetchMeta(id, task) {
            const generation = PageMetaResolver.generation;
            const controller = GalleryMetaTransport.createAbortController();
            let timeoutId;
            try {
                const endpoints = [
                    API_ENDPOINTS.galleryV2(id),
                    API_ENDPOINTS.legacyGallery(id)
                ];
                let data = null;

                for (let index = 0; index < endpoints.length; index++) {
                    const endpoint = resolveNhentaiApiUrl(endpoints[index]);
                    if (index === 0) await Config.refreshCredentials();
                    // 每一次 HTTP 都占用窗口额度，等待配额不消耗响应超时。
                    do {
                        await this.waitForWindowSlot();
                    } while (this.isRateLimited());
                    if (this.shouldSkip(task)) return null;
                    this.lastRequestTime = GalleryMetaTransport.now();
                    this.recentRequests.push(this.lastRequestTime);
                    timeoutId = setTimeout(() => controller.abort(), this.requestTimeoutMs);
                    const res = await GalleryMetaTransport.fetch(endpoint, {
                        mode: 'same-origin',
                        signal: controller.signal,
                        headers: buildNhentaiApiHeaders(endpoint)
                    });
                    if (res.status === 404 && index < endpoints.length - 1) {
                        clearTimeout(timeoutId);
                        continue;
                    }
                    if (res.status === 429) {
                        this.handleRateLimitedResponse(res, GalleryMetaTransport.now());
                        controller.abort();
                        return null;
                    }
                    if (!res.ok) throw new Error(res.statusText || `HTTP ${res.status}`);
                    data = await res.json();
                    if (this.shouldSkip(task)) return null;
                    break;
                }

                if (this.minInterval > this.baseInterval) {
                    this.minInterval = Math.max(this.baseInterval, this.minInterval - 40);
                }

                const meta = normalizeGalleryMeta(data || {});
                if (!isCompleteMeta(meta, id)) throw new Error('Incomplete gallery metadata');
                cache.set(id, meta);
                PageMetaResolver.rememberResolvedMeta(id, meta, generation);
                const { blacklisted, ...publicMeta } = meta;
                void GalleryMetaStore.put(id, publicMeta, task.storeGeneration);
                RuntimeMetrics.fetchOk++;
                return meta;
            } catch (e) {
                if (e?.name === 'AbortError') {
                    const now = GalleryMetaTransport.now();
                    RuntimeMetrics.fetchAbort++;
                    this.abortCount++;
                    this.lastAbortAt = now;
                    if (Config.get('showDevPanel')) {
                        console.debug(`[nHentai Pro] Meta fetch aborted for ${id}`);
                    }
                    return null;
                }
                RuntimeMetrics.fetchError++;
                RuntimeMetrics.recordFailure();
                this.lastErrorAt = GalleryMetaTransport.now();
                this.lastErrorType = e?.name || e?.message || 'UnknownError';
                this.minInterval = Math.min(this.maxInterval, this.minInterval + 80);
                console.error(`[nHentai Pro] Failed to fetch meta for ${id}:`, e);
                return null;
            } finally {
                clearTimeout(timeoutId);
            }
        },

        async process() {
            if (this.processing || this.queue.length === 0) return;
            this.processing = true;

            while (this.queue.length > 0) {
                // 休眠时任务继续留在队列里，允许交互请求提升优先级。
                await this.waitForWindowSlot();

                const { id } = this.queue.shift();
                const queued = this.queuedMap.get(id);
                if (!queued) continue;
                this.queuedMap.delete(id);
                const cached = cache.get(id);
                if (cached) {
                    queued.resolve(cached);
                    continue;
                }

                this.inFlight.set(id, queued);

                try {
                    const meta = await this.fetchMeta(id, queued);
                    queued.resolve(meta);
                } finally {
                    this.inFlight.delete(id);
                    this.lastRequestTime = GalleryMetaTransport.now();
                }
            }

            this.processing = false;
        },

        getStats() {
            return {
                queueLength: this.queue.length,
                inFlight: this.inFlight.size,
                minInterval: this.minInterval,
                recentRequestCount: this.recentRequests.length,
                maxRequestsPerWindow: this.maxRequestsPerWindow,
                cacheSize: cache.size,
                cacheHit: RuntimeMetrics.cacheHit,
                cacheMiss: RuntimeMetrics.cacheMiss,
                cacheHitRate: RuntimeMetrics.getCacheHitRate(),
                storeHit: RuntimeMetrics.storeHit,
                fetch429: RuntimeMetrics.fetch429,
                pageListFetch: RuntimeMetrics.pageListFetch,
                recentFailures: RuntimeMetrics.getRecentFailureCount(),
                fetchAbort: RuntimeMetrics.fetchAbort,
                abortCount: this.abortCount,
                lastAbortAt: this.lastAbortAt,
                last429At: this.last429At,
                rateLimitedUntil: this.rateLimitedUntil,
                lastRateLimitDelayMs: this.lastRateLimitDelayMs,
                lastErrorAt: this.lastErrorAt,
                lastErrorType: this.lastErrorType
            };
        }
    };

    function getCompleteMeta(id, { priority = 'normal' } = {}) {
        return RequestQueue.enqueue(id, { priority });
    }
