    function readerText(key, zh, en) {
        const value = getUIText(key);
        return value && value !== key ? value : Config.get('settingsLanguage') === 'en' ? en : zh;
    }

    function readerPageLabel(page) {
        return readerText('reading_mode_page_number', '第 {page} 页', 'Page {page}').replace('{page}', page);
    }

    class ReaderView {
        constructor(totalPages) {
            const overlay = document.createElement('div');
            overlay.id = 'nh-reading-overlay';
            const icons = {
                close: 'M6 6l12 12M18 6L6 18',
                fit: 'M3 4v16M21 4v16M6 12h12M9 9l-3 3 3 3M15 9l3 3-3 3',
                autoscroll: 'M6 4l12 8-12 8Z',
                fullscreen: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
                bookmark: 'M6 5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16l-6-4-6 4Z',
                thumbnails: 'M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3ZM14 14h7v7h-7Z',
                prev: 'M6 15l6-6 6 6',
                next: 'M6 9l6 6 6-6',
                adjust: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0'
            };
            const action = (name, label, tip = label, shortLabel = null) => `
                <button type="button" class="nh-reading-action nh-reading-${name}" title="${getUIText(tip)}" aria-label="${getUIText(label)}">
                    <svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[name]}"/></svg>
                    ${shortLabel ? `<span class="nh-reading-long">${getUIText(label)}</span>
                        <span class="nh-reading-short">${getUIText(shortLabel)}</span>` : ''}
                </button>`;
            const field = (name, unit) => {
                const { min, max, step = 1 } = ReaderSettings[name];
                const label = getUIText(`reading_mode_tool_${name}_label`);
                return `
                    <div class="nh-reading-tool-field" title="${getUIText(`reading_mode_tool_${name}_tip`)}">
                        <span>${label}</span>
                        <input class="nh-reading-range" type="range" data-tool="${name}" step="${step}" min="${min}" max="${max}" aria-label="${label}">
                        <label class="nh-reading-tool-input-wrap">
                            <input type="number" inputmode="numeric" class="nh-reading-tool-input nh-reading-tool-${name}-input" step="${step}" min="${min}" max="${max}" aria-label="${label}">
                            <span>${unit}</span>
                        </label>
                    </div>`;
            };
            const label = key => getUIText('reading_mode_' + key);
            const bookmarkLabel = readerText('reading_mode_bookmark', '当前页书签（B）', 'Bookmark this page (B)');
            const thumbnailsLabel = readerText('reading_mode_thumbnails', '缩略图', 'Thumbnails');
            const button = (group, value, content) => `<button type="button" class="nh-reading-choice"
                data-choice="${group}" data-value="${value}" aria-pressed="false">${content}</button>`;
            const choices = (name, buttons) => `<div class="nh-reading-tool-field">
                <span id="nh-reading-label-${name}">${label(name)}</span>
                <div class="nh-reading-group" role="group" aria-labelledby="nh-reading-label-${name}">${buttons}</div>
            </div>`;
            overlay.tabIndex = -1;
            overlay.setAttribute('role', 'dialog');
            overlay.setAttribute('aria-modal', 'true');
            overlay.setAttribute('aria-label', getUIText('reading_mode_enter'));
            overlay.innerHTML = `
                <div class="nh-reading-scroller" tabindex="-1">
                    <div class="nh-reading-pages"></div>
                    <div class="nh-reading-end">
                        <strong>${readerText('reading_mode_finished', '已读完', 'End of gallery')}</strong>
                        <div class="nh-reading-end-failures" hidden>
                            <span></span>
                            <button type="button" class="nh-reading-action" data-reader-action="retry-all"></button>
                        </div>
                        <div class="nh-reading-end-actions">
                            <button type="button" class="nh-reading-action" data-reader-action="list">${readerText('reading_mode_back_list', '返回列表', 'Back to list')}</button>
                            <button type="button" class="nh-reading-action" data-reader-action="detail">${readerText('reading_mode_detail', '作品详情', 'Gallery details')}</button>
                            <button type="button" class="nh-reading-action" data-reader-action="restart">${readerText('reading_mode_restart', '从头再读', 'Read again')}</button>
                            <button type="button" class="nh-reading-action" data-reader-action="exit">${readerText('reading_mode_close', '退出阅读', 'Exit reader')}</button>
                        </div>
                    </div>
                </div>
                <div class="nh-reading-corner" hidden></div>
                <div class="nh-reading-jump-back" inert>
                    <button type="button" class="nh-reading-action nh-reading-return"></button>
                    <button type="button" class="nh-reading-action nh-reading-return-dismiss"
                        aria-label="${readerText('reading_mode_dismiss', '关闭', 'Close')}">×</button>
                </div>
                <div class="nh-reading-scrollbar">
                    <div class="nh-reading-scrollbar-popper"></div>
                    <div class="nh-reading-scrollbar-track">
                        <div class="nh-reading-scrollbar-thumb"></div>
                    </div>
                </div>
                <div class="nh-reading-tools">
                    <button type="button" class="nh-reading-action nh-reading-failure-count" hidden
                        aria-expanded="false" aria-controls="nh-reading-failures" data-reader-action="failures"></button>
                    <div id="nh-reading-failures" class="nh-reading-failures" hidden>
                        <div class="nh-reading-failure-header">
                            <button type="button" class="nh-reading-action" data-reader-action="retry-all"></button>
                            <button type="button" class="nh-reading-action" data-reader-action="dismiss">${readerText('reading_mode_dismiss', '关闭', 'Close')}</button>
                        </div>
                        <div class="nh-reading-failure-list"></div>
                    </div>
                    <div class="nh-reading-topbar">
                        ${action('close', 'reading_mode_close', 'reading_mode_close', 'reading_mode_short_close')}
                        <div class="nh-reading-title">
                            <div class="nh-reading-title-text"></div>
                            <div class="nh-reading-extra-actions"><div class="nh-reading-favorite"></div></div>
                        </div>
                    </div>
                    <div class="nh-reading-dock">
                        <div class="nh-reading-adjustments" id="nh-reading-adjustments" hidden>
                            <div class="nh-reading-group nh-reading-tabs" role="group" aria-label="${label('adjust')}">
                                ${button('panel', 'display', label('display'))}
                                ${button('panel', 'behavior', label('behavior'))}
                            </div>
                            <div data-panel="display">
                                ${field('scale', '%')}
                                ${field('gap', 'px')}
                                ${choices('background', Object.entries(ReaderSettings.backgrounds).map(([key, color]) =>
                                    button('background', key, `<i style="background:${color}"></i>${label(key)}`)).join(''))}
                                ${choices('corner', button('corner', 'toggle', ''))}
                            </div>
                            <div data-panel="behavior" hidden>
                                ${field('speed', 'px/s')}
                                ${field('step', '%')}
                                ${field('preload', label('pages'))}
                                ${choices('concurrency', [0, 1, 2, 3, 4, 5, 6].map(n =>
                                    button('concurrency', n, n || label('auto'))).join(''))}
                            </div>
                        </div>
                        <div class="nh-reading-navigation">
                            ${action('prev', 'reading_mode_prev')}
                            <label class="nh-reading-counter" title="${getUIText('reading_mode_tool_page_tip')}">
                                <input type="number" inputmode="numeric" enterkeyhint="go" class="nh-reading-tool-input nh-reading-tool-page-input" min="1" max="${totalPages}" aria-label="${getUIText('reading_mode_tool_page_label')}">
                                <span>/</span> ${totalPages}
                            </label>
                            ${action('next', 'reading_mode_next')}
                            <input class="nh-reading-range nh-reading-seek" type="range" min="1" max="${totalPages}" value="1" aria-label="${getUIText('reading_mode_tool_page_label')}">
                            <button type="button" class="nh-reading-action nh-reading-bookmark" hidden
                                title="${bookmarkLabel}" aria-label="${bookmarkLabel}" aria-keyshortcuts="B" aria-pressed="false">
                                <svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons.bookmark}"/></svg>
                            </button>
                            <button type="button" class="nh-reading-action nh-reading-thumbnails" hidden
                                title="${thumbnailsLabel}" aria-label="${thumbnailsLabel}" aria-haspopup="dialog"
                                aria-controls="nh-reading-thumbnails" aria-expanded="false">
                                <svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons.thumbnails}"/></svg>
                            </button>
                        </div>
                        <div class="nh-reading-actions">
                            ${action('fit', 'reading_mode_fit_width', 'reading_mode_fit_tip', 'reading_mode_short_width')}
                            ${action('autoscroll', 'reading_mode_autoscroll', 'reading_mode_autoscroll_tip', 'reading_mode_auto')}
                            ${action('fullscreen', 'reading_mode_fullscreen', 'reading_mode_fullscreen_tip', 'reading_mode_short_fullscreen')}
                            ${action('adjust', 'reading_mode_adjust', 'reading_mode_adjust', 'reading_mode_adjust')}
                        </div>
                    </div>
                </div>
            `;

            this.overlay = overlay;
            this.corner = queryOne(overlay, '.nh-reading-corner');
            this.panel = 'display';
            this.scrollContainer = queryOne(overlay, '.nh-reading-scroller');
            this.pagesRoot = queryOne(overlay, '.nh-reading-pages');
            this.endNode = queryOne(overlay, '.nh-reading-end');
            this.endFailures = queryOne(overlay, '.nh-reading-end-failures');
            this.failureButton = queryOne(overlay, '.nh-reading-failure-count');
            this.failurePanel = queryOne(overlay, '.nh-reading-failures');
            this.failureList = queryOne(overlay, '.nh-reading-failure-list');
            this.retryButtons = queryAll(overlay, '[data-reader-action="retry-all"]');
            this.failureRows = new Map();
            this.seekNode = queryOne(overlay, '.nh-reading-seek');
            this.bookmarkButton = queryOne(overlay, '.nh-reading-bookmark');
            this.bookmarks = new Set();
            this.thumbnailsButton = queryOne(overlay, '.nh-reading-thumbnails');
            this.jumpBack = queryOne(overlay, '.nh-reading-jump-back');
            this.returnButton = queryOne(overlay, '.nh-reading-return');
            this.dismissReturnButton = queryOne(overlay, '.nh-reading-return-dismiss');
            this.adjustButtonNode = queryOne(overlay, '.nh-reading-adjust');
            this.adjustmentsNode = queryOne(overlay, '.nh-reading-adjustments');
            this.titleNode = queryOne(overlay, '.nh-reading-title');
            this.titleText = queryOne(overlay, '.nh-reading-title-text');
            this.extraActions = queryOne(overlay, '.nh-reading-extra-actions');
            this.favoriteMount = queryOne(overlay, '.nh-reading-favorite');
            this.scrollbarRoot = queryOne(overlay, '.nh-reading-scrollbar');
            this.scrollbarTrack = queryOne(overlay, '.nh-reading-scrollbar-track');
            this.scrollbarThumb = queryOne(overlay, '.nh-reading-scrollbar-thumb');
            this.scrollbarPopper = queryOne(overlay, '.nh-reading-scrollbar-popper');
            this.toolRoot = queryOne(overlay, '.nh-reading-tools');
            this.toolPageInputNode = queryOne(overlay, '.nh-reading-tool-page-input');
            this.fitButtonNode = queryOne(overlay, '.nh-reading-fit');
            this.autoScrollButtonNode = queryOne(overlay, '.nh-reading-autoscroll');
            this.fullscreenButtonNode = queryOne(overlay, '.nh-reading-fullscreen');
            this.closeButtonNode = queryOne(overlay, '.nh-reading-close');
            this.topbar = queryOne(overlay, '.nh-reading-topbar');
            this.actions = queryOne(overlay, '.nh-reading-actions');
            this.compact = window.matchMedia('(max-width: 720px), (max-height: 460px)');
            this.totalPages = totalPages;
            this.scrollbarItems = new Map();
            this.pageStates = new Map();
            this.syncScrollbarItems();
        }

        setBookmarks(pages) {
            const visible = pages.filter(page => page <= this.totalPages);
            if (visible.length === this.bookmarks.size && visible.every(page => this.bookmarks.has(page))) return;
            this.bookmarks = new Set(visible);
            this.bookmarkButton.setAttribute('aria-pressed', String(this.bookmarks.has(this.activePage)));
            this.paintBookmarkTicks();
            this.thumbnails?.updateBookmarks();
        }

        paintBookmarkTicks() {
            if (!this.scrollbarItems.size) return;
            // 复用轨道分段映射，不重新测量正文，也不改变各段的加载状态。
            const marked = new Set();
            for (const page of this.bookmarks) marked.add(this.segmentFor(page));
            for (const item of this.scrollbarItems.values()) item.classList.toggle('is-bookmarked', marked.has(item));
        }

        showJumpBack(page) {
            if (page) {
                this.returnButton.textContent = readerText('reading_mode_jump_back', '返回第 {page} 页', 'Back to page {page}')
                    .replace('{page}', page);
            } else if (this.jumpBack.contains(document.activeElement)) {
                this.overlay.focus({ preventScroll: true });
            }
            this.jumpBack.inert = !page;
            this.jumpBack.classList.toggle('is-visible', !!page);
        }

        setFailuresVisible(visible) {
            this.failurePanel.hidden = !visible;
            this.failureButton.setAttribute('aria-expanded', String(visible));
            if (visible) queryOne(this.failurePanel, '[data-reader-action="dismiss"]').focus({ preventScroll: true });
            else if (this.failurePanel.contains(document.activeElement)) {
                (this.failureButton.hidden ? this.overlay : this.failureButton).focus({ preventScroll: true });
            }
        }

        updateFailures(failures, retrying, figure) {
            const label = readerText('reading_mode_failed_count', '{count} 页失败', '{count} failed').replace('{count}', failures.size);
            this.failureButton.textContent = queryOne(this.endFailures, 'span').textContent = label;
            this.failureButton.hidden = this.endFailures.hidden = !failures.size;
            if (!failures.size) this.setFailuresVisible(false);
            const action = retrying ? readerText('reading_mode_cancel_retry', '取消重试', 'Cancel retries')
                : readerText('reading_mode_retry_all', '全部重试', 'Retry all');
            for (const button of this.retryButtons) button.textContent = action;
            if (!figure) return;

            // 只更新发生变化的行，保留长列表滚动位置及其他按钮的焦点。
            const page = Number(figure.dataset.pageNumber);
            let row = this.failureRows.get(page);
            if (!failures.has(page)) {
                row?.remove();
                this.failureRows.delete(page);
                return;
            }
            if (!row) {
                row = document.createElement('div');
                row.className = 'nh-reading-failure-row';
                row.dataset.page = String(page);
                row.innerHTML = `<span>${readerPageLabel(page)}</span>
                    <button type="button" class="nh-reading-action" data-reader-action="locate">${readerText('reading_mode_locate', '定位', 'Go to')}</button>
                    <button type="button" class="nh-reading-action" data-reader-action="retry">${readerText('reading_mode_retry_page', '重试', 'Retry')}</button>`;
                this.failureRows.set(page, row);
                let next = this.failureList.lastElementChild;
                while (next && Number(next.dataset.page) > page) next = next.previousElementSibling;
                this.failureList.insertBefore(row, next ? next.nextElementSibling : this.failureList.firstElementChild);
            }
            queryOne(row, '[data-reader-action="retry"]').disabled = figure.dataset.loadState === 'loading';
        }

        // 移动原节点，确保焦点顺序、快捷键与点击监听在横竖屏间保持一致。
        syncToolLayout() {
            const compact = this.compact.matches;
            const host = compact ? this.actions : this.topbar;
            if (this.closeButtonNode.parentElement === host) return;
            const focused = document.activeElement === this.closeButtonNode;
            host.prepend(this.closeButtonNode);
            if (compact) this.adjustmentsNode.prepend(this.titleNode);
            else this.topbar.appendChild(this.titleNode);
            if (focused) this.closeButtonNode.focus({ preventScroll: true });
        }

        syncScrollbarItems() {
            const compact = (this.compact ?? window.matchMedia('(max-width: 720px), (max-height: 460px)')).matches;
            if (compact) {
                this.scrollbarItems.forEach(item => item.remove());
                this.scrollbarItems.clear();
                return;
            }
            if (this.scrollbarItems.size) return;
            const count = Math.min(100, this.totalPages);
            for (let i = 0; i < count; i++) {
                const first = Math.floor(i * this.totalPages / count) + 1;
                const last = Math.floor((i + 1) * this.totalPages / count);
                const item = this.createScrollbarItem(first);
                item.dataset.lastPage = String(last);
                this.scrollbarTrack.appendChild(item);
                this.paintSegment(item);
            }
            if (this.bookmarks?.size) this.paintBookmarkTicks();
            this.updateActiveScrollbarItem(this.activePage);
            this.measureScrollbarItems();
        }

        // 轨道建立或页面重新排版时才读高度。没有布局时整条轨道统一按页数计权。
        measureScrollbarItems() {
            if (!this.scrollbarItems.size) return;
            const heights = Array.from(this.pagesRoot?.children || [], figure => figure.offsetHeight);
            const measured = heights.length === this.totalPages && heights.every(height => height > 0);
            for (const [first, item] of this.scrollbarItems) {
                const last = Number(item.dataset.lastPage);
                let weight = 0;
                for (let i = first; i <= last; i++) weight += measured ? heights[i - 1] : 1;
                item.style.flexGrow = String(weight);
            }
        }

        segmentFor(page) {
            if (!this.scrollbarItems.size || !page) return null;
            const count = this.scrollbarItems.size;
            const index = Math.ceil(page * count / this.totalPages) - 1;
            return this.scrollbarItems.get(Math.floor(index * this.totalPages / count) + 1);
        }

        updateScrollbarItem(pageNumber, loadState) {
            this.pageStates.set(Number(pageNumber), loadState);
            this.thumbnails?.updateState(Number(pageNumber));
            const item = this.segmentFor(Number(pageNumber));
            if (item) this.paintSegment(item);
        }

        paintSegment(item) {
            const first = Number(item.dataset.pageNumber);
            const last = Number(item.dataset.lastPage);
            let loaded = 0;
            let evicted = 0;
            let loading = false;
            let error = false;
            for (let i = first; i <= last; i++) {
                const state = this.pageStates.get(i);
                if (state === 'loaded' || state === 'evicted') loaded++;
                if (state === 'evicted') evicted++;
                if (state === 'loading') loading = true;
                if (state === 'error') error = true;
            }
            // 部分加载、没有在途请求时按比例着色，避免一直显示加载中。
            const size = last - first + 1;
            item.classList.toggle('is-error', error);
            item.dataset.state = error ? 'error' : loading ? 'loading' : evicted === size ? 'evicted' : loaded === size ? 'loaded' : 'wait';
            item.style.backgroundSize = loaded && loaded < size ? '100% ' + (loaded / size * 100) + '%' : '';
        }

        updateActiveScrollbarItem(pageNumber) {
            this.segmentFor(this.activePage)?.classList.remove('is-active');
            this.activePage = pageNumber;
            this.segmentFor(pageNumber)?.classList.add('is-active');
            this.bookmarkButton?.setAttribute('aria-pressed', String(this.bookmarks.has(pageNumber)));
        }

        createScrollbarItem(pageNumber) {
            // 轨道统一处理拖动，键盘跳页由底栏的原生滑块负责。
            const item = document.createElement('div');
            item.className = 'nh-reading-scrollbar-item';
            item.dataset.pageNumber = String(pageNumber);
            item.dataset.state = 'wait';
            this.scrollbarItems.set(pageNumber, item);
            return item;
        }
    }
