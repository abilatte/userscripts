    // 独立于正文的滚动窗口和下载队列。只有选中页码才通知阅读器跳转。
    class ReaderThumbnails {
        constructor(meta, view, { select, dismiss }) {
            this.pages = meta.pages;
            this.view = view;
            this.cards = new Map();
            this.running = new Set();
            this.queue = [];
            this.filter = 'all';
            this.failed = new Set();
            const panel = this.panel = document.createElement('div');
            panel.id = 'nh-reading-thumbnails';
            panel.hidden = true;
            panel.setAttribute('role', 'dialog');
            panel.setAttribute('aria-modal', 'true');
            panel.setAttribute('aria-labelledby', 'nh-reading-thumb-heading');
            panel.innerHTML = `
                <div class="nh-reading-thumb-sheet">
                    <div class="nh-reading-thumb-header">
                        <strong id="nh-reading-thumb-heading"></strong>
                        <span></span>
                        <div class="nh-reading-thumb-filters" role="group" aria-labelledby="nh-reading-thumb-heading">
                            <button type="button" class="nh-reading-thumb-filter" data-filter="all"></button>
                            <button type="button" class="nh-reading-thumb-filter" data-filter="bookmarked"></button>
                            <button type="button" class="nh-reading-thumb-filter" data-filter="failed"></button>
                        </div>
                        <button type="button" class="nh-reading-action nh-reading-thumb-close"></button>
                    </div>
                    <div class="nh-reading-thumb-scroll" tabindex="-1" role="region" aria-labelledby="nh-reading-thumb-heading">
                        <div class="nh-reading-thumb-grid"></div>
                        <div class="nh-reading-thumb-empty" role="status" hidden></div>
                    </div>
                </div>`;
            this.scroller = queryOne(panel, '.nh-reading-thumb-scroll');
            this.grid = queryOne(panel, '.nh-reading-thumb-grid');
            this.empty = queryOne(panel, '.nh-reading-thumb-empty');
            this.filters = {};
            for (const name of ['all', 'bookmarked', 'failed']) {
                const button = this.filters[name] = queryOne(panel, `[data-filter="${name}"]`);
                button.addEventListener('click', () => {
                    if (this.filter !== name) this.setFilter(name);
                });
            }
            this.closeButton = queryOne(panel, '.nh-reading-thumb-close');
            this.closeButton.textContent = readerText('reading_mode_dismiss', '关闭', 'Close');
            queryOne(panel, 'strong').textContent = view.thumbnailsButton.title;
            panel.addEventListener('click', event => {
                event.stopPropagation();
                if (event.target === panel || event.target === this.closeButton) return dismiss();
                const card = event.target.closest('.nh-reading-thumb-card');
                if (card) select(Number(card.dataset.page), this.filter);
            });
            this.scroller.addEventListener('scroll', () => this.render(), { passive: true });
            this.resize = new ResizeObserver(() => this.layout());
            view.overlay.appendChild(panel);
            view.thumbnailsButton.hidden = false;
        }

        get isOpen() { return !this.panel.hidden; }

        // 虚拟窗口、滚动和按键使用列表下标。卡片、请求和跳转始终使用真实页码。
        get count() { return this.filtered?.length ?? this.pages.length; }
        pageAt(index) { return this.filtered ? this.filtered[index] : index + 1; }
        indexOf(page) { return this.filtered ? this.filtered.indexOf(page) : page - 1; }

        updateCounts() {
            this.filters.bookmarked.textContent = readerText('reading_mode_thumb_bookmarked', '★ 书签 ({count})', '★ Bookmarks ({count})')
                .replace('{count}', this.view.bookmarks.size);
            this.filters.failed.textContent = readerText('reading_mode_thumb_failed', '⚠ 失败 ({count})', '⚠ Failed ({count})')
                .replace('{count}', this.failed.size);
        }

        setFilter(name, preserveScroll = false) {
            this.filter = name;
            const source = name === 'bookmarked' ? this.view.bookmarks : name === 'failed' ? this.failed : null;
            this.filtered = source ? [...source].sort((a, b) => a - b) : null;
            for (const [key, button] of Object.entries(this.filters)) {
                button.setAttribute('aria-pressed', String(key === name));
            }
            this.empty.hidden = this.count > 0;
            this.empty.textContent = this.count ? '' : name === 'bookmarked'
                ? readerText('reading_mode_thumb_no_bookmarks', '还没有书签', 'No bookmarks yet')
                : readerText('reading_mode_thumb_no_failures', '没有加载失败的页面', 'No failed pages');
            this.layout(this.page, preserveScroll);
        }

        updateBookmarks() {
            if (!this.isOpen) return;
            this.updateCounts();
            if (this.filter === 'bookmarked') this.setFilter(this.filter, true);
            else for (const card of this.cards.values()) this.paint(card);
        }

        open(page) {
            if (this.isOpen) return;
            this.page = page;
            this.panel.hidden = false;
            this.view.thumbnailsButton.setAttribute('aria-expanded', 'true');
            this.view.scrollContainer.inert = this.view.toolRoot.inert = true;
            this.view.jumpBack.inert = true;
            queryOne(this.panel, 'span').textContent = page + ' / ' + this.pages.length;
            for (const [number, state] of this.view.pageStates) {
                if (state === 'error') this.failed.add(number);
            }
            this.filters.all.textContent = readerText('reading_mode_thumb_all', '全部', 'All');
            this.updateCounts();
            this.setFilter('all');
            this.resize.observe(this.scroller);
            this.cards.get(page)?.button.focus({ preventScroll: true });
        }

        close() {
            if (!this.isOpen) return;
            this.panel.hidden = true;
            this.resize.disconnect();
            this.view.thumbnailsButton.setAttribute('aria-expanded', 'false');
            this.view.scrollContainer.inert = this.view.toolRoot.inert = false;
            this.view.jumpBack.inert = !this.view.jumpBack.classList.contains('is-visible');
            this.queue.length = 0;
            for (const card of this.cards.values()) this.cancel(card);
            this.cards.clear();
            this.failed.clear();
            this.filter = 'all';
            this.filtered = null;
            this.first = this.last = null;
            this.grid.replaceChildren();
        }

        layout(center, preserveScroll = false) {
            if (!this.isOpen) return;
            const compact = this.view.compact.matches;
            const columns = compact ? (this.scroller.clientWidth >= 500 ? 4 : 3) : 5;
            const stride = compact ? 142 : 156;
            // 在修改总高度前保存中心行，避免旋转时滚动位置被新高度截断。
            const previousCenter = this.columns && Math.floor((this.scroller.scrollTop + this.height / 2) / this.stride) * this.columns;
            const gridHeight = Math.ceil(this.count / columns) * stride;
            // 保持未筛选时的抽屉高度，少量结果和空列表也不移动筛选按钮。
            this.scroller.style.setProperty('--nh-reading-thumb-height', Math.ceil(this.pages.length / columns) * stride + 'px');
            this.grid.style.height = gridHeight + 'px';
            const height = this.scroller.clientHeight;
            const limit = compact || ImageLoader.mobile() ? 2 : 4;
            if (!center && this.columns === columns && this.height === height && this.limit === limit) return;
            this.columns = columns;
            this.stride = stride;
            this.height = height;
            this.limit = limit;
            while (this.running.size > limit) this.cancel(this.running.values().next().value);
            this.grid.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
            this.grid.style.gridAutoRows = (stride - 10) + 'px';
            this.first = this.last = null;
            if (preserveScroll) {
                this.scroller.scrollTop = Math.min(this.scroller.scrollTop, Math.max(0, gridHeight - height));
                this.render();
            } else this.centerOn(center || this.pageAt(Math.min(previousCenter, this.count - 1)) || this.page);
        }

        centerOn(page) {
            const row = Math.floor(Math.max(0, this.indexOf(page)) / this.columns);
            this.scroller.scrollTop = Math.max(0, (row + 0.5) * this.stride - this.height / 2);
            this.render();
        }

        render() {
            if (!this.isOpen) return;
            const scrollTop = Math.max(0, this.scroller.scrollTop);
            const firstRow = Math.max(0, Math.floor(scrollTop / this.stride) - 1);
            const endRow = Math.ceil((scrollTop + this.height) / this.stride) + 1;
            const first = firstRow * this.columns;
            const last = Math.min(this.count, endRow * this.columns);
            if (first === this.first && last === this.last) return;
            this.first = first;
            this.last = last;
            this.grid.style.paddingTop = firstRow * this.stride + 'px';
            const visible = new Set();
            for (let index = first; index < last; index++) visible.add(this.pageAt(index));
            for (const [page, card] of this.cards) {
                if (visible.has(page)) continue;
                if (card.button === document.activeElement) {
                    (this.count ? this.scroller : this.filters[this.filter]).focus({ preventScroll: true });
                }
                this.cancel(card);
                card.button.remove();
                this.cards.delete(page);
            }

            // 只插入新行，交集内的焦点、图片和在途请求原样保留。
            let next = null;
            for (let index = last - 1; index >= first; index--) {
                const page = this.pageAt(index);
                let card = this.cards.get(page);
                if (!card) {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'nh-reading-thumb-card';
                    button.dataset.page = String(page);
                    if (page === this.page) button.setAttribute('aria-current', 'page');
                    const number = document.createElement('span');
                    number.textContent = String(page);
                    button.appendChild(number);
                    this.grid.insertBefore(button, next);
                    card = { page, button };
                    this.cards.set(page, card);
                    this.paint(card);
                }
                card.index = index;
                next = card.button;
            }
            const middle = ((scrollTop + this.height / 2) / this.stride) * this.columns - 0.5;
            this.queue = [...this.cards.values()].sort((a, b) => Math.abs(a.index - middle) - Math.abs(b.index - middle));
            this.updatePriority();
        }

        paint({ page, button }) {
            const failed = this.view.pageStates.get(page) === 'error';
            const bookmarked = this.view.bookmarks.has(page);
            button.classList.toggle('is-error', failed);
            button.classList.toggle('is-bookmarked', bookmarked);
            const label = failed
                ? readerText('reading_mode_thumbnail_error', '第 {page} 页原图加载失败', 'Page {page} failed to load').replace('{page}', page)
                : readerPageLabel(page);
            button.setAttribute('aria-label', bookmarked
                ? label + ' · ' + readerText('reading_mode_bookmarked', '已加书签', 'Bookmarked') : label);
        }

        updateState(page) {
            if (!this.isOpen) return;
            const failed = this.view.pageStates.get(page) === 'error';
            if (failed !== this.failed.has(page)) {
                if (failed) this.failed.add(page);
                else this.failed.delete(page);
                this.updateCounts();
                if (this.filter === 'failed') return this.setFilter(this.filter, true);
            }
            const card = this.cards.get(page);
            if (card) this.paint(card);
            this.updatePriority();
        }

        foregroundBusy() {
            const { pageStates, pagesRoot, scrollContainer, activePage } = this.view;
            if (pageStates.get(activePage) === 'loading') return true;
            // 横页可能多页同屏。只检查正文可见范围，后台预读不阻塞目录。
            const top = scrollContainer.scrollTop;
            const bottom = top + scrollContainer.clientHeight;
            for (const step of [-1, 1]) {
                for (let page = activePage + step; ; page += step) {
                    const figure = pagesRoot.children[page - 1];
                    if (!figure || figure.offsetTop >= bottom || figure.offsetTop + figure.offsetHeight <= top) break;
                    if (pageStates.get(page) === 'loading') return true;
                }
            }
            return false;
        }

        updatePriority() {
            if (this.foregroundBusy()) {
                for (const card of this.running) this.cancel(card);
                return;
            }
            this.pump();
        }

        trustedThumbnailUrl(candidate) {
            if (typeof candidate !== 'string') return '';
            const value = candidate.trim();
            if (!value || /[\\\x00-\x1f]/.test(value) || value.startsWith('//')) return '';
            try {
                const url = new URL(value, location.href);
                if (url.username || url.password) return '';
                if (!/^[a-z][a-z\d+.-]*:/i.test(value)) {
                    // 先解析相对路径，避免页面的 <base> 把请求引到站外。
                    return url.origin === location.origin ? url.href : '';
                }
                if (!/^https:\/\//i.test(value) || url.protocol !== 'https:' || url.port) return '';
                if (/^t\d*\.nhentai\.net$/.test(url.hostname)) return url.href;
                // CDN 配置也可能来自页面数据，只允许站方域名下明确配置的缩略图源。
                if (!url.hostname.endsWith('.nhentai.net')) return '';
                return CDN.thumbServers?.some(server => typeof server === 'string'
                    && server.replace(/\/+$/, '') === url.origin) ? url.href : '';
            } catch {
                return '';
            }
        }

        thumbnailUrl(page) {
            const data = this.pages[page - 1];
            const path = typeof data?.thumbnail === 'string' ? data.thumbnail.trim() : '';
            if (!path || path === data.path) return '';
            try {
                for (const candidate of buildThumbCandidateUrls(path)) {
                    if (candidate === data.path) continue;
                    const url = this.trustedThumbnailUrl(candidate);
                    if (url && url !== data.path) return url;
                }
                return '';
            } catch {
                // 页面提供的 CDN 接口可能失效。保留页码，不让它打断正文的状态更新。
                return '';
            }
        }

        pump() {
            for (const card of this.queue) {
                if (this.running.size >= this.limit) break;
                if (card.done || card.image) continue;
                // 缺少缩略图时只留页码，绝不走正文的 URL 解析或下载管线。
                const url = this.thumbnailUrl(card.page);
                if (!url) {
                    card.done = true;
                    continue;
                }
                const image = card.image = document.createElement('img');
                image.alt = '';
                image.hidden = true;
                image.fetchPriority = 'low';
                image.decoding = 'async';
                image.referrerPolicy = 'no-referrer';
                const finish = loaded => {
                    if (card.image !== image || !this.running.delete(card)) return;
                    clearTimeout(card.timer);
                    image.onload = image.onerror = null;
                    card.done = true;
                    if (loaded) {
                        image.hidden = false;
                        card.button.classList.add('has-image');
                    } else this.cancel(card);
                    this.pump();
                };
                this.running.add(card);
                card.button.appendChild(image);
                image.onload = () => finish(true);
                image.onerror = () => finish(false);
                card.timer = setTimeout(image.onerror, 12000);
                image.src = url;
            }
        }

        cancel(card) {
            const image = card.image;
            if (!image) return;
            this.running.delete(card);
            clearTimeout(card.timer);
            card.image = null;
            image.onload = image.onerror = null;
            image.removeAttribute('src');
            image.remove();
        }

        handleKeydown(event) {
            if (event.ctrlKey || event.metaKey || event.altKey) return;
            const target = document.activeElement;
            const center = Math.floor((this.scroller.scrollTop + this.height / 2) / this.stride) * this.columns;
            const page = Number(target?.dataset.page) || this.pageAt(Math.min(this.count - 1, center));
            const index = this.indexOf(page);
            const step = Math.max(1, Math.floor(this.height / this.stride)) * this.columns;
            const moves = {
                ArrowLeft: -1, ArrowRight: 1, ArrowUp: -this.columns, ArrowDown: this.columns,
                PageUp: -step, PageDown: step, Home: -index, End: this.count - 1 - index
            };
            if (event.key === 'Tab') {
                event.preventDefault();
                const controls = [...Object.values(this.filters), this.closeButton];
                const card = this.cards.get(page);
                if (card) controls.push(card.button);
                const next = controls.indexOf(target) + (event.shiftKey ? -1 : 1);
                controls[(next + controls.length) % controls.length].focus();
            } else if (this.count && Object.hasOwn(moves, event.key)) {
                event.preventDefault();
                const next = this.pageAt(Math.min(this.count - 1, Math.max(0, index + moves[event.key])));
                if (!this.cards.has(next)) this.centerOn(next);
                this.cards.get(next)?.button.focus();
            }
        }
    }
