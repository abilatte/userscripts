    const pageObserver = new IntersectionObserver((entries, obs) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                const gallery = entry.target;
                obs.unobserve(gallery);
                loadPageCount(gallery);
            }
        });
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
        }, PAGE_COUNT_RETRY_BASE_MS * attempts);
    }

    async function loadPageCount(gallery) {
        const cover = gallery.querySelector('.cover');
        cleanupLegacyPageBadges(gallery);
        if (!Config.get('showPageNumbers') || !cover || cover.querySelector('.nh-page-number') || cover.dataset.pageProcessed) return;

        const href = cover.getAttribute('href');
        if (!href) return;
        const match = href.match(/\/g\/(\d+)\//);
        if (!match) return;

        cover.dataset.pageProcessed = 'true';
        const stillCurrent = () => gallery.isConnected && gallery.contains(cover)
            && cover.getAttribute('href') === href && Config.get('showPageNumbers');
        const id = match[1];

        // Priority feature: Move to front of queue on hover
        const priorityHandler = () => {
            if (RequestQueue) RequestQueue.prioritize(id);
        };
        gallery.addEventListener('mouseenter', priorityHandler);

        let meta = null;
        try {
            meta = await PageMetaResolver.resolve(id, { allowPartial: true });
            // 不在当前列表上下文里的画廊（如详情页“相似推荐”）回退到详情请求；与预取共享同一排队请求，不会重复发起。
            if (!meta && stillCurrent()) meta = await GalleryMeta.get(id);
        } catch (error) {
            console.error(`[nHentai Pro] Failed to resolve page count for ${id}:`, error);
        } finally {
            // Cleanup listener after load (or failure)
            gallery.removeEventListener('mouseenter', priorityHandler);
        }

        if (!stillCurrent()) return;
        if (!meta || !meta.total) {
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
        if (!Config.get('showPageNumbers')) return;

        const galleries = getGalleryNodes(context);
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
        observedGallerySet: new Set(),
        observedGalleries: [],
        initialized: false,
        scanTimer: null,
        resizeHandler: null,
        scanning: false,
        observer: null,

        init() {
            if (this.initialized) return;
            this.initialized = true;
            this.observer = new IntersectionObserver((entries) => {
                entries.forEach(entry => {
                    if (entry.isIntersecting) {
                        this.activeGalleries.add(entry.target);
                    } else {
                        this.activeGalleries.delete(entry.target);
                    }
                });
                this.scheduleScan(40, false);
            }, {
                rootMargin: '320px 0px 900px 0px',
                threshold: 0
            });
            this.resizeHandler = debounce(() => this.scheduleScan(80, false), 120);
            window.addEventListener('resize', this.resizeHandler, { passive: true });
            this.scheduleScan(30);
        },

        teardown() {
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
            this.pending.clear();
            this.activeGalleries.clear();
            this.observedGallerySet.clear();
            this.observedGalleries = [];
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
            if (!gallery) return null;
            const link = gallery.querySelector(GALLERY_SELECTORS.coverLink);
            if (!link || !link.href) return null;
            const match = link.href.match(/\/g\/(\d+)\//);
            return match ? match[1] : null;
        },

        isVisibleGallery(gallery) {
            return gallery?.isConnected
                && !gallery.classList.contains(GALLERY_STATE_CLASSES.hidden)
                && !gallery.classList.contains(GALLERY_STATE_CLASSES.blacklisted)
                && !(gallery.classList.contains('blacklisted') && gallery.dataset.nhUnblacklisted !== '1'
                    && Config.get('enableFullBlacklistHide'));
        },

        getEligibleGalleries() {
            return getGalleryNodes(document).filter(gallery =>
                this.isVisibleGallery(gallery) && gallery.querySelector(GALLERY_SELECTORS.coverLink)
            );
        },

        syncObservedGalleries() {
            if (!this.observer) return;
            const galleries = this.getEligibleGalleries();
            const nextSet = new Set(galleries);

            this.observedGallerySet.forEach(gallery => {
                if (nextSet.has(gallery)) return;
                this.observer.unobserve(gallery);
                this.activeGalleries.delete(gallery);
            });

            galleries.forEach(gallery => {
                if (this.observedGallerySet.has(gallery)) return;
                this.observer.observe(gallery);
            });

            this.observedGallerySet = nextSet;
            this.observedGalleries = galleries;
        },

        getAnchorIndex(galleries) {
            if (!galleries.length) return -1;
            const firstActiveIndex = galleries.findIndex(gallery => this.activeGalleries.has(gallery) && this.isVisibleGallery(gallery));
            return firstActiveIndex;
        },

        async dispatchPrefetch() {
            if (this.scanning) return;
            this.scanning = true;

            try {
                if (document.hidden) return;
                const allowDetailPrefetch = ['inline', 'hover'].includes(Config.get('previewMode'));
                if (!allowDetailPrefetch && !Config.get('showPageNumbers')) return;
                if (RequestQueue.queue.length >= this.pauseQueueThreshold) return;

                const galleries = this.observedGalleries;
                if (!galleries.length) return;

                const anchor = this.getAnchorIndex(galleries);
                if (anchor < 0) return;

                const start = Math.max(0, anchor - this.before);
                const end = Math.min(galleries.length - 1, anchor + this.after);
                const capacity = Math.min(this.batchSize, Math.max(0, this.maxPending - this.pending.size));
                if (capacity <= 0) return;
                const nearby = galleries.slice(start, end + 1).filter(gallery => this.isVisibleGallery(gallery));
                await PageMetaResolver.prewarm(nearby.map(gallery => this.getGalleryId(gallery)));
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
