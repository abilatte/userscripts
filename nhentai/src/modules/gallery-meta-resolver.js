    const PageMetaResolver = {
        activeSignature: '',
        activeEntry: null,
        generation: 0,
        inFlightSignature: '',
        inFlightPromise: null,
        inFlightTagTargets: null,
        popularInFlightPromise: null,
        popularFetchedAt: 0,
        popularCacheTtlMs: 60 * 1000,
        tagIdCache: resolvedTagIds,
        failedSignature: '',
        failedAt: 0,
        cacheTtlMs: 20 * 1000,
        recentPages: new Map(),
        failureCooldownMs: 6 * 1000,

        isFresh(entry) {
            return Boolean(entry && (Date.now() - entry.fetchedAt) < this.cacheTtlMs);
        },

        isPrivateFavorites: isPrivateFavoritesPath,
        isPrivateAccessBlocked: isPrivateFavoritesAccessBlocked,

        // 私人列表未能验主与普通的“列表缺少这本”不同。前者不能派生被动详情请求。
        blocksPassiveDetail(session, privateFavorites = this.isPrivateFavorites()) {
            return session.accountMismatch || (privateFavorites && (this.isPrivateAccessBlocked(session) || !session.verifiedUserId));
        },

        getContext() {
            const pathname = location.pathname;
            const searchParams = new URLSearchParams(location.search);
            const page = Math.max(1, Number(searchParams.get('page') || '1'));
            const requestedSort = searchParams.get('sort');
            const sort = this.isPrivateFavorites(pathname) ? privateFavoritesSort(requestedSort) : requestedSort || 'date';

            if (pathname === '/') {
                return {
                    type: 'home',
                    signature: `home:${page}:${sort}`,
                    page,
                    sort
                };
            }

            if (/^\/search\/?$/.test(pathname)) {
                const query = searchParams.get('q') || '';
                return {
                    type: 'search',
                    signature: `search:${query}:${page}:${sort}`,
                    page,
                    sort,
                    query
                };
            }

            const namespaceMatch = pathname.match(/^\/(tag|artist|group|parody|character|language|category)\/([^/]+)\/?$/);
            if (namespaceMatch) {
                let slug;
                try { slug = decodeURIComponent(namespaceMatch[2]); } catch { return null; }
                return {
                    type: 'namespace',
                    signature: `namespace:${namespaceMatch[1]}:${namespaceMatch[2]}:${page}:${sort}`,
                    namespace: namespaceMatch[1],
                    slug,
                    page,
                    sort
                };
            }

            if (
                this.isPrivateFavorites(pathname)
                || /^\/favorites\/?$/.test(pathname)
                || /^\/users\/[^/]+\/favorites\/?$/.test(pathname)
            ) {
                return {
                    type: 'favorites',
                    signature: `favorites:${pathname}:${page}:${sort}:${searchParams.get('q') || ''}`,
                    page, sort, query: searchParams.get('q') || '', pathname
                };
            }

            if (/^\/users\/[^/]+\/?$/.test(pathname)) {
                return {
                    type: 'profile',
                    signature: `profile:${pathname}:${page}`,
                    page
                };
            }

            return null;
        },

        unwrapList(payload) {
            if (Array.isArray(payload)) return payload;
            if (Array.isArray(payload?.result)) return payload.result;
            if (Array.isArray(payload?.items)) return payload.items;
            if (Array.isArray(payload?.galleries)) return payload.galleries;
            if (Array.isArray(payload?.data)) return payload.data;
            return [];
        },

        pendingList(signature) {
            return this.inFlightSignature === signature && this.inFlightGeneration === this.generation
                ? this.inFlightPromise : null;
        },

        hasAllTargets(entry, targetIds = []) {
            if (!entry?.byId || !Array.isArray(targetIds) || targetIds.length === 0) return true;
            return targetIds.every(id => entry.byId.has(String(id)));
        },

        hasPageCount(meta) {
            return Number.isSafeInteger(meta?.total) && meta.total > 0;
        },

        // 无限滚动传入的列表没有站点页签名。按作品复用，不能把它认作地址栏对应的整页。
        getListMeta(id) {
            const key = String(id);
            const cached = partialCache.get(key);
            if (this.hasPageCount(cached)) return cached;
            const meta = galleryListMetaCache.get(key);
            if (!this.hasPageCount(meta) || String(meta.galleryId) !== key) return null;
            return meta.tag_ids?.length || meta.tags?.length || isCompleteMeta(meta, key) ? meta : null;
        },

        getStoredMeta(entry, id, allowPartial = false) {
            if (!id) return null;
            const record = entry?.byId?.get(String(id));
            if (record?.complete && isCompleteMeta(record.meta, id)) return record.meta;
            const listMeta = this.getListMeta(id);
            // 列表 LRU 比完整详情 LRU 大，完整记录可能只剩这一份。
            if (!allowPartial) return isCompleteMeta(listMeta, id) ? listMeta : null;
            return listMeta || (this.hasPageCount(record?.meta) ? record.meta : null);
        },

        hasRecentFailure(signature) {
            if (!signature || this.failedSignature !== signature) return false;
            return this.failedAt > 0 && (Date.now() - this.failedAt) < this.failureCooldownMs;
        },

        rememberFailure(signature) {
            this.failedSignature = signature;
            this.failedAt = Date.now();
        },

        getActiveEntry(signature = this.getContext()?.signature) {
            if (!signature || this.activeSignature !== signature) return null;
            return this.activeEntry;
        },

        getUserscriptMeta(id, { allowPartial = false } = {}) {
            const currentGalleryMeta = NhentaiUserscriptBridge.getCurrentGalleryMeta(id);
            if (this.hasPageCount(currentGalleryMeta) && (allowPartial || isCompleteMeta(currentGalleryMeta, id))) {
                return currentGalleryMeta;
            }
            return null;
        },

        seedFromUserscriptContext(context = this.getContext(), data = NhentaiUserscriptBridge.getData()) {
            if (!context) return null;
            const entries = NhentaiUserscriptBridge.getCurrentListEntries(context, data);
            if (!entries.length) return null;
            // 启动时筛选可能先于 Bridge 刷新。缺目标或缺标签的同页种子可先显示，
            // 但不能推进代次并丢弃正在补齐这些 ID 的列表。完整种子仍优先。
            if (this.inFlightTagTargets && this.pendingList(context.signature)) {
                const covered = new Set(entries.filter(entry => normalizeGalleryTagIds(entry)?.length)
                    .map(entry => String(entry.id || entry.galleryId)));
                if (this.inFlightTagTargets.some(id => !covered.has(String(id)))) {
                    return this.storeEntries(context.signature, entries, this.generation);
                }
            }
            return this.storeEntries(context.signature, entries);
        },

        checkFetch(session, passive, stillNeeded) {
            assertPageSession(session);
            if ((passive && isViewportNetworkPaused()) || (stillNeeded && !stillNeeded())) {
                throw Object.assign(new Error('Passive metadata paused'), { paused: true });
            }
            if (RequestQueue.isRateLimited()) throw Object.assign(new Error('Gallery metadata cooldown'), { paused: true });
        },

        async fetchJson(endpoint, session, { passive = false, privateFavorites = false, stillNeeded } = {}) {
            const beforeFetch = () => this.checkFetch(session, passive, stillNeeded);
            beforeFetch();
            if (privateFavorites) return requestPrivateFavoritesPage(endpoint, session, { beforeFetch });
            const payload = await requestNhentaiApiJson(endpoint, { method: 'GET', beforeFetch });
            assertPageSession(session);
            return payload;
        },

        async resolveNamespaceTagId(context, session, passive, stillNeeded) {
            const key = `${context.namespace}:${context.slug}`;
            if (this.tagIdCache.has(key)) return this.tagIdCache.get(key);
            const userscriptTagId = NhentaiUserscriptBridge.getCurrentTagId(context);
            if (userscriptTagId > 0) return rememberNhentaiTagId(key, userscriptTagId);
            const beforeFetch = () => this.checkFetch(session, passive, stillNeeded);
            beforeFetch();
            const tagId = await requestNhentaiTagId(context.namespace, context.slug, beforeFetch);
            assertPageSession(session);
            return tagId;
        },

        async fetchPageEntries(context, session = currentPageSession(), passive = false, stillNeeded) {
            const fetchList = async endpoint => {
                const recent = this.recentPages.get(endpoint);
                if (recent && recent.generation === session.generation && this.isFresh(recent)) {
                    this.checkFetch(session, passive, stillNeeded);
                    return { entries: recent.entries, numPages: recent.numPages };
                }
                if (recent) this.recentPages.delete(endpoint);
                const payload = await this.fetchJson(endpoint, session, {
                    passive, stillNeeded, privateFavorites: context.type === 'favorites'
                });
                return { entries: this.unwrapList(payload), numPages: Number(payload?.num_pages) };
            };
            if (context.type === 'home') {
                return fetchList(`/api/v2/galleries?page=${context.page}`);
            }
            if (context.type === 'search') {
                const query = encodeURIComponent(context.query || '');
                const sort = encodeURIComponent(context.sort || 'date');
                return fetchList(`/api/v2/search?query=${query}&sort=${sort}&page=${context.page}`);
            }
            if (context.type === 'favorites' && this.isPrivateFavorites(context.pathname)) {
                return fetchList(privateFavoritesEndpoint(context));
            }
            if (context.type === 'namespace') {
                const tagId = await this.resolveNamespaceTagId(context, session, passive, stillNeeded);
                if (!tagId) return { entries: [] };
                const sort = encodeURIComponent(context.sort || 'date');
                return fetchList(`/api/v2/galleries/tagged?tag_id=${tagId}&sort=${sort}&page=${context.page}`);
            }
            return { entries: [] };
        },

        storeInlineEntries(entries = [], byId = null) {
            if (!Array.isArray(entries) || !entries.length) return;
            const normalized = [];
            for (const entry of entries) {
                if (!entry?.id && !entry?.galleryId) continue;
                const meta = entry.galleryId ? { ...entry, blacklisted: galleryBlacklistFlag(entry) } : normalizeGalleryMeta(entry);
                const id = String(meta.galleryId || '');
                if (!id) continue;
                const complete = isCompleteMeta(meta, id);
                if (complete) cache.set(id, meta);
                if (complete || (this.hasPageCount(meta) && Array.isArray(meta.tag_ids))) {
                    partialCache.set(id, meta);
                }
                byId?.set(id, { meta, complete });
                normalized.push(meta);
            }
            rememberGalleryListEntries(normalized);
        },

        storeEntries(signature, entries, generation = ++this.generation) {
            if (generation !== this.generation || signature !== this.getContext()?.signature) return null;
            const byId = new LRUCache(500);
            this.storeInlineEntries(entries, byId);
            const stored = { signature, fetchedAt: Date.now(), byId };
            this.activeSignature = signature;
            this.activeEntry = stored;
            return stored;
        },

        async ensurePopularEntries({ passive = false } = {}) {
            const session = currentPageSession();
            const sessionGeneration = session.generation;
            if (RequestQueue.isRateLimited() || (passive && isViewportNetworkPaused())) return null;
            if ((Date.now() - this.popularFetchedAt) < this.popularCacheTtlMs) {
                return null;
            }
            if (this.popularInFlightPromise) {
                return this.popularInFlightPromise;
            }
            const request = this.fetchJson(API_ENDPOINTS.popularGalleries, session, { passive })
                .then(payload => {
                    if (currentPageSession().generation !== sessionGeneration) return null;
                    const entries = this.unwrapList(payload);
                    this.storeInlineEntries(entries);
                    this.popularFetchedAt = Date.now();
                    return entries;
                })
                .catch(error => {
                    if (error?.status === 429) RequestQueue.handleRateLimitedResponse(error);
                    return null;
                })
                .finally(() => {
                    if (this.popularInFlightPromise === request) this.popularInFlightPromise = null;
                });
            this.popularInFlightPromise = request;
            return request;
        },

        async ensureContextEntries(targetIds = [], { passive = false, requireTagIds = false, stillNeeded } = {}) {
            const session = currentPageSession();
            const sessionGeneration = session.generation;
            const context = this.getContext();
            if (!context) return null;
            if (this.hasRecentFailure(context.signature)) return null;

            const privateFavorites = this.isPrivateFavorites();
            if (privateFavorites && (session.conflict || session.accountMismatch || !session.loggedIn)) {
                session.privateFavoritesBlocked = true;
                return null;
            }
            // 未验主或上次校验失败时，缺项必须走私人列表入口，不能用旧种子跳过核实。
            const needsVerification = privateFavorites && this.blocksPassiveDetail(session, true);
            const cachedEntry = needsVerification ? null : this.getActiveEntry(context.signature);
            if (requireTagIds) {
                // 筛选已读过 Bridge。只有标题和页数的种子不能代替标签列表。
                if (this.isFresh(cachedEntry) && targetIds.every(id => cachedEntry.byId.get(String(id))?.meta.tag_ids?.length)) {
                    return cachedEntry;
                }
            } else if (!needsVerification) {
                if (this.isFresh(cachedEntry) && this.hasAllTargets(cachedEntry, targetIds)) return cachedEntry;
                // 当前页列表已就绪时缺失的 id 不属于这一页，重复请求同一页也拿不到。
                const seededEntry = this.seedFromUserscriptContext(context);
                if (seededEntry) return seededEntry;
                if (this.isFresh(cachedEntry)) return cachedEntry;
            }
            if (RequestQueue.isRateLimited() || (passive && isViewportNetworkPaused())) return cachedEntry;
            const pending = this.pendingList(context.signature);
            if (pending) {
                if (requireTagIds) this.inFlightTagTargets = targetIds;
                return pending;
            }

            RuntimeMetrics.pageListFetch++;
            const generation = ++this.generation;
            const route = routeRefreshGeneration;
            this.inFlightGeneration = generation;
            this.inFlightTagTargets = requireTagIds ? targetIds : null;
            const requestPromise = this.fetchPageEntries(context, session, passive, stillNeeded)
                .then(({ entries, numPages }) => {
                    if (currentPageSession().generation !== sessionGeneration) return null;
                    if (privateFavorites && this.isPrivateAccessBlocked(session)) return null;
                    const entry = this.storeEntries(context.signature, entries, generation);
                    if (entry && route === routeRefreshGeneration && Number.isSafeInteger(numPages) && numPages > 0) {
                        entry.numPages = numPages;
                        entry.paginationRoute = route;
                    }
                    return entry;
                })
                .catch(error => {
                    if (privateFavorites && !error.paused && !error.accountChanged) session.privateFavoritesBlocked = true;
                    if (error?.status === 429) {
                        RequestQueue.handleRateLimitedResponse(error);
                        return null;
                    }
                    if (error.paused || error.accountChanged || error.accountMismatch
                        || currentPageSession().generation !== sessionGeneration) return null;
                    if (generation !== this.generation || context.signature !== this.getContext()?.signature) return null;
                    this.rememberFailure(context.signature);
                    if (Config.get('showDevPanel')) {
                        console.debug('[nHentai Pro] Page meta fetch failed:', context.signature, error);
                    }
                    return null;
                })
                .finally(() => {
                    if (this.inFlightPromise === requestPromise) {
                        this.inFlightTagTargets = null;
                        this.inFlightSignature = '';
                        this.inFlightPromise = null;
                    }
                });

            this.inFlightSignature = context.signature;
            this.inFlightPromise = requestPromise;
            return requestPromise;
        },

        resolveLocal(id, { allowPartial = false } = {}) {
            const targetId = String(id || '');
            if (!targetId) return null;
            const fullCached = cache.get(targetId);
            if (fullCached) return fullCached;
            if (this.isPrivateFavorites() && this.isPrivateAccessBlocked(currentPageSession())) {
                return this.getStoredMeta(this.getActiveEntry(), targetId, allowPartial);
            }
            const userscriptMeta = this.getUserscriptMeta(targetId, { allowPartial });
            if (userscriptMeta) {
                if (isCompleteMeta(userscriptMeta, targetId)) cache.set(targetId, userscriptMeta);
                return userscriptMeta;
            }
            return this.getStoredMeta(this.getActiveEntry(), targetId, allowPartial);
        },

        async resolve(id, { allowPartial = false, passive = false } = {}) {
            const session = currentPageSession();
            const targetId = String(id || '');
            if (!targetId) return null;
            const local = this.resolveLocal(targetId, { allowPartial });
            if (local) return local;
            if (RequestQueue.isRateLimited()) return null;
            // 已有页数与标签时，缺的是详情页路径，重取同一列表也无法补齐。
            if (this.getListMeta(targetId)) return null;
            const context = this.getContext();
            if (!context) return null;

            const cachedEntry = this.getActiveEntry(context.signature);
            if (this.isFresh(cachedEntry) && cachedEntry.byId.has(targetId) && !this.blocksPassiveDetail(session)) {
                return this.getStoredMeta(cachedEntry, targetId, allowPartial);
            }

            const entry = await this.ensureContextEntries([targetId], { passive });
            if (session !== currentPageSession() || session.accountMismatch) return null;
            const resolved = this.getStoredMeta(entry, targetId, allowPartial);
            if (resolved) return resolved;

            if (allowPartial && context.type === 'home' && !RequestQueue.isRateLimited()) {
                await this.ensurePopularEntries({ passive });
                if (session !== currentPageSession()) return null;
                return this.getListMeta(targetId);
            }
            return null;
        },

        prewarm(galleryIds = []) {
            const session = currentPageSession();
            const missingIds = galleryIds
                .map(id => String(id || ''))
                .filter(id => id && !this.resolveLocal(id, { allowPartial: true }));
            if (!missingIds.length) return;
            if (RequestQueue.isRateLimited() || isViewportNetworkPaused()) {
                if (this.blocksPassiveDetail(session)) return;
                return Promise.all(missingIds.map(id => RequestQueue.readStored(id)));
            }
            return this.ensureContextEntries(missingIds, { passive: true });
        },

        rememberResolvedMeta(id, meta, generation = this.generation) {
            const context = this.getContext();
            if (!context || generation !== this.generation || !isCompleteMeta(meta, id)) return;
            const entry = this.getActiveEntry(context.signature);
            if (!entry?.byId) return;
            entry.byId.set(String(id), {
                meta,
                complete: true
            });
            entry.fetchedAt = Date.now();
        },

        rememberUserscriptCurrentGallery(data = NhentaiUserscriptBridge.getData()) {
            const gallery = data?.gallery;
            if (Array.isArray(gallery?.related) && gallery.related.length) {
                this.storeInlineEntries(gallery.related);
            }
            if (!gallery?.id) return null;
            const normalized = normalizeGalleryMeta(gallery);
            if (!isCompleteMeta(normalized)) return null;
            const id = String(gallery.id);
            cache.set(id, normalized);
            partialCache.set(id, normalized);
            this.rememberResolvedMeta(id, normalized);
            return normalized;
        }
    };

    // 页面签名可以在切号前后完全相同。新会话不能等待旧单飞、沿用失败/热门 TTL，
    // 或把旧账号的 false 当作可解除当前卡片屏蔽的证据。
    sessionListeners.add(() => {
        PageMetaResolver.generation++;
        PageMetaResolver.activeEntry = null;
        PageMetaResolver.activeSignature = '';
        PageMetaResolver.inFlightPromise = null;
        PageMetaResolver.inFlightTagTargets = null;
        PageMetaResolver.inFlightSignature = '';
        PageMetaResolver.popularInFlightPromise = null;
        PageMetaResolver.popularFetchedAt = 0;
        PageMetaResolver.failedSignature = '';
        for (const store of [galleryListMetaCache, partialCache, cache]) {
            for (const meta of store.cache.values()) delete meta.blacklisted;
        }
        // 列表缓存可能已淘汰，或新账号尚未返回屏蔽字段，不能等待下一轮元数据覆盖。
        for (const gallery of queryAll(document, GALLERY_SELECTORS.gallery)) {
            clearGalleryBlacklistState(gallery);
        }
    });
