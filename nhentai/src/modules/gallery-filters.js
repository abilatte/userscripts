    const GalleryFilters = (() => {
        const t = galleryUIText;
        const delimiter = /[,，、;\r\n；]/;
        const preferred = createGalleryStore('nh_preferred_tags_v1', keywords, () => {
            if (state.onlyPreferred) suppressAutoRefill();
            if (!preferred.get().length) {
                state.onlyPreferred = false;
                clearTimeout(warmTimer);
                warmTimer = null;
                tagIndex.cancel();
            }
            runLanguageFilter();
        });
        const defaults = { reading: 'all', minPages: 0, later: false, onlyPreferred: false };
        const state = { ...defaults };
        let bar, observer, laterIds, lastLibrary, libraryRevision = 0;
        let quickBlock = false;
        let refillPaused = false;
        const tagIndex = createPreferredTagIndex(runLanguageFilter, () => bar?.root.isConnected && preferred.get().length);
        const missingTags = new Set();
        let currentPage, warmedPage, warmTimer;
        const resumeEvents = ['wheel', 'touchmove', 'pointerdown', 'keydown'];

        function cleanup() {
            bar?.closeSuggestions();
            tagIndex.cancel();
            clearTimeout(warmTimer);
            warmTimer = null;
            missingTags.clear();
            clearRefillPause();
        }

        function clearRefillPause() {
            if (!refillPaused) return;
            refillPaused = false;
            for (const type of resumeEvents) window.removeEventListener(type, onBrowse);
            window.removeEventListener('pagehide', cleanup);
        }

        function resumeRefill() {
            if (!refillPaused) return;
            clearRefillPause();
            // 也可能从视口扫描的暂停检查进入，等本轮回调结束再唤醒延迟的角标和预取。
            queueMicrotask(() => {
                if (refillPaused || !bar?.root.isConnected) return;
                if (preferred.get().length) runLanguageFilter();
                if (typeof GalleryMeta !== 'undefined' && typeof GalleryMeta.refresh === 'function') GalleryMeta.refresh(document);
                else if (typeof pageObserver !== 'undefined' && Config.get('showPageNumbers')) {
                    for (const card of getGalleryNodes()) {
                        const cover = card.querySelector('.cover');
                        if (cover && !cover.dataset.pageProcessed && !cover.querySelector('.nh-page-number')) {
                            pageObserver.observe(card);
                        }
                    }
                }
            });
        }

        function onBrowse(event) {
            if (!event.isTrusted || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey
                || (typeof OverlayScrollLock !== 'undefined' && OverlayScrollLock.isLocked())) return;
            if (event.type === 'keydown' || event.type === 'pointerdown') {
                if (event.target?.closest?.('input, select, textarea, button, [contenteditable], dialog, #nh-gallery-filters')) return;
                if (event.type === 'keydown' && (event.isComposing
                    || !['ArrowDown', 'PageDown', 'End', ' ', 'Space'].includes(event.key))) return;
                if (event.type === 'pointerdown' && event.button > 1) return;
            }
            if (event.type === 'wheel' && !event.deltaY) return;
            if (event.type === 'touchmove' && event.touches?.length !== 1) return;
            resumeRefill();
        }

        function suppressAutoRefill(gallery) {
            // 新追加的一页仍走无限滚动原有的空页策略。只拦截已加载列表的本地重排。
            if (!bar?.root.isConnected || (gallery && !counted.has(gallery))) return;
            if (typeof InfiniteScroll !== 'undefined') InfiniteScroll.inputIntentSinceInit = false;
            if (refillPaused) return;
            refillPaused = true;
            for (const type of resumeEvents) window.addEventListener(type, onBrowse, { passive: true });
            window.addEventListener('pagehide', cleanup);
        }

        function isSuppressingAutoRefill() {
            // 高度收缩也能触发 scroll。保留无限滚动的主动操作入口（如点击哨兵）。
            if (refillPaused && typeof InfiniteScroll !== 'undefined' && InfiniteScroll.inputIntentSinceInit) resumeRefill();
            return refillPaused;
        }

        function keywords(input) {
            const parts = typeof input === 'string' ? input.split(delimiter) : Array.isArray(input) ? input : [];
            return [...new Set(parts.filter(word => typeof word === 'string')
                .map(word => word.trim().toLowerCase()).filter(Boolean))];
        }

        function setPreferredTags(input) {
            const words = keywords(input);
            return preferred.update(() => words);
        }

        function preferredSegment(tags) {
            const value = tags.value;
            const index = value.slice(0, tags.selectionEnd ?? value.length).split(delimiter).length - 1;
            const parts = value.split(delimiter).map(part => part.trim());
            return { value, parts, index, query: parts[index] };
        }

        function insertPreferredTag(tags, { parts, index }, name) {
            // 已有同名标签保留在原位，只去掉正在输入的片段。
            const existing = parts.some((part, i) => i !== index && part.toLowerCase() === name.toLowerCase());
            parts[index] = existing ? '' : name;
            const before = parts.slice(0, index + 1).filter(Boolean);
            const after = parts.slice(index + 1).filter(Boolean);
            const head = before.length ? before.join(', ') + ', ' : '';
            tags.value = head + after.join(', ');
            tags.setSelectionRange(head.length, head.length);
        }

        function preferredSuggestions(results, seen, alias = false) {
            const items = [];
            for (const item of results) {
                const raw = alias ? item.name || item.raw : item.value || item.finalValue;
                if (!raw || (alias && raw.trimStart().startsWith('-'))) continue;
                // Worker 通常直接给出 value，兼容只提供搜索语法 finalValue 的结果。
                const term = raw.trim().replace(/^-/, '');
                const prefix = term.match(/^(female|male|tags?|artists?|parody|parodies|characters?|groups?|languages?|category|categories):/i);
                const name = term.slice(prefix?.[0].length || 0).trim().replace(/^"|"$/g, '').trim();
                const key = name.toLowerCase();
                if (!name || delimiter.test(name) || seen.has(key)) continue;
                seen.add(key);
                items.push({ name, namespace: item.namespace || prefix?.[1] || 'tag', cn: alias ? item.alias : item.cn });
            }
            return items;
        }

        function retryWarmAfter(delay) {
            warmTimer ??= setTimeout(() => {
                warmTimer = null;
                if (bar?.root.isConnected && preferred.get().length) runLanguageFilter();
            }, delay);
        }

        function prewarmTags() {
            const page = location.pathname + location.search;
            if (!missingTags.size || warmedPage === page || !preferred.get().length || isSuppressingAutoRefill()
                || typeof GalleryMeta === 'undefined' || !GalleryMeta.prewarmListTags) return;
            const delay = GalleryMeta.getRateLimitRemainingMs?.();
            if (delay > 0) return retryWarmAfter(delay);
            // 一次路由只自动尝试一次。即便遇到 429 或同页重挂载，也不能循环预热。
            warmedPage = page;
            void GalleryMeta.prewarmListTags([...missingTags], () => bar?.root.isConnected
                && preferred.get().length > 0 && page === location.pathname + location.search);
        }

        function translatedName(tag, name) {
            if (typeof lookupTagTranslation === 'function') return lookupTagTranslation(name, tag.type, tag.url)?.cnName;
        }

        function learnTags(meta) {
            for (const tag of meta?.tags || []) {
                if (tag?.id && typeof tag.name === 'string') tagIndex.learn(tag, translatedName(tag, tag.name));
            }
        }

        function matchPreferred(gallery, meta, id) {
            const words = preferred.get();
            if (!words.length) {
                learnTags(meta);
                return null;
            }
            const cardTagIds = new Set();
            function addId(value) {
                if (/^[1-9]\d*$/.test(value)) cardTagIds.add(String(value));
            }
            const raw = gallery.dataset.tags || '';
            for (const value of [raw, gallery.dataset.nhTagIds || '']) value.split(/[\s,]+/).forEach(addId);
            for (const value of meta?.tag_ids || []) addId(value);
            if (meta?.tagIds !== meta?.tag_ids) for (const value of meta?.tagIds || []) addId(value);
            const names = [];
            for (const tag of meta?.tags || []) {
                addId(tag?.id);
                const name = typeof tag === 'string' ? tag : tag?.name;
                if (typeof name !== 'string' || !name) continue;
                names.push(name);
                const cn = translatedName(tag, name);
                if (cn) names.push(cn);
                tagIndex.learn(tag, cn);
            }
            for (const item of gallery.querySelectorAll('.tag, .tagchip, .tag-pill, [data-tag-name]')) {
                names.push(item.dataset.tagName || item.textContent, item.title);
            }
            if (/[^\d,\s]/.test(raw)) names.push(raw);
            const hasNames = names.some(Boolean);
            if (!hasNames && gallery.isConnected && id) {
                if (cardTagIds.size) tagIndex.needIds();
                else missingTags.add(id);
            }
            for (const value of cardTagIds) if (tagIndex.ids.has(value)) return true;
            const text = [...names, gallery.querySelector('.caption')?.textContent,
                gallery.querySelector('a.cover img')?.alt, meta?.title, meta?.englishTitle, meta?.japaneseTitle]
                .filter(Boolean).join('\n').toLowerCase();
            if (words.some(word => text.includes(word))) return true;
            // 404 可能只是标题词或其他命名空间，不能据此排除仅有数字 ID 的卡片。
            return hasNames || (cardTagIds.size && tagIndex.complete) ? false : null;
        }

        function progress() {
            return (state.reading !== 'all' || state.minPages) ? ReadingModeStorage.readAll() : {};
        }

        const filterReasons = new WeakMap();
        const languages = new WeakMap();
        function apply(gallery, id, meta, records) {
            filterReasons.delete(gallery);
            const exclude = reason => { filterReasons.set(gallery, reason); return true; };
            const match = matchPreferred(gallery, meta, id);
            let badge = gallery.querySelector('.nh-preferred-badge');
            if (match && !badge) {
                badge = document.createElement('span');
                badge.className = 'nh-preferred-badge';
                badge.textContent = '★';
                badge.title = t('gallery_preferred', '偏好标签', 'Preferred tags');
                badge.setAttribute('aria-label', badge.title);
                gallery.appendChild(badge);
            } else if (!match) badge?.remove();

            if (!bar?.root.isConnected || !id) return false;
            if (state.onlyPreferred && match === false) return exclude('preferred');
            if (state.later && laterIds && !laterIds.has(id)) return exclude('later');
            if (state.reading === 'all' && !state.minPages) return false;
            const record = records[id];
            const total = Number(meta?.total)
                || parseInt(gallery.querySelector('.nh-page-number')?.textContent, 10)
                || Number(record?.total);
            if (state.minPages && total > 0 && total < state.minPages) return exclude('pages');
            const reading = ReadingModeStorage.getReadingState(record);
            return state.reading !== 'all' && state.reading !== reading && exclude('reading');
        }

        async function refreshLater() {
            const revision = ++libraryRevision;
            if (!state.later) return;
            try {
                const records = await ReadingLibrary.getReadLater();
                if (revision !== libraryRevision) return;
                laterIds = new Set(records.map(item => String(item.galleryId)));
            } catch {
                if (revision !== libraryRevision) return;
                laterIds = null;
                state.later = false;
                showToast(t('gallery_later_error', '无法读取稍后阅读列表', 'Could not load Read later'), { type: 'error' });
            }
            runLanguageFilter();
        }

        function change(patch) {
            suppressAutoRefill();
            const reload = patch.later === true && !state.later;
            Object.assign(state, patch);
            if (!preferred.get().length) state.onlyPreferred = false;
            if (!state.later) {
                libraryRevision++;
                laterIds = null;
            }
            runLanguageFilter();
            if (reload) void refreshLater();
        }

        function observe() {
            guardGalleryAutoRefill(isSuppressingAutoRefill);
            const pending = new Map();
            observeGalleryListEntries(entries => {
                const scheduled = pending.size > 0;
                for (const entry of entries) {
                    learnTags(entry);
                    const cards = cardsById.get(String(entry.galleryId));
                    if (cards) for (const card of cards) pending.set(card, counted.get(card));
                }
                if (scheduled || !pending.size) return;
                // 同一轮列表增强已同步处理的卡片无需重复刷新。
                queueMicrotask(() => {
                    const changed = [];
                    for (const [card, record] of pending) {
                        if (card.isConnected && counted.get(card) === record) changed.push(card);
                    }
                    try {
                        if (changed.length) applyGalleryVisibility(changed);
                    } finally {
                        pending.clear();
                    }
                });
            });
            // ReadingModeStorage 已有自己的监听器，复用其角标变化，不覆盖该 GM 监听器。
            const dataNodes = '.nh-page-number, .nh-read-progress, .tag-pill, .tag, .tagchip, .caption, [data-tag-name]';
            observer = new MutationObserver(mutations => {
                if (!bar?.root.isConnected) cleanup();
                const changed = new Set();
                const removed = new Set();
                for (const mutation of mutations) {
                    const target = mutation.target;
                    if (target === bar?.panel && target.hidden) bar.closeSuggestions();
                    if (target.closest?.('#nh-settings-overlay, #nh-gallery-filters, #nh-toast-root, #nh-reading-overlay')) continue;
                    if (mutation.type === 'attributes') {
                        if (target.getAttribute(mutation.attributeName) === mutation.oldValue) continue;
                    } else {
                        for (const node of mutation.removedNodes) {
                            if (!node.isConnected && node.querySelectorAll) {
                                getGalleryNodes(node).forEach(card => removed.add(card));
                            }
                        }
                        const relevant = node => node.matches?.(dataNodes);
                        if (!relevant(target) && !Array.from(mutation.addedNodes).some(relevant)
                            && !Array.from(mutation.removedNodes).some(relevant)) continue;
                    }
                    const gallery = target.closest?.('.gallery');
                    if (gallery?.isConnected) changed.add(gallery);
                }
                if (removed.size) updateCounts(removed);
                if (changed.size) applyGalleryVisibility([...changed]);
            });
            observer.observe(document.body, {
                subtree: true, childList: true, attributes: true, attributeOldValue: true,
                attributeFilter: ['data-tags', 'data-nh-tag-ids', 'data-tag-name']
            });
            GMCompat.watchValues([READING_LIBRARY_KEY], () => {
                // getReadLater 本身也会刷新 GM4 缓存，仅在内容变化时重读。
                const raw = GMCompat.getValue(READING_LIBRARY_KEY);
                if (raw === lastLibrary) return;
                lastLibrary = raw;
                void refreshLater();
            });
            window.addEventListener('focus', () => {
                if (state.later && GMCompat.capabilities.storage === 'sync') void refreshLater();
                if (state.reading !== 'all') runLanguageFilter();
            });
        }

        // 视口角标与追加页只结算本批卡片。节点断开后从汇总中减去上一次状态。
        let counted = new WeakMap();
        const cardsById = new Map();
        let total = 0, shown = 0, blocked = 0, revealable = 0;
        const counts = { site: 0, lang: 0, preferred: 0, later: 0, pages: 0, reading: 0, local: 0 };
        function updateCounts(galleries) {
            if (!bar?.root.isConnected) return;
            const hadRevealable = revealable > 0;
            const hideSite = Config.get('enableFullBlacklistHide');
            for (const gallery of galleries) {
                const previous = counted.get(gallery);
                const id = gallery.isConnected && getGalleryNodeId(gallery);
                if (previous) {
                    total--;
                    blocked -= previous.blocked;
                    revealable -= previous.revealable;
                    if (previous.reason) counts[previous.reason]--;
                    shown -= previous.shown;
                    if (previous.id && previous.id !== id) {
                        const cards = cardsById.get(previous.id);
                        cards.delete(gallery);
                        if (!cards.size) cardsById.delete(previous.id);
                    }
                }
                if (!gallery.isConnected) {
                    counted.delete(gallery);
                    continue;
                }
                const classes = gallery.classList;
                const isBlocked = classes.contains('nh-gallery-blocked');
                // 按优先级分配唯一主因，单本规则最后结算，按钮只报告可实际恢复的数量。
                const site = classes.contains(GALLERY_STATE_CLASSES.blacklisted)
                    || (hideSite && classes.contains('blacklisted') && gallery.dataset.nhUnblacklisted !== '1');
                const other = site ? 'site' : languages.get(gallery) ? 'lang' : filterReasons.get(gallery);
                const canReveal = isBlocked && !other;
                const reason = other || (canReveal && !GalleryBlocklist.revealBlocked ? 'local' : '');
                const visible = !site && !classes.contains(GALLERY_STATE_CLASSES.hidden);
                if (id && previous?.id !== id) {
                    if (!cardsById.has(id)) cardsById.set(id, new Set());
                    cardsById.get(id).add(gallery);
                }
                counted.set(gallery, { id, blocked: isBlocked, shown: visible, reason, revealable: canReveal });
                if (reason) counts[reason]++;
                if (canReveal) revealable++;
                total++;
                if (isBlocked) blocked++;
                if (visible) shown++;
            }
            // 最后一本恢复后，临时显示入口随之消失。下次拉黑应当立即隐藏。
            if (blocked === 0 && GalleryBlocklist.revealBlocked) GalleryBlocklist.setReveal(false);
            else bar.syncCounts();
            if (hadRevealable !== (revealable > 0) && typeof BlocklistPanel !== 'undefined') BlocklistPanel.syncReveal();
            if (missingTags.size) prewarmTags();
            missingTags.clear();
            tagIndex.resolve();
        }

        function field(parent, name, control) {
            const label = document.createElement('label');
            if (control.type === 'checkbox') label.append(control, name);
            else label.append(name, control);
            parent.appendChild(label);
            return control;
        }

        function choose(panel, name, options, onChange) {
            const select = field(panel, name, document.createElement('select'));
            for (const [key, text] of Object.entries(options)) select.add(new Option(text, key));
            select.onchange = () => onChange(select.value);
            return select;
        }

        function check(panel, name, onChange) {
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.onchange = () => onChange(input.checked);
            return field(panel, name, input);
        }

        function bindPreferredTags(tags, panel) {
            tags.autocomplete = 'off';
            tags.setAttribute('role', 'combobox');
            tags.setAttribute('aria-autocomplete', 'list');
            tags.setAttribute('aria-expanded', 'false');
            let composing = false, timer, snapshot, box, active = -1;
            let committed;
            const focused = () => tags.isConnected && !panel.hidden && document.activeElement === tags;

            // Enter 触发 blur 时浏览器还会派发 change，同一次编辑只提交一次。
            function commit() {
                const value = tags.value;
                if (committed === value) return;
                committed = value;
                void setPreferredTags(value).then(ok => {
                    if (!ok && committed === value) committed = undefined;
                });
            }

            function reset() {
                clearTimeout(timer);
                snapshot = null;
                active = -1;
                if (!box) return;
                box.remove();
                box = null;
                tags.setAttribute('aria-expanded', 'false');
                tags.removeAttribute('aria-controls');
                tags.removeAttribute('aria-activedescendant');
            }

            function close() {
                composing = false;
                reset();
                document.removeEventListener('pointerdown', outside, { capture: true });
                if (typeof DB !== 'undefined') DB?.workerListeners?.delete(onWorkerState);
            }

            function outside(event) {
                if (event.target !== tags && !box?.contains(event.target)) close();
            }

            function current(segment) {
                return snapshot === segment && focused() && !composing
                    && segment.value === tags.value && segment.index === preferredSegment(tags).index;
            }

            function showAliases() {
                reset();
                if (!focused() || composing) return;
                const segment = preferredSegment(tags);
                if (!segment.query) return;
                snapshot = segment;
                segment.aliasNames = new Set();
                if (typeof TagAliases !== 'undefined' && TagAliases?.search) {
                    render(segment, preferredSuggestions(TagAliases.search(segment.query), segment.aliasNames, true));
                }
            }

            function onWorkerState(ready = DB.indexReady) {
                const segment = snapshot;
                if (!segment || !current(segment)) return reset();
                clearTimeout(timer);
                if (!ready) {
                    // 索引重建只撤下 Worker 追加的行，别名节点和高亮保持原位。
                    const count = segment.aliasNames.size;
                    if (!count) return showAliases();
                    segment.seen = null;
                    while (box.childElementCount > count) box.children[count].remove();
                    if (active >= count) {
                        active = -1;
                        tags.removeAttribute('aria-activedescendant');
                    }
                    return;
                }
                // 每次重建从别名开始去重，旧索引的迟到响应不能追加到新列表。
                const seen = segment.seen ??= new Set(segment.aliasNames);
                timer = setTimeout(async () => {
                    if (!current(segment) || !DB.indexReady) return;
                    const results = await DB.search(segment.query);
                    if (!current(segment) || !DB.indexReady || segment.seen !== seen) return;
                    render(segment, preferredSuggestions(results, seen));
                }, 180);
            }

            function refresh(event) {
                if (event.type === 'input' || event.type === 'focus') committed = undefined;
                if (composing || event.isComposing || !focused()) return reset();
                document.addEventListener('pointerdown', outside, { capture: true });
                showAliases();
                if (typeof DB === 'undefined' || !DB?.search) return;
                if (DB.ensureSearchWorker) DB.ensureSearchWorker();
                else DB.ensureWorker?.();
                DB.workerListeners?.add(onWorkerState);
                if (DB.indexReady) onWorkerState();
            }

            function openBox() {
                box = document.createElement('div');
                box.id = 'nh-pref-suggestions';
                box.className = 'nh-pref-suggestion-box';
                box.setAttribute('role', 'listbox');
                box.setAttribute('aria-label', t('gallery_preferred', '偏好标签', 'Preferred tags'));
                // 在列表内滚动不代表继续浏览画廊，避免唤醒 window 上的自动补页。
                for (const type of ['wheel', 'touchmove']) {
                    box.addEventListener(type, event => event.stopPropagation(), { passive: true });
                }
                tags.closest('.nh-preference-field').appendChild(box);
                tags.setAttribute('aria-controls', box.id);
                tags.setAttribute('aria-expanded', 'true');
            }

            function render(segment, items) {
                if (!items.length) return;
                // Worker 结果只追加，保留已高亮的别名和绑定到本次输入的点击处理器。
                if (!box) openBox();
                for (const { name, namespace, cn } of items) {
                    const option = document.createElement('div');
                    option.id = box.id + '-' + box.childElementCount;
                    option.setAttribute('role', 'option');
                    option.setAttribute('aria-selected', 'false');
                    const badge = document.createElement('span');
                    badge.textContent = namespace;
                    const label = document.createElement('span');
                    label.textContent = cn || name;
                    option.append(badge, label);
                    if (cn && cn !== name) {
                        const original = document.createElement('span');
                        original.textContent = name;
                        option.appendChild(original);
                    }
                    option.addEventListener('pointerdown', event => event.preventDefault());
                    option.onclick = () => {
                        if (!option.isConnected || !current(segment)) return;
                        close();
                        tagIndex.hint(name, namespace);
                        insertPreferredTag(tags, segment, name);
                        commit();
                    };
                    box.appendChild(option);
                }
            }

            tags.addEventListener('paste', event => {
                const text = event.clipboardData?.getData('text');
                if (!text || !delimiter.test(text)) return;
                // 单行输入框会吞掉换行。先合并空行和相邻分隔符。
                const start = tags.selectionStart ?? tags.value.length;
                const end = tags.selectionEnd ?? start;
                const parts = text.split(delimiter).map(part => part.trim());
                const words = parts.filter(Boolean);
                const before = tags.value.slice(0, start).trimEnd();
                const after = tags.value.slice(end).trimStart();
                const collapse = !words.length && delimiter.test(before.at(-1)) && delimiter.test(after[0]);
                if (!collapse && !/[\r\n]/.test(text)) return;
                event.preventDefault();
                if (collapse) {
                    // 空片段两侧各有一个分隔符，一并替换，光标落在下一词前。
                    const left = before.slice(0, -1).trimEnd();
                    const right = after.slice(1).trimStart();
                    tags.setRangeText(', ', left.length, tags.value.length - right.length, 'end');
                } else {
                    if (!parts[0] && before && !delimiter.test(before.at(-1))) words.unshift('');
                    if (!parts.at(-1) && after && !delimiter.test(after[0])) words.push('');
                    tags.setRangeText(words.join(', '), start, end, 'end');
                }
                tags.dispatchEvent(new Event('input', { bubbles: true }));
                // setRangeText 不保证失焦时派发原生 change。
                tags.addEventListener('blur', commit, { once: true });
            });
            tags.addEventListener('focus', refresh);
            tags.addEventListener('input', refresh);
            tags.addEventListener('click', refresh);
            tags.addEventListener('keyup', event => {
                if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) refresh(event);
            });
            tags.addEventListener('compositionstart', () => {
                composing = true;
                reset();
            });
            tags.addEventListener('compositionend', event => {
                composing = false;
                refresh(event);
            });
            tags.addEventListener('blur', close);
            tags.onchange = commit;
            tags.onkeydown = event => {
                if (composing || event.isComposing || event.keyCode === 229) return;
                if (event.key === 'Escape') {
                    if (box) {
                        event.preventDefault();
                        event.stopPropagation();
                    }
                    close();
                    return;
                }
                if (box && !current(snapshot)) reset();
                if (event.key === 'Enter') {
                    event.preventDefault();
                    if (active >= 0) box.children[active].click();
                    else {
                        commit();
                        tags.blur();
                    }
                } else if (box && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                    event.preventDefault();
                    const options = box.children;
                    if (active >= 0) options[active].setAttribute('aria-selected', 'false');
                    active = event.key === 'ArrowDown' ? (active + 1) % options.length
                        : active <= 0 ? options.length - 1 : active - 1;
                    const option = options[active];
                    option.setAttribute('aria-selected', 'true');
                    tags.setAttribute('aria-activedescendant', option.id);
                    option.scrollIntoView({ block: 'nearest' });
                }
            };
            return close;
        }

        function createBar() {
            const root = document.createElement('section');
            root.id = 'nh-gallery-filters';
            const row = document.createElement('div');
            row.className = 'nh-filters-row';
            const chips = document.createElement('div');
            chips.className = 'nh-filter-chips';
            const count = document.createElement('span');
            count.className = 'nh-filter-count';
            const panel = document.createElement('div');
            panel.id = 'nh-filter-panel';
            panel.hidden = true;
            observer.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
            const toggle = galleryButton('nh-filter-toggle', t('gallery_filter', '筛选', 'Filters'), () => {
                suppressAutoRefill();
                panel.hidden = !panel.hidden;
                if (panel.hidden) closeSuggestions();
                syncVisibility();
            });
            toggle.setAttribute('aria-controls', panel.id);
            const reveal = galleryButton('nh-filter-reveal', '', () => GalleryBlocklist.setReveal(!GalleryBlocklist.revealBlocked));
            const manage = galleryButton('nh-filter-manage', t('gallery_manage_blocklist', '管理黑名单', 'Manage blocks'),
                () => GalleryBlocklist.openManager());
            const clear = galleryButton('nh-filter-clear', t('gallery_clear_filters', '清除筛选', 'Clear filters'), () => {
                custom.hidden = true;
                change(defaults);
                toggle.focus({ preventScroll: true });
            });
            const reasons = document.createElement('details');
            reasons.className = 'nh-filter-reasons';
            const headline = document.createElement('summary');
            const breakdown = document.createElement('div');
            reasons.append(headline, breakdown);
            const empty = document.createElement('div');
            empty.className = 'nh-filter-empty';
            const explanation = document.createElement('span');
            explanation.setAttribute('role', 'status');
            const more = galleryButton('nh-filter-next', '', () => {
                // 空列表把底部哨兵留在视口内。只允许这一次手动请求，后续浏览再恢复自动加载。
                suppressAutoRefill();
                return InfiniteScroll.handleSentinelClick({ singlePage: true });
            });
            const reset = galleryButton('nh-filter-reset', t('gallery_reset_once', '清除本次筛选', 'Clear temporary filters'), () => clear.click());
            empty.append(explanation, more, reset);
            row.append(toggle, chips, count, reveal, manage, clear);
            if (typeof ListTools !== 'undefined') ListTools.mountReturn(row);
            root.append(row, panel, reasons, empty);

            const statuses = {
                all: getUIText('blacklist_filter_all'),
                unread: t('gallery_unread', '未读', 'Unread'),
                reading: t('gallery_reading', '阅读中', 'Reading'),
                finished: getUIText('reading_progress_finished')
            };
            const reading = choose(panel, t('gallery_status', '阅读状态', 'Reading status'), statuses, reading => change({ reading }));
            const pages = choose(panel, t('gallery_pages', '页数下限', 'Min. pages'), {
                0: t('gallery_any', '不限', 'Any'), 20: '20+', 40: '40+', 100: '100+',
                custom: t('gallery_custom', '自定义', 'Custom')
            }, value => {
                custom.hidden = value !== 'custom';
                change({ minPages: custom.hidden ? Number(value) : Number(custom.value) || 0 });
                if (!custom.hidden) custom.focus();
            });
            const custom = document.createElement('input');
            custom.type = 'number';
            custom.min = '1';
            custom.hidden = true;
            custom.setAttribute('aria-label', pages.parentElement.firstChild.textContent);
            custom.oninput = () => change({ minPages: custom.validity.valid ? Number(custom.value) : 0 });
            pages.parentElement.appendChild(custom);

            const laterText = t('gallery_later', '稍后阅读', 'Read later');
            const later = check(panel, laterText, later => change({ later }));
            const quick = check(panel, t('gallery_quick_block', '快速拉黑模式', 'Quick block mode'), value => {
                quickBlock = value;
                document.documentElement.classList.toggle('nh-quick-block', quickBlock);
            });
            const preference = panel.appendChild(document.createElement('div'));
            preference.className = 'nh-preference-field';
            const tags = field(preference, t('gallery_preferred', '偏好标签', 'Preferred tags'), document.createElement('input'));
            tags.type = 'text';
            tags.placeholder = t('gallery_keywords', '用逗号分隔关键词', 'Comma-separated keywords');
            const closeSuggestions = bindPreferredTags(tags, panel);
            const onlyText = t('gallery_only_preferred', '仅看命中', 'Matches only');
            const only = check(panel, onlyText, onlyPreferred => change({ onlyPreferred }));
            const note = document.createElement('small');
            note.setAttribute('aria-live', 'polite');
            panel.appendChild(note);
            if (typeof ListTools !== 'undefined') ListTools.mountPresets(panel, () => ({ ...state }), conditions => {
                custom.hidden = [0, 20, 40, 100].includes(conditions.minPages);
                change(conditions);
            });

            function syncVisibility() {
                toggle.setAttribute('aria-expanded', String(!panel.hidden));
                clear.disabled = !chips.childElementCount;
                clear.hidden = clear.disabled;
                count.hidden = manage.hidden = panel.hidden && clear.disabled;
                syncReasons();
            }

            // 追加、移除和跨标签拉黑只更新计数，不重建用户正在操作的筛选条件。
            function syncReasons() {
                const set = (node, value) => { if (node.textContent !== value) node.textContent = value; };
                const other = blocked - revealable;
                const names = {
                    site: t('reason_site', '账号标签', 'Account tags'), lang: t('reason_lang', '语言', 'Language'),
                    preferred: onlyText, later: laterText, pages: t('gallery_pages', '页数下限', 'Min. pages'),
                    reading: t('gallery_status', '阅读状态', 'Reading status'), local: t('reason_local', '单本隐藏', 'Hidden galleries')
                };
                const hidden = total - shown;
                reasons.hidden = !hidden || (!other && panel.hidden && shown > 0);
                const reasonSummary = other
                    ? t('hidden_elsewhere', '另有 {n} 本被其他规则隐藏', '{n} also hidden by other filters').replace('{n}', other)
                    : t('hidden_total', '隐藏了 {n} 本，查看原因', '{n} hidden · See why').replace('{n}', hidden);
                set(headline, reasonSummary);
                set(breakdown, Object.entries(counts).filter(([, number]) => number)
                    .map(([key, number]) => names[key] + ' ' + number).join(' · ')
                    + t('reason_once', '（每本只计首个原因）', ' (first reason per card)'));
                empty.hidden = !total || shown > 0;
                if (empty.hidden) return;
                const stream = typeof InfiniteScroll !== 'undefined' && InfiniteScroll;
                const sentinel = stream?.sentinel;
                const enabled = !!sentinel?.isConnected;
                const ready = enabled && stream.status === 'idle' && !sentinel.disabled && !stream.pausedForEmptyPages;
                const manual = !enabled && document.querySelector('.pagination .next');
                const stateLabel = enabled && !ready ? sentinel.textContent
                    : manual || ready ? t('filter_more', '还有后续页面', 'More pages available')
                    : t('filter_end', '当前列表已到底', 'End of list');
                set(explanation, t('filter_checked', '已检查 {n} 本，没有匹配项', 'Checked {n} galleries. No matches.')
                    .replace('{n}', total) + ' · ' + stateLabel);
                more.hidden = !enabled || !stream.hasNextPage();
                more.disabled = !!sentinel?.disabled;
                set(more, stream?.status === 'error' ? t('filter_retry', '重试', 'Retry') : t('filter_next', '再查一页', 'Check next page'));
                reset.hidden = !chips.childElementCount;
            }

            function syncCounts() {
                syncReasons();
                const message = preferred.get().length && tagIndex.resolving
                    ? t('gallery_resolving_tags', '正在解析偏好标签 ID…', 'Resolving preferred tag IDs…')
                    : preferred.get().length && tagIndex.unresolved
                        ? t('gallery_unresolved_tags', '部分关键词未匹配到站内标签 ID，仅按标题或已加载标签匹配。',
                            'Some keywords have no site tag ID and only match titles or loaded tags.')
                        : t('gallery_local_note', '仅筛选已加载的数据，页数或标签未知时保留显示。',
                            'Uses loaded data only. Unknown page counts or tags stay visible.');
                if (note.textContent !== message) note.textContent = message;
                const summary = t('gallery_filter_summary', '已加载 {total} 本 · 显示 {shown} 本', '{total} loaded · {shown} shown')
                    .replace('{total}', total).replace('{shown}', shown);
                if (count.textContent !== summary) count.textContent = summary;
                const active = GalleryBlocklist.revealBlocked;
                const label = active ? t('gallery_hide_again', '恢复隐藏', 'Hide again')
                    : t('gallery_reveal_count', '可临时显示 {count} 本', 'Reveal {count} hidden').replace('{count}', revealable);
                if (reveal.textContent !== label) reveal.textContent = label;
                const hideReveal = !active && revealable === 0;
                if (reveal.hidden !== hideReveal) reveal.hidden = hideReveal;
                if (reveal.getAttribute('aria-pressed') !== String(active)) reveal.setAttribute('aria-pressed', String(active));
            }

            let fingerprint;
            function sync() {
                syncCounts();
                const next = JSON.stringify([state, preferred.get(), quickBlock]);
                if (next === fingerprint) return;
                fingerprint = next;
                quick.checked = quickBlock;
                reading.value = state.reading;
                if (![0, 20, 40, 100].includes(state.minPages)) custom.hidden = false;
                pages.value = custom.hidden ? String(state.minPages) : 'custom';
                if (document.activeElement !== custom) custom.value = custom.hidden ? '' : String(state.minPages || '');
                later.checked = state.later;
                only.disabled = !preferred.get().length;
                only.checked = state.onlyPreferred;
                if (document.activeElement !== tags) tags.value = preferred.get().join(', ');
                chips.replaceChildren();
                function chip(key, label) {
                    chips.appendChild(galleryButton('nh-filter-chip', label + ' ×', () => {
                        if (key === 'minPages') custom.hidden = true;
                        change({ [key]: defaults[key] });
                    }));
                }
                if (state.reading !== 'all') chip('reading', statuses[state.reading]);
                if (state.minPages) chip('minPages', state.minPages + 'P+');
                if (state.later) chip('later', laterText);
                if (state.onlyPreferred) chip('onlyPreferred', onlyText);
                syncVisibility();
            }
            return { root, panel, sync, syncCounts, closeSuggestions };
        }

        const detailGroups = new WeakMap();
        function mount() {
            const page = location.pathname + location.search;
            if (currentPage !== page) {
                currentPage = page;
                clearTimeout(warmTimer);
                warmTimer = warmedPage = null;
            }
            const detail = /^\/g\/\d+/.test(location.pathname);
            const first = !detail && document.querySelector(GALLERY_SELECTORS.listContainer);
            if (!first) {
                cleanup();
                bar?.root.remove();
                cardsById.clear();
                // 只在按钮挂载或换组时读取原站主题。拉黑键只使用尺寸和圆角。
                const button = detail && document.getElementById('nh-block-detail');
                if (button && typeof ReadingMode !== 'undefined' && detailGroups.get(button) !== button.parentElement) {
                    ReadingMode.syncEntryButtonTheme?.(button, button.parentElement);
                    detailGroups.set(button, button.parentElement);
                }
                return;
            }
            preferred.init();
            tagIndex.prepare(preferred.get());
            if (!observer) observe();
            bar ??= createBar();
            if (!bar.root.isConnected || bar.root.parentElement !== first.parentElement) {
                counted = new WeakMap();
                cardsById.clear();
                total = shown = blocked = revealable = 0;
                for (const key of Object.keys(counts)) counts[key] = 0;
                first.before(bar.root);
            }
            bar.sync();
            if (typeof ListTools !== 'undefined') ListTools.offer();
        }

        return { mount, apply, progress, updateCounts, setPreferredTags, change, cleanup,
            setLanguageHidden: (node, value) => languages.set(node, value),
            canReveal: () => revealable > 0,
            syncEmpty: () => bar?.root.isConnected && bar.syncCounts(),
            syncBar: () => bar?.sync(),
            suppressAutoRefill, isSuppressingAutoRefill, isPassiveNetworkPaused: isSuppressingAutoRefill,
            getState: () => ({ ...state }) };
    })();
