    class ReaderView {
        constructor(totalPages) {
            const overlay = document.createElement('div');
            overlay.id = 'nh-reading-overlay';
            const icons = {
                close: 'M6 6l12 12M18 6L6 18',
                fit: 'M3 4v16M21 4v16M6 12h12M9 9l-3 3 3 3M15 9l3 3-3 3',
                autoscroll: 'M6 4l12 8-12 8Z',
                fullscreen: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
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
            const button = (group, value, content) => `<button type="button" class="nh-reading-choice"
                data-choice="${group}" data-value="${value}" aria-pressed="false">${content}</button>`;
            const choices = (name, buttons) => `<div class="nh-reading-tool-field">
                <span>${label(name)}</span>
                <div class="nh-reading-group" role="group" aria-label="${label(name)}">${buttons}</div>
            </div>`;
            overlay.tabIndex = -1;
            overlay.setAttribute('role', 'dialog');
            overlay.setAttribute('aria-modal', 'true');
            overlay.setAttribute('aria-label', getUIText('reading_mode_enter'));
            overlay.innerHTML = `
                <div class="nh-reading-scroller" tabindex="-1">
                    <div class="nh-reading-pages"></div>
                </div>
                <div class="nh-reading-corner" hidden></div>
                <div class="nh-reading-scrollbar">
                    <div class="nh-reading-scrollbar-popper"></div>
                    <div class="nh-reading-scrollbar-track">
                        <div class="nh-reading-scrollbar-thumb"></div>
                    </div>
                </div>
                <div class="nh-reading-tools">
                    <div class="nh-reading-topbar">
                        ${action('close', 'reading_mode_close', 'reading_mode_close', 'reading_mode_short_close')}
                        <div class="nh-reading-title"></div>
                    </div>
                    <div class="nh-reading-dock">
                        <div class="nh-reading-adjustments" id="nh-reading-adjustments" hidden>
                            <div class="nh-reading-group nh-reading-tabs">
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
            this.seekNode = queryOne(overlay, '.nh-reading-seek');
            this.adjustButtonNode = queryOne(overlay, '.nh-reading-adjust');
            this.adjustmentsNode = queryOne(overlay, '.nh-reading-adjustments');
            this.titleNode = queryOne(overlay, '.nh-reading-title');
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
                item.style.flexGrow = String(last - first + 1);
                this.scrollbarTrack.appendChild(item);
                this.paintSegment(item);
            }
            this.updateActiveScrollbarItem(this.activePage);
        }

        segmentFor(page) {
            if (!this.scrollbarItems.size || !page) return null;
            const count = this.scrollbarItems.size;
            const index = Math.ceil(page * count / this.totalPages) - 1;
            return this.scrollbarItems.get(Math.floor(index * this.totalPages / count) + 1);
        }

        updateScrollbarItem(pageNumber, loadState) {
            this.pageStates.set(Number(pageNumber), loadState);
            const item = this.segmentFor(Number(pageNumber));
            if (item) this.paintSegment(item);
        }

        paintSegment(item) {
            const first = Number(item.dataset.pageNumber);
            const last = Number(item.dataset.lastPage);
            let loaded = 0;
            let loading = false;
            let error = false;
            for (let i = first; i <= last; i++) {
                const state = this.pageStates.get(i);
                if (state === 'loaded') loaded++;
                if (state === 'loading') loading = true;
                if (state === 'error') error = true;
            }
            // 部分加载、没有在途请求时按比例着色，避免一直显示加载中。
            const size = last - first + 1;
            item.dataset.state = error ? 'error' : loading ? 'loading' : loaded === size ? 'loaded' : 'wait';
            item.style.backgroundSize = loaded && loaded < size ? '100% ' + (loaded / size * 100) + '%' : '';
        }

        updateActiveScrollbarItem(pageNumber) {
            this.segmentFor(this.activePage)?.classList.remove('is-active');
            this.activePage = pageNumber;
            this.segmentFor(pageNumber)?.classList.add('is-active');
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
