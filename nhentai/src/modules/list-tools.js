    // 方案只保存筛选条件，排除账号资料、词库和快速拉黑等操作状态。
    const ListTools = (() => {
        const text = (zh, en) => getSettingsLanguage() === 'en' ? en : zh;
        const limit = 20;
        let renderPresets;
        const presets = createGalleryStore('nh_filter_presets_v1', parse, () => renderPresets?.());

        function parse(value = []) {
            if (!Array.isArray(value) || value.length > limit) throw Error('Invalid filter presets');
            const names = new Set();
            return value.map(row => {
                const { name, reading, minPages, later, onlyPreferred, languages } = row || {};
                if (typeof name !== 'string' || !name.trim() || name.length > 40 || names.has(name.trim())
                    || !['all', 'unread', 'reading', 'finished'].includes(reading)
                    || !Number.isSafeInteger(minPages) || minPages < 0
                    || typeof later !== 'boolean' || typeof onlyPreferred !== 'boolean'
                    || !Array.isArray(languages) || languages.length > 3
                    || languages.some(id => !navbarLanguages.some(item => item.val === id))) throw Error('Invalid filter preset');
                names.add(name.trim());
                return { name: name.trim(), reading, minPages, later, onlyPreferred, languages: [...new Set(languages)] };
            });
        }

        function merge(values) {
            const incoming = parse(values);
            return presets.update(current => {
                const names = new Set(current.map(row => row.name));
                return [...current, ...incoming.filter(row => !names.has(row.name))].slice(0, limit);
            });
        }

        function mountPresets(panel, read, apply) {
            const group = document.createElement('div');
            group.className = 'nh-preset-tools';
            const list = document.createElement('select');
            const hint = text('筛选方案', 'Filter presets');
            list.setAttribute('aria-label', hint);
            const name = document.createElement('input');
            name.type = 'text';
            name.maxLength = 40;
            name.placeholder = text('新方案名称', 'Preset name');
            name.setAttribute('aria-label', name.placeholder);
            const selected = () => presets.get().find(row => row.name === list.value);
            const save = galleryButton('nh-preset-save', text('保存方案', 'Save preset'), async () => {
                const label = name.value.trim();
                if (!label) { name.focus(); return; }
                const row = { ...read(), name: label, languages: [...Config.get('langFilter')] };
                const existing = presets.get().find(item => item.name === label);
                if (existing && !window.confirm(text('替换同名筛选方案？', 'Replace this preset?'))) return;
                if (!Number.isSafeInteger(row.minPages)) return showToast(text('请填写有效的整数页数', 'Enter an integer page count'));
                const ok = await presets.update(rows => {
                    const match = rows.find(item => item.name === label);
                    if (JSON.stringify(existing) !== JSON.stringify(match) || (!match && rows.length >= limit)) return;
                    return [row, ...rows.filter(item => item.name !== label)];
                });
                if (!ok) return;
                if (!presets.get().some(item => item.name === label && JSON.stringify(item) === JSON.stringify(parse([row])[0]))) {
                    return showToast(text('方案已变更或已达 20 个上限，请核对', 'Presets changed or limit of 20 reached'));
                }
                renderPresets(label);
                name.value = '';
                showToast(text('已保存筛选方案', 'Preset saved'));
            });
            const use = galleryButton('nh-preset-use', text('应用', 'Apply'), async () => {
                const item = selected();
                if (!item) return;
                const { languages, name: label, ...conditions } = item;
                const draft = new Map();
                if (JSON.stringify(languages) !== JSON.stringify(Config.get('langFilter'))) {
                    if (!await Config.setMany({ langFilter: [...languages] }, draft).catch(() => false)) {
                        Config.rollbackDraft(draft);
                        return showToast(getUIText('storage_write_failed'), { type: 'error' });
                    }
                    document.getElementById('nh-lang-menu')?.dispatchEvent(new Event('nh-language-refresh'));
                }
                apply(conditions);
                showToast(conditions.onlyPreferred && !read().onlyPreferred
                    ? text('尚未设置偏好标签，已跳过“仅看命中”', 'No preferred tags. Skipped Matches only.')
                    : text('已应用方案 · ', 'Preset applied · ') + label);
            });
            const remove = galleryButton('nh-preset-delete', text('删除', 'Delete'), async () => {
                const item = selected();
                if (!item || !window.confirm(text('删除所选方案？不影响当前筛选。', 'Delete this preset? Current filters will stay.'))) return;
                await presets.update(rows => rows.filter(row => JSON.stringify(row) !== JSON.stringify(item)));
            });
            list.onchange = () => { use.disabled = remove.disabled = !selected(); };
            renderPresets = value => {
                const choice = value || list.value;
                list.replaceChildren(new Option(hint, ''), ...presets.get().map(row => new Option(row.name, row.name)));
                list.value = presets.get().some(item => item.name === choice) ? choice : '';
                list.onchange();
            };
            group.append(list, use, remove, name, save);
            const note = document.createElement('small');
            note.textContent = text('方案含语言、阅读状态、页数、稍后阅读和仅看命中。语言保存到全局，其他条件仅本页有效。偏好词沿用当前列表。',
                'Presets include language, reading status, pages, Read later and Matches only. Language is global. Other filters apply to this page using current keywords.');
            group.append(note);
            panel.append(group);
            presets.init();
            renderPresets();
        }

        const returnKey = 'nh-last-card-v1';
        const lifetime = 30 * 60 * 1000;
        let enabled = false, waiting = false, returning = false, target, returnButton, expireTimer;
        let revision = 0;
        function listCode() {
            // 这里只用于识别同一列表，不在会话存储中留下搜索词。
            let code = 0;
            for (const c of InfiniteScroll.getListKey()) code = (Math.imul(code, 31) + c.charCodeAt(0)) | 0;
            return code;
        }
        function discard() {
            target = null;
            waiting = returning = false;
            clearTimeout(expireTimer);
            if (returnButton) returnButton.hidden = true;
            try { sessionStorage.removeItem(returnKey); } catch {}
        }
        function remember(event) {
            const link = event.target.closest?.('.gallery a.cover');
            if (!enabled || !link || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey
                || event.defaultPrevented || link.target === '_blank' || !InfiniteScroll.isListPage()) return;
            const card = link.closest('.gallery');
            const id = getGalleryNodeId(card);
            if (!id || !validReadingId(id)) return;
            let page = InfiniteScroll.basePageNumber || InfiniteScroll.getPageNumberFromUrl();
            const section = InfiniteScroll.pageSections.find(item => item.container.contains(card));
            if (section) page = InfiniteScroll.getPageNumberFromUrl(section.url);
            try {
                if (GMCompat.hasReadError(READING_LIBRARY_KEY)) return;
                const raw = GMCompat.getValue(READING_LIBRARY_KEY);
                if ((typeof raw === 'string' ? JSON.parse(raw) : raw)?.paused) return discard();
                const row = { id, page, code: listCode(), top: Math.round(card.getBoundingClientRect().top),
                    time: Date.now(), filters: GalleryFilters.getState() };
                sessionStorage.setItem(returnKey, JSON.stringify(row));
                target = row;
                clearTimeout(expireTimer);
                expireTimer = setTimeout(discard, lifetime);
                waiting = true;
                if (returnButton) returnButton.hidden = true;
            } catch { /* 无会话存储时不干预原站导航。 */ }
        }

        function readTarget() {
            try {
                const row = JSON.parse(sessionStorage.getItem(returnKey));
                if (!row) return null;
                if (typeof row.id !== 'string' || !validReadingId(row.id) || !Number.isFinite(row.top)
                    || !Number.isInteger(row.page) || row.page < 1 || !Number.isFinite(row.time)
                    || row.time > Date.now() || Date.now() - row.time >= lifetime) { discard(); return null; }
                return row;
            } catch { return null; }
        }

        function jump(manual) {
            if (!enabled || !target || target.code !== listCode() || waiting || !InfiniteScroll.isListPage()) return;
            if (Date.now() - target.time >= lifetime) return discard();
            const card = getGalleryNodes().find(node => getGalleryNodeId(node) === target.id && node.offsetWidth);
            if (card) {
                const offset = Math.max(-card.offsetHeight + 48, Math.min(innerHeight - 64, target.top));
                window.scrollBy({ top: card.getBoundingClientRect().top - offset, behavior: 'instant' });
                card.querySelector('a.cover')?.focus({ preventScroll: true });
                card.classList.add('nh-returned-card');
                setTimeout(() => card.classList.remove('nh-returned-card'), 1800);
                if (manual) discard();
            } else if (manual) {
                const url = new URL(location.href);
                if (InfiniteScroll.getPageNumberFromUrl(url.href) !== target.page) {
                    url.searchParams.set('page', target.page);
                    location.assign(url.href);
                } else showToast(text('这本作品已被过滤或不在当前页', 'Gallery filtered out or no longer on this page'));
            }
        }

        function offer() {
            if (!returnButton?.isConnected) return;
            const available = enabled && !waiting && target && InfiniteScroll.isListPage() && target.code === listCode();
            returnButton.hidden = !available;
            if (!available || !returning || document.hidden || !document.body) return;
            const row = target;
            returning = false;
            const filter = row.filters;
            if (filter && ['all', 'unread', 'reading', 'finished'].includes(filter.reading)
                && Number.isSafeInteger(filter.minPages) && filter.minPages >= 0) {
                const current = GalleryFilters.getState();
                const applied = { reading: filter.reading, minPages: filter.minPages, later: !!filter.later, onlyPreferred: !!filter.onlyPreferred };
                if (Object.keys(applied).some(key => applied[key] !== current[key])) GalleryFilters.change(applied);
            }
            requestAnimationFrame(() => requestAnimationFrame(() => {
                // pageshow 与 focus 会相继重读同一条记录，不能依赖解析后的对象引用。
                if (row.time === target?.time && row.id === target.id && row.code === target.code
                    && !OverlayScrollLock.isLocked()) jump(false);
            }));
        }

        async function checkPause() {
            const seq = ++revision;
            const paused = await ReadingLibrary.isPaused().catch(() => true);
            if (seq !== revision) return;
            enabled = !paused;
            if (paused) return discard();
            const row = readTarget();
            target = row;
            clearTimeout(expireTimer);
            if (row) expireTimer = setTimeout(discard, Math.max(1, lifetime + row.time - Date.now()));
            offer();
        }

        function start() {
            returning = performance.getEntriesByType?.('navigation')?.[0]?.type === 'back_forward';
            document.addEventListener('click', remember, true);
            window.addEventListener('pageshow', event => {
                if (event.persisted) { waiting = false; returning = true; }
                void checkPause();
            });
            window.addEventListener('popstate', () => {
                if (waiting && InfiniteScroll.isListPage()) { waiting = false; returning = true; }
                void checkPause();
            });
            const onResume = typeof Startup !== 'undefined' && Startup.deferHidden
                ? debounce(() => { if (!document.hidden) void checkPause(); }, 90) : checkPause;
            window.addEventListener('focus', onResume);
            document.addEventListener('visibilitychange', () => { if (!document.hidden) void onResume(); });
            ReadingLibrary.subscribe(checkPause);
            void checkPause();
        }
        function mountReturn(row) {
            returnButton = galleryButton('nh-return-book', text('回到刚才那本', 'Back to last gallery'), () => jump(true));
            returnButton.hidden = true;
            row.append(returnButton);
        }

        return { start, mountPresets, mountReturn, offer, parse, merge, snapshot: presets.snapshot };
    })();
