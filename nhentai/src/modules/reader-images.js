    // 只遍历仍持有原图的小窗口，保留所有页面的排版和加载记录。
    class ReaderImageRetention {
        constructor(owner) {
            this.owner = owner;
            this.resident = new Set();
        }

        moveTo(index, mobile, preload) {
            const behind = mobile ? 5 : 10;
            this.first = index - behind;
            this.last = index + Math.max(behind - 1, readingPreloadCount(mobile, preload) + 2);
            this.trim();
        }

        outside(img) {
            const index = Number(img.dataset.pageNumber) - 1;
            return index < this.first || index > this.last;
        }

        loaded(img) {
            this.resident.add(img);
            if (this.owner.paused || !this.outside(img)) return;
            // 合并远处迟到的加载事件。连续命中缓存时不等定时器，避免批量重试撑大窗口。
            if (this.resident.size > this.last - this.first + 1) this.trim();
            else if (!this.timer) this.timer = setTimeout(() => this.trim(), 250);
        }

        trim() {
            this.cancelTimer();
            if (this.owner.paused) return;
            const discard = [...this.resident].filter(img => this.outside(img)
                && !this.owner.isVisible(img.closest('.nh-reading-page')));
            for (const img of discard) {
                this.resident.delete(img);
                this.owner.setImageState(img, 'evicted');
                img.removeAttribute('src');
                this.owner.lazyObserver?.observe(img);
            }
        }

        cancelTimer() {
            clearTimeout(this.timer);
            this.timer = null;
        }

        dispose() {
            this.cancelTimer();
            this.resident.clear();
        }
    }

    class ReaderImages {
        constructor(meta, view) {
            this.pagesRoot = view.pagesRoot;
            this.scrollContainer = view.scrollContainer;
            this.view = view;
            this.pending = new Map();
            this.retention = new ReaderImageRetention(this);
            this.failures = new Map();
            this.batch = null;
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
            this.retention?.dispose();
            this.batch = null;
            this.failures?.clear();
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
                this.retention?.cancelTimer();
                this.lazyObserver?.disconnect();
                this.lazyObserver = null;
            } else {
                this.setupLazyObserver();
            }
        }

        setImageState(img, loadState) {
            img.dataset.loadState = loadState;
            if (loadState === 'wait' || loadState === 'evicted') delete img.dataset.loaded;
            else img.dataset.loaded = loadState === 'loaded' ? 'true' : loadState;
            const figure = img.closest('.nh-reading-page');
            if (!figure) return;
            const page = Number(figure.dataset.pageNumber);
            figure.dataset.loadState = loadState;
            figure.classList.toggle('is-loading', loadState === 'loading');
            figure.classList.toggle('is-loaded', loadState === 'loaded');
            figure.classList.toggle('is-error', loadState === 'error');
            figure.classList.toggle('is-evicted', loadState === 'evicted');
            this.view.updateScrollbarItem(figure.dataset.pageNumber, loadState);
            if (loadState === 'error') {
                this.failures.set(page, figure);
                if (!figure.querySelector('.nh-reading-retry')) {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'nh-reading-action nh-reading-retry';
                    button.textContent = readerPageLabel(page) + ' · ' + readerText('reading_mode_retry', '加载失败，点击重试', 'Failed to load. Click to retry');
                    figure.appendChild(button);
                }
            } else if (!this.failures?.has(page)) return;
            else if (loadState === 'loading') figure.querySelector('.nh-reading-retry')?.remove();
            else if (loadState === 'loaded') this.failures.delete(page);

            // 重试中仍计入未解决页，直到 DOM 图片真正加载完成。
            if (loadState !== 'loading' && this.batch?.running.delete(figure)) this.pumpRetries();
            this.view.updateFailures(this.failures, !!this.batch, figure);
        }

        setPageRatio(img, width, height) {
            if (!(width > 0 && height > 0)) return;
            const figure = img.closest('.nh-reading-page');
            figure.style.aspectRatio = img.style.aspectRatio = `${width}/${height}`;
            figure.classList.add('has-ratio');
        }

        isMountedRequest(img) {
            return img.matches('img[data-page-number]') && img.dataset.loadState === 'loading'
                && !this.pending.has(img) && img.hasAttribute('src');
        }

        handleImageLoad(event) {
            const img = event.target;
            if (!this.isMountedRequest(img)) return;
            if (!img.style.aspectRatio) this.setPageRatio(img, img.naturalWidth, img.naturalHeight);
            this.setImageState(img, 'loaded');
            this.retention.loaded(img);
        }

        handleImageError(event) {
            const img = event.target;
            if (!this.isMountedRequest(img)) return;
            img.removeAttribute('src');
            this.setImageState(img, 'error');
        }

        // 所有图片服务器都失败后，点击该页从第一个服务器重新加载。
        retryFigure(figure, priority = 'current') {
            if (this.paused || figure?.dataset.loadState !== 'error') return;
            const img = queryOne(figure, 'img');
            if (!img) return;
            if (this.batch?.waiting.delete(figure)) this.batch.running.add(figure);
            img.dataset.loadState = 'wait';
            this.loadImage(img, priority);
        }

        isVisible(figure) {
            const root = this.scrollContainer;
            return root && figure.offsetTop < root.scrollTop + root.clientHeight
                && figure.offsetTop + figure.offsetHeight > root.scrollTop;
        }

        retryAll() {
            if (this.batch || !this.failures.size) return;
            // 只处理点击瞬间的失败快照。再次失败或后来新增的页不进入本轮。
            const failed = [...this.failures.values()].filter(figure => figure.dataset.loadState === 'error');
            if (!failed.length) return;
            this.batch = { waiting: new Set(failed), running: new Set() };
            this.prioritizeVisibleRetries();
            this.pumpRetries();
            this.view.updateFailures(this.failures, !!this.batch);
        }

        prioritizeVisibleRetries() {
            if (!this.batch?.waiting.size) return;
            const { waiting } = this.batch;
            const visible = [...waiting].filter(figure => this.isVisible(figure));
            if (visible.length) this.batch.waiting = new Set([...visible, ...waiting]);
        }

        pumpRetries() {
            const batch = this.batch;
            if (!batch) return;
            if (!batch.waiting.size && !batch.running.size) this.batch = null;
            if (!batch.waiting.size || this.paused) return;
            const limit = ImageLoader.snapshot().readerLimit;
            for (const figure of batch.waiting) {
                if (batch.running.size >= limit) break;
                this.retryFigure(figure, this.isVisible(figure) ? 'current' : 'preload');
            }
        }

        cancelRetries() {
            if (!this.batch) return;
            const { running } = this.batch;
            this.batch = null;
            for (const figure of running) {
                const img = queryOne(figure, 'img');
                this.pending.get(img)?.cancel();
                this.pending.delete(img);
                img.removeAttribute('src');
                this.setImageState(img, 'error');
            }
            this.view.updateFailures(this.failures, false);
        }

        loadImage(img, priority = 'nearby') {
            if (!img || this.paused || this.events.signal.aborted) return;
            if (this.pending.has(img)) return this.pending.get(img).promote(priority);
            if (!['wait', 'evicted'].includes(img.dataset.loadState)) return;
            const request = ImageLoader.subscribe(img.dataset.path || [img.dataset.src], priority, true);
            request.previousState = img.dataset.loadState;
            this.pending.set(img, request);
            this.setImageState(img, 'loading');
            request.promise.then(url => {
                if (this.pending.get(img) !== request) return;
                this.pending.delete(img);
                this.lazyObserver?.unobserve?.(img);
                if (url) img.src = url;
                else this.setImageState(img, 'error');
            });
        }

        updatePreload(pageIndex) {
            const preload = Config.get('readingModePreloadAhead');
            if (preload === this.preload) return;
            this.preload = preload;
            this.primeNearbyImages(pageIndex);
        }

        // 优先级只决定调度顺序。即使曾是跳转目标，离开窗口后也只释放本页的排队订阅。
        releaseOutsideWindow(img, request) {
            if (!request.queued || this.nearby?.has(img)) return;
            const figure = img.closest('.nh-reading-page');
            if (this.isVisible(figure) || this.failures?.has(Number(figure.dataset.pageNumber))) return;
            request.cancel();
            this.pending.delete(img);
            this.setImageState(img, request.previousState);
            this.lazyObserver?.observe(img);
        }

        primeNearbyImages(pageIndex, priority = 'current') {
            if (this.paused || this.events?.signal.aborted) return;
            const figures = this.pagesRoot.children;
            const mobile = ImageLoader.mobile();
            const preload = Config.get('readingModePreloadAhead');
            this.retention?.moveTo(pageIndex, mobile, preload);
            const offsets = nearbyReadingOffsets(mobile, preload);
            const targets = offsets.map(offset => figures[pageIndex + offset]?.querySelector('img'));
            this.nearby = new Set(targets);
            for (const [img, request] of this.pending) this.releaseOutsideWindow(img, request);
            targets.forEach((img, i) => this.loadImage(img, i === 0 ? priority : 'nearby'));
            this.prioritizeVisibleRetries();
            this.pumpRetries();
        }

        setupLazyObserver() {
            this.lazyObserver?.disconnect();
            if (!this.scrollContainer) return;

            this.lazyObserver = new IntersectionObserver((entries, observer) => {
                if (this.paused || observer !== this.lazyObserver) return;
                entries.forEach(entry => {
                    const img = entry.target;
                    // 多页同屏时，边缘页可能在当前页码未变时移出视口。
                    if (entry.isIntersecting && entry.intersectionRatio > 0) this.loadImage(img, 'current');
                    else if (this.pending.has(img)) this.releaseOutsideWindow(img, this.pending.get(img));
                });
            }, {
                root: this.scrollContainer,
                rootMargin: '0px',
                threshold: [0, 0.000001]
            });

            queryAll(this.pagesRoot, 'img').forEach(img => {
                if (['wait', 'evicted'].includes(img.dataset.loadState) || this.pending.get(img)?.queued) this.lazyObserver.observe(img);
            });
        }

        buildPageFigure(pageData, index, meta) {
            const figure = document.createElement('figure');
            figure.className = 'nh-reading-page';
            figure.dataset.pageNumber = String(index + 1);
            figure.dataset.loadState = 'wait';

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

            figure.appendChild(img);
            this.setPageRatio(img, pageData.width, pageData.height);
            return figure;
        }
    }
