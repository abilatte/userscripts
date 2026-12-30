    // 数组按集合比较（语言筛选的顺序可能不同），对象按键比较，其余按值比较。
    function isSettingValueEqual(a, b) {
        if (Array.isArray(a) || Array.isArray(b)) {
            const normalize = (value) => (Array.isArray(value) ? value.map(String).sort().join('|') : '');
            return normalize(a) === normalize(b);
        }
        if (a && b && typeof a === 'object' && typeof b === 'object') {
            const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
            return Array.from(keys).every(key => a[key] === b[key]);
        }
        return a === b;
    }

    function setupSettingsSelects(overlay, modal) {
        const body = modal.querySelector('.nh-modal-body');
        let active = null;

        function close(restore = false) {
            if (!active) return;
            const { trigger, menu, events } = active;
            active = null;
            events.abort();
            menu.remove();
            modal.removeAttribute('aria-owns');
            trigger.setAttribute('aria-expanded', 'false');
            trigger.removeAttribute('aria-controls');
            trigger.removeAttribute('aria-activedescendant');
            if (restore) trigger.focus({ preventScroll: true });
        }

        function place(trigger, menu) {
            const rect = trigger.getBoundingClientRect();
            const edge = 8, gap = 6;
            const width = document.documentElement.clientWidth || window.innerWidth;
            const height = document.documentElement.clientHeight || window.innerHeight;
            const available = Math.max(0, width - edge * 2);
            menu.style.maxWidth = available + 'px';
            menu.style.minWidth = Math.min(rect.width, available) + 'px';
            const size = menu.getBoundingClientRect();
            const below = height - edge - rect.bottom - gap;
            const above = rect.top - edge - gap;
            const up = size.height > below && above > below;
            const room = Math.max(0, up ? above : below);
            menu.style.maxHeight = room + 'px';
            menu.style.left = Math.max(edge, Math.min(rect.left, width - edge - size.width)) + 'px';
            const shown = Math.min(room, size.height);
            const top = up ? rect.top - gap - shown : rect.bottom + gap;
            menu.style.top = Math.max(edge, Math.min(top, height - edge - shown)) + 'px';
        }

        // 焦点留在触发器，方向键只移动高亮，确认后才改原生值。
        function highlight(index) {
            const { trigger, menu } = active;
            const item = menu.children[index];
            if (!item || item.disabled) return;
            menu.querySelector('.is-active')?.classList.remove('is-active');
            item.classList.add('is-active');
            trigger.setAttribute('aria-activedescendant', item.id);
            active.index = index;
            if (item.offsetTop < menu.scrollTop) menu.scrollTop = item.offsetTop;
            if (item.offsetTop + item.offsetHeight > menu.scrollTop + menu.clientHeight) {
                menu.scrollTop = item.offsetTop + item.offsetHeight - menu.clientHeight;
            }
        }

        function commit(index) {
            const { select } = active;
            const option = select.options[index];
            if (!option || option.disabled || select.disabled) return;
            close(true);
            if (select.value === option.value) return;
            select.value = option.value;
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }

        function open(select, trigger) {
            close();
            if (select.disabled) return;
            trigger.focus({ preventScroll: true });
            const menu = document.createElement('div');
            menu.id = select.id + '-list';
            menu.className = 'nh-select-menu';
            menu.setAttribute('role', 'listbox');
            menu.setAttribute('aria-label', select.getAttribute('aria-label'));
            for (const option of select.options) {
                const item = document.createElement('button');
                const index = menu.children.length;
                item.id = menu.id + '-' + index;
                item.type = 'button';
                item.className = 'nh-select-option';
                item.tabIndex = -1;
                item.disabled = option.disabled;
                item.setAttribute('role', 'option');
                item.setAttribute('aria-selected', String(option.selected));
                item.textContent = option.textContent;
                item.onmousedown = event => event.preventDefault();
                item.onclick = () => commit(index);
                menu.appendChild(item);
            }
            const events = new AbortController();
            const { signal } = events;
            active = { select, trigger, menu, events, index: -1 };
            overlay.appendChild(menu);
            modal.setAttribute('aria-owns', menu.id);
            trigger.setAttribute('aria-controls', menu.id);
            trigger.setAttribute('aria-expanded', 'true');
            place(trigger, menu);
            highlight(select.selectedIndex);
            if (active.index < 0) highlight([...menu.children].findIndex(item => !item.disabled));
            const dismiss = () => close();
            const outside = event => {
                if (!trigger.contains(event.target) && !menu.contains(event.target)) close();
            };
            document.addEventListener('pointerdown', outside, { capture: true, signal });
            document.addEventListener('click', outside, { capture: true, signal });
            document.addEventListener('focusin', outside, { signal });
            body.addEventListener('scroll', dismiss, { signal });
            window.addEventListener('resize', dismiss, { signal });
        }

        function keydown(event) {
            if (!active || event.isComposing) return false;
            const { key } = event;
            if (key === 'Tab') {
                close();
                return false;
            }
            const { menu, index } = active;
            if (key === 'Escape') close(true);
            else if (key === 'Enter' || key === ' ') commit(index);
            else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) {
                const step = key === 'ArrowUp' || key === 'End' ? -1 : 1;
                let next = key === 'Home' ? 0 : key === 'End' ? menu.children.length - 1 : index + step;
                while (menu.children[next]?.disabled) next += step;
                highlight(next);
            } else return false;
            event.preventDefault();
            event.stopPropagation();
            return true;
        }

        const observers = [];
        modal.querySelectorAll('.nh-setting-control-select select').forEach(select => {
            const trigger = document.createElement('button');
            trigger.type = 'button';
            trigger.className = 'nh-select-trigger';
            trigger.setAttribute('role', 'combobox');
            trigger.setAttribute('aria-haspopup', 'listbox');
            trigger.setAttribute('aria-expanded', 'false');
            trigger.setAttribute('aria-label', select.getAttribute('aria-label'));
            trigger.innerHTML = '<span></span><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
            select.hidden = true;
            select.tabIndex = -1;
            select.after(trigger);
            function sync() {
                if (active?.select === select) close();
                const text = select.options[select.selectedIndex]?.textContent || '';
                trigger.firstElementChild.textContent = text;
                trigger.title = text;
                if (trigger.disabled !== select.disabled) trigger.disabled = select.disabled;
            }
            // 直接给 value 赋值不会产生 change，只代理本弹窗内的实例。
            const value = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(select), 'value');
            Object.defineProperty(select, 'value', {
                configurable: true, get: value.get,
                set(next) { value.set.call(this, next); sync(); }
            });
            select.addEventListener('change', sync);
            const observer = new MutationObserver(records => {
                if (records.at(-1).target === trigger && trigger.disabled !== select.disabled) {
                    select.disabled = trigger.disabled;
                }
                sync();
            });
            observer.observe(select, { attributeFilter: ['disabled'] });
            observer.observe(trigger, { attributeFilter: ['disabled'] });
            observers.push(observer);
            trigger.onclick = () => active?.trigger === trigger ? close() : open(select, trigger);
            trigger.onkeydown = event => {
                if (active || event.isComposing || !['ArrowDown','ArrowUp','Home','End','Enter',' '].includes(event.key)) return;
                event.preventDefault();
                event.stopPropagation();
                open(select, trigger);
                if (event.key === 'Home' || event.key === 'End') keydown(event);
            };
            sync();
        });
        return { close, keydown, destroy() { close(); observers.forEach(observer => observer.disconnect()); } };
    }

    // 凭据和同步目标仅属于本机，备份、导入和恢复默认均不触碰。
    function exportableSettings(settings = Config.snapshot()) {
        return pickImportedSettings(settings);
    }

    // 只接受 DEFAULT_CONFIG 里存在且类型一致的键；取值范围由刷新后的 Config.load 统一规整。
    const pickImportedSettings = (imported) => {
        const patch = {};
        Object.keys(DEFAULT_CONFIG).forEach(key => {
            if (key === 'githubSync' || CREDENTIAL_FIELDS.includes(key) || !(key in imported)) return;
            const value = imported[key];
            const fallback = DEFAULT_CONFIG[key];
            if (key === 'readingModePreloadAhead') {
                if (value === null || Number.isFinite(value)) patch[key] = value;
                return;
            }
            if (Array.isArray(fallback) !== Array.isArray(value)) return;
            if (typeof fallback !== typeof value || value === null) return;
            patch[key] = value;
        });
        if (!('previewMode' in patch) && ('enableHoverPreview' in patch || 'enablePopupHoverPreview' in patch)) {
            patch.previewMode = normalizePreviewMode(patch);
        }
        if (!('popupHoverPreviewImageScalePercent' in patch) && Number(imported.popupHoverPreviewWidth) > 0) {
            patch.popupHoverPreviewImageScalePercent = Config.normalize(imported).popupHoverPreviewImageScalePercent;
        }
        return patch;
    };

    const SettingsBackup = (() => {
        const app = 'nhentai-pro';
        const tagsKey = 'nh_preferred_tags_v1';
        const coversKey = 'nh_library_hide_covers_v1';
        const blocksKey = 'nh_blocked_galleries_v1';
        const isObject = value => value !== null && typeof value === 'object';

        function tags(raw) {
            const list = typeof raw === 'string' ? JSON.parse(raw) : raw ?? [];
            if (!Array.isArray(list)) throw new Error('Invalid preferred tags');
            return list.filter(tag => typeof tag === 'string').map(tag => tag.trim().toLowerCase()).filter(Boolean);
        }

        function searches(raw) {
            // 只携带搜索面板使用的字段，不透传备份或存储中的额外属性。
            return SavedSearches.parse(raw).map(({ name, raw, query }) => ({ name, raw, query }));
        }

        async function snapshot() {
            if (!await GMCompat.flush()) throw new Error('Pending writes failed');
            const keys = ['user_settings', blocksKey, tagsKey, coversKey, SavedSearches.key, READING_MODE_PROGRESS_KEY];
            await GMCompat.refreshValues(keys);
            // 仅规整本次导出的持久化副本，不能用 Config.load() 重置当前窗口的草稿和保存基线。
            const settings = Config.normalizeSettings(GMCompat.getValue('user_settings', '{}'));
            const [entries, paused, blockedGalleries, bookmarksReady, aliasesReady] = await Promise.all([
                ReadingLibrary.getAll(), ReadingLibrary.isPaused(), GalleryBlocklist.exportData(),
                PageBookmarks.refresh(), TagAliases.refresh()
            ]);
            if (!bookmarksReady || !aliasesReady) throw new Error('Backup read failed');
            const backup = {
                app, version: '__NH_VERSION__', exportedAt: new Date().toISOString(),
                settings: exportableSettings(settings),
                readingProgress: ReadingModeStorage.parse(GMCompat.getValue(READING_MODE_PROGRESS_KEY)),
                readingLibrary: { entries, paused },
                pageBookmarks: PageBookmarks.exportSnapshot(),
                ...(typeof ListTools !== 'undefined' ? { filterPresets: await ListTools.snapshot() } : {}),
                tagAliases: TagAliases.exportSnapshot(),
                blockedGalleries,
                preferredTags: [...new Set(tags(GMCompat.getValue(tagsKey)))],
                savedSearches: searches(GMCompat.getValue(SavedSearches.key)),
                libraryHideCovers: GMCompat.getValue(coversKey) === true
            };
            if (keys.some(key => GMCompat.hasReadError(key))) {
                throw new Error('Backup read failed');
            }
            return backup;
        }

        function parse(text) {
            const data = JSON.parse(text);
            if (data?.app !== app || !isObject(data.settings) || Array.isArray(data.settings)) {
                throw new Error('Invalid settings backup');
            }
            // 旧文件没有这些字段。先检查新增字段，再开始任何写入。
            for (const key of ['readingLibrary', 'blockedGalleries']) {
                if (key in data && !isObject(data[key])) throw new Error('Invalid ' + key);
            }
            for (const key of ['pageBookmarks', 'tagAliases']) {
                if (key in data && (!isObject(data[key]) || Array.isArray(data[key]))) throw new Error('Invalid ' + key);
            }
            if (data.pageBookmarks) PageBookmarks.validateSnapshot(data.pageBookmarks);
            if ('filterPresets' in data && typeof ListTools !== 'undefined') data.filterPresets = ListTools.parse(data.filterPresets);
            if (data.tagAliases) TagAliases.validateSnapshot(data.tagAliases);
            for (const key of ['preferredTags', 'savedSearches']) {
                if (key in data && !Array.isArray(data[key])) throw new Error('Invalid ' + key);
            }
            const library = data.readingLibrary;
            if (library && !Array.isArray(library) && 'entries' in library && !isObject(library.entries)) {
                throw new Error('Invalid reading library entries');
            }
            if ((library && 'paused' in library && typeof library.paused !== 'boolean')
                || ('libraryHideCovers' in data && typeof data.libraryHideCovers !== 'boolean')) {
                throw new Error('Invalid library options');
            }
            if (data.savedSearches) data.savedSearches = searches(data.savedSearches);
            return data;
        }

        async function merge(data) {
            // 各模块在写入队列内重新读取并按时间合并，不能用导入开始时的快照覆盖其他标签页。
            const library = data.readingLibrary;
            if (library) {
                await ReadingLibrary.merge(Array.isArray(library) ? library : library.entries ?? library);
                if (typeof library.paused === 'boolean') await ReadingLibrary.setPaused(library.paused);
            }
            if (data.blockedGalleries) await GalleryBlocklist.merge(data.blockedGalleries);
            if (data.filterPresets?.length && typeof ListTools !== 'undefined' && !await ListTools.merge(data.filterPresets)) return false;
            if (data.pageBookmarks && !(await PageBookmarks.importSnapshot(data.pageBookmarks)).ok) return false;
            if (data.tagAliases && !(await TagAliases.importSnapshot(data.tagAliases)).ok) return false;
            if (data.preferredTags?.length) {
                const incoming = tags(data.preferredTags);
                if (!await GMCompat.updateValue(tagsKey, raw =>
                    JSON.stringify([...new Set([...tags(raw), ...incoming])]))) return false;
            }
            if (data.savedSearches?.length) {
                const error = await SavedSearches.change(local => {
                    const seen = new Set();
                    return [...local, ...data.savedSearches].filter(({ query }) => {
                        if (seen.has(query)) return false;
                        seen.add(query);
                        return true;
                    }).slice(0, SavedSearches.limit);
                });
                if (error) return false;
            }
            if (typeof data.libraryHideCovers === 'boolean'
                && !await GMCompat.updateValue(coversKey, () => data.libraryHideCovers)) return false;
            return true;
        }
        return { snapshot, parse, merge };
    })();

    function closeTransientDialogs() {
        // 原生模态框位于浏览器顶层。先走各模块的关闭流程，取消待打开的阅读请求并归还焦点。
        if (typeof PreviewModal !== 'undefined') PreviewModal.close?.();
        if (typeof ReadingLibraryUI !== 'undefined') ReadingLibraryUI.close?.();
        if (typeof ShortcutsHelp !== 'undefined') ShortcutsHelp.close();
        // 仅兜底关闭脚本自己的残留窗口，保留阅读器及站点对话框。
        for (const dialog of document.querySelectorAll?.(
            'dialog[open]:is(#nh-preview-modal, #nh-library-overlay, #nh-shortcuts-modal)'
        ) || []) dialog.close?.();
    }

    // 两个面板共用状态文案。只显示已知错误码的译文，不回显响应、异常或凭据。
    function githubSyncError(t, code) {
        const key = 'gh_sync_error_' + code;
        const message = t(key);
        return message && message !== key ? message : t('gh_sync_error_unknown');
    }

    function setGitHubSyncMessage(node, text, state = '') {
        if (node.textContent !== text) node.textContent = text;
        if (node.dataset.state !== state) node.dataset.state = state;
    }

    function renderGitHubSyncStatus(node, t, { busy, lastError, pending, pendingCount, lastSyncTime }) {
        if (busy) return setGitHubSyncMessage(node, t('gh_sync_busy'));
        if (lastError) return setGitHubSyncMessage(node, githubSyncError(t, lastError), 'failure');
        if (pending || pendingCount) return setGitHubSyncMessage(node, t('gh_sync_pending'));
        if (!lastSyncTime) return setGitHubSyncMessage(node, t('gh_sync_ready'));
        const time = new Date(lastSyncTime).toTimeString().slice(0, 5);
        setGitHubSyncMessage(node, t('gh_sync_synced', { time }), 'success');
    }

    const githubSyncScopes = {
        syncBlocklist: 'blocklist', syncReading: 'reading', syncBookmarks: 'bookmarks',
        syncAliases: 'aliases', syncSavedSearches: 'searches'
    };

    // 同步表单独立于 readSettingsForm。语言切换只传递本次输入，绝不从存储取出令牌回填。
    function setupGitHubSyncSettings(modal, t, draft, onSaved) {
        const sync = typeof GitHubSync !== 'undefined' ? GitHubSync : null;
        const section = modal.querySelector('#nh-github-sync');
        const field = name => modal.querySelector('#nh-gh-sync-' + name);
        const enabled = field('enabled'), repo = field('repo'), token = field('token');
        const tokenState = field('token-state'), tokenMessage = field('token-message');
        const saveToken = field('token-save'), clearToken = field('token-clear'), test = field('test');
        const paths = field('paths'), blocklistPath = field('blocklist-path'), profilePath = field('profile-path');
        const save = field('save'), message = field('message'), now = field('now'), status = field('status');
        const scopes = Object.entries(githubSyncScopes).map(([key, name]) => [key, field(name)]);
        let observed = Config.get('githubSync');
        const initial = draft?.config ?? observed ?? {};
        enabled.checked = initial.enabled === true;
        repo.value = initial.repo ?? '';
        blocklistPath.value = initial.blocklistPath ?? blocklistPath.placeholder ?? '';
        profilePath.value = initial.profilePath ?? profilePath.placeholder ?? '';
        for (const [key, input] of scopes) input.checked = initial[key] === true;
        paths.open = draft?.pathsOpen ?? false;
        token.value = draft?.token ?? '';

        function readConfig() {
            return {
                enabled: enabled.checked, repo: repo.value.trim(),
                blocklistPath: blocklistPath.value.trim(), profilePath: profilePath.value.trim(),
                ...Object.fromEntries(scopes.map(([key, input]) => [key, input.checked]))
            };
        }
        let saved = draft?.saved ?? readConfig();
        const configDirty = () => !isSettingValueEqual(saved, readConfig());
        const dirtyMessage = () => token.value ? t('gh_sync_token_dirty') : configDirty() ? t('gh_sync_dirty') : '';
        const isDirty = () => !!dirtyMessage();
        const events = new AbortController();
        let task = null, runError = '';
        let state = {}, credential = {};
        const saving = () => !!task && task.button !== now && task.button !== test;
        if (!sync) {
            for (const input of section.querySelectorAll('input')) {
                if (input.type === 'checkbox') input.disabled = true;
                else input.readOnly = true;
            }
        }

        function update() {
            const { configured, readError } = credential;
            const hint = dirtyMessage();
            const locked = !sync || !!task;
            saveToken.disabled = locked || !token.value.trim();
            // 清除令牌要能立即中断正在进行的连接测试或同步。
            clearToken.disabled = !configured || saving();
            test.disabled = locked || state.busy;
            save.disabled = locked || !configDirty();
            const hasScope = scopes.some(([key]) => saved[key]);
            now.disabled = locked || !!hint || readError || !configured || !state.enabled || !hasScope || state.busy;
            if (!sync) return setGitHubSyncMessage(status, t('gh_sync_unavailable'));
            if (hint) return setGitHubSyncMessage(status, hint);
            if (readError) return setGitHubSyncMessage(status, githubSyncError(t, 'STORAGE'), 'failure');
            if (!state.enabled) return setGitHubSyncMessage(status, t('gh_sync_off'));
            if (!configured) return setGitHubSyncMessage(status, githubSyncError(t, 'NO_TOKEN'));
            if (!hasScope) return setGitHubSyncMessage(status, t('gh_sync_no_scope'));
            renderGitHubSyncStatus(status, t, {
                ...state, busy: state.busy || task?.button === now, lastError: runError || state.lastError
            });
        }

        // 输入时只比较本地草稿，避免每个按键都回读同步日志。
        function refresh() {
            if (events.signal.aborted) return;
            // 其他页面可能已更换仓库。保留眼前的输入，目标不一致时仍需显式保存。
            const current = Config.get('githubSync');
            if (current && !isSettingValueEqual(current, observed)) {
                observed = current;
                if (task?.button !== save) saved = current;
            }
            state = sync?.getStatus() ?? {};
            credential = sync?.getTokenState() ?? {};
            const { configured, readError } = credential;
            const badge = readError ? 'gh_sync_read_failed' : configured ? 'gh_sync_configured' : 'gh_sync_unconfigured';
            setGitHubSyncMessage(tokenState, t(badge), readError ? 'failure' : configured ? 'success' : '');
            update();
        }

        function edit(event) {
            if (event.target === token || event.target === repo) {
                if (task?.button === test) task.stale = true;
                setGitHubSyncMessage(tokenMessage, '');
            }
            if (event.target !== token) setGitHubSyncMessage(message, '');
            update();
        }
        section.addEventListener('input', edit, { signal: events.signal });
        section.addEventListener('change', edit, { signal: events.signal });

        async function perform(button, operation, onSuccess) {
            if (!sync || events.signal.aborted || button.disabled) return;
            const request = { button };
            task = request;
            runError = '';
            const output = button === save ? message : tokenMessage;
            if (button !== now) setGitHubSyncMessage(output, button === test ? t('gh_sync_testing') : '');
            update();
            let result;
            try {
                result = await operation();
            } catch {
                result = { ok: false, errorCode: button === now || button === test ? 'NETWORK' : 'STORAGE' };
            }
            // 清除、重建或修改测试输入后，旧请求不能再更新提示。
            if (events.signal.aborted || task !== request) return;
            task = null;
            if (!request.stale) {
                if (result.ok) onSuccess?.();
                else if (button === now) runError = result.errorCode || 'unknown';
                else setGitHubSyncMessage(output, githubSyncError(t, result.errorCode), 'failure');
            }
            refresh();
        }

        function changeToken(button) {
            const clear = button === clearToken;
            const value = token.value;
            return perform(button, () => clear ? sync.clearToken() : sync.saveToken(value.trim()), () => {
                if (token.value === value) token.value = '';
                setGitHubSyncMessage(tokenMessage, t(clear ? 'gh_sync_token_cleared' : 'gh_sync_token_saved'), 'success');
            });
        }
        saveToken.onclick = () => changeToken(saveToken);
        clearToken.onclick = () => changeToken(clearToken);
        test.onclick = () => perform(test, async () => {
            const target = repo.value.trim();
            const valid = sync.validateRepo(target);
            if (!valid.ok) return valid;
            const result = await sync.testConnection({ repo: target, token: token.value.trim() });
            if (result.ok && result.private !== true) return { ok: false, errorCode: 'NOT_PRIVATE' };
            return result;
        }, () => setGitHubSyncMessage(tokenMessage, t('gh_sync_connected'), 'success'));
        save.onclick = () => {
            const config = readConfig();
            return perform(save, () => {
                if (config.enabled || config.repo) {
                    const valid = sync.validateRepo(config.repo);
                    if (!valid.ok) return valid;
                }
                const valid = sync.validatePaths(config.blocklistPath, config.profilePath);
                if (!valid.ok) {
                    paths.open = true;
                    return valid;
                }
                return sync.saveConfig(config);
            }, () => {
                saved = config;
                if (!configDirty()) setGitHubSyncMessage(message, t('gh_sync_saved'), 'success');
                // saveConfig 可能先通知订阅者再返回，此时黑名单页需要重新比较保存基线。
                onSaved();
            });
        };
        now.onclick = () => perform(now, async () => {
            const expectedConfig = readConfig();
            let committed;
            try {
                await GMCompat.refreshValues(['user_settings']);
                committed = Config.refreshGitHubSettings();
            } catch {
                return { ok: false, errorCode: 'STORAGE' };
            }
            refresh();
            if (events.signal.aborted || task?.button !== now || isDirty()
                || !isSettingValueEqual(committed, expectedConfig)) {
                return { ok: false, errorCode: 'INVALID_CONFIG' };
            }
            // 从点击到取到同步锁之间配置仍可能变化，队首还要核对一次。
            return sync.run({ force: true, expectedConfig });
        });
        refresh();
        const unsubscribe = sync?.subscribe(() => {
            runError = '';
            refresh();
        });
        return {
            isDirty, dirtyMessage,
            get saving() { return saving(); },
            draft: () => ({ config: readConfig(), saved, pathsOpen: paths.open, token: token.value }),
            destroy() {
                events.abort();
                unsubscribe?.();
                token.value = '';
            }
        };
    }

    let settingsSession = null;
    const SettingsModal = {
        open(options = {}) {
            if (settingsSession) {
                if (typeof ShortcutsHelp !== 'undefined') ShortcutsHelp.close();
                if (options.tab) return SettingsModal.switchTab(options.tab, options);
                return true;
            }
            settingsSession = {
                draftValues: new Map(), pendingCacheClear: false, pendingKeys: new Set(),
                scrollPositions: new Map(), blocklistSession: {},
                // 仅 openManager 新开的会话允许随管理入口关闭，已有设置的草稿始终归用户控制。
                openedByBlocklistManager: options.tab === 'blocklist' && options.openedByBlocklistManager === true
            };
            renderSettingsModal(settingsSession, { tab: options.tab, focusSelector: options.focusSelector });
            return true;
        },
        close() { settingsSession?.closeModal?.(); },
        isOpen() { return settingsSession !== null; },
        getActiveTab() { return settingsSession?.activeTab ?? null; },
        switchTab(tab, options) { return settingsSession?.switchTab?.(tab, options) ?? false; },
        get openedByBlocklistManager() { return settingsSession?.openedByBlocklistManager === true; }
    };

    function showSettingsModal(options) {
        return SettingsModal.open(options);
    }

    function endSettingsSession(session) {
        settingsSession = null;
        try {
            document.documentElement.classList.remove('nh-settings-open');
            Config.rollbackDraft(session.draftValues);
            if (session.trigger?.isConnected) session.trigger.focus({ preventScroll: true });
        } finally {
            OverlayScrollLock.release('settings');
        }
    }

    function renderSettingsModal(session, options) {
        try {
            if (session.closeModal) {
                session.closeModal({ rebuilding: true });
            } else {
                // 滚动锁和返回焦点属于整个设置会话，切换语言只替换面板。
                OverlayScrollLock.acquire('settings');
                closeTransientDialogs();
                session.trigger = document.activeElement;
                document.documentElement.classList.add('nh-settings-open');
            }
            mountSettingsModal(session, options);
        } catch (error) {
            // 模板创建失败时还没有面板，挂载后失败则同时清理面板和监听器。
            if (session.closeModal) session.closeModal();
            else endSettingsSession(session);
            throw error;
        }
    }

    // 切换界面语言时带上尚未保存的表单值，重建后停留在原标签页。
    function mountSettingsModal(session, { draft = null, tab = 'browse', focusSelector, apiKeyDraft = '', githubDraft }) {
        const overlay = document.createElement('div');
        overlay.id = 'nh-settings-overlay';
        const pick = (key) => (draft && key in draft ? draft[key] : Config.get(key));

        const forcedButton = !GMCompat.capabilities.menuCommand;
        const config = {
            mode: pick('translationMode'),
            timeMode: pick('uploadTimeDisplayMode'),
            qt: pick('quickTagsSettings'),
            langFilter: pick('langFilter'),
            trans: pick('enableTranslation'),
            sugg: pick('enableSuggestions'),
            searchSuggestionMode: pick('searchSuggestionMode'),
            qtEnabled: pick('enableQuickTags'),
            pageBtn: pick('showPageSettingsButton'),
            langDrop: pick('showLangDropDown'),
            pageNum: pick('showPageNumbers'),
            previewMode: pick('previewMode'),
            popupHoverScale: pick('popupHoverPreviewImageScalePercent'),
            popupHoverPosition: pick('popupHoverPreviewPosition'),
            readingMode: pick('enableReadingMode'),
            readingModeWidth: pick('readingModeImageScalePercent'),
            readingModeGap: pick('readingModeImageGap'),
            readingModeFit: pick('readingModeFitMode'),
            readingModeAutoScrollSpeed: pick('readingModeAutoScrollSpeed'),
            infinite: pick('enableInfiniteScroll'),
            blacklistHide: pick('enableFullBlacklistHide'),
            quickBlacklist: pick('enableDetailQuickBlacklist'),
            blacklistFilterTools: pick('enableUserSettingsBlacklistFilter'),
            devPanel: pick('showDevPanel'),
            autoDbUpdate: !pick('disableAutoDbUpdate'),
            metaCache: pick('enableMetaPersistentCache'),
            apiKeyConfigured: Boolean(String(Config.get('apiKey') || '').trim()),
            apiKeyTestStatus: Config.get('apiKeyTestStatus')
        };

        const lang = draft?.settingsLanguage ?? getSettingsLanguage();
        const t = (key, vars) => {
            const text = getUIText(key, lang);
            return vars ? text.replace(/\{(\w+)\}/g, (token, name) => vars[name] ?? token) : text;
        };
        const confirmPersistence = async (...saves) => {
            if ((await Promise.all(saves)).every(Boolean)) return true;
            showToast(t('storage_write_failed'), { type: 'error' });
            return false;
        };
        const clearGalleryCache = async () => {
            session.pendingCacheClear = !await GalleryMetaStore.clear().catch(() => false);
            if (!session.pendingCacheClear) return true;
            showToast(t('cache_clear_failed'), { type: 'error' });
            return false;
        };
        const formatApiKeyTestStatus = (status) => {
            if (status === 'success') return t('api_key_test_success');
            if (status === 'failure') return t('api_key_test_failure');
            return '—';
        };

        const qtKeys = [
            { k: 'parodies', l: t('qt_parodies') }, { k: 'characters', l: t('qt_characters') }, { k: 'tags', l: t('qt_tags') },
            { k: 'artists', l: t('qt_artists') }, { k: 'groups', l: t('qt_groups') }, { k: 'languages', l: t('qt_languages') }, { k: 'pages', l: t('qt_pages') }
        ];

        let qtHtml = '<div class="nh-setting-sub-group">';
        qtKeys.forEach(item => {
            qtHtml += `<label class="nh-setting-sub-item"><input type="checkbox" data-qt-key="${item.k}" ${config.qt[item.k] !== false ? 'checked' : ''}> ${item.l}</label>`;
        });
        qtHtml += '</div>';

        const autoLabel = name => {
            if (typeof ImageLoader === 'undefined') return t('reading_mode_auto');
            const count = name === 'preload' ? readingPreloadCount(ImageLoader.mobile(), null) : ImageLoader.snapshot().limit;
            return t('reading_auto_' + name).replace('{count}', count);
        };
        const readingRow = (name, control, numeric = false) => `
            <div class="nh-setting-item">
                <div class="nh-setting-content">
                    ${numeric
                        ? `<label class="nh-setting-label" for="cfg-reading-mode-${name}">${t('reading_mode_' + name)}</label>`
                        : `<span class="nh-setting-label">${t('reading_mode_' + name)}</span>`}
                    <div class="nh-info-text">${t('reading_mode_desc_' + name)}</div>
                </div>
                ${control}
            </div>`;
        const readingSelect = (name, key, values) => readingRow(name, `
            <div class="nh-setting-control nh-setting-control-select">
                <select class="nh-select" id="cfg-reading-mode-${name}">
                    ${values.map(value => `<option value="${value}" ${pick(key) === value ? 'selected' : ''}>${
                        typeof value === 'number' ? value || autoLabel(name) : t('reading_mode_' + value)}</option>`).join('')}
                </select>
            </div>`);
        const readingNumber = (name, key, unit) => {
            const { min, max, step = 1 } = ReaderSettings[name];
            return readingRow(name, `<div class="nh-setting-control">
                <input type="number" id="cfg-reading-mode-${name}" class="nh-number-input" min="${min}" max="${max}" step="${step}"
                    value="${pick(key) ?? ''}" placeholder="${name === 'preload' ? autoLabel(name) : ''}">
                <span class="nh-setting-unit">${unit}</span>
            </div>`, true);
        };

        overlay.innerHTML = `
        <div id="nh-settings-modal" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="nh-settings-title">
            <div class="nh-modal-header">
                <div class="nh-modal-header-main">
                    <h3 id="nh-settings-title">${t('title')}</h3>
                </div>
                <div class="nh-modal-tools">
                    <button type="button" id="nh-lang-switch" class="nh-btn nh-btn-secondary nh-lang-switch-btn">${lang === 'zh' ? 'English' : '中文'}</button>
                    <button type="button" class="nh-build-badge"><span class="version">v__NH_VERSION__</span><small>__NH_BUILD_ID__</small></button>
                </div>
            </div>

            <div class="nh-tabs" role="tablist">
                <button type="button" class="nh-tab-btn active" data-tab="browse" role="tab" aria-selected="true">${t('tab_browse')}</button>
                <button type="button" class="nh-tab-btn" data-tab="reading" role="tab" aria-selected="false">${t('tab_reading')}</button>
                <button type="button" class="nh-tab-btn" data-tab="blocklist" role="tab" aria-selected="false">${t('tab_blocklist')}</button>
                <button type="button" class="nh-tab-btn" data-tab="translate" role="tab" aria-selected="false">${t('tab_translate')}</button>
                <button type="button" class="nh-tab-btn" data-tab="search" role="tab" aria-selected="false">${t('tab_search')}</button>
                <button type="button" class="nh-tab-btn" data-tab="data" role="tab" aria-selected="false">${t('tab_data')}</button>
            </div>

            <div class="nh-modal-body">
                <!-- Tab: Browse -->
                <div id="tab-browse" class="nh-tab-content active" role="tabpanel">
                    <div class="nh-setting-group-title">${t('grp_browse')}</div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_btn')}</span>
                            <div class="nh-info-text">${t(forcedButton ? 'desc_btn_forced_no_menu' : 'desc_btn')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-page-btn" ${forcedButton ? 'checked disabled' : config.pageBtn ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_pg')}</span>
                            <div class="nh-info-text">${t('desc_pg')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-page-numbers" ${config.pageNum ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div class="nh-mode-group" role="radiogroup" aria-label="${t('preview_mode')}">
                        <span class="nh-setting-label">${t('preview_mode')}</span>
                        <div class="nh-mode-options">
                            ${['off','inline','hover','click'].map(mode => `
                                <label><input type="radio" name="nh-preview-mode" value="${mode}" ${config.previewMode === mode ? 'checked' : ''}>
                                    <span>${t('preview_' + mode)}</span></label>`).join('')}
                        </div>
                        <div class="nh-info-text" aria-live="polite">${t('hint_' + config.previewMode)}</div>
                    </div>
                    <div id="cfg-hover-popup-settings" class="nh-preview-popup-settings${config.previewMode === 'hover' ? '' : ' is-hidden'}">
                        <div class="nh-quicktags-label">${t('grp_hover_popup')}</div>
                        <div class="nh-setting-item nh-setting-item-compact">
                            <div class="nh-setting-content">
                                <label class="nh-setting-label" for="cfg-hover-popup-scale">${t('lbl_hover_popup_scale')}</label>
                                <div class="nh-info-text">${t('desc_hover_popup_scale')}</div>
                            </div>
                            <div class="nh-setting-control">
                                <input type="number" id="cfg-hover-popup-scale" class="nh-number-input" min="60" max="160" step="5" value="${config.popupHoverScale}">
                                <span class="nh-setting-unit">%</span>
                            </div>
                        </div>
                        <div class="nh-setting-item nh-setting-item-compact">
                            <div class="nh-setting-content">
                                <span class="nh-setting-label">${t('lbl_hover_popup_position')}</span>
                                <div class="nh-info-text">${t('desc_hover_popup_position')}</div>
                            </div>
                            <div class="nh-setting-control nh-setting-control-select">
                                <select id="cfg-hover-popup-position" class="nh-select">
                                    <option value="auto" ${config.popupHoverPosition === 'auto' ? 'selected' : ''}>${t('opt_hover_popup_auto')}</option>
                                    <option value="top" ${config.popupHoverPosition === 'top' ? 'selected' : ''}>${t('opt_hover_popup_top')}</option>
                                    <option value="right" ${config.popupHoverPosition === 'right' ? 'selected' : ''}>${t('opt_hover_popup_right')}</option>
                                    <option value="left" ${config.popupHoverPosition === 'left' ? 'selected' : ''}>${t('opt_hover_popup_left')}</option>
                                </select>
                            </div>
                        </div>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_infinite')}</span>
                            <div class="nh-info-text">${t('desc_infinite')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-infinite-scroll" ${config.infinite ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                </div>

                <!-- Tab: Reading -->
                <div id="tab-reading" class="nh-tab-content">
                    <div class="nh-setting-group-title">${t('grp_reading')}</div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_reading_mode')}</span>
                            <div class="nh-info-text">${t('desc_reading_mode')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-reading-mode" ${config.readingMode ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <label class="nh-setting-label" for="cfg-reading-mode-auto-enter">${t('reading_mode_auto_enter')}</label>
                            <div class="nh-info-text">${t('reading_mode_auto_enter_desc')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-reading-mode-auto-enter" ${pick('readingModeAutoEnter') ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    ${readingSelect('background', 'readingModeBackground', Object.keys(ReaderSettings.backgrounds))}
                    ${readingRow('corner', `<label class="nh-switch"><input type="checkbox" id="cfg-reading-mode-corner" ${pick('readingModeShowCornerPage') ? 'checked' : ''}><span class="nh-slider"></span></label>`)}
                    ${readingNumber('preload', 'readingModePreloadAhead', t('reading_mode_pages'))}
                    ${readingSelect('concurrency', 'readingModeImageConcurrency', [0, 1, 2, 3, 4, 5, 6])}
                    ${readingNumber('step', 'readingModeScrollStepPercent', '%')}
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <label class="nh-setting-label" for="cfg-reading-mode-width">${t('lbl_reading_mode_width')}</label>
                        </div>
                        <div class="nh-setting-control">
                            <input type="number" id="cfg-reading-mode-width" class="nh-number-input" min="${ReaderSettings.scale.min}" max="${ReaderSettings.scale.max}" step="1" value="${config.readingModeWidth}">
                            <span class="nh-setting-unit">%</span>
                        </div>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <label class="nh-setting-label" for="cfg-reading-mode-gap">${t('lbl_reading_mode_gap')}</label>
                        </div>
                        <div class="nh-setting-control">
                            <input type="number" id="cfg-reading-mode-gap" class="nh-number-input" min="${ReaderSettings.gap.min}" max="${ReaderSettings.gap.max}" step="1" value="${config.readingModeGap}">
                            <span class="nh-setting-unit">px</span>
                        </div>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_reading_mode_fit')}</span>
                            <div class="nh-info-text">${t('desc_reading_mode_fit')}</div>
                        </div>
                        <div class="nh-setting-control nh-setting-control-select">
                            <select id="cfg-reading-mode-fit" class="nh-select">
                                <option value="width" ${config.readingModeFit === 'width' ? 'selected' : ''}>${t('opt_reading_fit_width')}</option>
                                <option value="height" ${config.readingModeFit === 'height' ? 'selected' : ''}>${t('opt_reading_fit_height')}</option>
                            </select>
                        </div>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <label class="nh-setting-label" for="cfg-reading-mode-autoscroll-speed">${t('lbl_reading_mode_autoscroll_speed')}</label>
                            <div class="nh-info-text">${t('desc_reading_mode_autoscroll_speed')}</div>
                        </div>
                        <div class="nh-setting-control">
                            <input type="number" id="cfg-reading-mode-autoscroll-speed" class="nh-number-input" min="${ReaderSettings.speed.min}" max="${ReaderSettings.speed.max}" step="1" value="${config.readingModeAutoScrollSpeed}">
                            <span class="nh-setting-unit">px/s</span>
                        </div>
                    </div>
                </div>

                <!-- Tab: Blocklist -->
                <div id="tab-blocklist" class="nh-tab-content"></div>

                <!-- Tab: Translate -->
                <div id="tab-translate" class="nh-tab-content">
                    <div class="nh-setting-group-title">${t('grp_translate')}</div>
                    <div class="nh-setting-item">
                        <span class="nh-setting-label">${t('lbl_trans')}</span>
                        <label class="nh-switch"><input type="checkbox" id="cfg-trans" ${config.trans ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_mode')}</span>
                        </div>
                        <div class="nh-setting-control nh-setting-control-select">
                            <select id="cfg-trans-mode" class="nh-select">
                                <option value="append" ${config.mode === 'append' ? 'selected' : ''}>${t('opt_append')}</option>
                                <option value="replace" ${config.mode === 'replace' ? 'selected' : ''}>${t('opt_replace')}</option>
                                <option value="clean" ${config.mode === 'clean' ? 'selected' : ''}>${t('opt_clean')}</option>
                                <option value="original" ${config.mode === 'original' ? 'selected' : ''}>${t('opt_original')}</option>
                            </select>
                        </div>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_time_mode')}</span>
                        </div>
                        <div class="nh-setting-control nh-setting-control-select">
                            <select id="cfg-upload-time-mode" class="nh-select">
                                <option value="relative" ${config.timeMode === 'relative' ? 'selected' : ''}>${t('opt_time_relative')}</option>
                                <option value="absolute" ${config.timeMode === 'absolute' ? 'selected' : ''}>${t('opt_time_absolute')}</option>
                                <option value="combined" ${config.timeMode === 'combined' ? 'selected' : ''}>${t('opt_time_combined')}</option>
                            </select>
                        </div>
                    </div>
                    <div class="nh-setting-group-title"><label for="nh-tag-aliases-input">${t('tag_alias_title')}</label></div>
                    <div class="nh-api-key-card">
                        <div id="nh-tag-alias-hint" class="nh-info-text">${t('tag_alias_hint')}</div>
                        <textarea id="nh-tag-aliases-input" rows="4" tabindex="0" spellcheck="false" autocomplete="off"
                            aria-describedby="nh-tag-alias-hint nh-tag-alias-message"
                            placeholder="artist:hanput = 汉普特&#10;sole female = 单女主"></textarea>
                        <div id="nh-tag-alias-message" class="nh-api-key-message" role="status"></div>
                        <div class="nh-api-key-actions">
                            <button type="button" class="nh-btn nh-btn-secondary" id="nh-tag-alias-save" aria-describedby="nh-tag-alias-message">${t('tag_alias_save')}</button>
                            <button type="button" class="nh-btn nh-btn-secondary" id="nh-tag-alias-discard" hidden>${t('tag_alias_discard')}</button>
                        </div>
                    </div>
                </div>

                <!-- Tab: Search -->
                <div id="tab-search" class="nh-tab-content">
                    <div class="nh-setting-group-title">${t('grp_search')}</div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_sugg')}</span>
                            <div class="nh-info-text">${t('desc_sugg')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-suggestions" ${config.sugg ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_sugg_mode')}</span>
                            <div class="nh-info-text">${t('desc_sugg_mode')}</div>
                        </div>
                        <div class="nh-setting-control nh-setting-control-select">
                            <select id="cfg-suggestion-mode" class="nh-select">
                                <option value="auto" ${config.searchSuggestionMode === 'auto' ? 'selected' : ''}>${t('opt_sugg_auto')}</option>
                                <option value="helper" ${config.searchSuggestionMode === 'helper' ? 'selected' : ''}>${t('opt_sugg_helper')}</option>
                                <option value="off" ${config.searchSuggestionMode === 'off' ? 'selected' : ''}>${t('opt_sugg_off')}</option>
                            </select>
                        </div>
                    </div>
                    <div class="nh-setting-item">
                        <span class="nh-setting-label">${t('lbl_qt')}</span>
                        <label class="nh-switch"><input type="checkbox" id="cfg-quicktags" ${config.qtEnabled ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div id="cfg-quicktags-list" class="nh-quicktags-list${config.qtEnabled ? '' : ' is-hidden'}">
                        <div class="nh-quicktags-label">${t('lbl_qt_sel')}</div>
                        ${qtHtml}
                    </div>

                    <div class="nh-setting-group-title">${t('grp_filter')}</div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_drop')}</span>
                            <div class="nh-info-text">${t('desc_drop')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-show-lang-dropdown" ${config.langDrop ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div class="nh-setting-item"><span class="nh-setting-label">${t('lbl_def_lang')}</span></div>
                    <div class="nh-setting-sub-group">
                        <label class="nh-setting-sub-item"><input type="checkbox" id="lf-cn" ${config.langFilter.includes('29963') ? 'checked' : ''}> CN</label>
                        <label class="nh-setting-sub-item"><input type="checkbox" id="lf-en" ${config.langFilter.includes('12227') ? 'checked' : ''}> EN</label>
                        <label class="nh-setting-sub-item"><input type="checkbox" id="lf-jp" ${config.langFilter.includes('6346') ? 'checked' : ''}> JP</label>
                    </div>

                    <div class="nh-setting-group-title">${t('search_site_blacklist_section')}</div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_blacklist_hide')}</span>
                            <div class="nh-info-text">${t('desc_blacklist_hide')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-blacklist-hide" ${config.blacklistHide ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_quick_blacklist')}</span>
                            <div class="nh-info-text">${isUserLoggedIn() ? t('desc_quick_blacklist_ready') : t('desc_quick_blacklist_login_required')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-detail-quick-blacklist" ${config.quickBlacklist ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_blacklist_filter_tools')}</span>
                            <div class="nh-info-text">${t('desc_blacklist_filter_tools')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-blacklist-filter-tools" ${config.blacklistFilterTools ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                </div>

                <!-- Tab: Data -->
                <div id="tab-data" class="nh-tab-content">
                            <div class="nh-data-summary">${lang === 'zh' ? '本机数据' : 'Local data'} · ${config.metaCache ? t('lbl_meta_cache') : (lang === 'zh' ? '缓存关闭' : 'Cache off')} · ${Config.get('githubSync')?.enabled ? (lang === 'zh' ? '同步已启用' : 'Sync on') : (lang === 'zh' ? '同步关闭' : 'Sync off')}</div>
                            <details class="nh-data-fold"><summary>${lang === 'zh' ? '运行诊断' : 'Diagnostics'}</summary>
                                <pre class="nh-safe-report"></pre>
                                <div class="nh-api-key-actions">
                                    <button class="nh-btn nh-btn-secondary nh-diag-refresh" type="button">${lang === 'zh' ? '刷新状态' : 'Refresh'}</button>
                                    <button class="nh-btn nh-btn-secondary nh-diag-copy" type="button">${lang === 'zh' ? '复制诊断' : 'Copy diagnostics'}</button>
                                </div>
                                <p class="nh-info-text">${lang === 'zh' ? '不含账号、密钥、网址或阅读记录。若菜单缺失，在当前页面地址末尾加 #nh-startup 查看启动诊断。' : 'Omits credentials, accounts, URLs and history. Append #nh-startup to the page address if the menu is missing.'}</p>
                            </details>
                            <details class="nh-data-fold"><summary>${lang === 'zh' ? '词库、缓存与调试' : 'Dictionary, cache and debug'}</summary>
                    <div class="nh-setting-group-title">${t('grp_data')}</div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_dev_panel')}</span>
                            <div class="nh-info-text">${t('desc_dev_panel')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-dev-panel" ${config.devPanel ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_meta_cache')}</span>
                            <div class="nh-info-text">${t('desc_meta_cache')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-meta-cache" ${config.metaCache ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                        <div class="nh-setting-item">
                            <div class="nh-setting-content">
                                <span class="nh-setting-label">${t('lbl_auto_db_update')}</span>
                                <div class="nh-info-text">${t('desc_auto_db_update')}</div>
                            </div>
                            <label class="nh-switch"><input type="checkbox" id="cfg-auto-db-update" ${config.autoDbUpdate ? 'checked' : ''}><span class="nh-slider"></span></label>
                        </div>
                    <div class="nh-info-text">${t('desc_mirror')}</div>
                    <div class="nh-force-update-wrap">
                        <button type="button" class="nh-btn nh-btn-secondary nh-btn-block" id="nh-force-update"><i class="fa fa-refresh"></i> ${t('btn_update')}</button>
                    </div>
                    </details>
                            <details class="nh-data-fold"><summary>${lang === 'zh' ? '备份与恢复' : 'Backup and restore'}</summary>
                    <div class="nh-api-key-card">
                        <div class="nh-info-text">${t('desc_backup')}</div>
                        <div class="nh-api-key-actions">
                            <button type="button" class="nh-btn nh-btn-secondary" id="nh-settings-export">${t('btn_export')}</button>
                            <button type="button" class="nh-btn nh-btn-secondary" id="nh-settings-import">${t('btn_import')}</button>
                            <span class="nh-info-text">${lang === 'zh' ? '包含筛选方案和页书签备注' : 'Includes filter presets and bookmark notes'}</span>
                        </div>
                        <input type="file" id="nh-settings-import-file" accept="application/json,.json" hidden>
                    </div>
                    </details>
                            <div id="nh-data-message" class="nh-api-key-message" aria-live="polite"></div>
                            <details class="nh-data-fold"><summary>${t('gh_sync_title')}</summary>
                    <section id="nh-github-sync" aria-labelledby="nh-gh-sync-title">
                        <div class="nh-setting-group-title nh-gh-sync-row">
                            <label id="nh-gh-sync-title" for="nh-gh-sync-enabled">${t('gh_sync_title')}</label>
                            <label class="nh-switch">
                                <input type="checkbox" role="switch" id="nh-gh-sync-enabled" aria-labelledby="nh-gh-sync-title" aria-describedby="nh-gh-sync-notice">
                                <span class="nh-slider"></span>
                            </label>
                        </div>
                        <div class="nh-api-key-card">
                            <div class="nh-info-text" id="nh-gh-sync-notice">${t('gh_sync_notice')}</div>
                            <label class="nh-setting-label" for="nh-gh-sync-repo">${t('gh_sync_repo')}</label>
                            <input class="nh-password-input" id="nh-gh-sync-repo" type="text" placeholder="owner/repository" autocomplete="off" spellcheck="false" autocapitalize="none">
                            <div class="nh-gh-sync-row">
                                <label class="nh-setting-label" for="nh-gh-sync-token">${t('gh_sync_token')}</label>
                                <span id="nh-gh-sync-token-state"></span>
                            </div>
                            <input class="nh-password-input" id="nh-gh-sync-token" type="password" autocomplete="off" spellcheck="false"
                                aria-describedby="nh-gh-sync-token-state" placeholder="${t('gh_sync_token_placeholder')}">
                            <div class="nh-api-key-actions">
                                <button type="button" class="nh-btn nh-btn-secondary" id="nh-gh-sync-token-save">${t('gh_sync_token_save')}</button>
                                <button type="button" class="nh-btn nh-btn-secondary" id="nh-gh-sync-test">${t('gh_sync_test')}</button>
                                <button type="button" class="nh-btn nh-btn-secondary" id="nh-gh-sync-token-clear">${t('gh_sync_token_clear')}</button>
                            </div>
                            <div class="nh-api-key-message" id="nh-gh-sync-token-message" aria-live="polite"></div>
                            <div class="nh-setting-label" id="nh-gh-sync-scope">${t('gh_sync_scope')}</div>
                            <div class="nh-gh-sync-scopes" role="group" aria-labelledby="nh-gh-sync-scope">
                                ${Object.values(githubSyncScopes).map(name => `
                                    <label><input type="checkbox" id="nh-gh-sync-${name}">${t('gh_sync_scope_' + name)}</label>`).join('')}
                            </div>
                            <details id="nh-gh-sync-paths">
                                <summary tabindex="0">${t('gh_sync_paths')}</summary>
                                <label class="nh-setting-label" for="nh-gh-sync-blocklist-path">${t('gh_sync_blocklist_path')}</label>
                                <input class="nh-password-input" type="text" id="nh-gh-sync-blocklist-path" placeholder="nhentai/blocklist.json" autocomplete="off" spellcheck="false" autocapitalize="none">
                                <label class="nh-setting-label" for="nh-gh-sync-profile-path">${t('gh_sync_profile_path')}</label>
                                <input class="nh-password-input" type="text" id="nh-gh-sync-profile-path" placeholder="nhentai/profile.json" autocomplete="off" spellcheck="false" autocapitalize="none">
                            </details>
                            <div class="nh-gh-sync-row">
                                <button type="button" class="nh-btn nh-btn-secondary" id="nh-gh-sync-save">${t('gh_sync_save')}</button>
                                <span class="nh-api-key-message" id="nh-gh-sync-message" aria-live="polite"></span>
                            </div>
                            <div class="nh-gh-sync-row">
                                <span class="nh-sync-status" id="nh-gh-sync-status" role="status" aria-live="polite"></span>
                                <button type="button" class="nh-btn nh-btn-secondary" id="nh-gh-sync-now">${t('gh_sync_now')}</button>
                            </div>
                        </div>
                    </section>
                    </details>
                            <details class="nh-data-fold"><summary>${t('grp_api_key')}</summary>
                    <div class="nh-api-key-card">
                        <div class="nh-setting-content nh-api-key-content">
                            <span class="nh-setting-label">${t('lbl_api_key')}</span>
                            <div class="nh-info-text">${t('desc_api_key')}</div>
                        </div>
                        <input type="password" id="cfg-api-key" class="nh-password-input" autocomplete="off" spellcheck="false" placeholder="${t('ph_api_key')}">
                        <div class="nh-api-key-status">
                            <span>${t('lbl_api_key')}: <strong id="cfg-api-key-state">${config.apiKeyConfigured ? t('api_key_configured') : t('api_key_not_configured')}</strong></span>
                            <span>${t('btn_api_key_test')}: <strong id="cfg-api-key-test-state">${formatApiKeyTestStatus(config.apiKeyTestStatus)}</strong></span>
                        </div>
                        <div class="nh-api-key-actions">
                            <button class="nh-btn nh-btn-secondary" id="nh-api-key-save" type="button">${t('btn_api_key_save')}</button>
                            <button class="nh-btn nh-btn-secondary" id="nh-api-key-test" type="button">${t('btn_api_key_test')}</button>
                            <button class="nh-btn nh-btn-secondary" id="nh-api-key-clear" type="button">${t('btn_api_key_clear')}</button>
                        </div>
                        <div id="nh-api-key-message" class="nh-api-key-message" aria-live="polite"></div>
                                </div>
                            </details>
                            <details class="nh-data-fold nh-data-danger"><summary>${lang === 'zh' ? '重置设置' : 'Reset settings'}</summary>
                                <button type="button" class="nh-btn nh-btn-secondary" id="nh-settings-reset">${t('btn_reset')}</button>
                            </details>

                </div>
            </div>

            <div class="nh-settings-actions">
                        <span class="nh-block-autosave">${lang === 'zh' ? '单本操作即时保存' : 'Changes saved immediately'}</span>
                        <button type="button" class="nh-btn nh-btn-primary nh-block-done">${lang === 'zh' ? '完成' : 'Done'}</button>
                <button type="button" class="nh-btn nh-btn-secondary" id="nh-settings-shortcuts"
                    title="${t('shortcuts_title')} (?)" aria-label="${t('shortcuts_title')}" aria-haspopup="dialog">?<span> ${t('shortcuts_title')}</span></button>
                <button class="nh-btn nh-btn-secondary" id="nh-settings-cancel">${t('btn_cancel')}</button>
                <button class="nh-btn nh-btn-primary" id="nh-settings-save">${t('btn_save')}</button>
            </div>
        </div>`;

        // 全屏阅读器也在顶层，其同级元素无法覆盖它。
        const fullscreen = document.fullscreenElement;
        const host = fullscreen?.id === 'nh-reading-overlay' ? fullscreen : document.body;
        const confirmTimers = new Set();
        const leaveFullscreen = () => {
            if (document.fullscreenElement !== host) document.body.appendChild(overlay);
        };
        let selects, blocklistPanel, githubPanel, releaseExperience, isSaving = false;
        session.closeModal = closeModal;
        host.appendChild(overlay);
        if (host !== document.body) document.addEventListener('fullscreenchange', leaveFullscreen, { once: true });
        overlay.querySelectorAll('.nh-switch input, .nh-setting-control input, .nh-setting-control select').forEach(input => {
            const label = input.closest('.nh-setting-item')?.querySelector('.nh-setting-label');
            if (label) input.setAttribute('aria-label', label.textContent);
        });

        const modal = overlay.querySelector('#nh-settings-modal');
        if (typeof Experience !== 'undefined') releaseExperience = Experience.settings(modal, lang === 'en');
        selects = setupSettingsSelects(overlay, modal);
        githubPanel = setupGitHubSyncSettings(modal, t, githubDraft, () => blocklistPanel?.updateSync());
        function bindDependentControls(id, selector) {
            const master = document.getElementById(id);
            const sync = () => {
                overlay.querySelectorAll(selector).forEach(control => {
                    control.disabled = !master.checked;
                    control.closest('.nh-setting-item').classList.toggle('nh-disabled', control.disabled);
                    if (control.nextElementSibling?.matches('.nh-select-trigger')) {
                        control.nextElementSibling.disabled = control.disabled;
                    }
                });
            };
            master.addEventListener('change', sync);
            sync();
        }
        bindDependentControls('cfg-reading-mode', '[id^="cfg-reading-mode-"]');
        bindDependentControls('cfg-suggestions', '#cfg-suggestion-mode');
        bindDependentControls('cfg-trans', '#cfg-trans-mode');
        function syncDeviceDefaults() {
            const preload = document.getElementById('cfg-reading-mode-preload');
            const concurrency = document.getElementById('cfg-reading-mode-concurrency');
            preload.placeholder = autoLabel('preload');
            concurrency.options[0].textContent = autoLabel('concurrency');
            // 通过现有实例的 value setter 同步自定义按钮，不触发设置变更。
            if (concurrency.value === '0') concurrency.value = '0';
        }
        window.addEventListener('resize', syncDeviceDefaults);
        function handleModalKeydown(event) {
            if (typeof ShortcutsHelp !== 'undefined' && ShortcutsHelp.isOpen()) return;
            if (event.key === 'Escape') {
                if (!isPlainEscape(event)) return;
                event.preventDefault();
                event.stopImmediatePropagation?.();
                if (isSaving || event.repeat || selects.keydown(event)) return;
                if (session.activeTab === 'blocklist' && blocklistPanel?.cancelConfirm?.() === true) return;
                closeModal();
                return;
            }
            if (selects.keydown(event)) return;
            trapModalTab(event, overlay);
            const currentTab = event.target === modal ? modal.querySelector('.nh-tab-btn.active') : event.target;
            if (tabs.includes(currentTab) && ['ArrowRight','ArrowLeft','ArrowUp','ArrowDown','Home','End'].includes(event.key)) {
                event.preventDefault();
                const delta = ['ArrowRight','ArrowDown'].includes(event.key) ? 1 : -1;
                const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
                    : (tabs.indexOf(currentTab) + delta + tabs.length) % tabs.length;
                session.switchTab(tabs[index].dataset.tab);
            }
        }
        function closeModal({ rebuilding = false } = {}) {
            if (isSaving || session.closeModal !== closeModal) return;
            session.closeModal = null;
            session.switchTab = null;
            try {
                if (typeof ShortcutsHelp !== 'undefined' && ShortcutsHelp.isOpen()) ShortcutsHelp.close();
                releaseExperience?.();
            selects?.destroy();
                githubPanel?.destroy();
                window.removeEventListener?.('resize', syncDeviceDefaults);
                document.removeEventListener('fullscreenchange', leaveFullscreen);
                document.removeEventListener('keydown', handleModalKeydown);
                confirmTimers.forEach(clearTimeout);
                if (blocklistPanel) Config.onBlocklistBlurChange = null;
                blocklistPanel?.destroy?.();
            } finally {
                overlay.remove();
                if (!rebuilding) endSettingsSession(session);
            }
        }
        document.addEventListener('keydown', handleModalKeydown);

        // Tab Switching Logic
        const tabs = Array.from(overlay.querySelectorAll('.nh-tab-btn'));
        const contents = overlay.querySelectorAll('.nh-tab-content');
        const body = overlay.querySelector('.nh-modal-body');
        session.activeTab = null;
        const rememberScroll = () => {
            if (session.activeTab) session.scrollPositions.set(session.activeTab, body.scrollTop);
        };
        const activateTab = (name, focus = false) => {
            const target = tabs.find(tab => tab.dataset.tab === name);
            if (!target) return false;
            selects.close();
            if (focus) target.focus({ preventScroll: true });
            target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
            if (session.activeTab === name) return true;
            rememberScroll();
            if (session.activeTab === 'blocklist') {
                blocklistPanel?.deactivate?.();
                session.openedByBlocklistManager = false;
            }
            if (name === 'blocklist' && session.activeTab) session.beforeBlocklist = session.activeTab;
            const managing = name === 'blocklist';
            modal.classList.toggle('nh-managing', managing);
            modal.classList.toggle('nh-only-blocks', managing && session.openedByBlocklistManager);
            modal.querySelector('#nh-settings-title').textContent = managing && session.openedByBlocklistManager
                ? t('gallery_block_list') : t('title');
            session.activeTab = name;
            tabs.forEach(btn => {
                btn.tabIndex = -1;
                btn.classList.remove('active');
                btn.setAttribute('aria-selected', 'false');
            });
            contents.forEach(c => c.classList.remove('active'));

            target.tabIndex = 0;
            target.classList.add('active');
            target.setAttribute('aria-selected', 'true');
            const panel = document.getElementById(`tab-${name}`);
            panel.classList.add('active');
            if (name === 'blocklist' && typeof BlocklistPanel !== 'undefined') {
                // 面板随语言重建，检索、排序和选择状态由整个设置会话持有。
                blocklistPanel ??= BlocklistPanel.mount(panel, {
                    session: session.blocklistSession, t,
                    onOpenSyncConfig: () => SettingsModal.switchTab('data', { focusSelector: '#nh-github-sync' }),
                    syncDirtyMessage: githubPanel.dirtyMessage,
                    getBlur: () => Config.get('blocklistBlurCovers'),
                    refreshBlur: () => GMCompat.refreshValues(['user_settings']),
                    setBlur: enabled => confirmPersistence(Config.set('blocklistBlurCovers', enabled))
                });
                Config.onBlocklistBlurChange = blocklistPanel.syncBlur;
                blocklistPanel.activate();
            }
            body.scrollTop = session.scrollPositions.get(name) ?? 0;
            return true;
        };
        function focusSection(selector) {
            if (!selector) return;
            const section = modal.querySelector('.nh-tab-content.active')?.querySelector(selector);
            if (!section) return;
            const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
            const fold = section.closest('details');
            if (fold) fold.open = true;
            section.scrollIntoView?.({ block: 'start', behavior: reduced ? 'instant' : 'smooth' });
            const input = section.querySelector('#nh-gh-sync-repo') || section;
            input.focus({ preventScroll: true });
        }
        session.switchTab = (name, { focusSelector } = {}) => {
            if (!activateTab(name, true)) return false;
            focusSection(focusSelector);
            return true;
        };

        tabs.forEach(tab => {
            const panel = overlay.querySelector('#tab-' + tab.dataset.tab);
            tab.id = 'nh-tab-' + tab.dataset.tab;
            tab.setAttribute('aria-controls', panel.id);
            panel.setAttribute('role', 'tabpanel');
            panel.setAttribute('aria-labelledby', tab.id);
            tab.onclick = () => activateTab(tab.dataset.tab);
        });
        if (!activateTab(tab)) activateTab('browse');
        modal.focus({ preventScroll: true });
        focusSection(focusSelector);
        OverlayScrollLock.ensurePosition();

        // Quick Tags Toggle Logic
        const qtSwitch = document.getElementById('cfg-quicktags');
        const qtList = document.getElementById('cfg-quicktags-list');
        const modeGroup = overlay.querySelector('.nh-mode-group');
        const selectedMode = () => modeGroup.querySelector(':checked').value;
        const popupPreviewSettings = document.getElementById('cfg-hover-popup-settings');
        qtSwitch.addEventListener('change', () => {
            qtList.classList.toggle('is-hidden', !qtSwitch.checked);
        });
        modeGroup.addEventListener('change', () => {
            popupPreviewSettings.classList.toggle('is-hidden', selectedMode() !== 'hover');
            modeGroup.querySelector('.nh-info-text').textContent = t('hint_' + selectedMode());
        });

        // 读取表单当前值并按设置项规则规整；保存与切换语言共用。
        const readSettingsForm = () => {
            const newQt = {};
            overlay.querySelectorAll('input[data-qt-key]').forEach(inp => newQt[inp.dataset.qtKey] = inp.checked);

            const newFilters = [];
            if(document.getElementById('lf-cn').checked) newFilters.push('29963');
            if(document.getElementById('lf-en').checked) newFilters.push('12227');
            if(document.getElementById('lf-jp').checked) newFilters.push('6346');

            return {
                settingsLanguage: lang,
                disableAutoDbUpdate: !document.getElementById('cfg-auto-db-update').checked,
                enableTranslation: document.getElementById('cfg-trans').checked,
                translationMode: document.getElementById('cfg-trans-mode').value,
                uploadTimeDisplayMode: document.getElementById('cfg-upload-time-mode').value,
                enableSuggestions: document.getElementById('cfg-suggestions').checked,
                searchSuggestionMode: document.getElementById('cfg-suggestion-mode').value,
                enableQuickTags: qtSwitch.checked,
                showPageSettingsButton: forcedButton ? Config.get('showPageSettingsButton')
                    : document.getElementById('cfg-page-btn').checked,
                showLangDropDown: document.getElementById('cfg-show-lang-dropdown').checked,
                showPageNumbers: document.getElementById('cfg-page-numbers').checked,
                previewMode: selectedMode(),
                popupHoverPreviewImageScalePercent: Math.max(60, Math.min(160, Number(document.getElementById('cfg-hover-popup-scale').value) || 100)),
                popupHoverPreviewPosition: document.getElementById('cfg-hover-popup-position').value,
                enableReadingMode: document.getElementById('cfg-reading-mode').checked,
                readingModeAutoEnter: document.getElementById('cfg-reading-mode-auto-enter').checked,
                ...ReaderSettings.normalize({
                    readingModeBackground: document.getElementById('cfg-reading-mode-background').value,
                    readingModeShowCornerPage: document.getElementById('cfg-reading-mode-corner').checked,
                    readingModePreloadAhead: document.getElementById('cfg-reading-mode-preload').value,
                    readingModeImageConcurrency: document.getElementById('cfg-reading-mode-concurrency').value,
                    readingModeScrollStepPercent: document.getElementById('cfg-reading-mode-step').value,
                    readingModeImageScalePercent: document.getElementById('cfg-reading-mode-width').value,
                    readingModeImageGap: document.getElementById('cfg-reading-mode-gap').value,
                    readingModeFitMode: document.getElementById('cfg-reading-mode-fit').value,
                    readingModeAutoScrollSpeed: document.getElementById('cfg-reading-mode-autoscroll-speed').value
                }),
                enableInfiniteScroll: document.getElementById('cfg-infinite-scroll').checked,
                enableFullBlacklistHide: document.getElementById('cfg-blacklist-hide').checked,
                enableDetailQuickBlacklist: document.getElementById('cfg-detail-quick-blacklist').checked,
                enableUserSettingsBlacklistFilter: document.getElementById('cfg-blacklist-filter-tools').checked,
                showDevPanel: document.getElementById('cfg-dev-panel').checked,
                enableMetaPersistentCache: document.getElementById('cfg-meta-cache').checked,
                quickTagsSettings: newQt,
                langFilter: newFilters
            };
        };

        // Actions
        document.getElementById('nh-settings-shortcuts').onclick = () => {
            if (isSaving || session.closeModal !== closeModal) return;
            selects.close();
            ShortcutsHelp.open({ settings: overlay, lang });
        };

        // 别名单独提交。草稿只属于当前设置会话，不进入 Config 或备份。
        const aliasInput = document.getElementById('nh-tag-aliases-input');
        const aliasSave = document.getElementById('nh-tag-alias-save');
        const aliasDiscard = document.getElementById('nh-tag-alias-discard');
        const aliasMessage = document.getElementById('nh-tag-alias-message');
        let focusAliasAfterRead = false, aliasesReady = false;
        function setSaving(saving) {
            isSaving = saving;
            aliasInput.disabled = aliasDiscard.disabled = saving;
            aliasSave.disabled = saving || !aliasesReady;
        }
        const aliasStatus = (message, state = 'failure') => {
            aliasMessage.textContent = message;
            aliasMessage.dataset.state = state;
        };
        function loadAliases() {
            session.aliasBase = TagAliases.getAll();
            session.aliasOriginal = TagAliases.formatLines(session.aliasBase);
            aliasInput.value = session.aliasOriginal;
            delete session.aliasDraft;
            aliasDiscard.hidden = true;
        }
        // 删除全部别名也是草稿。以回填时的文本为准，手动改回原值即可解除保存拦截。
        function syncAliasDraft() {
            const dirty = aliasInput.value !== session.aliasOriginal;
            if (dirty) session.aliasDraft = aliasInput.value;
            else delete session.aliasDraft;
            aliasDiscard.hidden = !dirty;
            if (aliasInput.readOnly) aliasStatus(t('tag_alias_read_failed'));
            else aliasStatus(dirty ? t('tag_alias_unsaved') : '', dirty ? 'pending' : '');
            return dirty;
        }
        function hasUnsavedAliasDraft() {
            if (!syncAliasDraft()) return false;
            activateTab('translate');
            focusAliasAfterRead = aliasSave.disabled;
            (aliasSave.disabled ? aliasDiscard : aliasSave).focus();
            return true;
        }
        aliasInput.readOnly = false;
        if (session.aliasDraft == null) loadAliases();
        else {
            aliasInput.value = session.aliasDraft;
            syncAliasDraft();
        }
        aliasInput.oninput = syncAliasDraft;
        aliasDiscard.onclick = () => {
            if (isSaving || session.closeModal !== closeModal) return;
            loadAliases();
            if (!aliasInput.readOnly) aliasStatus('', '');
            aliasInput.focus();
        };
        setSaving(false);
        // GM4 可能还在回读。只回填未编辑的表单，不覆盖输入或重建后的新面板。
        void TagAliases.refresh().catch(() => false).then(ok => {
            if (session.closeModal !== closeModal) return;
            if (!ok) {
                aliasInput.readOnly = true;
                return aliasStatus(t('tag_alias_read_failed'));
            }
            if (session.aliasDraft == null && aliasInput.value === session.aliasOriginal) loadAliases();
            aliasesReady = true;
            aliasSave.disabled = isSaving;
            if (focusAliasAfterRead && document.activeElement === aliasDiscard) aliasSave.focus();
        });
        aliasSave.onclick = async () => {
            if (isSaving || aliasSave.disabled || session.closeModal !== closeModal) return;
            const { entries, invalidLines, truncated } = TagAliases.parseLines(aliasInput.value);
            if (invalidLines.length) return aliasStatus(t('tag_alias_invalid', { lines: invalidLines.join(', ') }));
            if (truncated) return aliasStatus(t('tag_alias_limit'));
            setSaving(true);
            try {
                const { ok, count, full } = await TagAliases.setAll(entries, session.aliasBase);
                if (full) return aliasStatus(t('tag_alias_limit'));
                if (!ok) {
                    // 本次拒写已在别名区报告，结束失败批次，避免下次保存设置误报失败。
                    await GMCompat.flush();
                    return aliasStatus(t('storage_write_failed'));
                }
                loadAliases();
                aliasStatus(t('tag_alias_saved', { count }), 'success');
            } finally {
                setSaving(false);
            }
        };

        const dataMessage = document.getElementById('nh-data-message');
        const setDataMessage = (message, state = '') => {
            dataMessage.textContent = message || '';
            dataMessage.dataset.state = state;
        };

        // 危险操作不弹原生 confirm()：第一次点击显示说明并进入待确认状态，几秒内再点一次才执行。
        const armConfirm = (button, message, onConfirm) => {
            const idleHtml = button.innerHTML;
            let timer = null;
            button.onclick = () => {
                if (button.dataset.armed === '1') {
                    clearTimeout(timer);
                    delete button.dataset.armed;
                    button.innerHTML = idleHtml;
                    setDataMessage('');
                    return onConfirm();
                }
                button.dataset.armed = '1';
                button.textContent = t('btn_confirm_again');
                setDataMessage(message);
                timer = setTimeout(() => {
                    delete button.dataset.armed;
                    button.innerHTML = idleHtml;
                    setDataMessage('');
                }, 5000);
                confirmTimers.add(timer);
            };
        };

        armConfirm(document.getElementById('nh-force-update'), t('confirm_update'), () => {
            closeModal();
            DB.update(true);
        });

        document.getElementById('nh-settings-export').onclick = async () => {
            let payload;
            try {
                payload = await SettingsBackup.snapshot();
            } catch {
                setDataMessage(t('msg_export_failed'), 'failure');
                return;
            }
            const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = `nhentai-pro-settings-${new Date().toISOString().slice(0, 10)}.json`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            setDataMessage(t('msg_export_done'), 'success');
        };

        const importFileInput = document.getElementById('nh-settings-import-file');
        document.getElementById('nh-settings-import').onclick = () => importFileInput.click();
        importFileInput.onchange = async () => {
            const file = importFileInput.files?.[0];
            importFileInput.value = '';
            if (!file || isSaving || hasUnsavedAliasDraft()) return;
            setSaving(true);
            setDataMessage('');
            try {
                let payload;
                try {
                    payload = SettingsBackup.parse(await file.text());
                } catch {
                    setDataMessage(t('msg_import_invalid'), 'failure');
                    return;
                }
                const patch = pickImportedSettings(payload.settings);
                if (!await confirmPersistence(Config.setMany(patch, session.draftValues))) return;
                ReadingModeStorage.merge(payload.readingProgress);
                const merged = await GMCompat.flush() && await SettingsBackup.merge(payload).catch(() => false);
                if (!await confirmPersistence(merged, GMCompat.flush())) {
                    setDataMessage(t('msg_import_incomplete'), 'failure');
                    return;
                }
                if (patch.enableMetaPersistentCache === false && !await clearGalleryCache()) return;
            } finally {
                setSaving(false);
            }
            if (!hasUnsavedAliasDraft()) location.reload();
        };

        armConfirm(document.getElementById('nh-settings-reset'), t('confirm_reset'), async () => {
            if (isSaving || hasUnsavedAliasDraft()) return;
            setSaving(true);
            try {
                const defaults = pickImportedSettings(DEFAULT_CONFIG);
                delete defaults.settingsLanguage;
                if (!await confirmPersistence(Config.setMany(defaults, session.draftValues))) return;
            } finally {
                setSaving(false);
            }
            if (!hasUnsavedAliasDraft()) location.reload();
        });

        const apiKeyInput = document.getElementById('cfg-api-key');
        const apiKeyState = document.getElementById('cfg-api-key-state');
        const apiKeyTestState = document.getElementById('cfg-api-key-test-state');
        const apiKeyMessage = document.getElementById('nh-api-key-message');
        const apiKeyTestButton = document.getElementById('nh-api-key-test');
        // 未保存的 API Key 输入通过 .value 回填，不拼进 HTML。
        apiKeyInput.value = apiKeyDraft;
        const setApiKeyMessage = (message, state = '') => {
            apiKeyMessage.textContent = message || '';
            apiKeyMessage.dataset.state = state;
        };

        const saveButton = document.getElementById('nh-api-key-save');
        const clearButton = document.getElementById('nh-api-key-clear');
        const setKeyBusy = busy => {
            saveButton.disabled = clearButton.disabled = apiKeyTestButton.disabled = apiKeyInput.disabled = busy;
        };
        const saveKey = async nextApiKey => {
            setKeyBusy(true);
            try {
                const saved = Config.setMany({ apiKey: nextApiKey, apiKeyTestStatus: '', apiKeyTestedAt: 0 });
                if (!await confirmPersistence(saved)) return setApiKeyMessage(t('storage_write_failed'), 'failure');
                apiKeyInput.value = '';
                apiKeyState.textContent = t(nextApiKey ? 'api_key_configured' : 'api_key_not_configured');
                apiKeyTestState.textContent = '—';
                setApiKeyMessage(t(nextApiKey ? 'api_key_saved' : 'api_key_cleared'), 'success');
            } finally {
                setKeyBusy(false);
            }
        };
        clearButton.onclick = () => saveKey('');
        saveButton.onclick = () => {
            const key = apiKeyInput.value.trim();
            if (!key) return setApiKeyMessage(t('api_key_empty'), 'failure');
            return saveKey(key);
        };

        apiKeyTestButton.onclick = async () => {
            setKeyBusy(true);
            await Config.refreshCredentials();
            const testKey = apiKeyInput.value.trim() || String(Config.get('apiKey') || '').trim();
            if (!testKey) {
                setKeyBusy(false);
                setApiKeyMessage(t('api_key_empty'), 'failure');
                return;
            }
            const testingSaved = testKey === Config.get('apiKey');
            apiKeyTestButton.textContent = t('api_key_testing');
            setApiKeyMessage(t('api_key_testing'));
            try {
                const result = await testConfiguredApiKey(testKey).catch(() => null);
                const nextStatus = result?.ok ? 'success' : 'failure';
                if (testingSaved && testKey === Config.get('apiKey')) {
                    const saved = Config.setMany({ apiKeyTestStatus: nextStatus, apiKeyTestedAt: Date.now() });
                    if (!await confirmPersistence(saved)) return setApiKeyMessage(t('storage_write_failed'), 'failure');
                }
                apiKeyTestState.textContent = formatApiKeyTestStatus(nextStatus);
                setApiKeyMessage(formatApiKeyTestStatus(nextStatus), nextStatus);
            } finally {
                setKeyBusy(false);
                apiKeyTestButton.textContent = t('btn_api_key_test');
            }
        };

        // 切换界面语言时带上未保存的表单值和当前标签页，重建后不丢改动。
        const langSwitch = document.getElementById('nh-lang-switch');
        langSwitch.onclick = () => {
            if (isSaving || githubPanel.saving || session.closeModal !== closeModal) return;
            rememberScroll();
            renderSettingsModal(session, {
                draft: { ...readSettingsForm(), settingsLanguage: lang === 'zh' ? 'en' : 'zh' },
                tab: session.activeTab,
                apiKeyDraft: apiKeyInput.value,
                githubDraft: githubPanel.draft()
            });
        };

        const settingsCancel = document.getElementById('nh-settings-cancel');
        settingsCancel.onclick = () => closeModal();
        modal.querySelector('.nh-block-done').onclick = () => {
            if (session.openedByBlocklistManager) closeModal();
            else activateTab(session.beforeBlocklist || 'browse', true);
        };
        overlay.onclick = (e) => { if (e.target === overlay) closeModal(); };

        // 保留弹窗首次打开时的生效值，保存失败或清缓存重试时也使用同一判断。
        session.reloadBaseline ??= {
            settingsLanguage: Config.get('settingsLanguage'),
            enableTranslation: Config.get('enableTranslation'),
            enableInfiniteScroll: Config.get('enableInfiniteScroll')
        };
        const requiresReload = patch => Object.entries(session.reloadBaseline).some(([key, value]) => patch[key] !== value);
        const settingsSave = document.getElementById('nh-settings-save');
        const syncSaveLabel = () => {
            settingsSave.textContent = t(requiresReload(readSettingsForm()) ? 'btn_save_reload' : 'btn_save');
        };
        overlay.addEventListener('change', syncSaveLabel);
        syncSaveLabel();
        settingsSave.onclick = async () => {
            if (isSaving || hasUnsavedAliasDraft()) return;
            const patch = readSettingsForm();
            // 没有改动时不刷新页面，保留无限滚动已加载的内容和滚动位置。
            const edits = Object.keys(patch).filter(key =>
                (session.draftValues.has(key) && Config.dirty.has(key)) || !isSettingValueEqual(Config.get(key), patch[key]));
            if (!edits.length && !session.pendingCacheClear && !session.pendingKeys.size) return closeModal();
            const shouldClear = !patch.enableMetaPersistentCache
                && (session.pendingCacheClear || Config.committedSettings.enableMetaPersistentCache !== false);
            setSaving(true);
            settingsSave.disabled = settingsCancel.disabled = langSwitch.disabled = true;
            try {
                if (edits.length) {
                    const changes = Object.fromEntries(edits.map(key => [key, patch[key]]));
                    if (!await confirmPersistence(Config.setMany(changes, session.draftValues))) return;
                    edits.forEach(key => session.pendingKeys.add(key));
                }
                if (shouldClear && !await clearGalleryCache()) return;
            } finally {
                setSaving(false);
                settingsSave.disabled = settingsCancel.disabled = langSwitch.disabled = false;
            }
            // 保存期间即使有迟到的输入事件，也要保留草稿和已提交设置的刷新任务。
            if (hasUnsavedAliasDraft()) return;
            const changedKeys = [...session.pendingKeys];
            closeModal();
            if (requiresReload(patch)) {
                location.reload();
                return;
            }

            // 非结构性开关/参数热更新：保留当前页面、无限滚动已追加内容与滚动位置。
            if (changedKeys.includes('previewMode')) remountPreviews();
            if (changedKeys.includes('showPageSettingsButton')) updatePageSettingsButton();
            if (changedKeys.includes('showLangDropDown') || changedKeys.includes('langFilter')) {
                document.getElementById('nh-lang-filter')?.remove();
                setupLanguageFilterUI();
                runLanguageFilter(document, Config.get('langFilter'));
            }
            if (changedKeys.includes('enableFullBlacklistHide')) {
                SiteBlacklist.apply(document);
            }
            if (changedKeys.includes('translationMode')) {
                previewStates.forEach(state => { state.tagsHtml = ''; });
                resetTagTranslationState(document);
                runContentTranslation(document);
            }
            if (changedKeys.includes('uploadTimeDisplayMode')) {
                queryAll(document, 'time').forEach(t => {
                    delete t.dataset.nhTranslatedTime;
                    delete t.dataset.nhTranslatedAt;
                });
                runUITranslation(document);
            }
            if (changedKeys.includes('showPageNumbers')) {
                if (!Config.get('showPageNumbers')) {
                    queryAll(document, '.nh-page-number').forEach(el => el.remove());
                    queryAll(document, GALLERY_SELECTORS.coverLink).forEach(cover => { delete cover.dataset.pageProcessed; });
                } else {
                    GalleryMeta.refresh(document);
                }
            }
            if (changedKeys.some(key => ['enableSuggestions', 'searchSuggestionMode', 'enableQuickTags', 'quickTagsSettings'].includes(key))) {
                setupSearchUI();
            }
            if (changedKeys.includes('popupHoverPreviewImageScalePercent') || changedKeys.includes('popupHoverPreviewPosition')) {
                syncPreviewPopupSettings();
            }
            if (changedKeys.some(k => k.startsWith('readingMode') || k === 'enableReadingMode')) {
                ReadingMode.refresh();
                applyReadingProgressBadges(getGalleryNodes(document));
            }
            if (changedKeys.includes('enableDetailQuickBlacklist')) {
                void refreshDetailQuickBlacklistButtons(document);
            }
            if (changedKeys.includes('enableUserSettingsBlacklistFilter')) {
                void UserSettingsBlacklistFilter.init(document);
            }
            if (changedKeys.includes('showDevPanel')) {
                Diagnostics.sync();
            }
        };
    }



