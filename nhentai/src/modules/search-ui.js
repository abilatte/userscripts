    let searchUiGlobalListenersBound = false;
    let searchUiActiveForm = null;
    let searchUiActiveInput = null;
    let searchUiActiveQuickTags = null;
    let searchUiActiveSuggestionHost = null;

    const SEARCH_SUGGESTION_ITEM_ID_PREFIX = 'nh-helper-suggestion-';

    function normalizeSearchNamespace(rawNs = '') {
        const map = {
            tag: 'tag', tags: 'tag',
            category: 'tag', categories: 'tag',
            artist: 'artist', artists: 'artist',
            group: 'group', groups: 'group',
            parody: 'parody', parodies: 'parody',
            character: 'character', characters: 'character',
            language: 'language', languages: 'language'
        };
        const key = String(rawNs || '').trim().toLowerCase();
        return Object.hasOwn(map, key) ? map[key] : '';
    }

    // 表单与 Worker 共用分词。临时补齐未闭合的引号，原始范围始终指向真实输入。
    function parseSearchTokens(raw) {
        const text = raw.split('"').length % 2 === 0 ? raw + '"' : raw;
        const tokens = [];
        for (const match of text.matchAll(TOKEN_REGEX)) {
            const previous = tokens.at(-1);
            const attach = previous && /^-?\w+:$/.test(previous.value);
            const start = attach ? tokens.pop().start : match.index;
            const end = Math.min(raw.length, match.index + match[0].length);
            const value = (attach ? previous.value : '') + raw.slice(match.index, end);
            const [, prefix, namespace, term] = value.match(/^(-?)(?:(\w+):)?(.*)$/s);
            tokens.push({
                start, end, value, prefix, namespace,
                quoted: term.startsWith('"'),
                term: term.replace(/^"|"$/g, '').trim()
            });
        }
        return tokens;
    }

    // 保存和正常提交走相同的分词及命名空间转换，不依赖 Worker 的启动状态。
    function normalizeSearchQuery(raw) {
        if (!DB.data?.tag) return raw.trim();
        return parseSearchTokens(raw).map(({ value, prefix, namespace, term }) => {
            const ns = normalizeSearchNamespace(namespace);
            if (namespace && !ns) return value;
            const item = DB.lookupCnItem(term, ns, !!ns);
            if (!item) return value;
            return prefix + (NS_PLURAL_MAP[item.namespace] || item.namespace) + ':"' + item.value + '"';
        }).join(' ');
    }

    const SavedSearches = {
        key: 'nh_saved_searches_v1',
        limit: 30,
        watching: false,
        watch() {
            if (this.watching) return;
            this.watching = true;
            GMCompat.watchValues([this.key], () => searchBinding?.renderSaved?.());
        },
        parse(raw) {
            const items = typeof raw === 'string' ? JSON.parse(raw) : raw ?? [];
            if (!Array.isArray(items) || !items.every(item => item &&
                ['name', 'raw', 'query'].every(key => typeof item[key] === 'string' && item[key].trim()))) {
                throw new Error('Invalid saved searches');
            }
            return items;
        },
        read() {
            const raw = GMCompat.getValue(this.key);
            if (GMCompat.hasReadError(this.key)) throw new Error('Saved searches unavailable');
            return this.parse(raw);
        },
        async readSyncSnapshot() {
            let latest;
            do {
                latest = this.pending;
                await latest;
                await GMCompat.refreshValues([this.key]);
            } while (latest !== this.pending);
            return { items: this.read().map(({ name, raw, query }) => ({ name, raw, query })), removed: [] };
        },
        async applyRemoteSync({ items }, { check, refreshBefore } = {}) {
            this.watch();
            const error = await this.change(current => {
                if (check?.(current) === false) return current;
                // 同步文件按 query 排序，本页保留已有行的位置，新行追加。不可用当前词库重译。
                const incoming = new Map(items.map(item => [item.query, item]));
                const ordered = [];
                for (const { query } of current) {
                    if (incoming.has(query)) ordered.push(incoming.get(query));
                    incoming.delete(query);
                }
                return [...ordered, ...incoming.values()];
            }, { origin: 'remote', refreshBefore });
            if (error) throw new Error(error);
        },
        async change(transform, { origin, refreshBefore } = {}) {
            // GMCompat 在实际写入时重读，避免用面板打开时的快照覆盖其他页。
            let error = '', changed = false;
            this.pending = GMCompat.updateValue(this.key, (raw, replay) => {
                error = '';
                const current = this.parse(raw);
                const before = JSON.stringify(current);
                const items = transform(current);
                if (items.length > this.limit) {
                    error = 'saved_search_full';
                    return undefined;
                }
                const next = JSON.stringify(items);
                if (!replay || before !== next) changed = before !== next;
                return before === next ? undefined : next;
            }, { refreshBefore });
            const saved = await this.pending;
            if (saved && !error && changed && origin !== 'remote' && typeof notifyGitHubSyncChange === 'function') {
                notifyGitHubSyncChange('savedSearches');
            }
            await GMCompat.flush();
            return saved ? error : 'storage_write_failed';
        },
        save(raw, name) {
            const query = normalizeSearchQuery(raw);
            if (!query) return 'saved_search_no_query';
            const entry = { name: name.trim() || raw.trim(), raw, query };
            return this.change(items => [entry, ...items.filter(item => item.query !== query)]);
        },
        remove(entry) {
            return this.change(items => items.filter(item =>
                item.query !== entry.query || item.name !== entry.name || item.raw !== entry.raw));
        }
    };

    function clearSearchSuggestionBox() {
        document.querySelectorAll('.nh-helper-suggestion-box').forEach(box => box.remove());
        // 只清理本脚本设置的 aria-activedescendant，不动官方联想自己的属性。
        if (searchUiActiveInput?.getAttribute('aria-activedescendant')?.startsWith(SEARCH_SUGGESTION_ITEM_ID_PREFIX)) {
            searchUiActiveInput.removeAttribute('aria-activedescendant');
        }
        document.querySelectorAll('.nh-helper-cn-suggestion-active').forEach(el => el.classList.remove('nh-helper-cn-suggestion-active'));
    }

    function getSearchSuggestionMode() {
        const mode = Config.get('searchSuggestionMode');
        return ['auto', 'helper', 'off'].includes(mode) ? mode : 'auto';
    }

    function getOfficialSearchAutocomplete(form) {
        if (!form) return null;
        return Array.from(form.children).find(el =>
            el.getAttribute?.('role') === 'listbox' &&
            !el.classList.contains('nh-helper-suggestion-box')
        ) || null;
    }

    function isOfficialSearchAutocompleteVisible(form) {
        const box = getOfficialSearchAutocomplete(form);
        if (!box) return false;
        const style = window.getComputedStyle(box);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        const rect = box.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    function hasCjkText(text = '') {
        return /[\u3400-\u9fff\uf900-\ufaff]/.test(String(text));
    }

    function getAliasSuggestions(query) {
        if (typeof TagAliases === 'undefined' || TagAliases.size === 0) return [];
        const tokens = parseSearchTokens(query);
        const last = tokens.at(-1);
        if (!last || (last.quoted && last.end < query.length)) return [];

        // 与 Worker 共用分词和原始替换范围。未加引号的尾部词组最多回看四词，
        // 遇到分类、负号或前一个带引号的词时停止。
        let start = tokens.length - 1;
        while (start > 0 && !tokens[start].quoted && !tokens[start].namespace
            && !tokens[start].prefix && !tokens[start - 1].quoted) start--;
        const scoped = tokens[start].namespace;
        const scope = /^categor(?:y|ies)$/i.test(scoped) ? 'category' : normalizeSearchNamespace(scoped);
        if (scoped && !scope) return [];

        const matches = new Map();
        const first = scoped ? start : Math.max(start, tokens.length - 4);
        for (let i = first; i < tokens.length; i++) {
            const token = tokens[i];
            const term = tokens.slice(i).map(part => part.term).join(' ');
            for (const { name, namespace, alias } of TagAliases.search(term, 12, scope)) {
                const ns = namespace || scope || 'tag';
                // 分类别名单独展示，回填仍沿用站点与 Worker 的 category → tags 映射。
                const plural = NS_PLURAL_MAP[normalizeSearchNamespace(ns)];
                const id = plural + ':' + name;
                if (matches.has(id)) continue;
                const cn = !namespace && name.includes(term.toLowerCase()) ? TagAliases.lookup(name, ns) : alias;
                matches.set(id, {
                    isAlias: true, namespace: ns, value: name, cn,
                    originalMatch: query.slice(token.start), start: token.start, end: query.length,
                    finalValue: token.prefix + plural + ':"' + name + '"'
                });
                if (matches.size === 12) break;
            }
            if (scoped || matches.size === 12) break;
        }
        return [...matches.values()];
    }

    function renderAliasSuggestion(row, item) {
        const uiText = (key, fallback) => {
            const value = getUIText(key);
            return value && value !== key ? value : fallback;
        };
        const badge = document.createElement('span');
        badge.className = 'type-badge nh-alias-badge';
        badge.textContent = uiText('tag_alias_badge', getSettingsLanguage() === 'en' ? 'Alias' : '别名');
        const content = document.createElement('span');
        content.className = 'content-wrapper';
        content.textContent = item.cn;
        const meta = document.createElement('span');
        meta.className = 'meta';
        meta.textContent = item.namespace + ':' + item.value;
        content.appendChild(meta);
        row.append(badge, content);
    }

    function resolveHelperSuggestions(form, suggestions, exclude = false) {
        if (!Config.get('enableSuggestions') || getSearchSuggestionMode() === 'off') {
            return { items: [], suppressOfficial: false };
        }
        if (exclude || getSearchSuggestionMode() === 'helper') {
            return { items: suggestions, suppressOfficial: suggestions.length > 0 };
        }
        if (!isOfficialSearchAutocompleteVisible(form)) {
            return { items: suggestions, suppressOfficial: false };
        }
        const cnSuggestions = suggestions.filter(item =>
            item.isAlias || (item.isCnInput === true && hasCjkText(item.originalMatch))
        );
        return {
            items: cnSuggestions,
            suppressOfficial: cnSuggestions.length > 0
        };
    }

    function shouldShowSuggestionLoading(form) {
        if (!Config.get('enableSuggestions') || getSearchSuggestionMode() === 'off') return false;
        if (getSearchSuggestionMode() === 'helper') return true;
        return !isOfficialSearchAutocompleteVisible(form);
    }

    let searchBinding = null;
    // 搜索框在窄屏导航中未必居中。以宿主实际坐标约束菜单两侧的留白。
    function fitSearchMenu(node) {
        if (!node?.parentElement) return;
        const viewport = window.visualViewport;
        const viewWidth = viewport?.width ?? window.innerWidth;
        const viewLeft = viewport?.offsetLeft ?? 0;
        const host = node.parentElement.getBoundingClientRect();
        const compact = viewWidth <= 520 || host.width < 280;
        const width = Math.max(0, Math.min(viewWidth - 16, Math.max(280, host.width)));
        const left = Math.max(viewLeft + 8, Math.min(host.left, viewLeft + viewWidth - width - 8));
        node.style.width = compact ? width + 'px' : '';
        node.style.left = compact ? (left - host.left) + 'px' : '';
        node.style.right = compact ? 'auto' : '';
        const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight);
        const panel = node.querySelector('.nh-saved-panel');
        if (panel?.hidden) return;
        const top = (panel || node).getBoundingClientRect().top;
        (panel || node).style.maxHeight = Math.max(0, Math.min(panel ? 380 : 300, bottom - top - 8)) + 'px';
    }

    function setupSearchUI() {
        const form = document.querySelector('form[action="/search/"]');
        const input = form?.querySelector('input[name="q"]');
        const signature = JSON.stringify([Config.get('enableQuickTags'), Config.get('quickTagsSettings'),
            Config.get('enableSuggestions'), getSearchSuggestionMode(), getSettingsLanguage()]);
        if (input && searchBinding?.input === input && searchBinding.form === form
            && searchBinding.signature === signature && (!searchUiActiveQuickTags || searchUiActiveQuickTags.isConnected)) return;
        searchBinding?.dispose();
        searchBinding = null;
        if (!input) return;
        const controller = new AbortController();
        const { signal } = controller;
        form.style.position = 'relative';
        searchUiActiveForm = form;
        searchUiActiveInput = input;
        const internalInput = Symbol('nh-helper-input');
        let lastSuggestions = [];
        let suggestionSnapshot = null;
        let activeSearchToken = 0;
        let composing = false;
        let excludeNext = false;
        let excludeButton, savedButton, savedPanel, renderSaved, moreButton;
        function expandTags(on) {
            if (!moreButton) return;
            moreButton.setAttribute('aria-expanded', String(on));
            form.classList.toggle('nh-tags-expanded', on);
            if (on) {
                toggleSaved(false);
                invalidateSuggestions();
            }
        }
        let submittingSaved = false;
        let loadingBox = null;

        if (!searchUiGlobalListenersBound) {
            searchUiGlobalListenersBound = true;
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Shift') document.body.classList.add('nh-shift-pressed');
                if (e.key !== '/' || e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229
                    || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || OverlayScrollLock.isLocked()) return;
                if (isEditingKeyEvent(e) || hasVisibleModal()) return;
                // 路由切换后表单可能被整体替换。隐藏、禁用或在模态框背后的输入框不抢按键。
                const target = searchUiActiveInput;
                if (!target?.isConnected || target.disabled || target.readOnly) return;
                target.focus();
                if (document.activeElement === target) e.preventDefault();
            });
            document.addEventListener('keyup', (e) => {
                if (e.key === 'Shift') document.body.classList.remove('nh-shift-pressed');
            });
            window.addEventListener('blur', () => document.body.classList.remove('nh-shift-pressed'));
            document.addEventListener('click', (e) => {
                const activeForm = searchUiActiveForm;
                const activeQuickTags = searchUiActiveQuickTags;
                const activeSuggestionHost = searchUiActiveSuggestionHost;
                if (activeForm?.contains?.(e.target)) {
                    return;
                }
                if (activeQuickTags?.contains?.(e.target)) {
                    return;
                }
                if (activeSuggestionHost?.contains?.(e.target)) {
                    return;
                }
                if (!activeForm || !activeForm.contains(e.target)) {
                    clearSearchSuggestionBox();
                    searchBinding?.hideQuickTags();
                }
            });
        }

        function fillSearchInput(value, caret) {
            input.value = value;
            input.focus();
            input.setSelectionRange(caret, caret);
            const event = new Event('input', { bubbles: true });
            event[internalInput] = true;
            input.dispatchEvent(event);
        }

        function setExclude(active) {
            excludeNext = active;
            excludeButton?.setAttribute('aria-pressed', String(active));
            form.classList.toggle('nh-exclude-next', active);
        }

        function consumeExclude(value, shiftKey) {
            const exclude = excludeNext || shiftKey;
            if (excludeNext) setExclude(false);
            return exclude && !/^(?:-|pages:)/i.test(value) ? '-' + value : value;
        }

        function toggleSaved(open) {
            if (!savedPanel || savedPanel.hidden === !open) return;
            if (open) expandTags(false);
            savedPanel.hidden = !open;
            savedButton.setAttribute('aria-expanded', String(open));
            form.classList.toggle('nh-saved-open', open);
            if (!open) return;
            invalidateSuggestions();
            fitSearchMenu(qtContainer);
            renderSaved();
            void GMCompat.refreshValues([SavedSearches.key]);
        }

        function hideQuickTags() {
            expandTags(false);
            toggleSaved(false);
            setExclude(false);
            form.classList.remove('nh-quick-open');
        }

        function createSavedPanel(container) {
            SavedSearches.watch();
            const panel = document.createElement('section');
            panel.id = 'nh-helper-saved-panel';
            panel.className = 'nh-saved-panel';
            panel.hidden = true;
            panel.setAttribute('aria-label', getUIText('saved_searches'));
            const editor = document.createElement('div');
            editor.className = 'nh-saved-editor';
            const name = document.createElement('input');
            name.type = 'text';
            // 避免原站只有一个搜索框且没有提交按钮时，新增文本框阻止 Enter 隐式提交。
            name.setAttribute('form', '');
            name.maxLength = 80;
            name.autocomplete = 'off';
            name.placeholder = getUIText('saved_search_name');
            name.setAttribute('aria-label', name.placeholder);
            const add = document.createElement('button');
            add.type = 'button';
            add.textContent = getUIText('saved_search_add');
            const list = document.createElement('div');
            list.className = 'nh-saved-list';
            list.setAttribute('aria-live', 'polite');
            editor.append(name, add);
            panel.append(editor, list);
            container.appendChild(panel);

            async function change(button, operation) {
                button.disabled = true;
                try {
                    const error = await operation();
                    if (error) showToast(getUIText(error), { type: 'error' });
                    else if (button === add) name.value = '';
                } finally {
                    button.disabled = false;
                }
            }
            add.onclick = () => change(add, () => SavedSearches.save(input.value, name.value));
            panel.addEventListener('keydown', e => {
                e.stopPropagation();
                if (e.isComposing || e.keyCode === 229) return;
                if (e.key === 'Escape') {
                    e.preventDefault();
                    toggleSaved(false);
                    savedButton.focus();
                } else if (e.target === name && e.key === 'Enter') {
                    e.preventDefault();
                    add.click();
                }
            });
            name.addEventListener('input', e => e.stopPropagation());
            renderSaved = () => {
                if (panel.hidden || signal.aborted) return;
                let items;
                try {
                    items = SavedSearches.read();
                } catch {
                    list.textContent = getUIText('saved_search_read_failed');
                    add.disabled = true;
                    return;
                }
                add.disabled = false;
                list.textContent = items.length ? '' : getUIText('saved_search_empty');
                for (const entry of items) {
                    const row = document.createElement('div');
                    row.className = 'nh-saved-row';
                    const run = document.createElement('button');
                    run.type = 'button';
                    run.textContent = entry.name;
                    run.title = entry.query;
                    if (entry.name !== entry.raw) {
                        const raw = document.createElement('small');
                        raw.textContent = entry.raw;
                        run.appendChild(raw);
                    }
                    run.onclick = () => {
                        toggleSaved(false);
                        fillSearchInput(entry.query, entry.query.length);
                        hideQuickTags();
                        submittingSaved = true;
                        try { form.requestSubmit(); } finally { submittingSaved = false; }
                    };
                    const remove = document.createElement('button');
                    remove.type = 'button';
                    remove.textContent = '×';
                    remove.title = getUIText('saved_search_delete').replace('{name}', () => entry.name);
                    remove.setAttribute('aria-label', remove.title);
                    remove.onclick = () => change(remove, () => SavedSearches.remove(entry));
                    row.append(run, remove);
                    list.appendChild(row);
                }
            };
            return panel;
        }

        const createQuickTags = () => {
            if (!Config.get('enableQuickTags')) return null;
            document.getElementById('nh-helper-quick-tags')?.remove();
            const container = document.createElement('div');
            container.id = 'nh-helper-quick-tags';
            // 同步 GM 删除时点击目标会在冒泡前离开 DOM，不能让外部点击处理器误关面板。
            container.addEventListener('click', e => e.stopPropagation());
            const action = key => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'nh-helper-tag-btn';
                button.dataset.noExclude = '1';
                button.textContent = getUIText(key);
                button.addEventListener('pointerdown', e => e.preventDefault());
                container.appendChild(button);
                return button;
            };
            excludeButton = action('qt_exclude');
            excludeButton.title = getUIText('qt_exclude_hint');
            excludeButton.setAttribute('aria-pressed', 'false');
            excludeButton.onclick = () => {
                toggleSaved(false);
                setExclude(!excludeNext);
                if (document.activeElement !== input) input.focus();
                else if (!lastSuggestions.length || !excludeNext) handleInput();
            };
            savedButton = action('qt_saved');
            savedPanel = createSavedPanel(container);
            savedButton.setAttribute('aria-controls', savedPanel.id);
            savedButton.setAttribute('aria-expanded', 'false');
            savedButton.onclick = () => toggleSaved(savedPanel.hidden);
            const scroll = document.createElement('div');
            scroll.className = 'nh-quick-scroll';
            container.appendChild(scroll);
            const qtSettings = Config.get('quickTagsSettings');
            const uiLang = getSettingsLanguage();
            const tags = [{
                ns: 'parodies',
                label: getUIText('qt_parodies', uiLang)
            }, {
                ns: 'characters',
                label: getUIText('qt_characters', uiLang)
            }, {
                ns: 'tags',
                label: getUIText('qt_tags', uiLang)
            }, {
                ns: 'artists',
                label: getUIText('qt_artists', uiLang)
            }, {
                ns: 'groups',
                label: getUIText('qt_groups', uiLang)
            }, {
                ns: 'languages',
                label: getUIText('qt_languages', uiLang),
                suffix: ':"chinese"'
            }, {
                ns: 'pages',
                label: getUIText('qt_pages', uiLang),
                suffix: ':'
            }];
            const visibleTags = tags.filter(t => qtSettings[t.ns] !== false);
            const pinned = item => ['languages', 'pages'].includes(item.ns);
            if (visibleTags.length > 2) {
                moreButton = action('qt_more');
                moreButton.classList.add('nh-quick-more');
                scroll.id = 'nh-quick-options';
                moreButton.setAttribute('aria-controls', scroll.id);
                moreButton.setAttribute('aria-expanded', 'false');
                moreButton.onclick = () => expandTags(moreButton.getAttribute('aria-expanded') !== 'true');
                scroll.addEventListener('keydown', e => {
                    if (e.key === 'Escape') { expandTags(false); moreButton.focus(); }
                });
            }
            visibleTags.sort((a, b) => Number(pinned(b)) - Number(pinned(a))).forEach(t => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'nh-helper-tag-btn';
                btn.textContent = t.label;
                if (t.ns === 'pages') btn.dataset.noExclude = '1';
                btn.onclick = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    toggleSaved(false);
                    expandTags(false);
                    const val = input.value.trim();
                    const suffix = t.suffix || ':""';
                    const trailingMinus = /(?:^|\s)-$/.test(val);
                    const head = trailingMinus ? val.slice(0, -1).trimEnd() : val;
                    const append = consumeExclude(t.ns + suffix, e.shiftKey || trailingMinus);
                    const value = head ? head + ' ' + append : append;
                    const pad = suffix.endsWith('""') ? 1 : 0;
                    fillSearchInput(value, value.length - pad);
                };
                scroll.appendChild(btn);
            });
            form.appendChild(container);
            return container;
        };
        const qtContainer = createQuickTags();
        searchUiActiveQuickTags = qtContainer;
        searchUiActiveSuggestionHost = input.parentNode;
        input.dataset.nhSearchEnhanced = '1';
        form.addEventListener('submit', () => {
            if (!submittingSaved) input.value = normalizeSearchQuery(input.value);
        }, { signal });
        function clearSuggestions() {
            lastSuggestions = [];
            suggestionSnapshot = null;
            clearSearchSuggestionBox();
        }
        function invalidateSuggestions() {
            activeSearchToken++;
            clearSuggestions();
        }
        function captureSnapshot(token) {
            const value = input.value, caret = getInputCaret();
            return { value, caret, start: input.selectionStart, revision: DB.revision, token,
                query: value.slice(0, caret) };
        }
        function matchesSnapshot(snapshot, current = captureSnapshot(activeSearchToken)) {
            return snapshot && snapshot.token === current.token && snapshot.value === current.value
                && snapshot.caret === current.caret && snapshot.start === current.start && snapshot.revision === current.revision;
        }
        function renderAliases(snapshot) {
            const aliases = getAliasSuggestions(snapshot.query);
            if (aliases.length) renderSuggestions(snapshot, aliases);
        }
        const handleInput = (event) => {
            expandTags(false);
            invalidateSuggestions();
            if (composing || event?.isComposing || event?.[internalInput] || document.activeElement !== input) return;
            toggleSaved(false);
            if (qtContainer) form.classList.add('nh-quick-open');
            if (!Config.get('enableSuggestions') || getSearchSuggestionMode() === 'off') return;
            // 后台标签页恢复时输入框可能已经是 activeElement，却没有收到 focus。
            if (!DB.workerWanted) DB.ensureWorker();
            DB.workerListeners.add(onWorkerState);
            renderAliases(captureSnapshot(activeSearchToken));
            scheduleSearch(activeSearchToken);
        };
        const scheduleSearch = debounce(async searchToken => {
            if (signal.aborted || composing || searchToken !== activeSearchToken || document.activeElement !== input
                || !Config.get('enableSuggestions') || getSearchSuggestionMode() === 'off') return;
            // 移动选区和更新词库都可能不触发 input。防抖结束时重新读取光标前的查询。
            let snapshot = captureSnapshot(searchToken);
            if (matchesSnapshot(suggestionSnapshot, snapshot)) {
                // 保留选中节点及点击处理器绑定的快照。
                snapshot = suggestionSnapshot;
            } else {
                if (suggestionSnapshot) clearSuggestions();
                renderAliases(snapshot);
            }
            if (!DB.indexReady) return;
            const suggestions = await DB.search(snapshot.query);
            if (signal.aborted || !matchesSnapshot(snapshot)
                || !input.isConnected || document.activeElement !== input) return;
            const id = item => item.finalValue.replace(/^-/, '').toLowerCase();
            const seen = new Set(lastSuggestions.map(id));
            renderSuggestions(snapshot, suggestions.filter(item => {
                const key = id(item);
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            }));
        }, 200);

        function renderSuggestions(snapshot, suggestions) {
            const { items, suppressOfficial } = resolveHelperSuggestions(form, suggestions, excludeNext);
            if (!items.length) return;
            suggestionSnapshot = snapshot;
            if (suppressOfficial) form.classList.add('nh-helper-cn-suggestion-active');
            const box = snapshot.box ??= document.createElement('div');
            const excludeHint = getSettingsLanguage() === 'en' ? '− Exclude' : '− 排除';
            // 默认不预选：Enter 直接搜索，方向键选中后 Enter 才填入。
            items.forEach((item, index) => {
                const div = document.createElement('div');
                div.className = 'nh-helper-suggestion-item';
                div.id = `${SEARCH_SUGGESTION_ITEM_ID_PREFIX}${lastSuggestions.length + index}`;
                div.setAttribute('role', 'option');
                div.setAttribute('aria-selected', 'false');
                if (item.isAlias) renderAliasSuggestion(div, item);
                else div.innerHTML = item.display;
                // Worker 和自定义别名均以文本节点开头，单独包裹以便窄屏逐行截断。
                const name = div.querySelector?.('.content-wrapper')?.firstChild;
                if (name?.nodeType === 3) {
                    const label = document.createElement('span');
                    label.className = 'nh-suggestion-name';
                    name.replaceWith(label);
                    label.appendChild(name);
                }
                div.dataset.excludeHint = excludeHint;
                div.addEventListener('pointerdown', e => e.preventDefault());
                div.onclick = (e) => {
                    if (suggestionSnapshot === snapshot && matchesSnapshot(snapshot)) applySuggestion(item, e);
                };
                box.appendChild(div);
            });
            if (!lastSuggestions.length) {
                box.className = 'nh-helper-suggestion-box';
                box.setAttribute('role', 'listbox');
                input.parentNode.style.position = 'relative';
                input.parentNode.appendChild(box);
            }
            lastSuggestions.push(...items);
            fitSearchMenu(box);
            searchUiActiveSuggestionHost = input.parentNode;
        }

        // 光标位置；有选区时取选区末尾。部分输入类型不支持 selection，退回到末尾。
        function getInputCaret() {
            const length = input.value.length;
            const caret = Number(input.selectionEnd);
            return Number.isFinite(caret) ? Math.max(0, Math.min(length, caret)) : length;
        }

        // 光标在词中时，如果完整词也匹配同一候选，连同剩余字一起补全。保留其余搜索条件。
        function applySuggestion(suggestionItem, event) {
            const raw = input.value;
            const { start, end, originalMatch: matchStr } = suggestionItem;
            if (end !== getInputCaret() || raw.slice(start, end) !== matchStr) return;
            let tail = raw.slice(end);
            if (/^\S/.test(tail)) {
                const whole = parseSearchTokens(raw.slice(start))[0];
                if (whole && whole.end > end - start && whole.term
                    && [suggestionItem.cn, suggestionItem.value].some(value =>
                        value?.toLowerCase().startsWith(whole.term.toLowerCase()))) {
                    tail = raw.slice(start + whole.end);
                }
            }
            const hasOpenQuote = ((String(matchStr || '').match(/"/g) || []).length % 2) === 1;
            if (hasOpenQuote && tail.startsWith('"')) {
                tail = tail.slice(1);
            }
            tail = tail.replace(/^\s+/, '');
            const finalValue = consumeExclude(suggestionItem.finalValue, event?.shiftKey);
            const nextHead = raw.slice(0, start) + finalValue + ' ';
            fillSearchInput(nextHead + tail, nextHead.length);
        }
        input.addEventListener('input', handleInput, { signal });
        input.addEventListener('compositionstart', () => {
            composing = true;
            invalidateSuggestions();
        }, { signal });
        input.addEventListener('compositionend', () => {
            composing = false;
            if (document.activeElement === input) handleInput();
        }, { signal });

        const refit = () => {
            if (qtContainer && form.classList.contains('nh-quick-open')) fitSearchMenu(qtContainer);
            fitSearchMenu(input.parentNode.querySelector('.nh-helper-suggestion-box'));
        };
        window.addEventListener('resize', refit, { signal });
        window.visualViewport?.addEventListener('resize', refit, { signal });
        window.visualViewport?.addEventListener('scroll', refit, { signal });
        // 同步 GM 管理器没有变更监听时，在标签页重新激活后按需读取当前值。
        window.addEventListener('focus', () => {
            if (GMCompat.capabilities.storage === 'sync') renderSaved?.();
        }, { signal });

        const onWorkerState = ready => {
            if (!input.isConnected) return searchBinding?.dispose();
            loadingBox?.remove();
            loadingBox = null;
            if (document.activeElement !== input || (savedPanel && !savedPanel.hidden)) return invalidateSuggestions();
            if (matchesSnapshot(suggestionSnapshot) && lastSuggestions.every(item => item.isAlias)) {
                if (ready) scheduleSearch(activeSearchToken);
                return;
            }
            if (ready || lastSuggestions[0]?.isAlias) handleInput();
            else invalidateSuggestions();
        };
        const unsubscribeAliases = typeof TagAliases !== 'undefined' && TagAliases.subscribe?.(() => {
            if (DB.workerListeners.has(onWorkerState) && document.activeElement === input
                && (!savedPanel || savedPanel.hidden)) handleInput();
        });
        const clearLoadingWatcher = () => {
            DB.workerListeners.delete(onWorkerState);
            loadingBox?.remove();
            loadingBox = null;
        };
        searchBinding = {
            form, input, signature, renderSaved, hideQuickTags,
            dispose() {
                controller.abort();
                if (unsubscribeAliases) unsubscribeAliases();
                clearLoadingWatcher();
                hideQuickTags();
                invalidateSuggestions();
                qtContainer?.remove();
                delete input.dataset.nhSearchEnhanced;
                searchUiActiveForm = searchUiActiveInput = searchUiActiveQuickTags = searchUiActiveSuggestionHost = null;
            }
        };
        const onFocus = () => {
            searchUiActiveForm = form;
            searchUiActiveInput = input;
            searchUiActiveQuickTags = qtContainer;
            searchUiActiveSuggestionHost = input.parentNode;
            toggleSaved(false);
            if (qtContainer) {
                form.classList.add('nh-quick-open');
                fitSearchMenu(qtContainer);
            }
            if (!Config.get('enableSuggestions') || getSearchSuggestionMode() === 'off') {
                invalidateSuggestions();
                return;
            }
            // 已就绪（包括同步完成）直接搜索，未就绪由 Worker 消息唤醒。
            DB.ensureWorker();
            DB.workerListeners.add(onWorkerState);
            if (DB.indexReady || (input.value && typeof TagAliases !== 'undefined' && TagAliases.size !== 0)) return handleInput();
            if (DB.workerFailed || DB.initialized && !DB.data?.tag) return;
            if (shouldShowSuggestionLoading(form) && !loadingBox?.isConnected) {
                loadingBox = document.createElement('div');
                loadingBox.className = 'nh-helper-suggestion-box';
                loadingBox.innerHTML = `<div class="nh-helper-loading">${getUIText('loading_index')}</div>`;
                input.parentNode.appendChild(loadingBox);
                fitSearchMenu(loadingBox);
            }
        };
        input.addEventListener('focus', onFocus, { signal });
        input.addEventListener('click', () => {
            if (qtContainer && !form.classList.contains('nh-quick-open')) onFocus();
            else expandTags(false);
        }, { signal });
        if (document.activeElement === input) onFocus();
        form.addEventListener('focusout', event => {
            // 保留快捷栏内的键盘移动。触屏点击按钮时 relatedTarget 可能为空，交给外部点击处理。
            if (event.relatedTarget && !form.contains(event.relatedTarget)) hideQuickTags();
        }, { signal });
        document.addEventListener('selectionchange', () => {
            if (document.activeElement !== input || composing || !suggestionSnapshot) return;
            if (!matchesSnapshot(suggestionSnapshot)) handleInput();
        }, { signal });
        input.addEventListener('blur', () => {
            composing = false;
            clearLoadingWatcher();
            invalidateSuggestions();
        }, { signal });
        input.addEventListener('keydown', (e) => {
            // 输入法组字中的 Enter/方向键属于输入法，不能当作选择联想项。
            if (composing || e.isComposing || e.keyCode === 229) return;
            const box = document.querySelector('.nh-helper-suggestion-box');
            if (e.key === 'Escape') {
                clearLoadingWatcher();
                invalidateSuggestions();
                hideQuickTags();
                return;
            }
            if (!box) return;
            const items = box.querySelectorAll('.nh-helper-suggestion-item');
            if (!items.length) return;
            if (!matchesSnapshot(suggestionSnapshot)) {
                // 移动光标不会触发 input，保留待执行的防抖搜索以读取新选区。
                clearSuggestions();
                return;
            }
            let activeIdx = Array.from(items).findIndex(el => el.classList.contains('active'));
            // 原站的列表即使被 CSS 隐藏也在响应按键。只接管助手实际消费的键，
            // 未选中时仍让 Enter 正常提交，输入法组字在上方已返回。
            if (['ArrowDown', 'ArrowUp', 'Tab'].includes(e.key) || (e.key === 'Enter' && activeIdx >= 0)) {
                e.stopImmediatePropagation();
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                if (activeIdx > -1) {
                    items[activeIdx].classList.remove('active');
                    items[activeIdx].setAttribute('aria-selected', 'false');
                }
                if (e.key === 'ArrowDown') {
                    activeIdx = (activeIdx + 1) % items.length;
                } else {
                    activeIdx = activeIdx <= 0 ? items.length - 1 : activeIdx - 1;
                }
                items[activeIdx].classList.add('active');
                items[activeIdx].setAttribute('aria-selected', 'true');
                input.setAttribute('aria-activedescendant', items[activeIdx].id);
                items[activeIdx].scrollIntoView({
                    block: 'nearest'
                });
            } else if (e.key === 'Enter') {
                // 未用方向键选中时交给表单直接提交搜索。
                if (activeIdx > -1 && lastSuggestions[activeIdx]) {
                    e.preventDefault();
                    applySuggestion(lastSuggestions[activeIdx], {
                        shiftKey: e.shiftKey
                    });
                } else {
                    invalidateSuggestions();
                }
            } else if (e.key === 'Tab') {
                // Tab 填入选中项；未选中时填入第一项。
                const targetIdx = activeIdx > -1 ? activeIdx : 0;
                if (lastSuggestions[targetIdx]) {
                    e.preventDefault();
                    applySuggestion(lastSuggestions[targetIdx], {
                        shiftKey: e.shiftKey
                    });
                }
            }
        }, { capture: true, signal });
    }

