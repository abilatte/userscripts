    const ReadingMode = {
        view: null,
        images: null,
        get overlay() { return this.view?.overlay; },
        get scrollContainer() { return this.view?.scrollContainer; },
        get pagesRoot() { return this.view?.pagesRoot; },
        toolAutoHideTimer: null,
        autoScrolling: false,
        autoScrollFrame: 0,
        autoScrollCarry: 0,
        pinchState: null,
        fullscreenChangeHandler: null,
        closeWatcher: null,
        sessionId: null,
        openedAt: null,
        lastPageChangeAt: null,
        source: '',
        initialPage: 1,
        progressChanged: false,
        hasChangedPage: false,
        route: '',
        returnFocus: null,
        pointerStart: null,
        pinchEndedAt: 0,
        rangePointer: null,
        resizeAnchor: null,
        popstateHandler: null,
        lastReaderScrollAt: 0,
        resizeObserver: null,
        layoutScrollTop: null,
        keydownHandler: null,
        scrollbarPointerId: null,
        isDraggingScrollbar: false,
        scrollbarOrigin: null,
        jumpStack: [],
        jumpDestination: null,
        currentGalleryId: '',
        currentPage: 1,
        totalPages: 0,
        pendingOpen: null,
        detailVisit: null,
        saveTimer: null,
        scrollbarRaf: 0,
        dragPrimeTimer: null,

        isEnabled() {
            return Config.get('enableReadingMode') !== false;
        },

        isOpen() {
            return !!this.overlay && document.body.contains(this.overlay);
        },

        getImageScalePercent() {
            return ReaderSettings.number('scale', Config.get('readingModeImageScalePercent'));
        },

        getImageMaxWidth() {
            return Math.max(480, Math.min(2200, Math.round(READING_MODE_BASE_WIDTH * (this.getImageScalePercent() / 100))));
        },

        getImageGap() {
            return ReaderSettings.number('gap', Config.get('readingModeImageGap'));
        },

        getFitMode() {
            return Config.get('readingModeFitMode') === 'height' ? 'height' : 'width';
        },

        getAutoScrollSpeed() {
            return ReaderSettings.number('speed', Config.get('readingModeAutoScrollSpeed'));
        },

        getDetailTitle() {
            const titleNode = queryOne(document, '#info h1.title');
            if (!titleNode) return document.title.replace(/\s*»\s*nhentai\s*$/i, '').trim();
            return titleNode.textContent.replace(/\s+/g, ' ').trim();
        },

        getEntryButtonText() {
            const saved = ReadingModeStorage.get(getCurrentGalleryIdFromLocation());
            // 与 restoreProgress 一致：读到第 2 页及以后才算有进度。
            if (!saved || saved.page <= 1) return getUIText('reading_mode_enter');
            const total = saved.total ? `/${saved.total}` : '';
            return `${getUIText('reading_mode_continue')} ${saved.page}${total}`;
        },

        updateEntryButtonText() {
            const text = queryOne(document.getElementById('nh-reading-mode-btn'), '.text');
            if (text) text.textContent = this.getEntryButtonText();
        },

        clearSaveTimer() {
            if (this.saveTimer) {
                clearTimeout(this.saveTimer);
                this.saveTimer = null;
            }
        },

        scheduleSaveProgress() {
            this.clearSaveTimer();
            this.saveTimer = setTimeout(() => {
                this.persistProgress();
            }, 120);
        },

        persistProgress() {
            if (!this.currentGalleryId || !this.totalPages) return;
            const preserve = this.isExternalEntry() && !this.hasChangedPage;
            if (preserve && (this.currentPage === 1 || ReadingModeStorage.get(this.currentGalleryId))) return;
            ReadingModeStorage.set(this.currentGalleryId, {
                page: this.currentPage,
                total: this.totalPages,
                // 防抖和退出都可能晚于其他标签页的删除，沿用实际阅读动作的时间。
                updatedAt: this.hasChangedPage ? this.lastPageChangeAt : this.openedAt
            }, preserve);
            this.progressChanged = true;
        },

        paintRange(input) {
            const percent = (input.valueAsNumber - input.min) / Math.max(1, input.max - input.min);
            input.style.setProperty('--nh-reading-fill', `${percent * 100}%`);
        },

        updateStatus() {
            this.view.corner.textContent = this.pageLabel();
            if (document.activeElement !== this.view.toolPageInputNode) {
                this.view.toolPageInputNode.value = this.currentPage;
            }
            this.view.seekNode.value = this.currentPage;
            this.paintRange(this.view.seekNode);
            queryOne(this.view.toolRoot, '.nh-reading-prev').disabled = this.currentPage === 1;
            queryOne(this.view.toolRoot, '.nh-reading-next').disabled = this.currentPage === this.totalPages;
        },

        positionScrollbarPopper(midpoint) {
            if (!this.view.scrollbarPopper || !this.view.scrollbarTrack) return;
            const trackHeight = this.view.scrollbarTrack.clientHeight;
            if (!trackHeight) return;
            const bubbleHeight = this.view.scrollbarPopper.offsetHeight || 28;
            const clampedTop = Math.max(0, Math.min(trackHeight - bubbleHeight, midpoint - (bubbleHeight / 2)));
            this.view.scrollbarPopper.style.setProperty('--nh-reading-scrollbar-popper-y', `${clampedTop}px`);
        },

        pageLabel() {
            return this.currentPage + ' / ' + this.totalPages;
        },

        chooseAdjustment(button) {
            const { choice, value } = button.dataset;
            if (choice === 'panel') this.view.panel = value;
            if (choice === 'corner') Config.set('readingModeShowCornerPage', !Config.get('readingModeShowCornerPage'));
            if (choice === 'background') Config.set('readingModeBackground', value);
            if (choice === 'concurrency') Config.set('readingModeImageConcurrency', Number(value));
            this.updateToolValues();
        },

        updateToolValues() {
            const background = Config.get('readingModeBackground');
            const corner = Config.get('readingModeShowCornerPage');
            const concurrency = Config.get('readingModeImageConcurrency');
            this.overlay.style.setProperty('--nh-cinema', ReaderSettings.backgrounds[background]);
            this.view.corner.hidden = !corner;
            ImageLoader.setReaderLimit(concurrency);
            this.images.pumpRetries();
            const choices = { panel: this.view.panel, background, concurrency };
            queryAll(this.view.adjustmentsNode, '[data-panel]').forEach(node => {
                node.hidden = node.dataset.panel !== this.view.panel;
            });
            queryAll(this.view.adjustmentsNode, '[data-choice]').forEach(node => {
                const { choice, value } = node.dataset;
                const toggle = choice === 'corner';
                if (toggle) node.textContent = getUIText(corner ? 'reading_mode_on' : 'reading_mode_off');
                node.setAttribute('aria-pressed', String(toggle ? corner : value === String(choices[choice])));
            });
            const values = {
                scale: this.getImageScalePercent(), gap: this.getImageGap(), speed: this.getAutoScrollSpeed(),
                step: Config.get('readingModeScrollStepPercent'),
                preload: readingPreloadCount(ImageLoader.mobile(), Config.get('readingModePreloadAhead'))
            };
            queryAll(this.view.toolRoot, '[data-tool]').forEach(range => {
                const name = range.dataset.tool;
                range.value = values[name];
                this.paintRange(range);
                const field = queryOne(this.view.toolRoot, `.nh-reading-tool-${name}-input`);
                if (field !== document.activeElement) field.value = values[name];
            });
        },

        setAdjustmentsVisible(visible) {
            if (visible) {
                this.stopAutoScroll();
                this.view.setFailuresVisible(false);
            }
            this.view.adjustmentsNode.parentElement.classList.toggle('is-adjusting', visible);
            this.view.adjustmentsNode.hidden = !visible;
            this.view.adjustButtonNode.setAttribute('aria-expanded', String(visible));
            this.view.adjustButtonNode.classList.toggle('is-active', visible);
        },

        clearToolAutoHideTimer() {
            if (this.toolAutoHideTimer) {
                clearTimeout(this.toolAutoHideTimer);
                this.toolAutoHideTimer = null;
            }
        },

        setToolsVisible(isVisible) {
            if (!this.view) return;
            this.overlay.classList.toggle('is-tools-visible', isVisible);
            this.view.toolRoot.setAttribute('aria-hidden', isVisible ? 'false' : 'true');
            this.view.toolRoot.inert = !isVisible;
            if (!isVisible) {
                this.overlay.querySelector?.('.nh-first-tip')?.classList.add('nh-tip-dismissed');
                this.setAdjustmentsVisible(false);
                this.view.setFailuresVisible(false);
            }
        },

        scheduleToolsAutoHide(delay = 3500) {
            this.clearToolAutoHideTimer();
            if (!this.isOpen()) return;
            this.toolAutoHideTimer = setTimeout(() => {
                this.hideTools();
            }, delay);
        },

        showTools(delay = 3500) {
            this.setToolsVisible(true);
            this.scheduleToolsAutoHide(delay);
        },

        hideTools(options = {}) {
            if (this.view.thumbnails?.isOpen) return;
            const force = options.force === true;
            if (!force && (!this.view.adjustmentsNode?.hidden || this.view.failurePanel?.hidden === false)) return;
            if (!force && (this.isDraggingScrollbar || this.view.toolRoot?.matches(':active'))) {
                this.scheduleToolsAutoHide();
                return;
            }
            if (this.view.toolRoot?.contains(document.activeElement)) {
                if (!force && document.activeElement.matches('input, :focus-visible')) {
                    this.scheduleToolsAutoHide();
                    return;
                }
                this.overlay.focus({ preventScroll: true });
            }
            this.clearToolAutoHideTimer();
            this.setToolsVisible(false);
        },

        applyOverlayPreferences() {
            if (!this.overlay) return;
            this.overlay.style.setProperty('--nh-reading-max-width', `${this.getImageMaxWidth()}px`);
            this.overlay.style.setProperty('--nh-reading-gap', `${this.getImageGap()}px`);
            this.overlay.style.setProperty('--nh-reading-scale', `${this.getImageScalePercent()}%`);
            this.overlay.dataset.fit = this.getFitMode();
            if (this.view.fitButtonNode) {
                // 按钮显示当前模式。
                const height = this.getFitMode() === 'height';
                const label = getUIText(height ? 'reading_mode_fit_height' : 'reading_mode_fit_width');
                queryOne(this.view.fitButtonNode, '.nh-reading-long').textContent = label;
                queryOne(this.view.fitButtonNode, '.nh-reading-short').textContent =
                    getUIText(height ? 'reading_mode_short_height' : 'reading_mode_short_width');
                this.view.fitButtonNode.setAttribute('aria-label', label);
            }
            this.updateToolValues();
            this.scheduleScrollbarThumbUpdate();
        },

        // 拖动时没有空闲计时器，停在中途也不会启动加载。滚轮缩放则在布局稳定后恢复。
        pauseImages() {
            clearTimeout(this.dragPrimeTimer);
            this.images?.setPaused(true);
        },

        resumeImages(delay = 0) {
            clearTimeout(this.dragPrimeTimer);
            this.dragPrimeTimer = null;
            if (this.isDraggingScrollbar || this.pinchState || this.rangePointer != null) return;
            if (delay) {
                this.dragPrimeTimer = setTimeout(() => this.resumeImages(), delay);
                return;
            }
            if (!this.isOpen()) return;
            this.syncCurrentPage();
            this.images.setPaused(false);
            this.images.primeNearbyImages(this.currentPage - 1, 'jump');
        },

        rememberResizeAnchor() {
            if (this.viewportChanged()) return;
            this.resizeAnchor = this.capturePosition();
        },

        viewportChanged() {
            return this.viewport && (this.scrollContainer.clientWidth !== this.viewport.width
                || this.scrollContainer.clientHeight !== this.viewport.height);
        },
        // 优先锚定指针所在页，避免横页或短页相邻时锚点跳动。
        changeLayout(update, x, y) {
            const scroller = this.scrollContainer;
            const hit = x != null && y != null ? document.elementFromPoint(x, y)?.closest('.nh-reading-page') : null;
            const page = hit && this.pagesRoot.contains(hit) ? hit : this.pagesRoot.children[this.currentPage - 1];
            if (!page) return;
            this.pauseImages();
            const anchorX = x ?? scroller.clientWidth / 2;
            const anchorY = y ?? scroller.clientHeight / 2;
            const before = page.getBoundingClientRect();
            if (before.width <= 0 || before.height <= 0) {
                update();
                this.applyOverlayPreferences();
                this.resumeImages(140);
                return;
            }
            const rx = (anchorX - before.left) / before.width;
            const ry = (anchorY - before.top) / before.height;
            update();
            this.applyOverlayPreferences();
            const rect = page.getBoundingClientRect();
            scroller.scrollLeft += rect.left + rx * rect.width - anchorX;
            scroller.scrollTop += rect.top + ry * rect.height - anchorY;
            this.layoutScrollTop = scroller.scrollTop;
            this.rememberResizeAnchor();
            this.resumeImages(140);
        },

        setImageScalePercent(value, x, y) {
            const scale = ReaderSettings.number('scale', value);
            this.changeLayout(() => {
                Config.setDeferred('readingModeFitMode', 'width');
                Config.setDeferred('readingModeImageScalePercent', scale);
            }, x, y);
        },

        setImageGap(value) {
            const gap = ReaderSettings.number('gap', value);
            this.changeLayout(() => Config.setDeferred('readingModeImageGap', gap));
        },

        toggleFitMode() {
            this.pauseImages();
            Config.set('readingModeFitMode', this.getFitMode() === 'height' ? 'width' : 'height');
            this.applyOverlayPreferences();
            this.scrollToPage(this.currentPage);
            this.scrollContainer.scrollLeft = (this.scrollContainer.scrollWidth - this.scrollContainer.clientWidth) / 2;
            this.resumeImages(140);
        },

        setAutoScrollSpeed(value) {
            Config.setDeferred('readingModeAutoScrollSpeed', ReaderSettings.number('speed', value));
            this.updateToolValues();
        },

        updateAutoScrollButton() {
            this.view.autoScrollButtonNode?.classList.toggle('is-active', this.autoScrolling);
            queryOne(this.view.autoScrollButtonNode, 'path')?.setAttribute('d', this.autoScrolling ? 'M6 5h3v14H6ZM15 5h3v14h-3Z' : 'M6 4l12 8-12 8Z');
            this.view.autoScrollButtonNode?.setAttribute('aria-pressed', this.autoScrolling ? 'true' : 'false');
        },

        readingHeight() {
            return this.pagesRoot.offsetHeight || this.scrollContainer.scrollHeight;
        },

        startAutoScroll() {
            if (this.autoScrolling || !this.scrollContainer) return;
            this.autoScrolling = true;
            this.autoScrollCarry = 0;
            this.hideTools({ force: true });
            this.updateAutoScrollButton();
            let lastTimestamp = 0;
            const step = (timestamp) => {
                const scroller = this.scrollContainer;
                if (!this.autoScrolling || !scroller) return;
                const state = this.pagesRoot.children[this.currentPage - 1]?.dataset.loadState;
                if (state === 'loading' || state === 'wait' || state === 'evicted' || this.images.paused) {
                    // 等待期间不积累位移。失败页仍可手动重试，不把自动滚动永久卡住。
                    lastTimestamp = timestamp;
                    this.autoScrollFrame = requestAnimationFrame(step);
                    return;
                }
                if (lastTimestamp) {
                    // 标签页切到后台再回来时 dt 会很大，限制单帧位移。
                    const elapsed = Math.min(100, timestamp - lastTimestamp);
                    this.autoScrollCarry += (this.getAutoScrollSpeed() * elapsed) / 1000;
                    const distance = Math.trunc(this.autoScrollCarry);
                    const end = this.readingHeight() - scroller.clientHeight;
                    if (distance > 0 && scroller.scrollTop < end) {
                        this.autoScrollCarry -= distance;
                        scroller.scrollTop = Math.min(end, scroller.scrollTop + distance);
                    }
                    if (scroller.scrollTop >= end - 1) {
                        this.stopAutoScroll();
                        return;
                    }
                }
                lastTimestamp = timestamp;
                this.autoScrollFrame = requestAnimationFrame(step);
            };
            this.autoScrollFrame = requestAnimationFrame(step);
        },

        stopAutoScroll() {
            if (!this.autoScrolling) return;
            this.autoScrolling = false;
            cancelAnimationFrame(this.autoScrollFrame);
            this.autoScrollFrame = 0;
            this.updateAutoScrollButton();
        },

        toggleAutoScroll() {
            if (this.autoScrolling) this.stopAutoScroll();
            else this.startAutoScroll();
        },

        updateFullscreenButton() {
            const active = Boolean(this.overlay) && document.fullscreenElement === this.overlay;
            this.view.fullscreenButtonNode?.classList.toggle('is-active', active);
            this.view.fullscreenButtonNode?.setAttribute('aria-pressed', active ? 'true' : 'false');
        },

        async exitFullscreenOnClose(restore) {
            // 保留初始快照直到全屏重排完成，避免异步操作释放下一次阅读的锁。
            const exiting = Symbol('fullscreen');
            OverlayScrollLock.acquire(exiting);
            try {
                await document.exitFullscreen();
            } catch (error) {
                console.error('[nHentai Pro] Failed to exit fullscreen:', error);
            } finally {
                OverlayScrollLock.release(exiting, { restore });
            }
        },

        async toggleFullscreen() {
            if (!this.overlay || this.view.fullscreenButtonNode.hidden) return;
            try {
                if (document.fullscreenElement) {
                    await document.exitFullscreen();
                } else if (typeof this.overlay.requestFullscreen === 'function') {
                    await this.overlay.requestFullscreen();
                } else {
                    showToast(getUIText('reading_mode_fullscreen_failed'), { type: 'error' });
                }
            } catch (error) {
                console.error('[nHentai Pro] Fullscreen request failed:', error);
                showToast(getUIText('reading_mode_fullscreen_failed'), { type: 'error' });
            }
        },

        getTouchDistance(touches) {
            return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
        },

        // 触屏双指缩放：对应桌面的 Ctrl+滚轮。
        handleTouchStart(event) {
            if (event.touches.length !== 2) return;
            this.pauseImages();
            this.pinchState = {
                distance: this.getTouchDistance(event.touches),
                scale: this.getImageScalePercent()
            };
        },

        handleTouchMove(event) {
            if (!this.pinchState || event.touches.length !== 2) return;
            event.preventDefault();
            if (this.pinchState.distance <= 0) return;
            const ratio = this.getTouchDistance(event.touches) / this.pinchState.distance;
            const [first, second] = event.touches;
            this.setImageScalePercent(this.pinchState.scale * ratio,
                (first.clientX + second.clientX) / 2, (first.clientY + second.clientY) / 2);
        },

        handleTouchEnd(event) {
            if (this.pinchState && event.touches.length < 2) {
                this.pinchState = null;
                this.pinchEndedAt = Date.now();
                this.resumeImages(140);
            }
        },

        async toggleBookmark() {
            if (!this.isOpen() || this.view.bookmarkButton.hidden) return;
            this.syncCurrentPage();
            const { view, currentGalleryId, currentPage, totalPages } = this;
            const { ok, bookmarked } = await PageBookmarks.toggle(currentGalleryId, currentPage, totalPages);
            if (!ok || this.view !== view) return;
            const message = bookmarked
                ? readerText('reading_mode_bookmark_added', '已收藏第 {page} 页', 'Bookmarked page {page}')
                : readerText('reading_mode_bookmark_removed', '已取消第 {page} 页书签', 'Removed bookmark for page {page}');
            showBookmarkToast(message.replace('{page}', currentPage), { duration: 1500 });
        },

        openThumbnails() {
            const panel = this.view?.thumbnails;
            if (!panel || panel.isOpen || this.isDraggingScrollbar) return;
            this.stopAutoScroll();
            // 终止尚未结束的平滑翻页，面板滚动不会传递给正文。
            this.scrollContainer.scrollTo({ top: this.scrollContainer.scrollTop, behavior: 'instant' });
            this.syncCurrentPage();
            this.clearToolAutoHideTimer();
            panel.open(this.currentPage);
        },

        closeThumbnails() {
            this.view.thumbnails.close();
            this.showTools();
            const view = this.view;
            const target = view.compact.matches && !view.adjustmentsNode.hidden ? view.adjustButtonNode : view.thumbnailsButton;
            target.focus({ preventScroll: true });
        },

        requestClose() {
            if (this.view.thumbnails?.isOpen) {
                this.closeThumbnails();
                return;
            }
            if (this.view.failurePanel?.hidden === false) {
                this.view.setFailuresVisible(false);
                this.scheduleToolsAutoHide();
                return;
            }
            if (this.view.adjustmentsNode.hidden) {
                this.close();
                return;
            }
            this.setAdjustmentsVisible(false);
            this.view.adjustButtonNode.focus({ preventScroll: true });
            this.scheduleToolsAutoHide();
        },

        hasBlockingModalAboveReader(sourceDialog = null) {
            // 全屏时设置面板也挂在阅读器内，仍应优先接收按键。
            const settings = document.getElementById('nh-settings-modal');
            if (document.getElementById('nh-settings-overlay')
                || (settings && !settings.hidden && settings.getClientRects?.().length)) return true;
            // 仅放行交接来源和阅读器自有的两个 ARIA 节点，全屏容器内也可能挂载其他弹窗。
            return hasVisibleModal(node => node === sourceDialog || node === this.overlay || node === this.view?.thumbnails?.panel);
        },

        bindCloseWatcher() {
            if (typeof CloseWatcher !== 'function') return;
            try {
                const watcher = this.closeWatcher = new CloseWatcher();
                watcher.onclose = () => {
                    if (this.closeWatcher !== watcher) return;
                    this.closeWatcher = null;
                    try {
                        if (!this.hasBlockingModalAboveReader()) this.requestClose();
                    } finally {
                        // close 事件后 watcher 已失效，抽屉收起异常时也要继续接收系统请求。
                        if (this.isOpen()) this.bindCloseWatcher();
                    }
                };
            } catch (error) {
                console.warn('[nHentai Pro] CloseWatcher unavailable', error);
            }
        },

        bindPopstate() {
            this.popstateHandler = () => {
                if (location.href !== this.route) this.close({ fromNavigation: true });
            };
            window.addEventListener('popstate', this.popstateHandler, { capture: true });
        },

        unbindCloseHandlers() {
            if (this.popstateHandler) window.removeEventListener('popstate', this.popstateHandler, { capture: true });
            this.popstateHandler = null;
            const watcher = this.closeWatcher;
            this.closeWatcher = null;
            try {
                watcher?.destroy();
            } catch (error) {
                console.warn('[nHentai Pro] Failed to destroy CloseWatcher', error);
            }
        },

        handleToolInput(event) {
            event?.stopPropagation?.();
            const input = event?.target;
            if (!input?.matches) return;
            if (input.value === '') {
                if (input === this.view.toolPageInputNode) input.value = this.currentPage;
                else input.value = queryOne(input.closest('.nh-reading-tool-field'), '[data-tool]').value;
                return;
            }
            if (input === this.view.toolPageInputNode || input === this.view.seekNode) {
                this.jumpToPage(Math.round(input.valueAsNumber));
                this.view.toolPageInputNode.value = this.currentPage;
            } else {
                const range = queryOne(input.closest('.nh-reading-tool-field'), '[data-tool]');
                if (range.dataset.tool === 'speed') this.setAutoScrollSpeed(input.value);
                if (range.dataset.tool === 'scale') this.setImageScalePercent(input.value);
                if (range.dataset.tool === 'gap') this.setImageGap(input.value);
                if (range.dataset.tool === 'step') {
                    Config.setDeferred('readingModeScrollStepPercent', ReaderSettings.number('step', input.value));
                    this.updateToolValues();
                }
                if (range.dataset.tool === 'preload') {
                    Config.setDeferred('readingModePreloadAhead', ReaderSettings.number('preload', input.value));
                    this.updateToolValues();
                    this.images.updatePreload(this.currentPage - 1);
                }
                input.value = range.value;
            }
            this.showTools();
        },

        handleReaderWheel(event) {
            if (!event?.ctrlKey || !this.scrollContainer) return;
            event.preventDefault();
            const delta = Math.abs(Number(event.deltaY) || 0) >= 50 ? 5 : 2;
            const direction = Number(event.deltaY) < 0 ? 1 : -1;
            const nextScale = this.getImageScalePercent() + (direction * delta);
            this.setImageScalePercent(nextScale, event.clientX, event.clientY);
            this.showTools();
        },

        handleReaderPointerDown(event) {
            const downAt = Date.now();
            this.pointerStart = {
                x: event.clientX, y: event.clientY, id: event.pointerId,
                downAt, scrollTop: this.scrollContainer.scrollTop,
                wasScrolling: downAt - this.lastReaderScrollAt < 220
            };
        },

        handleReaderPointerUp(event) {
            const start = this.pointerStart;
            this.pointerStart = null;
            if (!this.scrollContainer || !start || start.id !== event.pointerId || start.moved
                || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8
                || Date.now() - this.pinchEndedAt < 250) return;
            if (event?.pointerType === 'mouse' && event.button !== 0) return;
            // 自动滚动时点击画面即停止。
            if (this.autoScrolling) {
                this.stopAutoScroll();
                return;
            }
            if (this.pinchState || event.target.closest('.nh-reading-page.is-error, .nh-reading-end button')) return;
            if (start.wasScrolling || Date.now() - start.downAt > 320
                || Math.abs(this.scrollContainer.scrollTop - start.scrollTop) > 2
                || Date.now() - this.lastReaderScrollAt < 180) return;
            if (!this.view.adjustmentsNode.hidden || this.view.failurePanel?.hidden === false) {
                this.requestClose();
                return;
            }
            if (this.overlay.classList.contains('is-tools-visible')) this.hideTools({ force: true });
            else this.showTools();
        },

        handleReaderScroll() {
            this.scheduleScrollbarThumbUpdate();
            // 自动滚动每帧都会触发 scroll，工具栏已在开始时收起，不必每帧再处理。
            if (this.scrollContainer.scrollTop === this.layoutScrollTop || this.viewportChanged()) return;
            if (this.autoScrolling || this.isDraggingScrollbar) return;
            this.lastReaderScrollAt = Date.now();
            this.layoutScrollTop = null;
            if (this.overlay.classList.contains('is-tools-visible')) this.hideTools({ force: true });
        },

        scheduleScrollbarThumbUpdate() {
            if (this.scrollbarRaf) return;
            this.scrollbarRaf = requestAnimationFrame(() => {
                this.scrollbarRaf = 0;
                this.syncCurrentPage();
                this.rememberResizeAnchor();
                this.updateScrollbarThumb();
            });
        },

        handleToolPanelActivity(event) {
            event?.stopPropagation?.();
            this.showTools();
        },

        handleToolPanelFocusOut() {
            this.scheduleToolsAutoHide();
        },

        syncEntryButtonTheme(button, buttonGroup) {
            // 分组查找，避免排在 Download 前面的第三方按钮抢先匹配。
            let theme;
            for (const selector of ['.download-wrapper button, .download-wrapper a', '.btn.secondary, button.secondary']) {
                for (const candidate of buttonGroup.querySelectorAll(selector)) {
                    if (candidate === button) continue;
                    const style = getComputedStyle(candidate);
                    const bg = style.backgroundColor;
                    if (!bg || bg === 'transparent' || /^rgb\(239,\s*239,\s*239\)$/.test(bg)
                        || /^rgba\(.*?,\s*0\)$/.test(bg) || /\/\s*0%?\)$/.test(bg)
                        || style.display === 'none' || style.visibility === 'hidden') continue;
                    theme = style;
                    break;
                }
                if (theme) break;
            }
            const properties = {
                bg: 'backgroundColor', color: 'color', radius: 'borderRadius', height: 'height',
                'font-size': 'fontSize', 'font-weight': 'fontWeight', 'pad-x': 'paddingLeft'
            };
            for (const [suffix, property] of Object.entries(properties)) {
                const key = '--nh-entry-btn-' + suffix;
                const value = theme?.[property];
                if (!value || value === 'auto') button.style.removeProperty(key);
                else if (button.style.getPropertyValue(key) !== value) button.style.setProperty(key, value);
            }
        },

        isExternalEntry(source = this.source) {
            return source === 'preview' || source === 'library';
        },

        ensureEntryButton() {
            const existing = document.getElementById('nh-reading-mode-btn');
            if (this.pendingOpen && (this.pendingOpen.route !== location.href || !this.isEnabled())) this.cancelOpen();
            if (!isGalleryDetailRoute() || !this.isEnabled()) {
                existing?.remove();
                if (!this.isEnabled() || (this.view && !this.isExternalEntry())) this.close();
                return;
            }

            Styles.ensureFeatureStyles('readingMode');
            // 新版详情页的 .buttons 只带 Svelte 生成的类名。
            const buttonGroup = queryOne(document, '#bigcontainer .buttons.btn-group')
                || queryOne(document, '#bigcontainer .buttons')
                || queryOne(document, '#info .buttons');
            if (!buttonGroup) return;

            let button = existing;
            if (!button) {
                button = document.createElement('button');
                button.type = 'button';
                button.id = 'nh-reading-mode-btn';
                button.className = 'nh-reading-mode-entry';
                button.innerHTML = `<i class="fa fa-book" aria-hidden="true"></i><span class="text">${this.getEntryButtonText()}</span>`;
                button.addEventListener('click', () => {
                    this.open();
                });
            } else {
                this.updateEntryButtonText();
            }
            if (button.parentElement !== buttonGroup) {
                buttonGroup.appendChild(button);
                this.syncEntryButtonTheme(button, buttonGroup);
            }
            button.classList.toggle('is-loading', !!this.pendingOpen);
        },

        canAutoEnter() {
            return Config.get('enableReadingMode') && Config.get('readingModeAutoEnter')
                && !OverlayScrollLock.isLocked() && !this.hasBlockingModalAboveReader()
                && !queryAll(document, 'dialog[open]').some(isDialogVisible);
        },

        syncDetailVisit() {
            if (this.isOpen() && this.route !== location.href) this.close({ fromNavigation: true });
            if (this.pendingOpen && this.pendingOpen.route !== location.href) this.cancelOpen();
            if (!isGalleryDetailRoute()) {
                this.detailVisit = null;
                return;
            }
            const galleryId = getCurrentGalleryIdFromLocation();
            if (galleryId && this.detailVisit?.galleryId !== galleryId) {
                // 即使开关关闭或有弹窗也记下本次访问，避免保存设置或关闭弹窗后突然打开。
                this.detailVisit = {
                    galleryId,
                    autoEnter: !this.overlay && !this.pendingOpen && this.canAutoEnter()
                };
            }
        },

        mountGalleryDetail() {
            this.refresh();
        },

        unmountGalleryDetail() {
            document.getElementById('nh-reading-mode-btn')?.remove();
            // 桥接层可能在原页短暂卸载详情控件。访问记录和阅读会话各自按作品 ID 判断是否离开。
            const galleryId = isGalleryDetailRoute() ? getCurrentGalleryIdFromLocation() : '';
            if (this.detailVisit?.galleryId !== galleryId) this.detailVisit = null;
            if (!this.pendingOpen && !this.view) return;
            if (this.isExternalEntry(this.pendingOpen?.source || this.source)) return;
            const readerId = this.pendingOpen?.galleryId || this.currentGalleryId;
            if (!galleryId || galleryId !== readerId) this.close({ fromNavigation: true });
        },

        scrollbarGeometry() {
            const track = this.view.scrollbarTrack.clientHeight;
            const { scrollTop, clientHeight } = this.scrollContainer;
            // 轨道只表示正文页。进入收尾区时滑块停在底端，收尾区高度变化不影响拖动比例。
            const scrollHeight = this.readingHeight();
            const max = Math.max(0, scrollHeight - clientHeight);
            const ratio = max ? Math.max(0, Math.min(1, scrollTop / max)) : 0;
            const height = max ? Math.min(track, Math.max(20, track * clientHeight / scrollHeight)) : track;
            const travel = track - height;
            return { height, travel, max, top: travel * ratio };
        },

        updateScrollbarThumb() {
            const view = this.view;
            if (!view?.scrollbarTrack.clientHeight) return;
            const { height, top } = this.scrollbarGeometry();
            view.scrollbarThumb.style.height = height + 'px';
            view.scrollbarThumb.style.transform = 'translateY(' + top + 'px)';
            // 指针静止时也随滚动重新判断命中范围。
            const y = view.pointerY == null ? -1 : view.pointerY - view.scrollbarTrack.getBoundingClientRect().top;
            const hit = y >= top && y <= top + height;
            view.scrollbarRoot.classList.toggle('is-hovering', hit);
            if (hit) {
                const label = this.pageLabel();
                if (view.scrollbarPopper.textContent !== label) view.scrollbarPopper.textContent = label;
                this.positionScrollbarPopper(top + height / 2);
            }
        },

        pointAtScrollbar(clientY, jump = false) {
            const view = this.view;
            const rect = view.scrollbarTrack.getBoundingClientRect();
            if (!rect.height) return;
            view.pointerY = clientY;
            if (jump) {
                const { height, travel, max, top } = this.scrollbarGeometry();
                const y = clientY - rect.top;
                // 抓住滑块时保留按下点，点击空轨道则让滑块中心对准指针。
                view.grabOffset ??= y >= top && y <= top + height ? y - top : height / 2;
                const ratio = travel ? Math.max(0, Math.min(1, (y - view.grabOffset) / travel)) : 0;
                this.layoutScrollTop = null;
                this.scrollContainer.scrollTop = ratio * max;
                this.syncCurrentPage();
            }
            this.updateScrollbarThumb();
        },

        clearScrollbarHover() {
            this.view.scrollbarRoot.classList.remove('is-hovering');
            this.view.pointerY = null;
        },

        setCurrentPage(page) {
            // 翻回起始页也是一次翻页，同页定位则不刷新时间。
            if (page !== this.currentPage) {
                this.currentPage = page;
                this.hasChangedPage = true;
                this.lastPageChangeAt = Date.now();
            }
            if (!this.isDraggingScrollbar && this.jumpDestination != null && Math.abs(page - this.jumpDestination) >= 3) {
                this.jumpDestination = null;
                this.view.showJumpBack(null);
            }
        },

        capturePosition() {
            const page = this.currentPage;
            const figure = this.pagesRoot?.children[page - 1];
            if (!figure?.offsetHeight) return null;
            // 当前页按视口上部判定，页首还在视口内时保留负偏移，返回时才能对齐同一屏。
            return { page, ratioWithinPage: (this.scrollContainer.scrollTop - figure.offsetTop) / figure.offsetHeight };
        },

        rememberJump(origin, includeAdjacent = false) {
            if (!origin || Math.abs(this.currentPage - origin.page) < (includeAdjacent ? 1 : 2)) return;
            this.jumpStack.push(origin);
            if (this.jumpStack.length > 10) this.jumpStack.shift();
            this.jumpDestination = this.currentPage;
            this.view.showJumpBack(origin.page);
        },

        jumpToPage(page, includeAdjacent = false) {
            this.stopAutoScroll();
            this.syncCurrentPage();
            const origin = this.capturePosition();
            this.scrollToPage(page);
            this.rememberJump(origin, includeAdjacent);
        },

        returnFromJump() {
            const origin = this.jumpStack.pop();
            if (!origin) return;
            this.stopAutoScroll();
            this.jumpDestination = null;
            this.scrollToPage(origin.page, 'instant', origin.ratioWithinPage);
            if (this.jumpStack.length) this.jumpDestination = this.currentPage;
            this.view.showJumpBack(this.jumpStack.at(-1)?.page);
        },

        restoredScrollTop(index, ratio) {
            const pages = this.pagesRoot.children;
            const page = pages[index];
            const height = this.scrollContainer.clientHeight;
            const end = Math.max(0, this.readingHeight() - height);
            // 与 findReadingPage 的翻页阈值一致。旧视口下短尾页的负偏移可能跨过好几页。
            const boundary = i => Math.ceil(pages[i].offsetTop - Math.min(height / 3, pages[i - 1].offsetHeight / 2));
            const min = index ? Math.min(end, boundary(index)) : 0;
            // 正文底部最后 1px 已判为尾页，其他页要停在该阈值之前。
            const max = index === pages.length - 1 ? end : Math.min(end - 2, boundary(index + 1) - 1);
            return Math.max(0, min, Math.min(max, page.offsetTop + ratio * page.offsetHeight));
        },

        scrollToPage(pageNumber, behavior = 'auto', ratioWithinPage = null) {
            const normalized = Math.max(1, Math.min(this.totalPages, Math.round(Number(pageNumber)) || 1));
            const target = this.pagesRoot.children[normalized - 1];
            if (!target) return;
            this.setCurrentPage(normalized);
            this.updateStatus();
            this.view.updateActiveScrollbarItem(normalized);
            this.scheduleSaveProgress();
            const scroller = this.scrollContainer;
            const top = ratioWithinPage == null ? target.offsetTop : this.restoredScrollTop(normalized - 1, ratioWithinPage);
            scroller.scrollTo({ top, behavior });
            // 跳转后再按实际视口保留可见页，避免保留上一屏的排队请求。
            if (!this.isDraggingScrollbar) this.images.primeNearbyImages(normalized - 1, 'jump');
            this.updateScrollbarThumb();
            this.layoutScrollTop = behavior === 'smooth' ? null : scroller.scrollTop;
            this.rememberResizeAnchor();
        },

        beginScrollbarDrag(pointerId) {
            this.scrollbarOrigin = this.capturePosition();
            this.pauseImages();
            this.scrollbarPointerId = pointerId;
            this.isDraggingScrollbar = true;
            this.view.scrollbarRoot?.classList.add('is-dragging');
        },

        endScrollbarDrag(pointerId = null) {
            if (pointerId != null && this.scrollbarPointerId !== pointerId) return;
            this.scrollbarPointerId = null;
            this.isDraggingScrollbar = false;
            this.view.grabOffset = null;
            this.view.scrollbarRoot?.classList.remove('is-dragging');
            this.resumeImages();
            this.scrollbarOrigin = null;
        },

        handleScrollbarPointerDown(event) {
            if (this.isDraggingScrollbar || event.button !== 0 || !event.isPrimary) return;
            event.preventDefault();
            event.stopPropagation();
            this.stopAutoScroll();
            const root = this.view.scrollbarRoot;
            root.setPointerCapture(event.pointerId);
            this.syncCurrentPage();
            this.beginScrollbarDrag(event.pointerId);
            this.pointAtScrollbar(event.clientY, true);
        },

        handleScrollbarPointerMove(event) {
            if (this.isDraggingScrollbar && this.scrollbarPointerId !== event.pointerId) return;
            if (!event.isPrimary) return;
            event.stopPropagation();
            if (!this.isDraggingScrollbar && event.pointerType !== 'mouse') return;
            this.pointAtScrollbar(event.clientY, this.isDraggingScrollbar);
        },

        finishScrollbarPointer(event) {
            if (this.scrollbarPointerId !== event.pointerId) return;
            event.stopPropagation();
            const origin = this.scrollbarOrigin;
            if (event.type === 'pointerup') this.pointAtScrollbar(event.clientY, true);
            this.endScrollbarDrag(event.pointerId);
            if (event.type === 'pointerup') this.rememberJump(origin);
            if (event.type !== 'pointerup' || event.pointerType !== 'mouse'
                || !this.view.scrollbarRoot.matches(':hover')) this.clearScrollbarHover();
        },

        updateCurrentPageByFigure(figure) {
            const nextPage = Number(figure?.dataset?.pageNumber || 1);
            if (!Number.isFinite(nextPage) || nextPage < 1 || nextPage > this.totalPages) return;
            if (this.currentPage === nextPage) return;
            this.setCurrentPage(nextPage);
            this.updateStatus();
            this.view.updateActiveScrollbarItem(nextPage);
            this.scheduleSaveProgress();
            if (!this.isDraggingScrollbar) this.images.primeNearbyImages(nextPage - 1);
        },

        // IntersectionObserver 只上报跨过阈值的页。按视口上部的实际位置定位，
        // 避免横页、长页混排时将刚露出一点的下一页记为进度。
        syncCurrentPage() {
            const scroller = this.scrollContainer;
            if (!scroller || this.viewportChanged() || scroller.scrollTop === this.layoutScrollTop) return;
            const page = findReadingPage(this.pagesRoot.children, scroller.scrollTop, scroller.clientHeight, this.readingHeight());
            this.updateCurrentPageByFigure(this.pagesRoot.children[page - 1]);
        },

        restoreProgress(startPage) {
            const saved = ReadingModeStorage.get(this.currentGalleryId);
            const page = startPage ?? (saved && saved.page <= this.totalPages ? Math.round(saved.page) : 1);
            this.scrollToPage(page);
            this.initialPage = this.currentPage;
            this.progressChanged = false;
            this.hasChangedPage = false;
            this.lastPageChangeAt = this.openedAt;
            // 仅打开不改写旧进度。
            this.clearSaveTimer();
            this.scrollContainer.scrollLeft = (this.scrollContainer.scrollWidth - this.scrollContainer.clientWidth) / 2;
            this.updateScrollbarThumb();
            this.showTools(3000);
        },

        teardownObservers() {
            this.images?.dispose();
            this.resizeObserver?.disconnect();
            this.resizeObserver = null;
        },

        handleKeydown(event) {
            if (!this.isOpen() || !this.scrollContainer || this.hasBlockingModalAboveReader()) return;

            if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
            const consume = () => {
                event.preventDefault();
                event.stopImmediatePropagation?.();
            };
            if (event.key === 'Escape') {
                consume();
                if (!event.repeat) this.requestClose();
                return;
            }
            // 抽屉打开时底栏页码仍可获得焦点。除焦点循环外，编辑按键均交给控件。
            if (event.key !== 'Tab' && isEditingKeyEvent(event)) return;
            if (this.view.thumbnails?.isOpen) {
                event.stopImmediatePropagation?.();
                this.view.thumbnails.handleKeydown(event);
                return;
            }

            const panel = this.view.failurePanel?.hidden === false ? this.view.failurePanel
                : this.view.adjustmentsNode?.hidden === false ? this.view.adjustmentsNode : null;
            if (event.key === 'Tab') {
                this.showTools();
                const controls = queryAll(panel || this.view.toolRoot, 'button:enabled, input:enabled')
                    .filter(node => node.getClientRects().length);
                // 页内重试和收尾操作仅在当前视口参与 Tab，避免从开头跳到几百页后。
                if (!panel) {
                    if (!this.view.jumpBack.inert) {
                        controls.push(this.view.returnButton, this.view.dismissReturnButton);
                    }
                    const { top, bottom } = this.scrollContainer.getBoundingClientRect();
                    for (const button of queryAll(this.scrollContainer, 'button:enabled')) {
                        const rect = button.getBoundingClientRect();
                        if (rect.height && rect.bottom > top && rect.top < bottom) controls.push(button);
                    }
                }
                const index = controls.indexOf(document.activeElement);
                consume();
                const next = event.shiftKey ? (index <= 0 ? controls.length - 1 : index - 1) : (index + 1) % controls.length;
                controls[next]?.focus();
                return;
            }
            const key = String(event.key || '').toLowerCase();
            if (panel) {
                const activate = [' ', 'Space', 'Spacebar', 'Enter'].includes(event.key);
                if (activate && panel.contains(event.target) && event.target.closest?.('button')) return;
                if (activate && panel === this.view.adjustmentsNode && event.target === this.view.adjustButtonNode) return;
                const navigate = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'];
                const shortcut = !event.ctrlKey && !event.metaKey && !event.altKey
                    && (['a', 'f', '+'].includes(key) || (!event.shiftKey && ['b', 'g', 'j', 'k', 'r', 'backspace', '-', '0'].includes(key)));
                if (activate || navigate.includes(event.key) || shortcut) consume();
                return;
            }
            if (event.key === ' ' && event.target.closest?.('button')) return;

            if (event.ctrlKey || event.metaKey || event.altKey) return;
            if (event.shiftKey && ![' ', 'a', 'f', '+'].includes(key)) return;
            if (this.getFitMode() === 'height'
                && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
                consume();
                this.scrollToPage(this.currentPage + (event.key === 'ArrowRight' ? 1 : -1));
                return;
            }

            const step = Math.round(this.scrollContainer.clientHeight * Config.get('readingModeScrollStepPercent') / 100);
            const isSpace = event.key === ' ';
            const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
            if ((isSpace && !event.shiftKey) || event.key === 'PageDown' || event.key === 'ArrowDown' || key === 'j') {
                consume();
                ReadingMode.hideTools({ force: true });
                if (ReadingMode.getFitMode() === 'height') {
                    ReadingMode.scrollToPage(ReadingMode.currentPage + 1, behavior);
                } else {
                    ReadingMode.scrollContainer.scrollBy({ top: step, behavior });
                }
                return;
            }

            if ((isSpace && event.shiftKey) || event.key === 'PageUp' || event.key === 'ArrowUp' || key === 'k') {
                consume();
                ReadingMode.hideTools({ force: true });
                if (ReadingMode.getFitMode() === 'height') {
                    ReadingMode.scrollToPage(ReadingMode.currentPage - 1, behavior);
                } else {
                    ReadingMode.scrollContainer.scrollBy({ top: -step, behavior });
                }
                return;
            }

            if (event.key === 'Home') {
                consume();
                ReadingMode.hideTools({ force: true });
                ReadingMode.scrollContainer.scrollTo({ top: 0, behavior });
                return;
            }

            if (event.key === 'End') {
                consume();
                ReadingMode.hideTools({ force: true });
                ReadingMode.scrollContainer.scrollTo({ top: ReadingMode.scrollContainer.scrollHeight, behavior });
                return;
            }

            if (key === 'g' && this.view.thumbnails) {
                consume();
                if (!event.repeat) this.openThumbnails();
            } else if (key === 'backspace' && this.jumpStack.length) {
                consume();
                if (!event.repeat) this.returnFromJump();
            } else if (key === '+' || key === '-' || key === '0') {
                consume();
                this.setImageScalePercent(key === '0' ? ReaderSettings.scale.initial
                    : this.getImageScalePercent() + (key === '+' ? 5 : -5));
                this.showTools();
            } else if (key === 'r' && this.images.failures.size) {
                consume();
                if (event.repeat || this.images.batch) return;
                this.stopAutoScroll();
                this.images.retryAll();
            } else if (key === 'a') {
                consume();
                if (event.repeat) return;
                ReadingMode.toggleAutoScroll();
            } else if (key === 'b' && this.view.bookmarkButton?.hidden === false) {
                consume();
                if (!event.repeat) void this.toggleBookmark();
            } else if (key === 'f' && !this.view.fullscreenButtonNode.hidden) {
                consume();
                if (event.repeat) return;
                void ReadingMode.toggleFullscreen();
            }
        },

        bindKeydown() {
            this.keydownHandler = this.handleKeydown.bind(this);
            document.addEventListener('keydown', this.keydownHandler, { capture: true });
        },

        unbindKeydown() {
            if (!this.keydownHandler) return;
            document.removeEventListener('keydown', this.keydownHandler, { capture: true });
            this.keydownHandler = null;
        },

        bindToolLayout() {
            const view = this.view;
            const viewport = window.visualViewport;
            const updateOffset = () => {
                const editing = view.compact.matches && view.toolRoot.contains(document.activeElement)
                    && document.activeElement.matches('input[type=number]');
                const offset = editing && viewport
                    ? Math.max(0, view.overlay.getBoundingClientRect().bottom - viewport.offsetTop - viewport.height)
                    : 0;
                view.overlay.style.setProperty('--nh-reading-kb-offset', offset + 'px');
            };
            const updateLayout = () => {
                view.syncToolLayout();
                updateOffset();
            };
            const clearOffset = () => view.overlay.style.removeProperty('--nh-reading-kb-offset');
            view.compact.addEventListener('change', updateLayout);
            viewport?.addEventListener('resize', updateOffset);
            viewport?.addEventListener('scroll', updateOffset);
            view.toolRoot.addEventListener('focusin', updateOffset);
            view.toolRoot.addEventListener('focusout', clearOffset);
            this.unbindToolLayout = () => {
                view.compact.removeEventListener('change', updateLayout);
                viewport?.removeEventListener('resize', updateOffset);
                viewport?.removeEventListener('scroll', updateOffset);
                view.toolRoot.removeEventListener('focusin', updateOffset);
                view.toolRoot.removeEventListener('focusout', clearOffset);
                this.unbindToolLayout = null;
            };
            updateLayout();
        },

        handleReaderAction(event) {
            const button = event.target.closest('[data-reader-action]');
            if (!button) return;
            const action = button.dataset.readerAction;
            const page = Number(button.closest('[data-page]')?.dataset.page);
            this.stopAutoScroll();
            if (action === 'failures') {
                this.setAdjustmentsVisible(false);
                this.view.setFailuresVisible(this.view.failurePanel.hidden);
            } else if (action === 'dismiss') {
                this.requestClose();
            } else if (action === 'retry-all') {
                if (this.images.batch) this.images.cancelRetries();
                else this.images.retryAll();
            } else if (action === 'retry') {
                this.images.retryFigure(this.images.failures.get(page));
            } else if (action === 'locate' || action === 'restart') {
                this.hideTools({ force: true });
                this.scrollToPage(action === 'restart' ? 1 : page);
                const target = action === 'locate' && this.images.failures.get(page)?.querySelector('.nh-reading-retry');
                (target || this.overlay).focus({ preventScroll: true });
            } else if (action === 'list' || action === 'detail' || action === 'exit') {
                let url;
                if (action === 'detail' && getCurrentGalleryIdFromLocation() !== this.currentGalleryId) {
                    url = `/g/${this.currentGalleryId}/`;
                } else if (action === 'list' && isGalleryDetailRoute()) {
                    // 直达详情时没有可靠的站内列表历史，不盲目 history.back()。
                    const previous = document.referrer ? new URL(document.referrer) : null;
                    const list = /^\/(?:search|user\/favorites|(?:tag|artist|group|parody|character|language|category)\/[^/]+)?\/?$/;
                    url = previous?.origin === location.origin && list.test(previous.pathname) ? previous.href : '/';
                }
                this.close({ fromNavigation: !!url });
                if (url) location.assign(url);
            }
        },

        buildOverlay(meta) {
            this.view = new ReaderView(this.totalPages);
            const overlay = this.overlay;
            this.images = new ReaderImages(meta, this.view);
            this.setToolsVisible(false);
            this.applyOverlayPreferences();
            this.view.titleText.textContent = meta.title || (this.source === 'library'
                ? '#' + this.currentGalleryId : this.getDetailTitle() || document.title);
            this.view.titleNode.title = this.view.titleText.textContent;
            if (typeof ReaderThumbnails === 'function') {
                this.view.thumbnails = new ReaderThumbnails(meta, this.view, {
                    select: (page, filter) => {
                        this.view.thumbnails.close();
                        this.hideTools({ force: true });
                        this.overlay.focus({ preventScroll: true });
                        this.jumpToPage(page, filter !== 'all');
                    },
                    dismiss: () => this.closeThumbnails()
                });
                this.view.thumbnailsButton.addEventListener('click', () => this.openThumbnails());
            }
            if (typeof PageBookmarks !== 'undefined') {
                const { view, currentGalleryId } = this;
                const sync = () => view.setBookmarks(PageBookmarks.getPages(currentGalleryId));
                void PageBookmarks.refresh().catch(error => console.warn('[nHentai Pro] Bookmark refresh failed', error));
                sync();
                view.unsubscribeBookmarks = PageBookmarks.subscribe(sync);
                view.bookmarkButton.hidden = false;
                view.bookmarkButton.addEventListener('click', () => void this.toggleBookmark());
            }
            this.view.returnButton.addEventListener('click', () => this.returnFromJump());
            this.view.dismissReturnButton.addEventListener('click', () => {
                this.jumpStack.length = 0;
                this.jumpDestination = null;
                this.view.showJumpBack(null);
            });
            this.bindToolLayout();
            this.view.seekNode.disabled = this.totalPages <= 1;
            this.view.adjustButtonNode.setAttribute('aria-controls', this.view.adjustmentsNode.id);
            this.view.adjustButtonNode.addEventListener('click', () => this.setAdjustmentsVisible(this.view.adjustmentsNode.hidden));
            this.view.adjustmentsNode.addEventListener('click', event => {
                const button = event.target.closest('[data-choice]');
                if (button) this.chooseAdjustment(button);
            });
            queryOne(overlay, '.nh-reading-prev').addEventListener('click', () => this.scrollToPage(this.currentPage - 1));
            queryOne(overlay, '.nh-reading-next').addEventListener('click', () => this.scrollToPage(this.currentPage + 1));
            this.view.fullscreenButtonNode.hidden = !document.fullscreenEnabled || typeof overlay.requestFullscreen !== 'function';
            this.updateFullscreenButton();
            this.updateAutoScrollButton();

            this.view.toolRoot?.addEventListener('pointerdown', (event) => this.handleToolPanelActivity(event));
            this.view.toolRoot.addEventListener('click', event => {
                event.stopPropagation();
                this.handleReaderAction(event);
            });
            this.view.endNode.addEventListener('click', event => this.handleReaderAction(event));
            this.view.toolRoot.addEventListener('focusin', event => {
                this.handleToolPanelActivity(event);
                if (event.target.matches('input[type=number]')) event.target.select();
            });
            this.view.toolRoot.addEventListener('focusout', () => this.handleToolPanelFocusOut());
            this.view.toolRoot.addEventListener('pointerdown', event => {
                if (!event.target.matches('.nh-reading-seek, [data-tool="scale"], [data-tool="gap"]')) return;
                this.rangePointer = event.pointerId;
                this.pauseImages();
                event.target.setPointerCapture(event.pointerId);
            });
            const releaseRange = event => {
                if (this.rangePointer !== event.pointerId) return;
                this.rangePointer = null;
                if (event.type === 'pointercancel') this.updateStatus();
                this.resumeImages(60);
            };
            for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
                this.view.toolRoot.addEventListener(type, releaseRange);
            }
            this.view.toolRoot.addEventListener('input', event => {
                const input = event.target;
                if (input === this.view.seekNode) {
                    // 拖动只预览页码，松开时再跳页和加载图片。
                    this.view.toolPageInputNode.value = input.value;
                    this.paintRange(input);
                } else if (input.dataset.tool) {
                    this.handleToolInput(event);
                }
            });
            this.view.toolRoot.addEventListener('change', event => {
                if (!event.target.dataset.tool) this.handleToolInput(event);
            });
            this.view.toolRoot.addEventListener('keydown', event => {
                this.handleToolPanelActivity(event);
                if (event.key === 'Enter' && event.target.matches('input')) event.target.blur();
            });
            const bar = this.view.scrollbarRoot;
            bar.addEventListener('pointerdown', event => this.handleScrollbarPointerDown(event));
            for (const type of ['pointerenter', 'pointermove']) {
                bar.addEventListener(type, event => this.handleScrollbarPointerMove(event));
            }
            bar.addEventListener('pointerleave', () => {
                if (!this.isDraggingScrollbar) this.clearScrollbarHover();
            });
            for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
                bar.addEventListener(type, event => this.finishScrollbarPointer(event));
            }
            bar.addEventListener('click', event => event.stopPropagation());
            this.scrollContainer.addEventListener('pointerdown', event => this.handleReaderPointerDown(event));
            this.scrollContainer.addEventListener('pointermove', event => {
                const start = this.pointerStart;
                if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) start.moved = true;
            });
            this.scrollContainer.addEventListener('pointercancel', () => { this.pointerStart = null; });
            this.scrollContainer.addEventListener('scroll', event => {
                // 跳页后马上退出时，浏览器仍可能派发旧容器排队的 scroll。
                if (event.currentTarget === this.scrollContainer) this.handleReaderScroll();
            }, { passive: true });
            this.scrollContainer?.addEventListener('pointerup', (event) => this.handleReaderPointerUp(event));
            this.scrollContainer?.addEventListener('wheel', (event) => this.handleReaderWheel(event), { passive: false });
            this.scrollContainer?.addEventListener('touchstart', (event) => this.handleTouchStart(event), { passive: true });
            this.scrollContainer?.addEventListener('touchmove', (event) => this.handleTouchMove(event), { passive: false });
            this.scrollContainer?.addEventListener('touchend', (event) => this.handleTouchEnd(event), { passive: true });
            this.scrollContainer?.addEventListener('touchcancel', (event) => this.handleTouchEnd(event), { passive: true });
            this.view.fitButtonNode?.addEventListener('click', () => this.toggleFitMode());
            this.view.autoScrollButtonNode?.addEventListener('click', () => this.toggleAutoScroll());
            this.view.fullscreenButtonNode?.addEventListener('click', () => void this.toggleFullscreen());
            this.fullscreenChangeHandler = () => this.updateFullscreenButton();
            document.addEventListener('fullscreenchange', this.fullscreenChangeHandler);

            this.view.closeButtonNode.addEventListener('click', () => {
                this.close();
            });

            document.body.appendChild(overlay);
            if (this.view.favoriteMount && typeof FavoriteService !== 'undefined' && typeof FavoriteService?.mountButton === 'function') {
                this.view.favoriteButton = FavoriteService.mountButton(this.currentGalleryId, {
                    compact: true, className: 'nh-reading-action'
                });
                this.view.favoriteMount.appendChild(this.view.favoriteButton);
            }
            document.documentElement.classList.add('nh-reading-open');
            document.body.classList.add('nh-reading-open');
            overlay.focus({ preventScroll: true });
            this.updateScrollbarThumb();
        },

        cancelOpen() {
            this.pendingOpen = null;
            document.getElementById('nh-reading-mode-btn')?.classList.remove('is-loading');
        },

        open() {
            return this.openGallery({ galleryId: getCurrentGalleryIdFromLocation(), source: 'detail' });
        },

        async openGallery({ galleryId, startPage, source = 'detail', returnFocus, previewSessionId, autoEnter = false }) {
            galleryId = String(galleryId || '');
            if (!/^\d+$/.test(galleryId) || this.isOpen() || !this.isEnabled()) return false;
            if (!this.isExternalEntry(source) && galleryId !== getCurrentGalleryIdFromLocation()) return false;
            if (this.pendingOpen?.galleryId === galleryId && this.pendingOpen.source === source
                && this.pendingOpen.route === location.href) return false;

            // 对象身份区分 A → B → A 的不同请求，旧请求也不能清掉新按钮的加载态。
            const request = { galleryId, source, route: location.href };
            // 灯箱和阅读中心要等阅读器接管滚动锁才会关闭。仅放行发起交接时已打开的同一节点。
            const sourceId = source === 'preview' ? 'nh-preview-modal' : source === 'library' ? 'nh-library-overlay' : null;
            const sourceNode = sourceId && document.getElementById(sourceId);
            const sourceDialog = sourceNode?.open ? sourceNode : null;
            this.pendingOpen = request;
            const isCurrent = () => this.pendingOpen === request && this.isEnabled()
                && request.route === location.href
                && (source !== 'preview' || PreviewModal.isSessionCurrent(previewSessionId));
            const entryButton = document.getElementById('nh-reading-mode-btn');
            entryButton?.classList.add('is-loading');

            try {
                Styles.ensureFeatureStyles('readingMode');
                await CDN.ensure();
                if (!isCurrent()) return false;
                const meta = await GalleryMeta.get(galleryId, { priority: 'interactive' });
                if (!isCurrent()) return false;
                if (autoEnter ? !this.canAutoEnter() : this.hasBlockingModalAboveReader(sourceDialog)) return false;
                if (!meta?.pages?.length) {
                    showToast(getUIText('reading_mode_open_failed'), { type: 'error' });
                    return false;
                }

                if (autoEnter) {
                    // 先等本地规则及已登录账号的标签状态。读取失败时留在详情，用户仍可手动进入。
                    const local = typeof GalleryBlocklist !== 'undefined' && GalleryBlocklist;
                    const site = typeof SiteBlacklist !== 'undefined' && SiteBlacklist;
                    try {
                        await Promise.all([local?.init?.(), site?.ensureSynced?.()]);
                    } catch { return false; }
                    if (!isCurrent() || !this.canAutoEnter() || local?.getReadError?.()) return false;
                    const hidden = local?.has?.(galleryId)
                        || meta.tags?.some(tag => site?.tagSet?.has(Number(tag.id ?? tag)))
                        || meta.tagIds?.some(id => site?.tagSet?.has(Number(id)));
                    if (hidden) {
                        if (document.hidden || !window.confirm(getSettingsLanguage() === 'en'
                            ? 'This gallery is hidden. Open the reader this time?'
                            : '这本作品已被屏蔽。仅这一次进入卷轴阅读？')) return false;
                        if (!isCurrent() || !this.canAutoEnter()) return false;
                    }
                }
                this.source = source;
                this.route = request.route;
                this.returnFocus = returnFocus || (this.isExternalEntry(source) ? document.activeElement : entryButton);
                this.currentGalleryId = galleryId;
                this.totalPages = meta.pages.length;
                this.currentPage = 1;

                this.sessionId = crypto.randomUUID();
                this.openedAt = Date.now();
                OverlayScrollLock.acquire('reader', { anchor: this.returnFocus?.closest?.('.gallery') || this.returnFocus });
                this.buildOverlay(meta);
                OverlayScrollLock.ensurePosition();
                this.images.setupLazyObserver();
                // 横竖屏或全屏切换后，适应高度以滚动区的实际高度为准。
                this.viewport = { width: this.scrollContainer.clientWidth, height: this.scrollContainer.clientHeight };
                const view = this.view;
                this.resizeObserver = new ResizeObserver(entries => {
                    if (this.view !== view) return;
                    if (entries.some(entry => entry.target === this.pagesRoot)) {
                        view.measureScrollbarItems();
                        this.updateScrollbarThumb();
                    }
                    // 轨道独立于工具栏，仅在视口变化或切换紧凑布局时重新测量。
                    if (entries.some(entry => entry.target === this.view.scrollbarTrack)) {
                        if (!this.view.scrollbarTrack.clientHeight) {
                            if (this.isDraggingScrollbar) this.endScrollbarDrag();
                            this.clearScrollbarHover();
                        }
                        this.updateScrollbarThumb();
                    }
                    if (!entries.some(entry => entry.target === this.scrollContainer)) return;
                    const { clientWidth, clientHeight } = this.scrollContainer;
                    this.view.syncScrollbarItems();
                    if (this.viewportChanged()) {
                        this.pauseImages();
                        const anchor = this.resizeAnchor;
                        if (anchor?.page === this.currentPage) {
                            this.scrollContainer.scrollTop = this.restoredScrollTop(anchor.page - 1, anchor.ratioWithinPage);
                            this.layoutScrollTop = this.scrollContainer.scrollTop;
                        }
                        this.resumeImages(140);
                    }
                    this.viewport = { width: clientWidth, height: clientHeight };
                    this.updateScrollbarThumb();
                });
                this.resizeObserver.observe(this.scrollContainer);
                this.resizeObserver.observe(this.pagesRoot);
                this.resizeObserver.observe(this.view.scrollbarTrack);
                this.bindKeydown();
                this.bindPopstate();
                this.restoreProgress(startPage);
                if (typeof Experience !== 'undefined') Experience.tip(this.overlay, 'reader');
                this.bindCloseWatcher();
                // 阅读中心可独立装载。记录失败不应让已挂载的阅读器退出。
                void Promise.resolve().then(() => {
                    if (typeof ReadingLibraryUI !== 'undefined' && typeof ReadingLibraryUI?.recordOpen === 'function') {
                        return ReadingLibraryUI.recordOpen(meta);
                    }
                }).catch(error => console.warn('[nHentai Pro] Failed to record reader open', error));
                return true;
            } catch (error) {
                if (!isCurrent()) return false;
                if (this.view) this.close({ failed: true });
                else if (this.sessionId) {
                    this.sessionId = null;
                    OverlayScrollLock.release('reader');
                }
                console.error('[nHentai Pro] Failed to open reading mode:', error);
                showToast(getUIText('reading_mode_open_failed'), { type: 'error' });
                return false;
            } finally {
                if (this.pendingOpen === request) this.cancelOpen();
            }
        },

        close({ fromNavigation = false, failed = false } = {}) {
            this.cancelOpen();
            if (!this.view) return;
            this.view.favoriteButton?.dispose();
            this.view.unsubscribeBookmarks?.();
            this.view.thumbnails?.close();
            this.jumpStack.length = 0;
            this.jumpDestination = null;
            this.scrollbarOrigin = null;
            if (!failed) {
                this.syncCurrentPage();
                this.persistProgress();
            }
            Config.flush();
            this.clearSaveTimer();
            if (this.scrollbarRaf) {
                cancelAnimationFrame(this.scrollbarRaf);
                this.scrollbarRaf = 0;
            }
            if (this.dragPrimeTimer) {
                clearTimeout(this.dragPrimeTimer);
                this.dragPrimeTimer = null;
            }
            this.stopAutoScroll();
            this.teardownObservers();
            this.unbindKeydown();
            this.unbindToolLayout?.();
            if (this.fullscreenChangeHandler) {
                document.removeEventListener('fullscreenchange', this.fullscreenChangeHandler);
                this.fullscreenChangeHandler = null;
            }
            this.unbindCloseHandlers();
            if (document.fullscreenElement === this.overlay) {
                void this.exitFullscreenOnClose(!fromNavigation);
            }
            this.overlay?.remove();
            if (!fromNavigation) {
                const target = this.returnFocus?.isConnected ? this.returnFocus
                    : !this.isExternalEntry() && document.getElementById('nh-reading-mode-btn');
                target?.focus?.({ preventScroll: true });
            }
            this.returnFocus = null;
            if (this.isExternalEntry() && !failed && this.progressChanged) {
                applyReadingProgressBadges(getGalleryNodes(document), this.currentGalleryId);
            }
            this.sessionId = null;

            this.clearToolAutoHideTimer();
            this.view = null;
            this.images = null;
            this.layoutScrollTop = null;
            this.pinchState = null;
            this.pointerStart = null;
            this.rangePointer = null;
            this.resizeAnchor = null;
            this.viewport = null;
            this.source = '';
            this.route = '';
            this.lastReaderScrollAt = 0;
            this.scrollbarPointerId = null;
            this.isDraggingScrollbar = false;

            document.documentElement.classList.remove('nh-reading-open');
            document.body.classList.remove('nh-reading-open');
            OverlayScrollLock.release('reader', { restore: !fromNavigation });
            this.updateEntryButtonText();
        },

        refresh() {
            this.syncDetailVisit();
            this.ensureEntryButton();
            if (this.detailVisit?.autoEnter) {
                // 在异步请求前用掉机会。关闭、失败和同页 DOM 重建均不重试。
                this.detailVisit.autoEnter = false;
                if (!this.overlay && !this.pendingOpen && this.canAutoEnter()) {
                    void this.openGallery({ galleryId: this.detailVisit.galleryId, autoEnter: true });
                }
            }
            if (this.isOpen()) {
                this.applyOverlayPreferences();
                this.images.updatePreload(this.currentPage - 1);
            }
        }
    };
