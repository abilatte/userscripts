    // 每个阅读会话持有独立订阅。页面占位与已经挂载的图片保留到关闭。
    class ReaderImages {
        constructor(meta, view) {
            this.pagesRoot = view.pagesRoot;
            this.scrollContainer = view.scrollContainer;
            this.view = view;
            this.pending = new Map();
            this.paused = false;
            this.preload = Config.get('readingModePreloadAhead');
            this.events = new AbortController();
            const { signal } = this.events;
            this.pagesRoot.addEventListener('load', event => this.handleImageLoad(event), { capture: true, signal });
            this.pagesRoot.addEventListener('error', event => this.handleImageError(event), { capture: true, signal });
            this.pagesRoot.addEventListener('click', event => {
                this.retryFigure(event.target.closest('.nh-reading-page.is-error'));
            }, { signal });
            meta.pages.forEach((page, index) => {
                this.pagesRoot.appendChild(this.buildPageFigure(page, index, meta));
            });
        }

        dispose() {
            this.events.abort();
            this.lazyObserver?.disconnect();
            this.lazyObserver = null;
            this.releasePending();
            ImageLoader.setReaderLimit(0);
        }

        releasePending() {
            for (const request of this.pending.values()) request.cancel();
            this.pending.clear();
        }

        setPaused(paused) {
            if (this.paused === paused) return;
            this.paused = paused;
            if (paused) {
                this.lazyObserver?.disconnect();
                this.lazyObserver = null;
            } else {
                this.setupLazyObserver();
            }
        }

        setFigureLoadState(figure, loadState) {
            if (!figure) return;
            figure.dataset.loadState = loadState;
            figure.classList.toggle('is-loading', loadState === 'loading');
            figure.classList.toggle('is-loaded', loadState === 'loaded');
            figure.classList.toggle('is-error', loadState === 'error');
            this.view.updateScrollbarItem(figure.dataset.pageNumber, loadState);
        }

        handleImageLoad(event) {
            const img = event.target;
            if (!img.matches('img[data-page-number]')) return;
            const figure = img.closest('.nh-reading-page');
            if (!img.style.aspectRatio && img.naturalWidth && img.naturalHeight) {
                img.style.aspectRatio = `${img.naturalWidth}/${img.naturalHeight}`;
            }
            img.dataset.loadState = 'loaded';
            img.dataset.loaded = 'true';
            this.setFigureLoadState(figure, 'loaded');
        }

        handleImageError(event) {
            const img = event.target;
            if (!img.matches('img[data-page-number]')) return;
            const figure = img.closest('.nh-reading-page');
            img.dataset.loadState = 'error';
            img.dataset.loaded = 'error';
            this.setFigureLoadState(figure, 'error');
        }

        // 所有图片服务器都失败后，点击该页从第一个服务器重新加载。
        retryFigure(figure) {
            if (figure?.dataset.loadState !== 'error') return;
            const img = queryOne(figure, 'img');
            if (!img) return;
            // 先清空 src，确保同一地址会重新发起请求。
            img.removeAttribute('src');
            img.dataset.loadState = 'wait';
            this.loadImage(img, 'current');
        }

        loadImage(img, priority = 'nearby') {
            if (!img || this.paused || this.events.signal.aborted) return;
            if (this.pending.has(img)) return this.pending.get(img).promote(priority);
            if (img.dataset.loadState !== 'wait') return;
            const request = ImageLoader.subscribe(img.dataset.path || [img.dataset.src], priority, true);
            this.pending.set(img, request);
            img.dataset.loadState = 'loading';
            img.dataset.loaded = 'loading';
            this.setFigureLoadState(img.closest('.nh-reading-page'), 'loading');
            request.promise.then(url => {
                if (this.pending.get(img) !== request) return;
                this.pending.delete(img);
                if (url) img.src = url;
                else this.handleImageError({ target: img });
            });
        }

        updatePreload(pageIndex) {
            const preload = Config.get('readingModePreloadAhead');
            if (preload === this.preload) return;
            this.preload = preload;
            // 缩小窗口时撤掉尚未发出的预取，保留在途下载，重新观察可见页。
            for (const [img, request] of this.pending) {
                if (!request.queuedPreload) continue;
                request.cancel();
                this.pending.delete(img);
                img.dataset.loadState = 'wait';
                delete img.dataset.loaded;
                this.setFigureLoadState(img.closest('.nh-reading-page'), 'wait');
                this.lazyObserver?.observe(img);
            }
            this.primeNearbyImages(pageIndex);
        }

        primeNearbyImages(pageIndex, priority = 'current') {
            if (this.paused) return;
            const figures = this.pagesRoot.children;
            const offsets = nearbyReadingOffsets(ImageLoader.mobile(), Config.get('readingModePreloadAhead'));
            for (const offset of offsets) {
                const img = figures[pageIndex + offset]?.querySelector('img');
                this.loadImage(img, offset === 0 ? priority : 'nearby');
            }
        }

        setupLazyObserver() {
            this.lazyObserver?.disconnect();
            if (!this.scrollContainer) return;

            this.lazyObserver = new IntersectionObserver((entries, observer) => {
                if (this.paused || observer !== this.lazyObserver) return;
                entries.forEach(entry => {
                    if (!entry.isIntersecting || entry.intersectionRatio <= 0) return;
                    const img = entry.target;
                    this.loadImage(img, 'current');
                    this.lazyObserver?.unobserve(img);
                });
            }, {
                root: this.scrollContainer,
                rootMargin: '0px',
                threshold: [0, 0.000001]
            });

            queryAll(this.pagesRoot, 'img').forEach(img => {
                if (img.dataset.loadState === 'wait') this.lazyObserver.observe(img);
            });
        }

        buildPageFigure(pageData, index, meta) {
            const figure = document.createElement('figure');
            figure.className = 'nh-reading-page';
            figure.dataset.pageNumber = String(index + 1);
            figure.dataset.loadState = 'wait';
            figure.dataset.retryText = getUIText('reading_mode_retry');

            const img = document.createElement('img');
            img.alt = `Page ${index + 1}`;
            img.loading = 'eager';
            img.decoding = 'async';
            img.referrerPolicy = 'no-referrer';
            img.dataset.pageNumber = String(index + 1);
            img.dataset.loadState = 'wait';

            const primaryPath = String(pageData?.path || '').trim();
            if (primaryPath) {
                img.dataset.path = primaryPath;
            } else {
                const fallbackSrc = resolvePreviewImageUrl(meta, pageData);
                if (fallbackSrc) img.dataset.src = fallbackSrc;
            }

            if (pageData.width && pageData.height) {
                img.style.aspectRatio = `${pageData.width}/${pageData.height}`;
            }

            figure.appendChild(img);
            return figure;
        }
    }
