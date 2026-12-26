    function isViewportNetworkPaused() {
        return typeof GalleryRuntimeBridge !== 'undefined' && !!GalleryRuntimeBridge.isPassiveNetworkPaused?.();
    }

    // 角标也会观察筛选隐藏的卡片，生命周期独立于可见卡片的预取索引。
    const pageObservedGalleries = new Set();
    class PageCountObserver extends IntersectionObserver {
        observe(gallery) {
            if (pageObservedGalleries.has(gallery)) return;
            super.observe(gallery);
            pageObservedGalleries.add(gallery);
        }

        unobserve(gallery) {
            super.unobserve(gallery);
            pageObservedGalleries.delete(gallery);
        }

        disconnect() {
            super.disconnect();
            pageObservedGalleries.clear();
        }
    }

    const pageObserver = new PageCountObserver((entries, obs) => {
        let detached = false;
        entries.forEach(entry => {
            if (!entry.target.isConnected) {
                obs.unobserve(entry.target);
                detached = true;
            } else if (entry.isIntersecting) {
                const gallery = entry.target;
                obs.unobserve(gallery);
                loadPageCount(gallery);
            }
        });
        if (detached) PrefetchManager.pruneDetached();
    }, { rootMargin: '200px' });

    function cleanupLegacyPageBadges(gallery) {
        if (!gallery) return;
        const cover = gallery.querySelector('.cover');
        if (!cover) return;

        queryAll(gallery, '.nh-page-number').forEach(badge => {
            if (badge.parentElement !== cover) {
                badge.remove();
            }
        });
    }

    // 429 / 超时会让元数据请求返回空；清掉处理标记并延迟重新观察，否则该封面永远没有页数。
    const PAGE_COUNT_MAX_RETRIES = 3;
    const PAGE_COUNT_RETRY_BASE_MS = 5000;
    const pageCountRetries = new WeakMap();

    function schedulePageCountRetry(gallery, cover, href) {
        const attempts = (pageCountRetries.get(gallery) || 0) + 1;
        if (attempts > PAGE_COUNT_MAX_RETRIES) return;
        pageCountRetries.set(gallery, attempts);
        setTimeout(() => {
            // 节点已移除或被站点复用到其它画廊时，不再沿用这次重试。
            if (!gallery.isConnected || cover.getAttribute('href') !== href) return;
            if (cover.querySelector('.nh-page-number')) return;
            delete cover.dataset.pageProcessed;
            if (Config.get('showPageNumbers')) pageObserver.observe(gallery);
        }, Math.max(PAGE_COUNT_RETRY_BASE_MS * attempts, RequestQueue.getRateLimitRemainingMs() + 20));
    }

    async function loadPageCount(gallery) {
        if (!gallery?.isConnected) return;
        const cover = gallery.querySelector('.cover');
        cleanupLegacyPageBadges(gallery);
        if (!Config.get('showPageNumbers') || !cover || cover.querySelector('.nh-page-number') || cover.dataset.pageProcessed) return;

        const href = cover.getAttribute('href');
        const id = getGalleryNodeId(gallery);
        if (!href || !id) return;

        cover.dataset.pageProcessed = 'true';
        const session = currentPageSession();
        const privateFavorites = PageMetaResolver.isPrivateFavorites();
        const stillCurrent = () => gallery.isConnected && gallery.contains(cover)
            && cover.getAttribute('href') === href && Config.get('showPageNumbers');

        // Priority feature: Move to front of queue on hover
        const priorityHandler = () => {
            if (!isViewportNetworkPaused()) RequestQueue.prioritize(id);
        };
        gallery.addEventListener('mouseenter', priorityHandler);

        let meta = null;
        try {
            meta = isViewportNetworkPaused()
                ? PageMetaResolver.resolveLocal(id, { allowPartial: true })
                : await PageMetaResolver.resolve(id, { allowPartial: true, passive: true });
            // 不在当前列表上下文里的画廊（如详情页“相似推荐”）回退到详情请求；与预取共享同一排队请求，不会重复发起。
            if (!PageMetaResolver.hasPageCount(meta) && stillCurrent() && session === currentPageSession()
                && !PageMetaResolver.blocksPassiveDetail(session, privateFavorites)) {
                meta = isViewportNetworkPaused() || RequestQueue.isRateLimited()
                    ? await RequestQueue.readStored(id) : await RequestQueue.enqueue(id);
            }
        } catch (error) {
            console.error(`[nHentai Pro] Failed to resolve page count for ${id}:`, error);
        } finally {
            // Cleanup listener after load (or failure)
            gallery.removeEventListener('mouseenter', priorityHandler);
        }

        if (!stillCurrent()) return;
        if (session !== currentPageSession() || session.accountMismatch
            || (privateFavorites && PageMetaResolver.isPrivateAccessBlocked(session))) {
            delete cover.dataset.pageProcessed;
            return;
        }
        if (!PageMetaResolver.hasPageCount(meta)) {
            if (isViewportNetworkPaused()) {
                // 暂停不消耗重试次数。下一次解除暂停的扫描重新观察，避免可见节点反复触发。
                delete cover.dataset.pageProcessed;
                PrefetchManager.deferredPageCounts.add(gallery);
                return;
            }
            if (PageMetaResolver.blocksPassiveDetail(session, privateFavorites)) {
                delete cover.dataset.pageProcessed;
                return;
            }
            schedulePageCountRetry(gallery, cover, href);
            return;
        }

        if (!cover.querySelector('.nh-page-number')) {
            const badge = document.createElement('div');
            badge.className = 'nh-page-number';
            badge.textContent = meta.total + 'P';
            if (getComputedStyle(cover).position === 'static') {
                cover.style.position = 'relative';
            }
            cover.appendChild(badge);
        }
    }

    function runPageNumberDisplay(context = document) {
        // GalleryMeta.refresh 总会传入本批上下文。记录增量，等本轮筛选完成后再判定可见性。
        const showNumbers = Config.get('showPageNumbers');
        const appended = context?.dataset?.nhInfiniteAppended === '1';
        if (!appended) PrefetchManager.needsFullSync = true;
        if (!showNumbers && !appended) return;
        const galleries = getGalleryNodes(context);
        if (appended) galleries.forEach(gallery => PrefetchManager.pendingAppends.add(gallery));
        if (!showNumbers) return;
        galleries.forEach(gallery => {
            cleanupLegacyPageBadges(gallery);
            const cover = gallery.querySelector('.cover');
            if (cover && !cover.dataset.pageProcessed) {
                pageObserver.observe(gallery);
            }
        });
    }

    // 预取只关注视口附近的画廊，避免无限滚动时把队列灌满。
    const PrefetchManager = {
        before: 2,
        after: 8,
        batchSize: 4,
        maxPending: 12,
        pauseQueueThreshold: 80,
        pending: new Set(),
        activeGalleries: new Set(),
        observedIndexes: new Map(),
        observedGalleries: [],
        pendingAppends: new Set(),
        deferredPageCounts: new Set(),
        deferredScan: false,
        resumeEvents: ['scroll', 'wheel', 'touchmove', 'mousedown', 'keydown', 'click'],
        needsFullSync: true,
        initialized: false,
        scanTimer: null,
        resizeHandler: null,
        scanning: false,
        observer: null,

        init() {
            if (this.initialized) return;
            this.initialized = true;
            this.observer = new IntersectionObserver((entries) => {
                let detached = false;
                entries.forEach(entry => {
                    if (!entry.target.isConnected) {
                        detached = true;
                    } else if (entry.isIntersecting && this.observedIndexes.has(entry.target)) {
                        this.activeGalleries.add(entry.target);
                    } else {
                        this.activeGalleries.delete(entry.target);
                    }
                });
                if (detached) this.pruneDetached();
                this.scheduleScan(40, false);
            }, {
                rootMargin: '320px 0px 900px 0px',
                threshold: 0
            });
            this.resizeHandler = debounce(() => this.scheduleScan(80, false), 120);
            window.addEventListener('resize', this.resizeHandler, { passive: true });
            this.resumeHandler = () => {
                if (this.deferredScan || this.deferredPageCounts.size) this.scheduleScan(60, false);
            };
            this.resumeEvents.forEach(type => window.addEventListener(type, this.resumeHandler, { passive: true }));
            this.scheduleScan(30);
        },

        teardown() {
            if (this.resumeHandler) {
                this.resumeEvents.forEach(type => window.removeEventListener(type, this.resumeHandler));
                this.resumeHandler = null;
            }
            if (this.resizeHandler) {
                window.removeEventListener('resize', this.resizeHandler);
                this.resizeHandler = null;
            }
            if (this.scanTimer) {
                clearTimeout(this.scanTimer);
                this.scanTimer = null;
            }
            if (this.observer) {
                this.observer.disconnect();
                this.observer = null;
            }
            pageObserver.disconnect();
            this.pending.clear();
            this.activeGalleries.clear();
            this.observedIndexes.clear();
            this.observedGalleries = [];
            this.pendingAppends.clear();
            this.deferredPageCounts.clear();
            this.deferredScan = false;
            this.needsFullSync = true;
            this.needsSync = false;
            this.initialized = false;
        },

        scheduleScan(delay = 80, sync = true) {
            this.needsSync ||= sync;
            if (this.scanTimer) return;
            this.scanTimer = setTimeout(() => {
                this.scanTimer = null;
                if (this.needsSync) this.syncObservedGalleries();
                this.needsSync = false;
                void this.dispatchPrefetch();
            }, delay);
        },

        getGalleryId(gallery) {
            return getGalleryNodeId(gallery) || null;
        },

        isVisibleGallery(gallery) {
            return gallery?.isConnected
                && !gallery.classList.contains(GALLERY_STATE_CLASSES.hidden)
                && !gallery.classList.contains(GALLERY_STATE_CLASSES.blacklisted)
                && !(gallery.classList.contains('blacklisted') && gallery.dataset.nhUnblacklisted !== '1'
                    && Config.get('enableFullBlacklistHide'));
        },

        isEligible(gallery) {
            return this.isVisibleGallery(gallery) && gallery.querySelector(GALLERY_SELECTORS.coverLink);
        },

        // 纯删除和增量追加共用一次原地压缩，不重新查询整页或重复观察存活节点。
        pruneDetached() {
            for (const gallery of pageObservedGalleries) {
                if (!gallery.isConnected) pageObserver.unobserve(gallery);
            }
            for (const pending of [this.pendingAppends, this.deferredPageCounts]) {
                for (const gallery of pending) {
                    if (gallery.isConnected) continue;
                    pending.delete(gallery);
                }
            }
            let next = 0;
            for (const gallery of this.observedGalleries) {
                if (!gallery.isConnected) {
                    this.observer?.unobserve(gallery);
                    this.activeGalleries.delete(gallery);
                    this.observedIndexes.delete(gallery);
                    continue;
                }
                if (this.observedGalleries[next] !== gallery) {
                    this.observedGalleries[next] = gallery;
                    this.observedIndexes.set(gallery, next);
                }
                next++;
            }
            this.observedGalleries.length = next;
        },

        syncObservedGalleries() {
            if (!this.observer) return;
            if (!this.needsFullSync && this.pendingAppends.size) {
                this.pruneDetached();
                for (const gallery of this.pendingAppends) {
                    if (this.observedIndexes.has(gallery) || !this.isEligible(gallery)) continue;
                    this.observedIndexes.set(gallery, this.observedGalleries.length);
                    this.observedGalleries.push(gallery);
                    this.observer.observe(gallery);
                }
                this.pendingAppends.clear();
                return;
            }

            // 路由替换、重排或全量刷新时才重建顺序并解除失效节点。
            this.needsFullSync = false;
            this.pendingAppends.clear();
            const galleries = getGalleryNodes(document).filter(gallery => this.isEligible(gallery));
            const indexes = new Map();
            galleries.forEach((gallery, index) => {
                indexes.set(gallery, index);
                if (!this.observedIndexes.has(gallery)) this.observer.observe(gallery);
            });
            this.observedIndexes.forEach((_, gallery) => {
                if (indexes.has(gallery)) return;
                this.observer.unobserve(gallery);
                if (!gallery.isConnected) pageObserver.unobserve(gallery);
                this.activeGalleries.delete(gallery);
            });
            this.observedIndexes = indexes;
            this.observedGalleries = galleries;
        },

        getAnchorIndex() {
            let first = -1;
            for (const gallery of this.activeGalleries) {
                const index = this.observedIndexes.get(gallery);
                if (index !== undefined && (first < 0 || index < first) && this.isVisibleGallery(gallery)) first = index;
            }
            return first;
        },

        async dispatchPrefetch() {
            if (this.scanning) return;
            this.scanning = true;

            try {
                if (document.hidden) return;
                const paused = isViewportNetworkPaused();
                this.deferredScan = paused;
                if (!paused && this.deferredPageCounts.size) {
                    for (const gallery of this.deferredPageCounts) {
                        if (gallery.isConnected && Config.get('showPageNumbers')) pageObserver.observe(gallery);
                    }
                    this.deferredPageCounts.clear();
                }
                const allowDetailPrefetch = ['inline', 'hover'].includes(Config.get('previewMode'));
                if (!allowDetailPrefetch && !Config.get('showPageNumbers')) return;
                if (RequestQueue.queue.length >= this.pauseQueueThreshold) return;

                const galleries = this.observedGalleries;
                if (!galleries.length) return;

                const anchor = this.getAnchorIndex();
                if (anchor < 0) return;

                const start = Math.max(0, anchor - this.before);
                const end = Math.min(galleries.length - 1, anchor + this.after);
                const capacity = Math.min(this.batchSize, Math.max(0, this.maxPending - this.pending.size));
                if (capacity <= 0) return;
                const nearby = galleries.slice(start, end + 1).filter(gallery => this.isVisibleGallery(gallery));
                const session = currentPageSession();
                const privateFavorites = PageMetaResolver.isPrivateFavorites();
                await PageMetaResolver.prewarm(nearby.map(gallery => this.getGalleryId(gallery)));
                if (paused || isViewportNetworkPaused()) {
                    this.deferredScan = true;
                    return;
                }
                if (session !== currentPageSession() || PageMetaResolver.blocksPassiveDetail(session, privateFavorites)
                    || RequestQueue.isRateLimited()) return;
                if (!allowDetailPrefetch || !['inline', 'hover'].includes(Config.get('previewMode'))) return;

                let dispatched = 0;
                for (const gallery of nearby) {
                    if (dispatched >= capacity) break;
                    if (!this.isVisibleGallery(gallery)) continue;
                    const id = this.getGalleryId(gallery);
                    if (!id) continue;

                    const pageMeta = PageMetaResolver.getStoredMeta(PageMetaResolver.getActiveEntry(), id, true);
                    if (pageMeta) {
                        if (isCompleteMeta(pageMeta, id)) {
                            cache.set(id, pageMeta);
                        }
                        RuntimeMetrics.prefetchSkipped++;
                        continue;
                    }

                    if (cache.has(id) || this.pending.has(id) || RequestQueue.inFlight.has(id) || RequestQueue.queuedMap.has(id)) {
                        RuntimeMetrics.prefetchSkipped++;
                        continue;
                    }

                    this.pending.add(id);
                    RuntimeMetrics.prefetchScheduled++;
                    dispatched++;
                    RequestQueue.enqueue(id).finally(() => {
                        this.pending.delete(id);
                    });
                }
            } finally {
                this.scanning = false;
            }
        },

        getStats() {
            return {
                pending: this.pending.size,
                prefetchScheduled: RuntimeMetrics.prefetchScheduled,
                prefetchSkipped: RuntimeMetrics.prefetchSkipped
            };
        }
    };
