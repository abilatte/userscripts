    // GalleryMeta 是画廊元数据能力的唯一外部 interface。
    // Resolver、RequestQueue、PrefetchManager 与缓存均属于内部 implementation。
    const GalleryMeta = {
        get(id, { priority = 'normal' } = {}) {
            const targetId = String(id || '').trim();
            if (!/^\d+$/.test(targetId)) return Promise.resolve(null);

            if (priority === 'interactive') {
                RequestQueue.prioritize(targetId);
            }
            return getCompleteMeta(targetId, { priority });
        },

        refresh(context = document, data = NhentaiUserscriptBridge.getData()) {
            if (Array.isArray(data?.galleries) && data.galleries.length) {
                PageMetaResolver.storeInlineEntries(data.galleries);
            }
            const pageContext = PageMetaResolver.getContext();
            PageMetaResolver.seedFromUserscriptContext(pageContext, data);
            PageMetaResolver.rememberUserscriptCurrentGallery(data);
            PrefetchManager.init();
            runPageNumberDisplay(context);
            PrefetchManager.scheduleScan(60);
        },

        // 分页与详情共用响应头解析，分页不改变详情队列的退避状态。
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
