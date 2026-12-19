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

    function resolveHelperSuggestions(form, suggestions) {
        if (!Config.get('enableSuggestions') || getSearchSuggestionMode() === 'off') {
            return { items: [], suppressOfficial: false };
        }
        if (getSearchSuggestionMode() === 'helper') {
            return { items: suggestions, suppressOfficial: suggestions.length > 0 };
        }
        if (!isOfficialSearchAutocompleteVisible(form)) {
            return { items: suggestions, suppressOfficial: false };
        }
        const cnSuggestions = suggestions.filter(item =>
            item.isCnInput === true &&
            hasCjkText(item.originalMatch)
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
        const compact = window.innerWidth <= 520;
        const host = node.parentElement.getBoundingClientRect();
        const width = Math.min(window.innerWidth - 16, Math.max(280, host.width));
        const left = Math.max(8, Math.min(host.left, window.innerWidth - width - 8));
        node.style.width = compact ? width + 'px' : '';
        node.style.left = compact ? (left - host.left) + 'px' : '';
        node.style.right = compact ? 'auto' : '';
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
        let loadingCheckInterval = null;
        let loadingBox = null;

        if (!searchUiGlobalListenersBound) {
            searchUiGlobalListenersBound = true;
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Shift') document.body.classList.add('nh-shift-pressed');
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
                    const quickTags = activeQuickTags || document.getElementById('nh-helper-quick-tags');
                    if (quickTags) quickTags.style.display = 'none';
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

        const createQuickTags = () => {
            if (!Config.get('enableQuickTags')) return null;
            const existing = document.getElementById('nh-helper-quick-tags');
            if (existing) {
                if (existing.parentElement !== form) {
                    existing.remove();
                } else {
                    return existing;
                }
            }
            const container = document.createElement('div');
            container.id = 'nh-helper-quick-tags';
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
            tags.filter(t => qtSettings[t.ns] !== false).forEach(t => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'nh-helper-tag-btn';
                btn.textContent = t.label;
                if (t.ns === 'pages') btn.dataset.noExclude = '1';
                btn.onclick = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const val = input.value.trim();
                    const suffix = t.suffix || ':""';
                    const prefix = e.shiftKey && !btn.dataset.noExclude ? '-' : '';
                    const append = prefix + t.ns + suffix;
                    const value = val ? val + ' ' + append : append;
                    const pad = suffix.endsWith('""') ? 1 : 0;
                    fillSearchInput(value, value.length - pad);
                };
                container.appendChild(btn);
            });
            form.appendChild(container);
            return container;
        };
        const qtContainer = createQuickTags();
        searchUiActiveQuickTags = qtContainer;
        searchUiActiveSuggestionHost = input.parentNode;
        input.dataset.nhSearchEnhanced = '1';
        form.addEventListener('submit', (e) => {
            // 中文转英文语法只依赖 cnToItem，不需要等搜索索引（Worker）就绪。
            if (!DB.data?.tag) return;
            const raw = input.value;
            const tokens = [];
            let match;
            TOKEN_REGEX.lastIndex = 0;
            while ((match = TOKEN_REGEX.exec(raw)) !== null) {
                // 先合并冒号后的独立词，防止它被当作无命名空间的词全局转换。
                if (tokens.length && /^-?\w+:$/.test(tokens[tokens.length - 1])) {
                    tokens[tokens.length - 1] += match[0];
                } else {
                    tokens.push(match[0]);
                }
            }
            if (!tokens.length) return;
            const processed = tokens.map(token => {
                const clean = token.replace(/^"|"$/g, '');
                const isExcluded = token.startsWith('-');
                const lookupTerm = isExcluded ? clean.substring(1) : clean;
                const nsMatch = lookupTerm.match(/^([a-zA-Z0-9_]+):(.*)$/);
                let item = null;
                if (nsMatch) {
                    const userNs = normalizeSearchNamespace(nsMatch[1]);
                    if (!userNs) return token;
                    const namespacedKey = nsMatch[2].replace(/^"|"$/g, '').trim().toLowerCase();
                    if (namespacedKey) item = DB.lookupCnItem(namespacedKey, userNs, true);
                } else {
                    item = DB.lookupCnItem(lookupTerm);
                }
                if (item) {
                    const pluralNs = NS_PLURAL_MAP[item.namespace] || item.namespace;
                    const prefix = isExcluded ? '-' : '';
                    return `${prefix}${pluralNs}:"${item.value}"`;
                }
                return token;
            });
            input.value = processed.join(' ');
        }, { signal });
        function invalidateSuggestions() {
            activeSearchToken++;
            lastSuggestions = [];
            suggestionSnapshot = null;
            clearSearchSuggestionBox();
        }
        function matchesSnapshot(snapshot) {
            return snapshot && snapshot.value === input.value && snapshot.caret === getInputCaret()
                && snapshot.start === input.selectionStart && snapshot.revision === DB.revision;
        }
        const handleInput = (event) => {
            invalidateSuggestions();
            if (event?.[internalInput]) {
                clearLoadingWatcher();
                return;
            }
            scheduleSearch(activeSearchToken);
        };
        const scheduleSearch = debounce(async searchToken => {
            if (signal.aborted || searchToken !== activeSearchToken || document.activeElement !== input) return;
            if (!DB.indexReady || !Config.get('enableSuggestions') || getSearchSuggestionMode() === 'off') {
                clearSearchSuggestionBox();
                lastSuggestions = [];
                return;
            }
            form.classList.remove('nh-helper-cn-suggestion-active');
            const snapshot = {
                value: input.value, caret: getInputCaret(), start: input.selectionStart, revision: DB.revision
            };
            // 只对光标之前的内容做联想，在已有查询中间编辑时也能命中正在输入的词。
            const query = snapshot.value.slice(0, snapshot.caret);
            const suggestions = await DB.search(query);
            if (signal.aborted || searchToken !== activeSearchToken || !matchesSnapshot(snapshot)
                || !input.isConnected || document.activeElement !== input) return;
            const helperState = resolveHelperSuggestions(form, suggestions);
            lastSuggestions = helperState.items;
            clearSearchSuggestionBox();
            if (!lastSuggestions.length) return;
            suggestionSnapshot = snapshot;
            form.classList.toggle('nh-helper-cn-suggestion-active', helperState.suppressOfficial);
            const box = document.createElement('div');
            box.className = 'nh-helper-suggestion-box';
            box.setAttribute('role', 'listbox');
            const excludeHint = getSettingsLanguage() === 'en' ? ' (Exclude)' : ' (排除)';
            // 默认不预选：Enter 直接搜索，方向键选中后 Enter 才填入。
            lastSuggestions.forEach((item, index) => {
                const div = document.createElement('div');
                div.className = 'nh-helper-suggestion-item';
                div.id = `${SEARCH_SUGGESTION_ITEM_ID_PREFIX}${index}`;
                div.setAttribute('role', 'option');
                div.setAttribute('aria-selected', 'false');
                div.innerHTML = item.display;
                div.dataset.excludeHint = excludeHint;
                div.addEventListener('pointerdown', e => e.preventDefault());
                div.onclick = (e) => {
                    if (suggestionSnapshot === snapshot && matchesSnapshot(snapshot)) applySuggestion(item, e);
                };
                box.appendChild(div);
            });
            input.parentNode.style.position = 'relative';
            input.parentNode.appendChild(box);
            fitSearchMenu(box);
            searchUiActiveSuggestionHost = input.parentNode;
        }, 200);

        // 光标位置；有选区时取选区末尾。部分输入类型不支持 selection，退回到末尾。
        function getInputCaret() {
            const length = input.value.length;
            const caret = Number(input.selectionEnd);
            return Number.isFinite(caret) ? Math.max(0, Math.min(length, caret)) : length;
        }

        // 只替换光标之前、离光标最近的那一处匹配，光标之后的内容原样保留。
        function applySuggestion(suggestionItem, event) {
            const raw = input.value;
            const caret = getInputCaret();
            const head = raw.slice(0, caret);
            let tail = raw.slice(caret);
            const matchStr = suggestionItem.originalMatch;
            const hasOpenQuote = ((String(matchStr || '').match(/"/g) || []).length % 2) === 1;
            if (hasOpenQuote && tail.startsWith('"')) {
                tail = tail.slice(1);
            }
            tail = tail.replace(/^\s+/, '');
            const lastIndex = head.lastIndexOf(matchStr);
            let finalValue = suggestionItem.finalValue;
            if (event && event.shiftKey && !finalValue.startsWith('-')) finalValue = '-' + finalValue;
            const nextHead = lastIndex !== -1
                ? head.substring(0, lastIndex) + finalValue + ' '
                : head + (!head || head.endsWith(' ') ? '' : ' ') + finalValue + ' ';
            fillSearchInput(nextHead + tail, nextHead.length);
        }
        input.addEventListener('input', handleInput, { signal });
        const clearLoadingWatcher = () => {
            if (loadingCheckInterval) {
                clearInterval(loadingCheckInterval);
                loadingCheckInterval = null;
            }
            if (loadingBox && loadingBox.isConnected) {
                loadingBox.remove();
            }
            loadingBox = null;
        };
        searchBinding = {
            form, input, signature,
            dispose() {
                controller.abort();
                clearLoadingWatcher();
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
            if (!Config.get('enableSuggestions') || getSearchSuggestionMode() === 'off') {
                clearSearchSuggestionBox();
                lastSuggestions = [];
                if (searchUiActiveQuickTags) searchUiActiveQuickTags.style.display = 'flex';
                return;
            }
            // 搜索索引懒加载：第一次聚焦搜索框时才启动 Worker 建索引。
            fitSearchMenu(qtContainer);
            DB.ensureWorker();
            if (!DB.indexReady) {
                if (shouldShowSuggestionLoading(form) && (!loadingBox || !loadingBox.isConnected)) {
                    loadingBox = document.createElement('div');
                    loadingBox.className = 'nh-helper-suggestion-box';
                    loadingBox.innerHTML = `<div class="nh-helper-loading">${getUIText('loading_index')}</div>`;
                    input.parentNode.appendChild(loadingBox);
                }
                if (!loadingCheckInterval) {
                    loadingCheckInterval = setInterval(() => {
                        if (!input.isConnected) return searchBinding?.dispose();
                        if (DB.workerFailed || DB.initialized && !DB.data?.tag) return clearLoadingWatcher();
                        if (DB.indexReady) {
                            clearLoadingWatcher();
                            if (document.activeElement === input) {
                                handleInput();
                            }
                        }
                    }, 500);
                }
            } else handleInput();
            if (searchUiActiveQuickTags) searchUiActiveQuickTags.style.display = 'flex';
        };
        input.addEventListener('focus', onFocus, { signal });
        if (document.activeElement === input) onFocus();
        input.addEventListener('blur', () => {
            clearLoadingWatcher();
            invalidateSuggestions();
        }, { signal });
        input.addEventListener('keydown', (e) => {
            // 输入法组字中的 Enter/方向键属于输入法，不能当作选择联想项。
            if (e.isComposing || e.keyCode === 229) return;
            const box = document.querySelector('.nh-helper-suggestion-box');
            if (e.key === 'Escape') {
                clearLoadingWatcher();
                invalidateSuggestions();
                if (searchUiActiveQuickTags) searchUiActiveQuickTags.style.display = 'none';
                return;
            }
            if (!box) return;
            const items = box.querySelectorAll('.nh-helper-suggestion-item');
            if (!items.length) return;
            if (!matchesSnapshot(suggestionSnapshot)) {
                invalidateSuggestions();
                return;
            }
            let activeIdx = Array.from(items).findIndex(el => el.classList.contains('active'));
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
        }, { signal });
    }

