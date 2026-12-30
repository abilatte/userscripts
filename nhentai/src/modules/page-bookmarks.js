    // 全屏时只有阅读器的子节点可见，成功、限额与写入失败共用同一处提示。
    function showBookmarkToast(message, options) {
        if (typeof showToast !== 'function') return;
        const toast = showToast(message, options);
        if (!toast || typeof ReadingMode === 'undefined' || !ReadingMode.isOpen()) return;
        const { view } = ReadingMode;
        view.bookmarkToast?.remove();
        toast.classList.add('nh-reading-bookmark-toast');
        toast.setAttribute('role', 'status');
        view.overlay.appendChild(toast);
        view.bookmarkToast = toast;
    }

    // 页书签独立于阅读进度。沿用进度的作品 ID、时间校验、墓碑和 200 本淘汰策略。
    const PageBookmarks = (() => {
        const key = 'nh_page_bookmarks_v1';
        const limit = 50;
        const subscribers = new Set();
        let records = {};
        let lastRaw, ready, pending;

        function sortedPages(values, total = Number.MAX_SAFE_INTEGER, strict = false) {
            const pages = new Set();
            for (const value of values) {
                const page = readingNumber(value);
                if (Number.isSafeInteger(page) && page > 0 && page <= total) pages.add(page);
                else if (strict) throw new Error('Invalid bookmark page');
            }
            if (strict && pages.size > limit) throw new Error('Too many bookmark pages');
            return [...pages].sort((a, b) => a - b).slice(0, limit);
        }

        // 只保留仍有效的页码所附的备注，空备注不改变旧数据格式。
        function book(pages, updatedAt, source) {
            const notes = {};
            for (const page of pages) {
                const note = source?.[page];
                if (typeof note === 'string' && note.trim()) notes[page] = note.trim().slice(0, 120);
            }
            return Object.keys(notes).length ? { pages, updatedAt, notes } : { pages, updatedAt };
        }

        function parseRecord(id, item, backup) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
            if (id === '_meta') {
                const { floor, clearedAt = 0 } = item;
                if (!validReadingTimestamp(floor) || !validReadingTimestamp(clearedAt)) return null;
                if (backup && !clearedAt) return null;
                return clearedAt ? { floor, clearedAt } : { floor };
            }
            if (!validReadingId(id)) return null;
            if (Object.hasOwn(item, 'deletedAt')) {
                if (backup || !validReadingTimestamp(item.deletedAt)
                    || Object.hasOwn(item, 'pages') || Object.hasOwn(item, 'updatedAt')) return null;
                return { deletedAt: item.deletedAt };
            }
            const updatedAt = readingNumber(item.updatedAt);
            if (!validReadingTimestamp(updatedAt) || !Array.isArray(item.pages)) return null;
            const pages = sortedPages(item.pages, Number.MAX_SAFE_INTEGER, !backup);
            if (!pages.length) return null;
            if (item.notes !== undefined && (!item.notes || typeof item.notes !== 'object'
                || Array.isArray(item.notes) || Object.entries(item.notes).some(([key, note]) =>
                    !pages.includes(Number(key)) || String(Number(key)) !== key || typeof note !== 'string' || note.length > 120))) return null;
            return book(pages, updatedAt, item.notes);
        }

        function parse(raw, backup = false) {
            const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (!backup && data === undefined) return {};
            if (Object.prototype.toString.call(data) !== '[object Object]') throw new Error('Invalid page bookmarks');
            const all = {};
            for (const [id, item] of Object.entries(data)) {
                const record = parseRecord(id, item, backup);
                if (record) all[id] = record;
                // 允许从备份中救回有效条目。持久化主键若有损坏，不能用残缺数据覆盖或导出。
                else if (!backup) throw new Error('Invalid page bookmark record');
            }
            // 只有元数据通过校验时，不能因损坏或格式错误的备份清空本地书签。
            if (backup && Object.keys(data).length && !Object.values(all).some(item => item.pages)) {
                throw new Error('No valid bookmarks');
            }
            return ReadingModeStorage.trim(all);
        }

        function publish(next, raw) {
            records = next;
            lastRaw = raw;
            for (const notify of subscribers) {
                try { notify(); } catch (error) { console.warn('[nHentai Pro] Bookmark listener failed', error); }
            }
        }

        function read(allowCached = false) {
            const raw = GMCompat.getValue(key);
            if (!allowCached && GMCompat.hasReadError(key)) return false;
            if (raw !== lastRaw) {
                try { publish(parse(raw), raw); } catch { return false; }
            }
            return true;
        }

        function init() {
            if (!ready) {
                // watchValues 封装 GM_addValueChangeListener / GM.addValueChangeListener，迟到的通知会重读主键。
                GMCompat.watchValues([key], read);
                window.addEventListener('focus', () => {
                    if (GMCompat.capabilities.storage === 'sync') read();
                });
                read();
                ready = GMCompat.refreshValues([key]).then(read);
            }
            return ready;
        }

        async function refresh() {
            if (!ready) return init();
            let latest;
            do {
                latest = pending;
                await latest;
                await GMCompat.refreshValues([key]);
            } while (latest !== pending);
            return read();
        }

        // 预演、写前重读和冲突重放都只编辑本次操作涉及的记录，不能把缓存写回主键。
        async function update(edit, { origin, refreshBefore } = {}) {
            init();
            const previous = records, previousRaw = lastRaw;
            let ok = false, changed = false;
            if (GMCompat.capabilities.storage !== 'memory') {
                pending = GMCompat.updateValue(key, (raw, replay) => {
                    const all = parse(raw);
                    const before = JSON.stringify(all);
                    if (!replay) changed = false;
                    if (!edit(all)) return;
                    const after = JSON.stringify(ReadingModeStorage.trim(all));
                    if (before === after) return;
                    changed = true;
                    return after;
                }, { optimistic: origin !== 'remote', refreshBefore });
                ok = await pending;
            }
            if (!ok) {
                // GMCompat 已撤销预演。读失败时也以它的缓存为准，操作前的快照可能仍含上一笔预演。
                if (!read(true) && records !== previous) publish(previous, previousRaw);
                showBookmarkToast(getUIText('storage_write_failed'), { type: 'error' });
            } else if (changed && origin !== 'remote' && typeof notifyGitHubSyncChange === 'function') {
                notifyGitHubSyncChange('bookmarks');
            }
            return ok;
        }

        function syncSnapshot(all) {
            const items = {}, deleted = {};
            for (const [id, record] of Object.entries(all)) {
                if (record.pages) items[id] = book(record.pages.slice(), record.updatedAt, record.notes);
                else if (record.deletedAt != null) deleted[id] = { deletedAt: record.deletedAt };
            }
            return { items, deleted, _meta: { floor: 0, ...all._meta }, removed: [] };
        }

        async function readSyncSnapshot() {
            await init();
            if (!await refresh()) throw new Error('Page bookmarks unavailable');
            return syncSnapshot(records);
        }

        async function applyRemoteSync({ items, deleted, _meta }, { check, refreshBefore } = {}) {
            const next = parse({ ...items, ...deleted, _meta });
            if (!next._meta?.floor && !next._meta?.clearedAt) delete next._meta;
            const ok = await update(all => {
                if (check?.(syncSnapshot(all)) === false) return;
                for (const id of Object.keys(all)) delete all[id];
                Object.assign(all, next);
                return true;
            }, { origin: 'remote', refreshBefore });
            if (!ok) throw new Error('Page bookmarks write failed');
        }

        function nextTime(all) {
            // 即使同一毫秒连续操作，也按操作顺序淘汰最旧作品。
            let now = Math.max(Date.now(), (all._meta?.clearedAt ?? 0) + 1);
            for (const item of Object.values(all)) now = Math.max(now, (item.updatedAt ?? item.deletedAt ?? item.floor) + 1);
            return Math.min(now, Date.now() + 86400000);
        }

        function getPages(id) {
            return validReadingId(id) ? records[id]?.pages?.slice() ?? [] : [];
        }

        async function toggle(id, page, totalPages) {
            page = readingNumber(page);
            totalPages = readingNumber(totalPages);
            const result = (ok, pages = getPages(id)) => ({ ok, bookmarked: pages.includes(page), pages });
            if (!validReadingId(id) || !Number.isSafeInteger(page) || page < 1
                || !Number.isSafeInteger(totalPages) || page > totalPages) return result(false);
            if (!ready) await init();
            // 点击时固定意图和版本。写前重读或写后重放只能补齐该操作，不能反转另一页已完成的变更。
            const add = !records[id]?.pages?.includes(page);
            const updatedAt = nextTime(records);
            let pages, full;
            const ok = await update(all => {
                const current = all[id];
                pages = sortedPages(current?.pages ?? [], totalPages);
                full = false;
                if (current?.deletedAt >= updatedAt || all._meta?.floor >= updatedAt || all._meta?.clearedAt >= updatedAt
                    || current?.updatedAt > updatedAt || pages.includes(page) === add) return;
                if (add && pages.length >= limit) {
                    full = true;
                    return;
                }
                pages = add ? sortedPages([...pages, page]) : pages.filter(n => n !== page);
                all[id] = pages.length ? book(pages, updatedAt, current?.notes) : { deletedAt: updatedAt };
                return true;
            });
            if (!ok) return result(false);
            if (full) {
                showBookmarkToast(readerText('reading_mode_bookmark_limit', '每本最多添加 {count} 个书签', 'Up to {count} bookmarks per gallery')
                    .replace('{count}', limit));
            }
            return result(!full && pages.includes(page) === add, pages);
        }

        async function setNote(id, page, value, expected) {
            if (!validReadingId(id) || typeof value !== 'string' || value.length > 120) return false;
            const note = value.trim();
            const ok = await update(all => {
                const item = all[id];
                if (!item?.pages?.includes(page) || (item.notes?.[page] ?? '') !== expected || note === expected) return;
                all[id] = book(item.pages, nextTime(all), { ...item.notes, [page]: note });
                return true;
            });
            return ok && getPages(id).includes(page) && (records[id]?.notes?.[page] ?? '') === note;
        }

        function applyClear(all, clearedAt) {
            if (!clearedAt || all._meta?.clearedAt >= clearedAt) return false;
            for (const [id, item] of Object.entries(all)) {
                if ((item.updatedAt ?? item.deletedAt) <= clearedAt) delete all[id];
            }
            all._meta = { floor: Math.max(all._meta?.floor ?? 0, clearedAt), clearedAt };
            return true;
        }

        async function clear(id) {
            if (!ready) await init();
            const deletedAt = nextTime(records);
            const ok = await update(all => {
                if (id == null) return applyClear(all, deletedAt);
                if (all._meta?.clearedAt >= deletedAt || all._meta?.floor >= deletedAt) return;
                if (all[id]?.updatedAt > deletedAt || all[id]?.deletedAt >= deletedAt) return;
                all[id] = { deletedAt };
                return true;
            });
            return { ok };
        }

        async function importSnapshot(raw) {
            let incoming;
            try { incoming = parse(raw, true); } catch { return { ok: false, mergedCount: 0 }; }
            const { _meta, ...items } = incoming;
            let mergedCount = 0;
            const ok = await update(all => {
                // 普通备份只有页码。带元数据的快照只传播明确的全清，不把墓碑淘汰当成全清。
                const cleared = applyClear(all, _meta?.clearedAt);
                const changed = [];
                for (const [id, { updatedAt, pages, notes }] of Object.entries(items)) {
                    const current = all[id];
                    if (all._meta?.clearedAt >= updatedAt || (!current && all._meta?.floor >= updatedAt)
                        || current?.deletedAt >= updatedAt || current?.updatedAt > updatedAt) continue;
                    // 容量不足时保留已有页，备份只补空位。相同版本重复导入不刷新时间。
                    const union = new Set(current?.pages);
                    for (const page of pages) {
                        if (union.size === limit) break;
                        union.add(page);
                    }
                    if (current?.updatedAt === updatedAt && union.size === current.pages.length) continue;
                    const merged = { ...current?.notes };
                    for (const page of pages) {
                        if (notes?.[page]) merged[page] = notes[page];
                        else if (notes && current?.updatedAt < updatedAt) delete merged[page];
                    }
                    all[id] = book(sortedPages(union), updatedAt, merged);
                    changed.push(id);
                }
                const kept = ReadingModeStorage.trim(all);
                mergedCount = changed.filter(id => kept[id]).length;
                return cleared || mergedCount;
            });
            return { ok, mergedCount: ok ? mergedCount : 0 };
        }

        return {
            init, refresh, getPages, toggle, setNote, list: () => syncSnapshot(records).items, importSnapshot, readSyncSnapshot, applyRemoteSync,
            validateSnapshot(raw) { parse(raw, true); },
            has: (id, page) => validReadingId(id) && !!records[id]?.pages?.includes(readingNumber(page)),
            count: id => validReadingId(id) ? records[id]?.pages?.length ?? 0 : 0,
            clearGallery: async id => validReadingId(id) ? clear(id) : { ok: false },
            clearAll: () => clear(),
            subscribe(fn) {
                subscribers.add(fn);
                return () => subscribers.delete(fn);
            },
            // 完整备份先 await refresh()。导出只包含作品与独立的页码副本，不带内部墓碑。
            exportSnapshot() {
                if (!read()) throw new Error('Page bookmarks unavailable');
                return Object.fromEntries(Object.entries(records).filter(([, item]) => item.pages)
                    .map(([id, item]) => [id, book(item.pages.slice(), item.updatedAt, item.notes)]));
            }
        };
    })();
