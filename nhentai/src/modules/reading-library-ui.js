    // 导航入口和面板共用同一份样式，任一入口都可以先挂载。
    function ensureReadingLibraryStyles() {
        if (typeof libraryCss === 'undefined' || document.getElementById('nh-library-style')) return;
        const style = document.createElement('style');
        style.id = 'nh-library-style';
        style.textContent = libraryCss;
        document.head.appendChild(style);
    }

    const ReadingLibraryUI = (() => {
        const hideKey = 'nh_library_hide_covers_v1';
        const tabs = ['continue', 'later', 'finished', 'bookmarks'];
        const t = key => getUIText('library_' + key);
        const readActions = {
            unread: ['library_action_start', '开始阅读', 'Start reading'],
            reading: ['library_action_continue', '继续阅读', 'Continue'],
            finished: ['library_action_reopen', '打开阅读器', 'Open reader'],
            detail: ['library_action_detail', '作品详情', 'View details']
        };
        const detailUrl = id => new URL('/g/' + id + '/', window.location.origin).href;
        let active = null;

        function readLabel(state) {
            const [key, zh, en] = readActions[ReadingMode.isEnabled() ? state : 'detail'];
            const text = getUIText(key);
            return text && text !== key ? text : getSettingsLanguage() === 'en' ? en : zh;
        }

        function element(tag, name, text) {
            const node = document.createElement(tag);
            if (name) node.className = 'nh-library-' + name;
            if (text != null) node.textContent = text;
            return node;
        }

        function button(name, label, action) {
            const node = element('button', name, label);
            node.type = 'button';
            node.onclick = action;
            return node;
        }

        function iconButton(name, label, path, action) {
            const node = button(name, null, action);
            node.title = label;
            node.setAttribute('aria-label', label);
            node.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" ' +
                'stroke="currentColor" fill="none" stroke-linejoin="round" stroke-linecap="round" ' +
                'stroke-width="1.8"><path d="' + path + '"/></svg>';
            return node;
        }

        function notify(message, error = false) {
            const toast = showToast(message, { type: error ? 'error' : 'info' });
            // 原生 dialog 在顶层，body 中的提示会被遮住。
            const dialog = document.querySelector('dialog[open]#nh-library-overlay, dialog[open]#nh-preview-modal');
            if (dialog && toast) {
                if (dialog.id === 'nh-library-overlay') toast.classList.add('nh-library-toast');
                toast.setAttribute('role', 'status');
                dialog.appendChild(toast);
            }
        }

        const localCover = /^data:image\/(?:jpeg|png|webp|gif|avif);base64,[a-z0-9+/]+={0,2}$/i;
        const galleryMeta = () => typeof GalleryMeta === 'undefined' ? null : GalleryMeta;

        // 共用校验器也接受同源路径。阅读中心只向已校验的图片 CDN 发请求。
        function cdnCover(raw, thumbnail = false) {
            const src = thumbnail && typeof normalizeBlockThumbnail === 'function'
                ? normalizeBlockThumbnail(raw)
                : typeof normalizeBlockCover === 'function' && normalizeBlockCover(raw);
            return src && /^https:\/\/[a-z0-9.-]+\.nhentai\.net\//i.test(src) ? src : '';
        }

        function snapshotCover(id) {
            try {
                return cdnCover(galleryMeta()?.snapshot?.(id)?.cover);
            } catch {
                return '';
            }
        }

        function coverGalleryId(image) {
            if (image.closest('#nh-library-overlay') || image.closest('.nh-block-panel')) return '';
            const href = image.closest('#cover') ? location.href : image.closest('a')?.getAttribute('href');
            if (!href) return '';
            try {
                const url = new URL(href, location.origin);
                if (url.origin === location.origin) return url.pathname.match(/^\/g\/([1-9]\d*)\/?$/)?.[1] || '';
            } catch {
                // 忽略宿主页上的无效链接。
            }
            return '';
        }

        function hostCover(image) {
            const id = coverGalleryId(image);
            if (!id) return;
            const gallery = image.closest('.gallery');
            const original = gallery && typeof getOriginalCoverUrl === 'function'
                ? getOriginalCoverUrl(gallery, id) : undefined;
            // 预览第一页可能没有 is-previewing。空快照也表示 img 已被替换，不能读取内页。
            if (original !== undefined) return { id, original };
            if (image.complete && image.naturalWidth && !image.closest('.is-previewing')) return { id, image };
        }

        function hostCoverUrl(cover) {
            const image = cover?.image;
            return cdnCover(image ? image.currentSrc || image.getAttribute('src') : cover?.original);
        }

        function documentCover(id) {
            for (const image of document.querySelectorAll('a[href*="/g/' + id + '"] img, #cover img')) {
                const cover = hostCover(image);
                if (cover?.id !== id) continue;
                const src = hostCoverUrl(cover);
                if (src) return src;
            }
            return '';
        }

        // 只有已解码的原图可绘制。被预览替换的封面仅保留原地址供校验。
        function loadedCovers() {
            const covers = new Map();
            for (const image of document.querySelectorAll('.gallery a.cover img, #cover img')) {
                const cover = hostCover(image);
                if (cover && (cover.image || !covers.has(cover.id))) covers.set(cover.id, cover);
            }
            return covers;
        }

        function drawCover(image, width) {
            const canvas = element('canvas');
            canvas.width = width;
            canvas.height = Math.round(width * 1.4);
            try {
                const context = canvas.getContext('2d');
                if (!context) return null;
                context.drawImage(image, 0, 0, canvas.width, canvas.height);
                return canvas;
            } catch {
                // 禁用 canvas 或页面正在切换图片时，仍显示记录和详情链接。
                return null;
            }
        }

        function summaryOf(meta) {
            const galleryId = String(meta.galleryId ?? meta.id ?? '');
            const summary = { galleryId };
            const title = typeof meta.title === 'string' ? meta.title
                : meta.title?.english || meta.title?.japanese || meta.englishTitle || meta.japaneseTitle;
            if (title) summary.title = title;
            const total = meta.total || meta.pages?.length;
            if (total) summary.total = total;
            const tags = meta.tagIds || meta.tag_ids;
            if (meta.languageIds) summary.languageIds = meta.languageIds;
            else if (Array.isArray(tags)) summary.languageIds = tags.filter(id => Object.hasOwn(LANG_LABELS, id));
            const thumbnail = typeof meta.thumbnail === 'string' ? meta.thumbnail : meta.thumbnail?.path;
            const cover = loadedCovers().get(galleryId);
            const src = (localCover.test(thumbnail) && thumbnail.length <= 2048 ? thumbnail : cdnCover(thumbnail, true))
                || hostCoverUrl(cover) || snapshotCover(galleryId);
            if (src && src.length <= 2048) summary.thumbnail = src;
            if (cover?.image && !active?.hidden) {
                try {
                    // 适配 W1 的 2048 字符上限，绝不写入截断的 base64。
                    const local = drawCover(cover.image, 48)?.toDataURL('image/jpeg', 0.55);
                    if (local?.startsWith('data:image/jpeg;base64,') && local.length <= 2048 && localCover.test(local)) {
                        summary.thumbnail = local;
                    }
                } catch {
                    // 跨域画布不可导出，保留已校验的地址。
                }
            }
            return summary;
        }

        async function recordOpen(meta) {
            if (!meta) return null;
            try {
                const saved = await ReadingLibrary.upsert(summaryOf(meta));
                if (saved && active) await refresh(active);
                return saved;
            } catch {
                notify(getUIText('storage_write_failed'), true);
                return null;
            }
        }

        async function toggleReadLater(galleryId, summary = {}) {
            try {
                const marked = await ReadingLibrary.toggleReadLater(galleryId, summaryOf({ ...summary, galleryId }));
                if (marked == null) return null;
                notify(t(marked ? 'added' : 'removed'));
                if (active) await refresh(active);
                return marked;
            } catch {
                notify(getUIText('storage_write_failed'), true);
                return null;
            }
        }

        function classify(entries, progress, session) {
            const rows = new Map(entries.map(item => [item.galleryId, { ...item, page: 0 }]));
            for (const [galleryId, saved] of Object.entries(progress)) {
                if (!validReadingId(galleryId)) continue;
                const item = rows.get(galleryId);
                rows.set(galleryId, { ...item, galleryId, ...saved });
            }
            const groups = { continue: [], later: [], finished: [] };
            for (const row of rows.values()) {
                row.time = Math.max(row.updatedAt || 0, row.lastOpenedAt || 0);
                row.state = ReadingModeStorage.getReadingState(row);
                if (row.state === 'finished') groups.finished.push(row);
                if (row.state === 'reading') groups.continue.push(row);
                if (row.readLater === true) groups.later.push({ ...row, time: row.readLaterAt || row.time });
            }
            for (const group of Object.values(groups)) group.sort((a, b) => b.time - a.time);
            session.bookmarkRows = rows;
            groups.bookmarks = bookmarkGroups(rows);
            return groups;
        }

        function relativeTime(time, formatter) {
            if (!time) return t('no_time');
            const seconds = Math.max(0, (Date.now() - time) / 1000);
            const [unit, size] = [['year', 31536000], ['month', 2592000], ['day', 86400],
                ['hour', 3600], ['minute', 60], ['second', 1]].find(([, size]) => seconds >= size) || ['second', 1];
            return formatter.format(-Math.floor(seconds / size), unit);
        }

        function coverLink(row) {
            const cover = element('a', 'cover');
            cover.href = detailUrl(row.galleryId);
            cover.tabIndex = -1;
            cover.setAttribute('aria-label', row.title || '#' + row.galleryId);
            return cover;
        }

        function concurrencyLimit() {
            const narrow = (typeof innerWidth !== 'undefined' && innerWidth <= 768)
                || (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
            return narrow ? 1 : 2;
        }

        // 每次渲染独立管理观察器、缓存读取和图片。只有失败地址跨渲染保留到弹窗关闭。
        function watchCovers(s, rows) {
            const jobs = new Map(), pending = new Set();
            // 本地解码也需随弹窗取消，但不占用 CDN 并发名额。
            const loading = new Set(), decoding = new Set();
            const remaining = () => galleryMeta()?.getRateLimitRemainingMs?.() || 0;
            let observer, wake, stopped = false, running = 0;
            s.stopCovers = () => {
                stopped = true;
                observer?.disconnect();
                clearTimeout(wake);
                pending.clear();
                jobs.clear();
                for (const image of [...loading, ...decoding]) {
                    image.onload = image.onerror = null;
                    image.removeAttribute('src');
                    image.remove();
                }
                loading.clear();
                decoding.clear();
                s.stopCovers = null;
            };

            function show(job, src, local) {
                const image = element('img');
                image.alt = '';
                image.decoding = 'async';
                image.fetchPriority = 'low';
                const inFlight = local ? decoding : loading;
                inFlight.add(image);
                const settle = ok => {
                    if (!inFlight.delete(image)) return;
                    image.onload = image.onerror = null;
                    if (!ok) {
                        image.remove();
                        s.failedCovers.add(job.row.galleryId + '\0' + src);
                        if (local) observer?.observe(job.card);
                    } else if (!local) job.frame.replaceChildren(image);
                    if (!local) finish();
                };
                image.onload = () => settle(true);
                image.onerror = () => settle(false);
                if (local) job.frame.append(image);
                image.src = src;
                if (image.complete && image.naturalWidth) settle(true);
            }

            function finish() {
                running--;
                pump();
            }

            async function load(job) {
                const { galleryId: id, thumbnail } = job.row;
                let src;
                try {
                    src = cdnCover(thumbnail, true) || documentCover(id) || snapshotCover(id)
                        || cdnCover(await galleryMeta()?.readCachedCover?.(id));
                } catch {
                    // 缓存不可用时保留占位，不查询详情。
                    src = '';
                }
                if (stopped) return;
                job.resolving = false;
                // 读缓存期间可能已滚出视口、开始限流或切到窄屏，发请求前重新检查。
                if (!job.visible) return finish();
                if (remaining() > 0 || loading.size >= concurrencyLimit()) {
                    pending.add(job);
                    return finish();
                }
                observer.unobserve(job.card);
                jobs.delete(job.card);
                if (!src || s.failedCovers.has(id + '\0' + src)) return finish();
                show(job, src, false);
            }

            function pump() {
                if (stopped) return;
                clearTimeout(wake);
                while (pending.size && running < concurrencyLimit()) {
                    const wait = remaining();
                    if (wait > 0) {
                        wake = setTimeout(pump, wait + 20);
                        return;
                    }
                    const job = pending.values().next().value;
                    pending.delete(job);
                    job.resolving = true;
                    running++;
                    void load(job);
                }
            }

            // 无法判断视口时只显示本地封面，避免长列表一次性触发整库请求。
            if (typeof IntersectionObserver !== 'undefined') {
                observer = new IntersectionObserver(entries => {
                    if (stopped) return;
                    for (const { target, isIntersecting } of entries) {
                        const job = jobs.get(target);
                        if (!job) continue;
                        job.visible = isIntersecting;
                        if (isIntersecting && !job.resolving) pending.add(job);
                        else pending.delete(job);
                    }
                    pump();
                }, { root: s.list });
            }
            for (const row of rows) {
                const card = s.cards.get(row);
                const frame = card.querySelector('.nh-library-cover');
                if (frame.children.length) continue;
                // 切换页签时复用的宿主页节点可能已在刷新后被预览替换。
                const image = s.covers.get(row.galleryId)?.image;
                const current = image && hostCover(image);
                const canvas = current?.image && current.id === row.galleryId && drawCover(current.image, 112);
                if (canvas) {
                    frame.append(canvas);
                    continue;
                }
                const job = { card, frame, row };
                if (observer) jobs.set(card, job);
                if (localCover.test(row.thumbnail) && !s.failedCovers.has(row.galleryId + '\0' + row.thumbnail)) {
                    show(job, row.thumbnail, true);
                } else observer?.observe(card);
            }
        }

        function syncBookmarks(meta, galleryId) {
            if (typeof PageBookmarks === 'undefined') return;
            const count = PageBookmarks.count(galleryId);
            let badge = meta.querySelector('.nh-library-bookmarks');
            if (!count) {
                badge?.remove();
                return;
            }
            if (!badge) {
                badge = element('span', 'bookmarks');
                badge.setAttribute('role', 'img');
                meta.append(badge);
            }
            const label = t('bookmarks_count').replace('{count}', count);
            if (badge.title === label) return;
            badge.textContent = '★ ' + count;
            badge.title = label;
            badge.setAttribute('aria-label', label);
        }

        function bookmarkGroups(rows) {
            const books = typeof PageBookmarks === 'undefined' ? {} : PageBookmarks.list?.() || {};
            return Object.entries(books).map(([galleryId, item]) => ({
                ...rows.get(galleryId), galleryId, ...item, time: item.updatedAt
            })).sort((a, b) => b.time - a.time);
        }

        function bookmarkCard(s, row) {
            const item = element('article', 'card');
            item.dataset.galleryId = row.galleryId;
            if (!s.hidden) item.append(coverLink(row));
            const info = element('div', 'info');
            const title = element('a', 'title', row.title || '#' + row.galleryId);
            title.href = detailUrl(row.galleryId);
            info.append(title, element('div', 'meta', '#' + row.galleryId + ' · ★ ' + row.pages.length));
            const editor = element('form', 'note-editor');
            editor.hidden = true;
            const field = element('input', 'note-value');
            field.maxLength = 120;
            field.placeholder = t('bookmark_note');
            field.setAttribute('aria-label', field.placeholder);
            const save = element('button', 'note-save', getUIText('btn_save'));
            save.type = 'submit';
            const cancel = button('note-cancel', getUIText('btn_cancel'), () => {
                editor.hidden = true;
                source?.focus();
            });
            editor.append(field, save, cancel);
            let page, original, source;
            editor.onsubmit = async event => {
                event.preventDefault();
                if (s.busy || !page) return;
                const current = page;
                await change(s, async () => {
                    if (!await PageBookmarks.setNote(row.galleryId, current, field.value, original)) {
                        notify(t('bookmark_changed'), true);
                    }
                });
            };
            for (const number of row.pages) {
                const note = row.notes?.[number] ?? '';
                const line = element('div', 'bookmark-line');
                const label = getUIText('reading_mode_page_number').replace('{page}', number);
                const jump = button('jump', label, () => {
                    if (!ReadingMode.isEnabled()) {
                        location.assign(detailUrl(row.galleryId) + number + '/');
                        return;
                    }
                    void launch(s, row.galleryId, jump, number);
                });
                const edit = button('edit', note || t('bookmark_note'), () => {
                    source = edit;
                    page = number;
                    field.value = original = note;
                    line.after(editor);
                    editor.hidden = false;
                    field.focus();
                });
                edit.setAttribute('aria-label', label + ' · ' + t('bookmark_note') + ' ' + note);
                line.append(jump, edit);
                info.append(line);
            }
            item.append(info);
            return item;
        }

        function card(s, row) {
            if (row.pages) return bookmarkCard(s, row);
            const { galleryId, page, total, state } = row;
            const item = element('article', 'card');
            item.dataset.galleryId = galleryId;
            if (!s.hidden) item.append(coverLink(row));
            const info = element('div', 'info');
            const title = element('a', 'title', row.title || '#' + galleryId);
            title.href = detailUrl(galleryId);
            title.title = title.textContent;
            const meta = element('div', 'meta');
            const percent = total && state !== 'unread' ? Math.min(100, Math.round(page / total * 100)) : 0;
            const progress = state === 'unread' ? t('not_started')
                : total ? page + ' / ' + total + ' · ' + percent + '%'
                : getUIText('reading_mode_page_number').replace('{page}', page);
            const time = element('time', 'time', relativeTime(row.time, s.formatter));
            if (row.time) {
                time.dateTime = new Date(row.time).toISOString();
                time.title = new Date(row.time).toLocaleString(getSettingsLanguage());
            }
            meta.append(element('span', 'pages', progress), time);
            syncBookmarks(meta, galleryId);
            const bar = element('div', 'track');
            bar.setAttribute('aria-hidden', 'true');
            const fill = element('div', 'fill');
            fill.style.width = percent + '%';
            bar.append(fill);
            info.append(title, meta, bar);
            const actions = element('div', 'actions');
            const read = button('read', readLabel(state), () => launch(s, galleryId, read));
            const mark = iconButton('mark', t(row.readLater ? 'unmark' : 'later'), 'M6 3h12v18l-6-4-6 4Z',
                () => change(s, () => toggleReadLater(galleryId, row), false));
            mark.setAttribute('aria-pressed', String(!!row.readLater));
            const remove = iconButton('remove', t('remove'), 'M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7',
                () => change(s, () => erase([row], 'single')));
            actions.append(read, mark, remove);
            item.append(info, actions);
            return item;
        }

        function matchesQuery(query) {
            const id = query.replace(/^#/, '');
            return row => !query || (id && row.galleryId.includes(id))
                || row.title?.toLowerCase().includes(query)
                || (row.notes && Object.values(row.notes).some(note => note.toLowerCase().includes(query)));
        }

        function render(s) {
            s.stopCovers?.();
            const query = s.search.value.trim().toLowerCase();
            const matches = matchesQuery(query);
            const before = document.activeElement;
            const index = Array.from(s.list.children).indexOf(before?.closest?.('.nh-library-card'));
            let visible;
            for (const tab of tabs) {
                const rows = s.groups[tab].filter(matches);
                const selected = tab === s.tab;
                const { control, count } = s.buttons[tab];
                count.textContent = String(rows.length);
                control.setAttribute('aria-selected', String(selected));
                control.tabIndex = selected ? 0 : -1;
                if (selected) visible = rows;
            }
            s.list.setAttribute('aria-labelledby', s.buttons[s.tab].control.id);
            s.pause.textContent = t(s.paused ? 'resume' : 'pause');
            s.note.hidden = !s.paused;
            s.hide.textContent = t(s.hidden ? 'show' : 'hide');
            s.hide.setAttribute('aria-pressed', String(s.hidden));
            s.clear.hidden = s.tab === 'bookmarks';
            s.clear.disabled = s.clear.hidden || !s.hasRecords;
            s.search.placeholder = t(s.tab === 'bookmarks' ? 'bookmark_search' : 'search');
            s.search.setAttribute('aria-label', s.search.placeholder);
            // 同一份记录上的搜索只重排已有节点，避免逐字重新解码封面、解析图标。
            s.list.replaceChildren(...visible.map(row => {
                if (!s.cards.has(row)) s.cards.set(row, card(s, row));
                return s.cards.get(row);
            }));
            if (!s.hidden && !s.refreshing && visible.length) watchCovers(s, visible);
            if (!visible.length) s.list.append(element('p', 'empty', t(query ? 'no_match' : 'empty')));
            if (index >= 0) {
                const next = s.list.children[Math.min(index, visible.length - 1)];
                (next?.querySelector('.' + before.className) || s.buttons[s.tab].control).focus({ preventScroll: true });
            }
        }

        async function refresh(s) {
            s.stopCovers?.();
            s.refreshing = true;
            const version = ++s.version;
            try {
                const [items, paused] = await Promise.all([
                    ReadingLibrary.getAll(), ReadingLibrary.isPaused(),
                    GMCompat.refreshValues([hideKey, READING_MODE_PROGRESS_KEY])
                ]);
                if (s !== active || version !== s.version) return;
                const progress = ReadingModeStorage.readAll();
                const hidden = GMCompat.getValue(hideKey, false);
                if (GMCompat.hasReadError(hideKey) || GMCompat.hasReadError(READING_MODE_PROGRESS_KEY)) {
                    throw new Error('Reading history unavailable');
                }
                s.groups = classify(items, progress, s);
                s.hasRecords = !!(items.length || Object.keys(progress).length);
                s.paused = paused;
                s.hidden = s.hiding || hidden === true;
                s.covers = s.hidden ? null : loadedCovers();
                s.cards = new Map();
                s.pause.disabled = s.hide.disabled = false;
                s.refreshing = false;
                render(s);
            } catch {
                if (s !== active || version !== s.version) return;
                s.stopCovers?.();
                s.refreshing = false;
                s.groups = null;
                s.cards = s.covers = null;
                for (const tab of tabs) s.buttons[tab].count.textContent = '–';
                s.pause.disabled = s.hide.disabled = s.clear.disabled = true;
                s.confirm.hidden = true;
                s.list.replaceChildren(element('p', 'empty', t('read_failed')));
            }
        }

        async function erase(rows, scope) {
            if (scope === 'all') {
                await ReadingModeStorage.erase();
                return ReadingLibrary.clear();
            }
            if (scope === 'single') {
                const id = rows[0].galleryId;
                await ReadingModeStorage.erase([id]);
                return ReadingLibrary.remove(id);
            }
            return ReadingLibrary.clearTab(rows, scope);
        }

        async function change(s, operation, reload = true) {
            if (s !== active || s.busy) return;
            s.busy = true;
            s.panel.setAttribute('aria-busy', 'true');
            try {
                await operation();
            } catch {
                notify(getUIText('storage_write_failed'), true);
            } finally {
                if (reload && active === s) await refresh(s);
                s.panel.removeAttribute('aria-busy');
                s.busy = false;
            }
        }

        async function launch(s, galleryId, control, startPage) {
            if (s.busy) return;
            const detail = detailUrl(galleryId);
            if (!ReadingMode.isEnabled()) {
                close();
                location.assign(detail);
                return;
            }
            s.busy = true;
            s.launching = true;
            const originalLabel = control.textContent;
            control.textContent = getUIText('preview_loading');
            const route = location.href;
            try {
                // 先交接滚动锁，再移除 dialog。returnFocus 不能指向即将移除的卡片。
                const opened = await ReadingMode.openGallery({ galleryId, ...(startPage ? { startPage } : {}), source: 'library', returnFocus: s.anchor });
                if (active !== s) return;
                s.launching = false;
                if (opened) {
                    close();
                    ReadingMode.overlay?.focus({ preventScroll: true });
                    OverlayScrollLock.ensurePosition();
                } else if (opened === undefined && location.href === route
                    && typeof getCurrentGalleryIdFromLocation === 'function' && getCurrentGalleryIdFromLocation() !== galleryId) {
                    // 兼容尚未放行 library 来源的阅读器。
                    close();
                    location.assign(detail);
                } else if (location.href !== route) close();
            } catch {
                if (active !== s) return;
                notify(getUIText('reading_mode_open_failed'), true);
            } finally {
                if (active === s) {
                    s.busy = s.launching = false;
                    control.textContent = originalLabel;
                }
            }
        }

        function choose(s, tab) {
            s.tab = tabs.includes(tab) ? tab : 'continue';
            s.confirm.hidden = true;
            s.list.scrollTop = 0;
            if (s.groups) render(s);
            s.buttons[s.tab].control.focus({ preventScroll: true });
        }

        function buildConfirmation(s) {
            let snapshot;
            s.confirm = element('div', 'confirm');
            s.confirm.hidden = true;
            const scope = element('select', 'scope');
            scope.setAttribute('aria-label', t('clear'));
            s.current = element('option');
            s.current.value = 'current';
            const all = element('option', null, t('all'));
            all.value = 'all';
            scope.append(s.current, all);
            const question = element('span', 'question');
            question.id = 'nh-library-question';
            question.setAttribute('role', 'status');
            scope.onchange = () => {
                question.textContent = t(scope.value === 'all' ? 'confirm_all'
                    : snapshot.tab === 'later' ? 'confirm_later' : 'confirm_progress');
            };
            const dismiss = () => {
                s.confirm.hidden = true;
                s.clear.focus();
            };
            const cancel = button('cancel', getUIText('btn_cancel'), dismiss);
            const confirm = button('accept', t('confirm'), () => {
                if (s.busy || !s.groups || s.confirm.hidden) return;
                const { tab, entries } = snapshot;
                dismiss();
                return change(s, () => erase(entries, scope.value === 'all' ? 'all' : tab));
            });
            confirm.setAttribute('aria-describedby', question.id);
            s.confirm.append(scope, question, cancel, confirm);
            s.clear = button('clear', t('clear'), () => {
                if (s.busy || !s.groups || s.tab === 'bookmarks') return;
                if (!s.confirm.hidden) return dismiss();
                // 返回窗口时 focus 会刷新分组，不能把新出现的条目加入已经显示的确认范围。
                const tab = s.tab;
                const entries = s.groups[tab].map(({ galleryId: id, updatedAt, page, total, lastOpenedAt, readLaterAt }) =>
                    ({ id, updatedAt, page, total, lastOpenedAt, readLaterAt }));
                snapshot = { tab, entries };
                s.current.disabled = !entries.length;
                s.current.textContent = t('current').replace('{tab}', t(tab)).replace('{count}', entries.length);
                scope.value = s.current.disabled ? 'all' : 'current';
                scope.onchange();
                s.confirm.hidden = false;
                scope.focus();
            });
        }

        function build(s) {
            s.root = element('dialog');
            s.root.id = 'nh-library-overlay';
            s.root.setAttribute('aria-labelledby', 'nh-library-heading');
            s.root.setAttribute('data-sveltekit-preload-data', 'off');
            s.root.setAttribute('data-sveltekit-preload-code', 'off');
            s.panel = element('div', 'panel');
            const header = element('div', 'header');
            const heading = element('h2', 'heading', t('title'));
            heading.id = 'nh-library-heading';
            header.append(heading, iconButton('close', getUIText('reading_mode_dismiss'), 'M5 5l14 14M19 5 5 19', close));
            const tools = element('div', 'tools');
            s.search = element('input', 'search');
            s.search.type = 'search';
            s.search.autocomplete = 'off';
            s.search.placeholder = t('search');
            s.search.setAttribute('aria-label', t('search'));
            s.search.oninput = () => {
                s.confirm.hidden = true;
                s.list.scrollTop = 0;
                if (s.groups) render(s);
            };
            s.pause = button('pause', t('pause'), () => change(s, () => ReadingLibrary.setPaused(!s.paused)));
            s.note = element('div', 'note', t('paused'));
            s.note.hidden = true;
            s.hide = button('hide', t('hide'), () => change(s, async () => {
                const hidden = !s.hidden;
                if (hidden) {
                    // 在异步写入偏好前立即撤下封面，写入失败由 refresh 回读实际值。
                    s.hiding = s.hidden = true;
                    s.covers = null;
                    s.cards.clear();
                    render(s);
                }
                try {
                    const ok = await GMCompat.updateValue(hideKey, () => hidden);
                    if (!ok) throw new Error('Cover preference write failed');
                } finally {
                    s.hiding = false;
                }
            }));
            buildConfirmation(s);
            s.pause.disabled = s.hide.disabled = s.clear.disabled = true;
            tools.append(s.search, s.pause, s.hide, s.clear);
            const strip = element('div', 'tabs');
            strip.setAttribute('role', 'tablist');
            strip.setAttribute('aria-label', t('title'));
            for (const tab of tabs) {
                const control = button('tab', t(tab), () => choose(s, tab));
                control.id = 'nh-library-tab-' + tab;
                control.setAttribute('role', 'tab');
                control.setAttribute('aria-controls', 'nh-library-list');
                const count = element('span', 'count', '–');
                control.append(count);
                strip.append(control);
                s.buttons[tab] = { control, count };
            }
            strip.onkeydown = event => {
                const index = tabs.indexOf(s.tab);
                const next = { ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
                if (next == null) return;
                event.preventDefault();
                choose(s, tabs[next]);
            };
            s.list = element('div', 'list');
            s.list.id = 'nh-library-list';
            s.list.setAttribute('role', 'tabpanel');
            s.list.append(element('p', 'empty', getUIText('preview_loading')));
            s.panel.append(header, tools, s.note, s.confirm, strip, s.list);
            s.root.append(s.panel);
            s.root.onclick = event => {
                if (event.target === s.root) return close();
                // 站内路由可能保留 body，新标签页打开时则保留当前阅读中心。
                if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey
                    && event.target.closest('a[href]')) close();
            };
            s.root.oncancel = event => { event.preventDefault(); close(); };
            s.root.addEventListener('close', () => cleanup(s), { once: true });
            s.root.onkeydown = event => {
                if (event.isComposing) return;
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    close();
                } else if (event.key === 'Tab') trapModalTab(event, s.root);
            };
        }

        function close() {
            if (active) cleanup(active);
        }

        function cleanup(s) {
            // close 事件可以晚于下一次 open，旧 dialog 不得释放新实例持有的锁。
            if (active !== s) return;
            active = null;
            s.stopCovers?.();
            window.removeEventListener('focus', s.onFocus);
            try {
                s.unsubscribeProgress?.();
                s.unsubscribeLibrary?.();
                s.unsubscribeBookmarks?.();
                if (s.launching && ReadingMode.pendingOpen?.source === 'library') ReadingMode.cancelOpen();
                if (s.root.open) s.root.close?.();
                s.root.remove();
                const trigger = s.anchor?.isConnected ? s.anchor : document.getElementById('nh-library-nav-btn');
                trigger?.focus({ preventScroll: true });
            } finally {
                OverlayScrollLock.release('library');
            }
        }

        async function open(initialTab = 'continue', trigger = document.activeElement) {
            const tab = initialTab === 'readLater' ? 'later' : initialTab;
            if (active?.root.open === false) cleanup(active);
            if (active) {
                choose(active, tab);
                return refresh(active);
            }
            ensureReadingLibraryStyles();
            const anchor = trigger || document.getElementById('nh-library-nav-btn');
            const s = { anchor, version: 0, buttons: {}, failedCovers: new Set(),
                formatter: new Intl.RelativeTimeFormat(getSettingsLanguage()) };
            build(s);
            active = s;
            s.onFocus = () => { if (active === s && !s.busy) void refresh(s); };
            try {
                OverlayScrollLock.acquire('library', { anchor });
                document.body.appendChild(s.root);
                if (s.root.showModal) s.root.showModal();
                else s.root.setAttribute('open', '');
                choose(s, tab);
                OverlayScrollLock.ensurePosition();
                window.addEventListener('focus', s.onFocus);
                const refreshReading = () => active === s && s.groups !== undefined && refresh(s);
                s.unsubscribeProgress = ReadingModeStorage.subscribe(refreshReading);
                s.unsubscribeLibrary = ReadingLibrary.subscribe(refreshReading);
                if (typeof PageBookmarks !== 'undefined') {
                    // 只更新已有卡片的角标，包含被搜索或页签暂时隐藏的卡片。保留焦点和封面。
                    s.unsubscribeBookmarks = PageBookmarks.subscribe(() => {
                        if (active !== s || !s.cards) return;
                        if (s.busy && s.tab === 'bookmarks') return;
                    for (const row of s.groups.bookmarks) s.cards.delete(row);
                    s.groups.bookmarks = bookmarkGroups(s.bookmarkRows);
                    if (s.tab === 'bookmarks') {
                        render(s);
                        return;
                    }
                    const query = s.search.value.trim().toLowerCase();
                    s.buttons.bookmarks.count.textContent = String(s.groups.bookmarks.filter(matchesQuery(query)).length);
                    for (const [row, item] of s.cards) {
                            syncBookmarks(item.querySelector('.nh-library-meta'), row.galleryId);
                        }
                    });
                    void PageBookmarks.refresh().catch(error => console.warn('[nHentai Pro] Bookmark refresh failed', error));
                }
                await refresh(s);
            } catch (error) {
                cleanup(s);
                throw error;
            }
        }

        return { open, close, isOpen: () => !!active, recordOpen, toggleReadLater };
    })();
