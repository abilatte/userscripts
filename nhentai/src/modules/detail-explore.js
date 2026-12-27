    // 仅增强当前详情页。选择、开关和推荐结果均随页面卸载。
    const DetailExplore = (() => {
        const linkSelector = 'a.tag[href], a.tagchip[href]';
        let galleryId = '', picker = null, related = null;

        function label(key, zh, en) {
            const value = getUIText(key);
            return value && value !== key ? value : getSettingsLanguage() === 'en' ? en : zh;
        }

        function ensureStyle() {
            if (typeof exploreCss !== 'undefined' && !document.getElementById('nh-explore-style')) {
                const style = document.createElement('style');
                style.id = 'nh-explore-style';
                style.textContent = exploreCss;
                document.head.append(style);
            }
        }

        function action(className, text, handler) {
            const button = document.createElement('button');
            button.className = className;
            button.type = 'button';
            button.textContent = text;
            button.onclick = handler;
            return button;
        }

        function tagOf(link) {
            const path = link.pathname.split('/').filter(Boolean);
            const ns = path.length === 2 && normalizeSearchNamespace(path[0]);
            if (!ns || link.origin !== location.origin) return null;
            const element = link.querySelector('.name') || link;
            // title 保存的是汉化前的原名；未翻译时优先保留原生连字符和空格，不读数量。
            const raw = element.dataset.nhTranslated && element.title
                || element.querySelector('.nh-original-tag')?.textContent
                || Array.from(element.childNodes).filter(node => node.nodeType === 3).map(node => node.data).join('');
            const name = raw.trim() || deriveTagNameFromHref(link.href, ns);
            return name ? { ns, name, key: ns + ':' + name } : null;
        }

        function buildQuery(chosen) {
            return Array.from(chosen, ({ ns, name, exclude }) =>
                (exclude ? '-' : '') + ns + ':"' + name.replace(/["\\]/g, '\\$&') + '"'
            ).join(' ');
        }

        function mountPicker(tags) {
            const chosen = new Map();
            let active = false;
            const bar = document.createElement('div');
            bar.className = 'nh-explore-bar';
            const start = action('nh-explore-start', label('explore_search', '组合搜索', 'Multi-Tag Search'), () => setMode(true));
            const count = document.createElement('span');
            count.className = 'nh-explore-count';
            count.setAttribute('aria-live', 'polite');
            const search = action('nh-explore-search', label('explore_submit', '搜索', 'Search'), () => {
                if (active && chosen.size && galleryId === getCurrentGalleryIdFromLocation()) {
                    location.assign('/search/?q=' + encodeURIComponent(buildQuery(chosen.values())));
                }
            });
            const clear = action('nh-explore-clear', label('explore_clear', '清空', 'Clear'), () => {
                chosen.clear();
                render();
            });
            const exit = action('nh-explore-exit', label('explore_exit', '退出', 'Exit'), () => {
                setMode(false);
                start.focus({ preventScroll: true });
            });
            bar.append(start, count, search, clear, exit);
            tags.prepend(bar);

            function render() {
                tags.classList.toggle('nh-exploring', active);
                start.hidden = active;
                for (const node of [count, search, clear, exit]) node.hidden = !active;
                if (active) {
                    // Svelte 可能在同一路由内替换标签或复用链接。只保留仍然存在的选择。
                    const present = new Set();
                    for (const link of tags.querySelectorAll(linkSelector)) {
                        const key = tagOf(link)?.key;
                        const item = chosen.get(key);
                        if (item) {
                            present.add(key);
                            const mode = item.exclude ? 'exclude' : 'include';
                            if (link.dataset.nhPick !== mode) link.dataset.nhPick = mode;
                        } else if (link.dataset.nhPick) delete link.dataset.nhPick;
                    }
                    for (const key of chosen.keys()) if (!present.has(key)) chosen.delete(key);
                    const excluded = [...chosen.values()].filter(item => item.exclude).length;
                    const text = label('explore_count', '已选 {include} 项 · 排除 {exclude} 项', '{include} included · {exclude} excluded')
                        .replace('{include}', chosen.size - excluded).replace('{exclude}', excluded);
                    if (count.textContent !== text) count.textContent = text;
                    search.disabled = clear.disabled = !chosen.size;
                }
            }

            function pick(event) {
                const link = event.target.closest(linkSelector);
                if (!link || !tags.contains(link) || galleryId !== getCurrentGalleryIdFromLocation()) return;
                const item = tagOf(link);
                if (!item) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                const previous = chosen.get(item.key);
                if (previous?.exclude) chosen.delete(item.key);
                else chosen.set(item.key, { ...item, exclude: !!previous || event.shiftKey });
                render();
            }

            function setMode(enabled) {
                active = enabled;
                if (enabled) tags.addEventListener('click', pick, true);
                else {
                    tags.removeEventListener('click', pick, true);
                    chosen.clear();
                    for (const link of tags.querySelectorAll('[data-nh-pick]')) delete link.dataset.nhPick;
                }
                render();
            }

            render();
            return { tags, bar, render, dispose() { setMode(false); bar.remove(); } };
        }

        function currentArtists() {
            const names = new Set(), ids = new Set();
            function add(name, id) {
                if (name) names.add(name.trim().toLowerCase());
                if (Number(id) > 0) ids.add(String(id));
            }
            for (const link of picker?.tags.querySelectorAll(linkSelector) || []) {
                const tag = tagOf(link);
                if (tag?.ns === 'artist') add(tag.name, link.dataset.tagId || link.className.match(/\btag-(\d+)\b/)?.[1]);
            }
            const gallery = NhentaiUserscriptBridge.getCurrentGallery();
            if (String(gallery?.id) === galleryId) {
                for (const tag of gallery.tags || []) if (tag.type === 'artist') add(tag.name, tag.id);
            }
            return { names, ids };
        }

        function matchesArtist(card, { names, ids }) {
            // 只查本页 bridge 和列表内存缓存，缺少作者证据的卡片不猜测。
            const meta = getGalleryNodeListMeta(card);
            const tagIds = [card.dataset.tags, card.dataset.nhTagIds].join(' ').split(/\s+/);
            if ([...tagIds, ...(meta?.tag_ids || [])].some(id => ids.has(String(id)))) return true;
            if (meta?.tags?.some(tag => tag.type === 'artist' && names.has(tag.name?.trim().toLowerCase()))) return true;
            return Array.from(card.querySelectorAll(linkSelector)).some(link => {
                const tag = tagOf(link);
                return tag?.ns === 'artist' && names.has(tag.name.toLowerCase());
            });
        }

        function mountRelated(container, heading) {
            let hide = false, highlight = false;
            const bar = document.createElement('div');
            bar.className = 'nh-related-actions';
            bar.setAttribute('role', 'group');
            bar.setAttribute('aria-label', heading.textContent);
            const read = action('nh-related-read', label('explore_hide_read', '隐藏已读', 'Hide finished'), () => {
                hide = !hide;
                render();
            });
            const artist = action('nh-related-artist', label('explore_highlight_artist', '高亮同作者', 'Highlight same artist'), () => {
                highlight = !highlight;
                render();
            });
            bar.append(read, artist);
            // 翻译模块会更新 h2.textContent，控件作为相邻节点保留。
            heading.after(bar);

            function render() {
                read.setAttribute('aria-pressed', String(hide));
                artist.setAttribute('aria-pressed', String(highlight));
                const records = hide && ReadingModeStorage.readAll();
                const authors = highlight && currentArtists();
                for (const card of container.querySelectorAll('.gallery')) {
                    const record = hide && records[getGalleryNodeId(card)];
                    card.classList.toggle('nh-explore-read', !!record && record.total > 0 && record.page >= record.total);
                    const badge = card.querySelector('.nh-related-badge');
                    if (!highlight || !matchesArtist(card, authors)) {
                        badge?.remove();
                    } else if (!badge) {
                        const mark = document.createElement('span');
                        mark.className = 'nh-related-badge';
                        mark.textContent = label('explore_same_artist', '同作者', 'Same artist');
                        mark.title = mark.textContent;
                        card.append(mark);
                    }
                }
            }

            render();
            return { container, heading, bar, render, dispose() {
                hide = highlight = false;
                render();
                bar.remove();
            } };
        }

        function refresh(root = document) {
            const id = getCurrentGalleryIdFromLocation();
            const find = selector => root?.matches?.(selector) ? root
                : root?.querySelector?.(selector) || document.querySelector(selector);
            const tags = id && find('#tags');
            const container = id && find('#related-container');
            const heading = container && container.querySelector('h2, h3');
            if (picker && (id !== galleryId || picker.tags !== tags || picker.bar.parentNode !== tags)) {
                picker.dispose();
                picker = null;
            }
            if (related && (id !== galleryId || related.container !== container || related.heading !== heading
                || related.bar.parentNode !== heading?.parentNode)) {
                related.dispose();
                related = null;
            }
            galleryId = id;
            if (tags || heading) ensureStyle();
            if (picker) picker.render();
            else if (tags) picker = mountPicker(tags);
            if (related) related.render();
            else if (heading) related = mountRelated(container, heading);
        }

        return { refresh };
    })();
