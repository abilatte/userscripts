    // 本地单本屏蔽与账号标签黑名单分别存储，临时显示只影响本页会话。
    const GalleryBlocklist = (() => {
        const key = 'nh_blocked_galleries_v1';
        const t = galleryUIText;
        const store = createGalleryStore(key, normalize, changed);
        let revealBlocked = false;
        let route = location.pathname + location.search;
        let manager, undoToast;
        const has = id => validReadingId(id) && Object.hasOwn(store.get(), id);
        const titleOf = text => typeof text === 'string' ? text.trim().slice(0, 512) : '';

        function normalize(raw) {
            const records = {};
            const latest = Date.now() + 86400000;
            for (const [index, item] of Object.entries(raw ?? {})) {
                if (!item || typeof item !== 'object') continue;
                const inputId = item.id ?? (Array.isArray(raw) ? '' : index);
                if (!validReadingId(inputId)) continue;
                const id = String(inputId);
                if (!Array.isArray(raw) && id !== index) continue;
                const blockedAt = item.blockedAt;
                if (!Number.isSafeInteger(blockedAt) || blockedAt < 0 || blockedAt > latest) continue;
                if (!records[id] || blockedAt > records[id].blockedAt) {
                    records[id] = { id, title: titleOf(item.title), blockedAt };
                }
            }
            return records;
        }

        function changed(previous) {
            if (undoToast && !has(undoToast.dataset.id)) undoToast.remove();
            // 同一本可能在热门、最新和追加页重复出现。只重算拉黑状态变化的卡片。
            const affected = getGalleryNodes().filter(gallery => {
                const id = getGalleryNodeId(gallery);
                return Object.hasOwn(previous, id) !== has(id);
            });
            mountDetail();
            if (affected.length) applyGalleryVisibility(affected);
            manager?.render();
        }

        function restore(ids) {
            const targets = (Array.isArray(ids) ? ids : [ids]).filter(validReadingId);
            if (!targets.length) return Promise.resolve(false);
            return store.update(records => {
                for (const id of targets) delete records[id];
                return records;
            });
        }

        function block(id, title = '') {
            if (!validReadingId(id) || has(id)) return Promise.resolve(false);
            id = String(id);
            const item = { id, title: titleOf(title), blockedAt: Date.now() };
            const save = store.update(records => {
                records[id] = item;
                return records;
            });
            undoToast?.remove();
            const toast = showToast(t('gallery_block_added', '已拉黑 #{id}', 'Blocked #{id}').replace('{id}', id),
                { duration: 6000 });
            if (toast) {
                undoToast = toast;
                toast.dataset.id = id;
                toast.appendChild(galleryButton('nh-blacklist-undo', getUIText('quick_blacklist_undo'), () => {
                    toast.remove();
                    void restore(id);
                }));
                save.then(ok => { if (!ok) toast.remove(); });
            }
            return save;
        }

        async function exportData() {
            return store.snapshot();
        }

        async function merge(input) {
            const incoming = normalize(typeof input === 'string' ? JSON.parse(input) : input);
            if (!Object.keys(incoming).length) return 0;
            let count;
            const ok = await store.update(records => {
                count = 0;
                for (const item of Object.values(incoming)) {
                    if (records[item.id]?.blockedAt >= item.blockedAt) continue;
                    records[item.id] = item;
                    count++;
                }
                return count ? records : undefined;
            });
            if (!ok) throw new Error('Gallery blocklist write failed');
            return count;
        }

        function blockLabel() {
            return t('gallery_block', '拉黑本子', 'Block gallery');
        }

        function apply(gallery, id, meta) {
            if (revealBlocked) syncRoute();
            const blocked = has(id);
            const revealed = blocked && revealBlocked;
            setGalleryClass(gallery, 'nh-gallery-blocked', blocked);
            setGalleryClass(gallery, 'nh-block-revealed', revealed);
            let button = gallery.querySelector('.nh-block-gallery-btn');
            if (!validReadingId(id)) {
                button?.remove();
                return false;
            }
            if (!button) {
                button = galleryButton('nh-block-gallery-btn', '', () => {
                    // Svelte 可复用卡片。点击时再次核对链接，防止操作上一部作品。
                    const currentId = getGalleryNodeId(gallery);
                    if (!currentId || currentId !== button.dataset.id) return;
                    if (has(currentId)) void restore(currentId);
                    else void block(currentId, gallery.querySelector('.caption')?.textContent || button.dataset.title);
                });
                gallery.appendChild(button);
            }
            if (button.dataset.id !== id) {
                button.dataset.id = id;
                button.dataset.title = '';
            }
            if (meta?.title && button.dataset.title !== meta.title) button.dataset.title = meta.title;
            const label = revealed ? t('gallery_block_restore', '已拉黑 · 恢复', 'Blocked · Restore') : blockLabel();
            if (button.title !== label) {
                button.title = label;
                button.setAttribute('aria-label', label);
                button.textContent = revealed ? label : '';
            }
            return blocked && !revealed;
        }

        // 追加页可能只替换 URL，不触发列表挂载。先更新路由，再重算临时显示过的旧卡片。
        function syncRoute() {
            const current = location.pathname + location.search;
            if (route === current) return;
            route = current;
            if (!revealBlocked) return;
            revealBlocked = false;
            const revealed = document.querySelectorAll('.gallery.nh-block-revealed');
            if (revealed.length) applyGalleryVisibility(revealed);
            if (typeof GalleryFilters !== 'undefined') GalleryFilters.syncBar?.();
        }

        window.addEventListener('popstate', syncRoute);
        window.navigation?.addEventListener?.('currententrychange', syncRoute);

        function mountDetail() {
            syncRoute();
            const id = getCurrentGalleryIdFromLocation();
            const group = validReadingId(id) && (document.querySelector('#bigcontainer .buttons.btn-group')
                || document.querySelector('#bigcontainer .buttons') || document.querySelector('#info .buttons'));
            let button = document.getElementById('nh-block-detail');
            if (!group) {
                button?.remove();
                return;
            }
            if (!button) {
                // 不使用 .secondary，避免被阅读器误认为原站主题按钮。
                button = galleryButton('nh-block-detail', '', () => {
                    const currentId = getCurrentGalleryIdFromLocation();
                    if (currentId !== button.dataset.id) return;
                    if (has(currentId)) void restore(currentId);
                    else void block(currentId, document.querySelector('#info h1')?.textContent || document.title);
                });
                button.id = 'nh-block-detail';
            }
            if (button.parentElement !== group) group.appendChild(button);
            const blocked = has(id);
            if (button.dataset.id !== id) button.dataset.id = id;
            const label = blocked ? t('gallery_unblock', '已拉黑（取消）', 'Blocked (unblock)') : blockLabel();
            if (button.textContent !== label) {
                button.textContent = label;
                button.setAttribute('aria-pressed', String(blocked));
            }
        }

        function setReveal(enabled) {
            syncRoute();
            if (revealBlocked === Boolean(enabled)) return;
            revealBlocked = Boolean(enabled);
            runLanguageFilter();
        }

        function openManager() {
            if (manager) return;
            store.init();
            const dialog = document.createElement('dialog');
            dialog.id = 'nh-block-manager';
            dialog.setAttribute('aria-labelledby', 'nh-block-heading');
            const selected = new Set();
            const pageSize = 100;
            let limit = pageSize;

            const header = document.createElement('header');
            const heading = document.createElement('strong');
            heading.id = 'nh-block-heading';
            const close = galleryButton('nh-block-close', '×', () => dialog.close());
            close.setAttribute('aria-label', getUIText('reading_mode_dismiss'));
            header.append(heading, close);

            const tools = document.createElement('div');
            tools.className = 'nh-block-tools';
            const search = document.createElement('input');
            search.type = 'search';
            search.placeholder = t('gallery_block_search', '搜索标题或 ID', 'Search by title or ID');
            search.setAttribute('aria-label', search.placeholder);
            const sort = document.createElement('select');
            sort.setAttribute('aria-label', t('gallery_block_sort', '排序', 'Sort by'));
            sort.add(new Option(t('gallery_block_time', '最近拉黑', 'Recently blocked'), 'time'));
            sort.add(new Option(t('gallery_block_title', '按标题', 'Title'), 'title'));
            tools.append(search, sort);
            const list = document.createElement('div');
            list.className = 'nh-block-list';
            const footer = document.createElement('footer');
            const status = document.createElement('div');
            status.setAttribute('role', 'status');
            const bulk = galleryButton('nh-block-bulk', '', () => void restore([...selected]));
            const clear = galleryButton('nh-block-clear', t('gallery_block_clear', '清空', 'Clear all'), () => {
                if (window.confirm(t('gallery_block_confirm', '确定清空单本黑名单？', 'Clear all blocked galleries?'))) {
                    void restore(Object.keys(store.get()));
                }
            });
            const download = galleryButton('nh-block-export', t('gallery_block_export', '导出', 'Export'), async () => {
                let snapshot;
                try {
                    snapshot = await exportData();
                } catch {
                    status.textContent = getUIText('library_read_failed');
                    return;
                }
                const file = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
                const link = document.createElement('a');
                link.download = 'nh-blocked-galleries.json';
                link.href = URL.createObjectURL(file);
                link.click();
                setTimeout(() => URL.revokeObjectURL(link.href), 1000);
            });
            const file = document.createElement('input');
            file.type = 'file';
            file.accept = '.json,application/json';
            file.hidden = true;
            const upload = galleryButton('nh-block-import', t('gallery_block_import', '合并导入', 'Merge import'), () => file.click());
            file.onchange = async () => {
                if (!file.files[0]) return;
                try {
                    const data = JSON.parse(await file.files[0].text());
                    if (!Object.keys(normalize(data)).length) throw new Error('No records');
                    const count = await merge(data);
                    status.textContent = t('gallery_block_merged', '已合并 {n} 本', 'Merged {n} galleries').replace('{n}', count);
                } catch {
                    status.textContent = t('gallery_block_import_error', '导入失败，请检查文件和存储。', 'Import failed. Check the file and storage.');
                } finally {
                    file.value = '';
                }
            };
            footer.append(download, upload, file, clear, bulk);
            dialog.append(header, tools, list, status, footer);

            function updateSelection() {
                bulk.disabled = !selected.size;
                bulk.textContent = t('gallery_block_bulk', '恢复所选 ({n})', 'Restore selected ({n})').replace('{n}', selected.size);
            }

            function render() {
                for (const id of selected) if (!has(id)) selected.delete(id);
                const entries = Object.values(store.get());
                heading.textContent = t('gallery_block_list', '单本黑名单', 'Blocked galleries') + ' · ' + entries.length;
                clear.disabled = download.disabled = !entries.length;
                const query = search.value.trim().toLowerCase().replace(/^#/, '');
                const matched = entries.filter(item => item.id.includes(query) || item.title.toLowerCase().includes(query));
                matched.sort(sort.value === 'title'
                    ? (a, b) => a.title.localeCompare(b.title)
                    : (a, b) => b.blockedAt - a.blockedAt);
                const rows = document.createDocumentFragment();
                for (const item of matched.slice(0, limit)) {
                    const row = document.createElement('div');
                    row.className = 'nh-block-item';
                    const label = document.createElement('label');
                    const checkbox = document.createElement('input');
                    checkbox.type = 'checkbox';
                    checkbox.checked = selected.has(item.id);
                    checkbox.onchange = () => {
                        if (checkbox.checked) selected.add(item.id);
                        else selected.delete(item.id);
                        updateSelection();
                    };
                    const text = document.createElement('span');
                    text.textContent = '#' + item.id + '  ' + item.title;
                    text.title = text.textContent;
                    label.append(checkbox, text);
                    row.append(label, galleryButton('nh-block-single', t('gallery_restore', '恢复', 'Restore'), () => void restore(item.id)));
                    rows.appendChild(row);
                }
                if (matched.length > limit) {
                    rows.appendChild(galleryButton('nh-block-more', t('gallery_block_more', '显示更多', 'Show more'), () => {
                        limit += pageSize;
                        render();
                    }));
                }
                if (!matched.length) rows.append(t('gallery_block_empty', '没有符合条件的作品', 'No matching galleries'));
                list.replaceChildren(rows);
                updateSelection();
            }

            search.oninput = sort.onchange = () => {
                limit = pageSize;
                selected.clear();
                list.scrollTop = 0;
                render();
            };
            dialog.addEventListener('close', () => {
                manager = null;
                dialog.remove();
                OverlayScrollLock.release('blocklist');
            }, { once: true });
            dialog.onclick = event => {
                if (event.target !== dialog) return;
                const r = dialog.getBoundingClientRect();
                if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
            };
            render();
            document.body.appendChild(dialog);
            OverlayScrollLock.acquire('blocklist');
            try {
                dialog.showModal();
            } catch (error) {
                dialog.remove();
                OverlayScrollLock.release('blocklist');
                throw error;
            }
            manager = { render, close: () => dialog.close() };
            search.focus({ preventScroll: true });
        }

        return {
            init: store.init, has, block, restore, exportData, merge, apply, syncRoute, mountDetail, openManager,
            closeManager: () => manager?.close(),
            get revealBlocked() { return revealBlocked; },
            setReveal
        };
    })();
