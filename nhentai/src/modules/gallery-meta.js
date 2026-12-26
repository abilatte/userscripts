    // GalleryMeta 是画廊元数据能力的唯一外部 interface。
    // Resolver、RequestQueue、PrefetchManager 与缓存均属于内部 implementation。
    const GalleryMeta = {
        get(id, { priority = 'normal' } = {}) {
            const targetId = String(id || '').trim();
            if (!/^\d+$/.test(targetId)) return Promise.resolve(null);

            return getCompleteMeta(targetId, { priority });
        },

        refresh(context = document, data = NhentaiUserscriptBridge.getData()) {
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
