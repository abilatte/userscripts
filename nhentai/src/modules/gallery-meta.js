    // GalleryMeta 是画廊元数据能力的唯一外部 interface。
    // Resolver、RequestQueue、PrefetchManager 与缓存均属于内部 implementation。
    let fallbackRateLimitedUntil = 0;

    function gallerySnapshotId(id) {
        if (typeof id !== 'string' && typeof id !== 'number') return '';
        return /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)) ? String(id) : '';
    }

    function privateGallerySession() {
        return PageMetaResolver.isPrivateFavorites() ? currentPageSession() : null;
    }

    function snapshotGallery(id) {
        if (!id) return null;
        const session = privateGallerySession();
        if (session && PageMetaResolver.isPrivateAccessBlocked(session)) return null;
        // 只读底层 Map，避免批量查看黑名单时改变 LRU 淘汰顺序。详情和列表的字段可以互补。
        const peek = store => (store?.cache ?? store)?.get(id);
        let result = null;
        for (const meta of [peek(cache), peek(partialCache), peek(galleryListMetaCache),
            peek(PageMetaResolver.getActiveEntry()?.byId)?.meta]) {
            if (!meta || String(meta.galleryId) !== id) continue;
            result ??= { id, title: '', cover: '' };
            if (!result.title && typeof meta.title === 'string') result.title = meta.title;
            result.cover ||= normalizeBlockThumbnail(meta.thumbnail);
            if (result.title && result.cover) break;
        }
        return result;
    }

    const GalleryMeta = {
        get(id, { priority = 'normal' } = {}) {
            const targetId = String(id || '').trim();
            if (!/^\d+$/.test(targetId)) return Promise.resolve(null);

            return getCompleteMeta(targetId, { priority });
        },

        refresh(context = document, data = NhentaiUserscriptBridge.getData()) {
            if (typeof currentPageSession === 'function') {
                const session = currentPageSession();
                if (PageMetaResolver.isPrivateFavorites() && PageMetaResolver.isPrivateAccessBlocked(session)) data = null;
            }
            const pageContext = PageMetaResolver.getContext();
            const seeded = PageMetaResolver.seedFromUserscriptContext(pageContext, data);
            if (!seeded && Array.isArray(data?.galleries) && data.galleries.length) {
                PageMetaResolver.storeInlineEntries(data.galleries);
            }
            PageMetaResolver.rememberUserscriptCurrentGallery(data);
            PrefetchManager.init();
            runPageNumberDisplay(context);
            PrefetchManager.scheduleScan(60);
        },

        pruneDetached() {
            if (typeof PrefetchManager !== 'undefined') PrefetchManager.pruneDetached();
        },

        knownTagId(key) {
            return PageMetaResolver.tagIdCache.get(key);
        },

        // 只复用同一会话中实际取得的公开分页。不能用当前地址猜测追加页的签名。
        rememberListResponse(endpoint, entries, numPages, session) {
            if (session !== currentPageSession() || !entries.length
                || !/^\/api\/v2\/(?:galleries(?:\/tagged)?|search)\?/.test(endpoint)) return;
            const pages = PageMetaResolver.recentPages;
            pages.delete(endpoint);
            pages.set(endpoint, { entries, numPages, generation: session.generation, fetchedAt: Date.now() });
            if (pages.size > 6) pages.delete(pages.keys().next().value);
        },

        // 仅补当前页列表，不走单本详情、热门列表或视口预取。
        prewarmListTags(ids, stillNeeded) {
            if (!ids.length || isViewportNetworkPaused() || RequestQueue.isRateLimited()) return;
            return PageMetaResolver.ensureContextEntries(ids, { passive: true, requireTagIds: true, stillNeeded });
        },

        // 只复用首页已有请求，不能为了判断是否翻页主动抓取列表。
        async isSinglePageHome() {
            const context = PageMetaResolver.getContext();
            if (context?.type !== 'home' || context.page !== 1) return false;
            const pending = PageMetaResolver.pendingList(context.signature);
            if (pending) await pending;
            const entry = PageMetaResolver.getActiveEntry(context.signature);
            return entry?.numPages === 1 && entry.paginationRoute === routeRefreshGeneration;
        },

        // 分页、列表和详情共用一个截止时间，调用方不持有队列或时钟。
        getRateLimitRemainingMs() {
            if (typeof RequestQueue !== 'undefined') return RequestQueue.getRateLimitRemainingMs();
            return Math.max(0, fallbackRateLimitedUntil - Date.now());
        },

        noteRateLimit(headers, status = 429) {
            // 保留分页原有的长 Retry-After 上限，让队列也等待完整的分页冷却时间。
            if (status !== 429) return;
            if (typeof RequestQueue !== 'undefined') {
                RequestQueue.handleRateLimitedResponse({ headers }, GalleryMetaTransport.now(), 2147483647 - 20);
                return;
            }
            const now = Date.now();
            const delay = GalleryMetaQueuePolicy.getRateLimitBackoffMs(headers, now, 2147483647 - 20) || 5000;
            fallbackRateLimitedUntil = Math.max(fallbackRateLimitedUntil, now + delay);
        },

        getRateLimitBackoffMs(headers, now, maxDelayMs) {
            return GalleryMetaQueuePolicy.getRateLimitBackoffMs(headers, now, maxDelayMs);
        },

        async readCachedCover(id) {
            const targetId = gallerySnapshotId(id);
            if (!targetId || !GalleryMetaStore.isEnabled()) return '';
            const session = privateGallerySession();
            if (session && PageMetaResolver.isPrivateAccessBlocked(session)) return '';
            const generation = GalleryMetaStore.generation;
            // get 使用只读事务并校验有效期、完整性和作品 ID。等待期间可能清库、切号或离开私人收藏。
            const meta = await GalleryMetaStore.get(targetId).catch(() => null);
            if (!meta || generation !== GalleryMetaStore.generation || !GalleryMetaStore.isEnabled()) return '';
            if (session !== privateGallerySession() || (session && PageMetaResolver.isPrivateAccessBlocked(session))) return '';
            return normalizeBlockThumbnail(meta.thumbnail);
        },

        snapshot(id) {
            if (arguments.length) return snapshotGallery(gallerySnapshotId(id));
            return Object.freeze({
                queue: Object.freeze({ ...RequestQueue.getStats() }),
                prefetch: Object.freeze({ ...PrefetchManager.getStats() })
            });
        }
    };
