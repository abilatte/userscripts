    // GalleryMeta 是画廊元数据能力的唯一外部 interface。
    // Resolver、RequestQueue、PrefetchManager 与缓存均属于内部 implementation。
    let fallbackRateLimitedUntil = 0;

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

        snapshot() {
            return Object.freeze({
                queue: Object.freeze({ ...RequestQueue.getStats() }),
                prefetch: Object.freeze({ ...PrefetchManager.getStats() })
            });
        }
    };
