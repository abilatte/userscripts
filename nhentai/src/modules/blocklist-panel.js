    // 设置只持有面板会话和模糊开关。恢复、导入由单本黑名单独立提交。
    const BlocklistPanel = (() => {
        const PAGE_SIZE = 24;
        let mounted;

        const fallback = {
            blocklist_tab_title: ['单本黑名单', 'Blocked galleries'],
            blocklist_blur_covers: ['模糊封面', 'Blur covers'],
            blocklist_sync_local: ['本地保存', 'Saved locally'],
            blocklist_sync_configure: ['配置云同步', 'Set up cloud sync'],
            blocklist_search_placeholder: ['搜索标题或 ID', 'Search title or ID'],
            blocklist_sort_recent: ['最近拉黑', 'Recently blocked'],
            blocklist_sort_title: ['按标题', 'Title'],
            blocklist_multiselect: ['多选', 'Select'],
            blocklist_select_page: ['全选本页', 'Select page'],
            blocklist_clear_selection: ['取消选择', 'Deselect all'],
            blocklist_restore_selected: ['恢复所选 ({count})', 'Restore selected ({count})'],
            blocklist_more_actions: ['更多操作', 'More actions'],
            blocklist_reveal_toggle: ['临时显示已拉黑', 'Temporarily show blocked galleries'],
            blocklist_export: ['导出 JSON', 'Export JSON'],
            blocklist_import: ['合并导入', 'Merge import'],
            blocklist_clear_all: ['清空全部', 'Clear all'],
            blocklist_immediate_hint: ['恢复和导入会立即生效', 'Restores and imports take effect immediately'],
            blocklist_restore: ['恢复', 'Restore'],
            blocklist_detail: ['详情', 'Details'],
            blocklist_no_cover: ['暂无封面', 'No cover'],
            blocklist_empty: ['还没有拉黑任何作品', 'No galleries blocked yet'],
            blocklist_empty_search: ['没有匹配的作品', 'No matching galleries'],
            blocklist_read_error: ['读取失败，请重试', 'Could not read the blocklist. Try again.'],
            blocklist_retry: ['重试', 'Retry'],
            blocklist_clear_confirm_title: ['确定恢复全部 {count} 本作品？', 'Restore all {count} galleries?'],
            blocklist_clear_confirm_desc: ['包括当前搜索结果之外的作品，此操作无法撤销。', 'This includes galleries outside your search. This cannot be undone.'],
            blocklist_clear_confirm_btn: ['确认清空 {count} 本', 'Clear {count} galleries'],
            blocklist_prev_page: ['上一页', 'Previous'],
            blocklist_next_page: ['下一页', 'Next'],
            blocklist_page_status: ['{page} / {total}', '{page} / {total}'],
            blocklist_restored_toast: ['已恢复 {count} 本作品', 'Restored {count}'],
            blocklist_cleared_toast: ['已从黑名单恢复 {count} 本作品', 'Removed {count} from the blocklist'],
            blocklist_import_success: ['已合并 {count} 本作品', 'Merged {count}'],
            blocklist_import_failed: ['导入失败，请检查文件和存储。', 'Import failed. Check the file and storage.'],
            blocklist_write_failed: ['保存失败，请重试', 'Could not save. Try again.'],
            blocklist_export_failed: ['导出失败，请重试', 'Export failed. Try again.']
        };

        function element(tag, className, text) {
            const node = document.createElement(tag);
            if (className) node.className = className;
            if (text != null) node.textContent = text;
            return node;
        }

        function scrollParent(root) {
            const body = root.closest('.nh-modal-body');
            if (body) return body;
            for (let el = root; el; el = el.parentElement) {
                if (/^(auto|scroll)$/.test(getComputedStyle(el).overflowY)) return el;
            }
            return document.scrollingElement;
        }

        // 只读宿主页已经加载好的封面，不复制原节点的 srcset、事件或预览状态。
        function documentCover(id) {
            for (const img of document.querySelectorAll('a[href*="/g/' + id + '"] img, #cover img')) {
                if (!img.complete || !img.naturalWidth || img.closest('.nh-block-panel, .is-previewing')) continue;
                const href = img.closest('#cover') ? location.href : img.closest('a').getAttribute('href');
                let url;
                try { url = new URL(href, location.origin); } catch { continue; }
                if (url.origin !== location.origin || url.pathname.replace(/\/$/, '') !== '/g/' + id) continue;
                // 第一张内页也可能已替换封面，但尚未带上 is-previewing。
                const gallery = img.closest('.gallery');
                const original = gallery && typeof getOriginalCoverUrl === 'function'
                    ? getOriginalCoverUrl(gallery, id) : undefined;
                const src = normalizeBlockCover(original ?? (img.currentSrc || img.src));
                if (src) return src;
            }
            return '';
        }

        function coverQueue(session, scroller) {
            // 只记本次设置会话里加载失败的具体地址。缓存命中不能绕过下次的有效期和隐私检查。
            const failedCovers = session.failedCovers ??= new Set();
            const pending = new Set();
            const loading = new Set();
            let generation = 0, observer, wake;

            function stop() {
                generation++;
                observer?.disconnect();
                clearTimeout(wake);
                pending.clear();
                for (const image of loading) {
                    image.onload = image.onerror = null;
                    image.removeAttribute('src');
                }
                loading.clear();
            }

            function watch(cards) {
                if (!cards.size) return;
                const version = generation;
                let running = 0;

                function pump() {
                    if (version !== generation) return;
                    clearTimeout(wake);
                    const limit = innerWidth <= 768 || matchMedia('(pointer: coarse)').matches ? 1 : 2;
                    while (pending.size && running < limit) {
                        const wait = GalleryMeta.getRateLimitRemainingMs();
                        if (wait > 0) {
                            wake = setTimeout(pump, wait + 20);
                            return;
                        }
                        const job = pending.values().next().value;
                        pending.delete(job);
                        observer?.unobserve(job.card);
                        running++;
                        void load(job);
                    }
                }

                async function load(job) {
                    const { id, cover } = job.item;
                    let src;
                    const finish = () => {
                        running--;
                        pump();
                    };
                    try {
                        src = normalizeBlockCover(cover) || documentCover(id)
                            || normalizeBlockCover(GalleryMeta.snapshot(id)?.cover)
                            || normalizeBlockCover(await GalleryMeta.readCachedCover(id));
                    } catch {
                        // 本地缓存不可用时保留占位，不转向详情接口。
                        src = '';
                    }
                    if (version !== generation) return;
                    const key = id + '\0' + src;
                    if (!src || failedCovers.has(key)) return finish();
                    // 异步查缓存期间，宿主页可能刚进入限流。
                    if (GalleryMeta.getRateLimitRemainingMs() > 0) {
                        pending.add(job);
                        return finish();
                    }
                    const image = element('img');
                    image.alt = '';
                    image.decoding = 'async';
                    image.fetchPriority = 'low';
                    loading.add(image);
                    const settle = ok => {
                        if (version !== generation || !loading.delete(image)) return;
                        image.onload = image.onerror = null;
                        if (ok) job.frame.replaceChildren(image);
                        else failedCovers.add(key);
                        finish();
                    };
                    image.onload = () => settle(true);
                    image.onerror = () => settle(false);
                    image.src = src;
                    if (image.complete && image.naturalWidth) settle(true);
                }

                if (typeof IntersectionObserver !== 'undefined') {
                    observer = new IntersectionObserver(entries => {
                        if (version !== generation) return;
                        for (const { target, isIntersecting } of entries) {
                            const job = cards.get(target);
                            if (isIntersecting) pending.add(job);
                            else pending.delete(job);
                        }
                        pump();
                    }, { root: scroller });
                }
                for (const job of cards.values()) {
                    if (job.frame.querySelector('img')) continue;
                    if (observer) observer.observe(job.card);
                    else pending.add(job);
                }
                pump();
            }
            return { watch, stop };
        }

        function mount(root, { session = {}, t, getBlur, refreshBlur, setBlur, onOpenSyncConfig, syncDirtyMessage }) {
            mounted?.destroy();
            Styles.appendStyleText('feature-blocklist', blocklistCss);
            session.query ??= '';
            session.sort ??= 'recent';
            session.page ??= 1;
            session.scrollTop ??= 0;
            session.moreOpen ??= false;
            session.multiSelect ??= false;
            const selected = session.selectedIds ??= new Set();
            const sample = t('blocklist_restore', {});
            const en = sample && sample !== 'blocklist_restore' ? !/[\u3400-\u9fff]/.test(sample)
                : typeof getSettingsLanguage === 'function' && getSettingsLanguage() === 'en';
            const locale = en ? 'en-US' : 'zh-CN';
            const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'short' });
            // 切换设置语言不应改变当前页的排序和勾选位置。
            const titles = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
            function tr(key, vars = {}) {
                const value = t(key, vars);
                const text = value && value !== key ? value : fallback[key][en ? 1 : 0];
                return text.replace(/\{(\w+)\}/g, (token, name) => vars[name] ?? token);
            }

            const scroller = scrollParent(root);
            const covers = coverQueue(session, scroller);
            const events = new AbortController();
            const on = (node, type, callback) => node.addEventListener(type, callback, { signal: events.signal });
            let active = false, reading = false, readFailed = false, busy = false;
            let composing = false, searchTimer, snapshot;
            let cards = new Map();

            function button(name, label, action) {
                const node = element('button', 'nh-block-' + name, label);
                node.type = 'button';
                if (action) on(node, 'click', action);
                return node;
            }

            function toggle(name, title, checked, change) {
                const label = element('label', 'nh-block-switch nh-block-' + name, title);
                const track = element('span', 'nh-switch');
                const input = element('input');
                input.type = 'checkbox';
                input.setAttribute('role', 'switch');
                input.checked = checked;
                on(input, 'change', () => change(input.checked));
                track.append(input, element('span', 'nh-slider'));
                label.append(track);
                return { label, input };
            }

            root.classList.add('nh-block-panel');
            const head = element('div', 'nh-block-head');
            const heading = element('h4', 'nh-block-heading');
            const blur = toggle('blur', tr('blocklist_blur_covers'), getBlur(), async enabled => {
                try {
                    await setBlur(enabled);
                } finally {
                    syncBlur();
                }
            });
            function syncBlur() {
                if (events.signal.aborted) return;
                blur.input.checked = getBlur();
                root.classList.toggle('is-cover-blurred', blur.input.checked);
            }
            function syncVisibleBlur() {
                if (!document.hidden) syncBlur();
            }
            session.compact ??= typeof matchMedia === 'function' && matchMedia('(max-width: 650px)').matches;
            const compact = button('compact', en ? 'Compact' : '紧凑', () => {
                session.compact = !session.compact;
                syncLayout();
            });
            function syncLayout() {
                root.classList.toggle('nh-compact', session.compact);
                compact.setAttribute('aria-pressed', String(session.compact));
            }
            syncLayout();
            head.append(heading, compact, blur.label);

            const sync = typeof GitHubSync !== 'undefined' ? GitHubSync : null;
            const syncBar = element('div', 'nh-block-sync');
            const syncStatus = element('span', 'nh-sync-status');
            syncStatus.setAttribute('role', 'status');
            syncStatus.setAttribute('aria-live', 'polite');
            const syncAction = button('sync-action', '', syncBlocklist);
            syncBar.append(syncStatus, syncAction);
            let syncing = false, syncError = '';

            // 只使用黑名单文件的状态。个人数据的待上传条数和错误不影响本栏。
            function updateSync() {
                if (events.signal.aborted) return;
                const state = sync?.getStatus('blocklist');
                const enabled = state?.enabled && state.configured && Config.get('githubSync')?.syncBlocklist;
                const hint = enabled && syncDirtyMessage?.();
                const label = enabled ? t('gh_sync_now') : tr('blocklist_sync_configure');
                if (syncAction.textContent !== label) syncAction.textContent = label;
                syncAction.disabled = enabled ? syncing || state.busy || !!hint : !onOpenSyncConfig;
                if (!enabled) {
                    setGitHubSyncMessage(syncStatus, tr('blocklist_sync_local'), 'local');
                } else if (hint) {
                    setGitHubSyncMessage(syncStatus, hint);
                } else {
                    const file = state.files.blocklist;
                    renderGitHubSyncStatus(syncStatus, t, {
                        ...file, busy: syncing || state.busy, lastError: syncError || state.lastError
                    });
                }
                syncStatus.title = syncStatus.textContent;
                return enabled;
            }

            async function syncBlocklist() {
                if (events.signal.aborted) return;
                if (!updateSync()) return onOpenSyncConfig?.();
                if (syncAction.disabled) return;
                syncing = true;
                syncError = '';
                updateSync();
                try {
                    const result = await sync.run({
                        force: true, files: ['blocklist'], expectedConfig: Config.get('githubSync')
                    });
                    if (!result.ok) syncError = result.errorCode || 'unknown';
                } catch {
                    syncError = 'NETWORK';
                } finally {
                    syncing = false;
                    updateSync();
                }
            }

            const tools = element('div', 'nh-block-toolbar');
            const search = element('input', 'nh-block-search');
            search.type = 'search';
            search.placeholder = tr('blocklist_search_placeholder');
            search.setAttribute('aria-label', search.placeholder);
            search.value = session.query;
            const sort = element('select', 'nh-block-sort');
            sort.setAttribute('aria-label', en ? 'Sort by' : '排序');
            sort.add(new Option(tr('blocklist_sort_recent'), 'recent'));
            sort.add(new Option(tr('blocklist_sort_title'), 'title'));
            sort.value = session.sort;
            const multi = button('multi', tr('blocklist_multiselect'), () => {
                session.multiSelect = !session.multiSelect;
                if (!session.multiSelect) selected.clear();
                syncSelection();
            });
            const more = button('more', tr('blocklist_more_actions').replace(/\s*[⌄▾]$/, ''), () => {
                session.moreOpen = !session.moreOpen;
                cancelConfirm();
                syncMore();
            });
            tools.append(search, sort, multi, more);

            const batch = element('div', 'nh-block-batch');
            const selectPage = button('select-page', tr('blocklist_select_page'), () => {
                for (const { item } of cards.values()) selected.add(item.id);
                syncSelection();
            });
            const deselect = button('deselect', tr('blocklist_clear_selection'), () => {
                selected.clear();
                syncSelection();
            });
            const bulk = button('bulk', '', () => restore([...selected]));
            batch.append(selectPage, deselect, bulk);

            const actions = element('div', 'nh-block-actions');
            actions.id = 'nh-block-actions';
            more.setAttribute('aria-controls', actions.id);
            const reveal = toggle('reveal', tr('blocklist_reveal_toggle'), GalleryBlocklist.isRevealed(),
                enabled => GalleryBlocklist.setReveal(enabled));
            function syncReveal() {
                reveal.input.disabled = !GalleryBlocklist.isRevealed() && !(typeof GalleryFilters !== 'undefined' && GalleryFilters.canReveal
                    ? GalleryFilters.canReveal() : document.querySelector('.gallery.nh-gallery-blocked'));
                reveal.input.checked = GalleryBlocklist.isRevealed();
            }
            const file = element('input');
            file.type = 'file';
            file.accept = '.json,application/json';
            file.hidden = true;
            const download = button('export', tr('blocklist_export'), exportJson);
            const upload = button('import', tr('blocklist_import'), () => file.click());
            const clear = button('clear', tr('blocklist_clear_all'), askClear);
            actions.append(reveal.label, download, upload, file, clear);
            function syncMore() {
                actions.hidden = !session.moreOpen;
                more.setAttribute('aria-expanded', String(session.moreOpen));
                if (session.moreOpen) syncReveal();
            }

            const confirm = element('div', 'nh-block-confirm');
            confirm.hidden = true;
            const question = element('strong');
            const description = element('div', '', tr('blocklist_clear_confirm_desc'));
            question.id = 'nh-block-clear-question';
            description.id = 'nh-block-clear-desc';
            confirm.setAttribute('role', 'group');
            confirm.setAttribute('aria-labelledby', question.id);
            const cancel = button('cancel', en ? 'Cancel' : '取消', cancelConfirm);
            cancel.setAttribute('aria-describedby', description.id);
            const accept = button('accept', '', () => {
                if (!snapshot) return;
                const targets = snapshot;
                cancelConfirm();
                void commit(() => GalleryBlocklist.restoreMatching(targets), 'blocklist_cleared_toast');
            });
            confirm.append(question, description, cancel, accept);

            function askClear() {
                if (!active || snapshot || busy || reading || readFailed) return;
                snapshot = GalleryBlocklist.list().map(({ id, blockedAt }) => ({ id, blockedAt }));
                const vars = { count: snapshot.length };
                question.textContent = tr('blocklist_clear_confirm_title', vars);
                accept.textContent = tr('blocklist_clear_confirm_btn', vars);
                confirm.hidden = false;
                cancel.focus();
            }

            function cancelConfirm() {
                if (!snapshot) return false;
                snapshot = null;
                if (active && confirm.contains(document.activeElement)) clear.focus({ preventScroll: true });
                confirm.hidden = true;
                return true;
            }

            const info = element('div', 'nh-block-info');
            const summary = element('span', 'nh-block-summary');
            summary.setAttribute('role', 'status');
            info.append(element('span', '', tr('blocklist_immediate_hint')), summary);
            const grid = element('div', 'nh-block-grid');
            const empty = element('div', 'nh-block-empty');
            const message = element('span');
            message.setAttribute('role', 'status');
            const retry = button('retry', tr('blocklist_retry'), refresh);
            empty.append(message, retry);
            const pager = element('div', 'nh-block-pager');
            const prev = button('prev', tr('blocklist_prev_page').replace(/^‹\s*/, ''), () => go(session.page - 1));
            const next = button('next', tr('blocklist_next_page').replace(/\s*›$/, ''), () => go(session.page + 1));
            const status = element('span', 'nh-block-page-status');
            const jump = element('input', 'nh-block-jump');
            jump.type = 'number';
            jump.inputMode = 'numeric';
            jump.min = '1';
            jump.placeholder = en ? 'Page' : '页码';
            jump.setAttribute('aria-label', en ? 'Go to page' : '跳转到页码');
            pager.append(prev, status, next, jump);
            syncMore();
            empty.hidden = pager.hidden = batch.hidden = true;
            root.replaceChildren(head, syncBar, tools, actions, confirm, info, grid, empty, pager, batch);

            function makeCard(item, previous) {
                const { id, title, blockedAt } = item;
                const name = title || '#' + id;
                const card = element('article', 'nh-block-card');
                card.dataset.id = id;
                const href = new URL('/g/' + id + '/', location.origin).href;
                function link(cls, label) {
                    const a = element('a', 'nh-block-' + cls, label);
                    a.href = href;
                    a.target = '_blank';
                    a.rel = 'noopener noreferrer';
                    a.setAttribute('data-sveltekit-preload-data', 'off');
                    return a;
                }
                const art = element('div', 'nh-block-art');
                const frame = link('cover');
                frame.setAttribute('aria-label', name);
                // 仅复用记录自带的封面。来自宿主页、快照或 IndexedDB 的图片需要重新校验。
                const image = item.cover && previous?.item.cover === item.cover && previous.frame.querySelector('img');
                if (image) frame.append(image);
                else frame.append(element('strong', '', '#' + id), element('span', '', tr('blocklist_no_cover')));
                const pick = element('label', 'nh-block-pick');
                const checkbox = element('input');
                checkbox.type = 'checkbox';
                checkbox.setAttribute('aria-label', name);
                pick.append(checkbox);
                art.append(frame, pick);
                const caption = link('title', name);
                caption.title = name;
                const meta = element('div', 'nh-block-meta');
                meta.append(element('span', '', '#' + id), element('span', '', dates.format(blockedAt)));
                const row = element('div', 'nh-block-row');
                const single = button('restore', tr('blocklist_restore'));
                single.setAttribute('aria-label', tr('blocklist_restore') + ' ' + name);
                row.append(single, link('detail', tr('blocklist_detail').replace(/\s*↗$/, '')));
                card.append(art, caption, meta, row);
                cards.set(card, { card, item, frame, pick, checkbox, single });
                return card;
            }

            function syncSelection() {
                multi.setAttribute('aria-pressed', String(session.multiSelect));
                batch.hidden = !session.multiSelect;
                selectPage.disabled = !cards.size;
                deselect.disabled = !selected.size;
                bulk.disabled = busy || readFailed || !selected.size;
                bulk.textContent = tr('blocklist_restore_selected', { count: selected.size });
                for (const { card, item, pick, checkbox, single } of cards.values()) {
                    pick.hidden = !session.multiSelect;
                    checkbox.checked = selected.has(item.id);
                    card.classList.toggle('is-selected', session.multiSelect && checkbox.checked);
                    single.disabled = busy;
                }
            }

            function render() {
                if (!active || reading) return;
                syncBlur();
                syncReveal();
                covers.stop();
                readFailed = !!GalleryBlocklist.getReadError() || readFailed;
                if (readFailed) cancelConfirm();
                const records = readFailed ? [] : GalleryBlocklist.list();
                const total = records.length;
                const label = tr('blocklist_tab_title', { count: total });
                heading.textContent = readFailed || label.includes(String(total)) ? label : label + ' · ' + total;
                clear.disabled = download.disabled = busy || !total;
                upload.disabled = busy || readFailed;
                if (!readFailed) {
                    for (const id of selected) if (!GalleryBlocklist.has(id)) selected.delete(id);
                }

                const query = session.query.trim().toLowerCase();
                const idQuery = query.replace(/^#(?=\d)/, '');
                const matches = records.filter(item => !query || String(item.id).includes(idQuery)
                    || item.title?.toLowerCase().includes(query));
                matches.sort(session.sort === 'title'
                    ? (a, b) => titles.compare(a.title || '', b.title || '')
                    : (a, b) => b.blockedAt - a.blockedAt);
                const count = matches.length;
                const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
                const page = session.page = Math.max(1, Math.min(session.page, pages));
                const offset = (page - 1) * PAGE_SIZE;
                const previous = new Map([...cards.values()].map(job => [job.item.id, job]));
                cards = new Map();
                grid.replaceChildren(...matches.slice(offset, offset + PAGE_SIZE).map(item => makeCard(item, previous.get(item.id))));
                grid.hidden = false;
                syncSelection();
                empty.hidden = !!count;
                retry.hidden = !readFailed;
                message.textContent = count ? '' : tr(readFailed ? 'blocklist_read_error'
                    : total ? 'blocklist_empty_search' : 'blocklist_empty');
                summary.textContent = readFailed ? '' : en ? count + (count === 1 ? ' result' : ' results') : '共 ' + count + ' 本';
                pager.hidden = !count;
                prev.disabled = page === 1;
                next.disabled = page === pages;
                status.textContent = tr('blocklist_page_status', { page, total: pages });
                jump.hidden = pages <= 2;
                jump.max = String(pages);
                jump.value = '';
                scroller.scrollTop = session.scrollTop;
                covers.watch(cards);
            }

            function go(page) {
                if (!Number.isSafeInteger(page)) return;
                session.page = page;
                session.scrollTop = 0;
                render();
                grid.querySelector('.nh-block-cover')?.focus({ preventScroll: true });
            }
            on(jump, 'change', () => go(jump.valueAsNumber));
            on(jump, 'keydown', event => {
                if (event.key === 'Enter') {
                    event.preventDefault();
                    go(jump.valueAsNumber);
                }
            });
            on(scroller, 'scroll', () => {
                if (active && !reading) session.scrollTop = scroller.scrollTop;
            });
            function searchChanged(event) {
                cancelConfirm();
                clearTimeout(searchTimer);
                if (composing || event.isComposing) return;
                searchTimer = setTimeout(() => {
                    session.query = search.value;
                    session.page = 1;
                    session.scrollTop = 0;
                    render();
                }, 120);
            }
            on(search, 'compositionstart', event => { composing = true; searchChanged(event); });
            on(search, 'compositionend', event => { composing = false; searchChanged(event); });
            on(search, 'input', searchChanged);
            on(sort, 'change', () => {
                session.sort = sort.value;
                session.page = 1;
                session.scrollTop = 0;
                render();
            });
            on(grid, 'change', event => {
                const job = cards.get(event.target.closest('.nh-block-card'));
                if (!job || event.target !== job.checkbox) return;
                if (job.checkbox.checked) selected.add(job.item.id);
                else selected.delete(job.item.id);
                syncSelection();
            });
            on(grid, 'click', event => {
                const job = cards.get(event.target.closest('.nh-block-card'));
                if (job && event.target === job.single) restore([job.item.id], [...cards.keys()].indexOf(job.card));
            });

            async function exportJson() {
                try {
                    const data = await GalleryBlocklist.exportData();
                    if (events.signal.aborted) return;
                    const link = element('a');
                    link.download = 'nh-blocked-galleries.json';
                    link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
                    try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(link.href), 1000); }
                } catch {
                    if (active) showToast(tr('blocklist_export_failed'), { type: 'error' });
                }
            }

            on(file, 'change', () => {
                const input = file.files?.[0];
                file.value = '';
                if (!input) return;
                void commit(async () => {
                    const data = JSON.parse(await input.text());
                    if (events.signal.aborted || !data || typeof data !== 'object' || !Object.keys(data).length) return false;
                    return GalleryBlocklist.merge(data);
                }, 'blocklist_import_success', 'blocklist_import_failed');
            });

            function restore(ids, index) {
                void commit(() => GalleryBlocklist.restore(ids), 'blocklist_restored_toast', 'blocklist_write_failed', index);
            }

            async function commit(write, success, failure = 'blocklist_write_failed', index) {
                if (!active || busy || reading || readFailed) return;
                cancelConfirm();
                const focused = document.activeElement;
                busy = clear.disabled = download.disabled = upload.disabled = true;
                syncSelection();
                let result;
                try {
                    result = await write();
                } catch {
                    result = false;
                }
                busy = false;
                if (!active) return;
                // 合并返回写入条数，恢复返回实际匹配的数量（可能同时有其他标签页写入）。
                const ok = typeof result === 'number' || result?.ok === true;
                const count = typeof result === 'number' ? result : result?.restoredCount ?? 0;
                session.scrollTop = scroller.scrollTop;
                render();
                if (index != null && (focused === document.activeElement || document.activeElement === document.body)) {
                    const neighbor = grid.children[Math.min(index, cards.size - 1)];
                    (cards.get(neighbor)?.single || search).focus({ preventScroll: true });
                }
                showToast(tr(ok ? success : failure, { count }), { type: ok ? 'info' : 'error' });
            }

            async function refresh() {
                if (reading || !active) return;
                reading = retry.disabled = true;
                try {
                    const [ok] = await Promise.all([GalleryBlocklist.refresh(), refreshBlur?.()]);
                    readFailed = ok === false;
                } catch {
                    readFailed = true;
                }
                reading = retry.disabled = false;
                render();
            }

            const unsubscribe = GalleryBlocklist.subscribe(() => {
                if (!active || busy || reading) return;
                readFailed = false;
                session.scrollTop = scroller.scrollTop;
                render();
            });
            const unsubscribeSync = sync?.subscribe(() => {
                syncError = '';
                updateSync();
            });

            function activate() {
                if (events.signal.aborted) return;
                updateSync();
                syncBlur();
                syncReveal();
                if (active) return;
                active = true;
                // 同步 GM 可能没有变更通知，getBlur() 会单独回读模糊偏好。
                window.addEventListener('focus', syncBlur);
                document.addEventListener('visibilitychange', syncVisibleBlur);
                return refresh();
            }

            function deactivate() {
                if (!active) return;
                active = false;
                window.removeEventListener('focus', syncBlur);
                document.removeEventListener('visibilitychange', syncVisibleBlur);
                if (!reading && root.getClientRects().length) session.scrollTop = scroller.scrollTop;
                clearTimeout(searchTimer);
                composing = false;
                if (session.query !== search.value) {
                    session.query = search.value;
                    session.page = 1;
                    session.scrollTop = 0;
                }
                cancelConfirm();
                covers.stop();
                // 下次激活等模糊偏好回读后再显示网格，避免旧图在 GM4 回读期间短暂露出。
                grid.hidden = true;
                for (const { item, frame } of cards.values()) {
                    if (!item.cover) frame.querySelector('img')?.remove();
                }
            }

            function destroy() {
                if (events.signal.aborted) return;
                deactivate();
                events.abort();
                unsubscribeSync?.();
                unsubscribe();
                cards.clear();
                root.replaceChildren();
                root.classList.remove('nh-block-panel', 'is-cover-blurred', 'nh-compact');
                mounted = null;
            }

            mounted = { activate, deactivate, destroy, cancelConfirm, syncBlur, syncReveal, updateSync };
            return mounted;
        }

        return {
            mount,
            activate: () => mounted?.activate(),
            deactivate: () => mounted?.deactivate(),
            syncReveal: () => mounted?.syncReveal(),
            destroy: () => mounted?.destroy(),
            cancelConfirm: () => mounted?.cancelConfirm() ?? false
        };
    })();
