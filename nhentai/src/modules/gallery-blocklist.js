    // 本地单本屏蔽与账号标签黑名单分别存储，临时显示只影响本页会话。
    const GalleryBlocklist = (() => {
        const key = 'nh_blocked_galleries_v1';
        const t = galleryUIText;
        const store = createGalleryStore(key, normalize, changed);
        const subscribers = new Set();
        let revealBlocked = false;
        let route = location.pathname + location.search;
        let undoToast;
        let invalidSnapshot = false;
        const has = id => validReadingId(id) && Object.hasOwn(store.get(), id);
        const titleOf = text => typeof text === 'string' ? text.trim().slice(0, 512).trimEnd() : '';
        const getReadError = () => invalidSnapshot || GMCompat.hasReadError(key);

        // 导入数组内去重、跨标签页合并共用同一规则。旧备份可以补缺图，不能替换较新的标题和时间。
        function mergeRecord(records, item) {
            const current = records[item.id];
            if (!current || item.blockedAt > current.blockedAt) {
                records[item.id] = current?.cover && !item.cover ? { ...item, cover: current.cover } : item;
                return true;
            }
            if (!current.cover && item.cover) {
                current.cover = item.cover;
                return true;
            }
            return false;
        }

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
                const record = { id, title: titleOf(item.title), blockedAt };
                const cover = item.cover && normalizeBlockCover(item.cover);
                if (cover) record.cover = cover;
                mergeRecord(records, record);
            }
            return records;
        }

        function list() {
            return Object.values(store.get()).map(item => ({ ...item, cover: item.cover || '' }));
        }

        function subscribe(listener) {
            subscribers.add(listener);
            return () => subscribers.delete(listener);
        }

        function notify() {
            for (const listener of [...subscribers]) {
                try { listener(); } catch (error) { console.warn('[nHentai Pro] Blocklist listener failed', error); }
            }
        }

        function changed(previous) {
            invalidSnapshot = false;
            if (undoToast && !has(undoToast.dataset.id)) undoToast.remove();
            // 同一本可能在热门、最新和追加页重复出现。只重算拉黑状态变化的卡片。
            const affected = getGalleryNodes().filter(gallery => {
                const id = getGalleryNodeId(gallery);
                return Object.hasOwn(previous, id) !== has(id);
            });
            mountDetail();
            if (affected.length) applyGalleryVisibility(affected);
            notify();
        }

        function onCommit() {
            if (typeof notifyGitHubSyncChange === 'function') notifyGitHubSyncChange('blocklist');
        }

        function update(edit, { origin, refreshBefore } = {}) {
            return store.update(edit, { origin, refreshBefore, onCommit });
        }

        async function readSyncSnapshot() {
            return { items: await exportData(), removed: [] };
        }

        async function applyRemoteSync({ items }, { check, refreshBefore } = {}) {
            const next = normalize(items);
            const ok = await update(records => {
                if (check?.(records) === false) return;
                if (JSON.stringify(records) !== JSON.stringify(next)) return next;
            }, { origin: 'remote', refreshBefore });
            if (!ok) throw new Error('Gallery blocklist write failed');
        }

        async function restoreTargets(targets, matchTime, options) {
            if (!targets.length) return { ok: true, restoredCount: 0 };
            let restoredCount = 0;
            const ok = await update(records => {
                // 预演和写前重读可能看到不同版本。每次重放都按当时的记录重新比对、计数。
                restoredCount = 0;
                for (const { id, blockedAt } of targets) {
                    if (!records[id] || (matchTime && records[id].blockedAt !== blockedAt)) continue;
                    delete records[id];
                    restoredCount++;
                }
                return restoredCount ? records : undefined;
            }, options);
            return { ok, restoredCount: ok ? restoredCount : 0 };
        }

        function restore(ids, options) {
            const targets = (Array.isArray(ids) ? ids : [ids]).filter(validReadingId).map(id => ({ id }));
            return restoreTargets(targets, false, options);
        }

        function restoreMatching(snapshot, options) {
            const targets = (Array.isArray(snapshot) ? snapshot : [])
                .filter(item => validReadingId(item?.id) && Number.isSafeInteger(item.blockedAt))
                .map(({ id, blockedAt }) => ({ id, blockedAt }));
            return restoreTargets(targets, true, options);
        }

        function captureCover(id, { gallery, image, thumbnail }) {
            gallery ??= image?.closest?.('.gallery');
            const cardId = gallery && getGalleryNodeId(gallery);
            if (!cardId || cardId === id) {
                // 存在预览快照时，空字符串也有意义：原图不可用，不能再从已被替换的 img 取图。
                let cover = gallery && typeof getOriginalCoverUrl === 'function'
                    ? getOriginalCoverUrl(gallery, id) : undefined;
                if (cover == null) {
                    const img = gallery?.querySelector(GALLERY_SELECTORS.coverImage) || image;
                    if (img) cover = blockCoverFromImage(img);
                }
                if (cover) return cover;
            }
            if (getCurrentGalleryIdFromLocation() === id) {
                const img = document.querySelector('#cover img');
                const cover = img && blockCoverFromImage(img);
                if (cover) return cover;
            }
            const thumb = thumbnail && normalizeBlockThumbnail(thumbnail);
            if (thumb) return thumb;
            const cached = typeof GalleryMeta !== 'undefined' && GalleryMeta.snapshot?.(id)?.cover;
            return cached ? normalizeBlockCover(cached) : '';
        }

        function block(id, title = '', context = {}) {
            if (!validReadingId(id) || has(id)) return Promise.resolve(false);
            id = String(id);
            const item = { id, title: titleOf(title), blockedAt: Date.now() };
            const cover = captureCover(id, context);
            if (cover) item.cover = cover;
            const save = update(records => mergeRecord(records, item) ? records : undefined, context);
            undoToast?.remove();
            const toast = showToast(t('gallery_block_added', '已拉黑 #{id}', 'Blocked #{id}').replace('{id}', id),
                { duration: 6000 });
            if (toast) {
                undoToast = toast;
                toast.dataset.id = id;
                toast.appendChild(galleryButton('nh-blacklist-undo', getUIText('quick_blacklist_undo'), () => {
                    toast.remove();
                    void restoreMatching([item]);
                }));
                save.then(ok => { if (!ok) toast.remove(); });
            }
            return save;
        }

        async function exportData() {
            try {
                const records = await store.snapshot();
                invalidSnapshot = false;
                return records;
            } catch (error) {
                invalidSnapshot = !GMCompat.hasReadError(key);
                throw error;
            }
        }

        async function refresh() {
            const failed = getReadError();
            try {
                await exportData();
                return true;
            } catch {
                return false;
            } finally {
                if (failed !== getReadError()) notify();
            }
        }

        function parseImport(input) {
            const data = typeof input === 'string' ? JSON.parse(input) : input;
            const records = data && Object.hasOwn(data, 'blockedGalleries') ? data.blockedGalleries
                : data && Object.hasOwn(data, 'items') ? data.items : data;
            if (!records || typeof records !== 'object') throw new Error('Invalid blocklist');
            const incoming = normalize(records);
            // 空备份和全部重复都可以合并 0 条，非空文件至少应有一条有效记录。
            if (Object.keys(records).length && !Object.keys(incoming).length) throw new Error('Invalid blocklist');
            return incoming;
        }

        async function merge(input, options) {
            const incoming = parseImport(input);
            if (!Object.keys(incoming).length) return 0;
            let count;
            const ok = await update(records => {
                count = 0;
                for (const item of Object.values(incoming)) {
                    if (mergeRecord(records, item)) count++;
                }
                return count ? records : undefined;
            }, options);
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
                    else void block(currentId, gallery.querySelector('.caption')?.textContent || button.dataset.title, { gallery });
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
            notify();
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

        function isRevealed() {
            if (revealBlocked) syncRoute();
            return revealBlocked;
        }

        function setReveal(enabled) {
            syncRoute();
            if (revealBlocked === Boolean(enabled)) return;
            revealBlocked = Boolean(enabled);
            runLanguageFilter();
            notify();
        }

        function openManager() {
            return SettingsModal.open({ tab: 'blocklist', openedByBlocklistManager: true });
        }

        function closeManager() {
            // 只关闭由管理按钮新开的会话，保留已有设置中的草稿。
            if (SettingsModal.openedByBlocklistManager && SettingsModal.getActiveTab() === 'blocklist') {
                SettingsModal.close();
            }
        }

        return {
            readSyncSnapshot, applyRemoteSync,
            init: store.init, list, count: () => Object.keys(store.get()).length, has, getReadError, refresh, subscribe,
            block, restore, restoreMatching, exportData, merge, apply, syncRoute, mountDetail, openManager, closeManager,
            get revealBlocked() { return isRevealed(); },
            isRevealed, setReveal
        };
    })();
