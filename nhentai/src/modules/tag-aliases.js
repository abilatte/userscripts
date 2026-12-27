    // 独立于 EhTag 词库和 Worker 索引。只有别名发生变化时才更新页面。
    const TagAliases = (() => {
        const key = 'nh_tag_aliases_v1';
        const MAX_ENTRIES = 500;
        const namespaces = new Set(['artist', 'character', 'parody', 'tag', 'group', 'language', 'category']);
        const subscribers = new Set();
        let entries = new Map();
        let ready, lastRaw, pending;

        function normalizeKey(raw) {
            if (typeof raw !== 'string') return '';
            const parts = raw.trim().toLowerCase().split(':').map(part => part.trim());
            if (parts.length > 2 || (parts.length === 2 && !namespaces.has(parts[0]))) return '';
            const name = parts.at(-1);
            // 键必须能无损往返于逐行编辑器和带引号的搜索词。
            if (!name || /^#|["=\r\n]/.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name)) return '';
            return parts.join(':');
        }

        function add(map, raw, value, capacity) {
            const name = normalizeKey(raw);
            const alias = typeof value === 'string' ? value.trim() : '';
            if (!name || !alias || alias.length > 128 || /[\r\n]/.test(alias) || [...alias].length > 64) return 'invalid';
            if (map.size >= capacity && !map.has(name)) return 'full';
            map.set(name, alias);
            return 'ok';
        }

        function parseLines(text) {
            const parsed = new Map();
            const invalidLines = [];
            let truncated = false;
            String(text ?? '').split(/\r\n?|\n/).forEach((line, index) => {
                line = line.trim();
                if (!line || line.startsWith('#')) return;
                // 仅拆第一个 = 或 =>，命名空间的冒号和译名中的等号原样保留。
                const split = line.indexOf('=');
                const status = split < 0 ? 'invalid' : add(parsed, line.slice(0, split),
                    line.slice(split + (line[split + 1] === '>' ? 2 : 1)), MAX_ENTRIES);
                if (status === 'invalid') invalidLines.push(index + 1);
                if (status === 'full') truncated = true;
            });
            return { entries: Object.fromEntries(parsed), invalidLines, truncated };
        }

        function getAll() {
            return Object.fromEntries(entries);
        }

        function formatLines(values = getAll()) {
            return Object.keys(values).sort().map(name => name + ' = ' + values[name]).join('\n');
        }

        // 存储和编辑基线必须完整读取，才能识别超限数据并允许用户指定删除哪一条。
        function decode(raw, capacity = Infinity) {
            const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
            const type = Object.prototype.toString.call(data);
            if (type !== '[object Object]' && type !== '[object Map]') throw new Error('Invalid tag aliases');
            const parsed = new Map();
            for (const [name, alias] of type === '[object Map]' ? data : Object.entries(data)) {
                if (add(parsed, name, alias, capacity) === 'invalid') throw new Error('Invalid tag alias');
            }
            return parsed;
        }

        function read() {
            const raw = GMCompat.getValue(key);
            if (GMCompat.hasReadError?.(key)) return false;
            if (typeof raw === 'string' && raw === lastRaw) return true;
            let next;
            try {
                next = decode(raw ?? {});
            } catch {
                // 损坏的存储不能清空本页已生效的别名。
                return false;
            }
            lastRaw = raw;
            const changed = new Set([...entries.keys(), ...next.keys()]);
            for (const name of changed) if (entries.get(name) === next.get(name)) changed.delete(name);
            if (!changed.size) return true;
            entries = next;
            for (const fn of subscribers) {
                try { fn(changed); } catch (error) { console.warn('[nHentai Pro] Tag alias update failed', error); }
            }
            return true;
        }

        async function refresh() {
            // GM4 的同步 getValue 读取预读缓存，此键不在启动预读列表里。
            if (GMCompat.capabilities?.storage === 'async' || GMCompat.hasReadError?.(key)) {
                await GMCompat.refreshValues([key]);
            }
            return read();
        }

        function init() {
            if (ready) return ready;
            if (typeof GMCompat.addValueChangeListener === 'function') {
                GMCompat.addValueChangeListener(key, (_, oldValue, newValue, remote) => {
                    if (remote !== false) void refresh();
                });
            } else {
                // 当前 GMCompat 由 watchValues 统一处理 GM/GM4 变更监听、迟到通知和焦点回读。
                GMCompat.watchValues([key], read);
            }
            globalThis.window?.addEventListener?.('focus', () => {
                if (GMCompat.capabilities?.storage === 'sync') read();
            });
            ready = refresh();
            return ready;
        }

        async function save(raw, { baseEntries, merge = false, origin, check, refreshBefore } = {}) {
            let ok = false, limitExceeded = false, changed = false;
            try {
                const replace = !merge && baseEntries === undefined;
                const incoming = decode(raw, replace && origin !== 'remote' ? MAX_ENTRIES : Infinity);
                const base = baseEntries === undefined ? null : decode(baseEntries);
                await init();
                // 不预演写入，拒写时页面始终使用上一次成功提交的值。
                if (GMCompat.capabilities?.storage !== 'memory') {
                    pending = GMCompat.updateValue(key, (current, replay) => {
                        const previous = decode(current ?? {});
                        if (check?.(Object.fromEntries(previous)) === false) return;
                        const local = replace ? incoming : new Map(previous);
                        if (base) {
                            // 每次重放都只应用编辑器里实际改过的键，保留其他窗口的增删改。
                            for (const name of base.keys()) if (!incoming.has(name)) local.delete(name);
                            for (const [name, alias] of incoming) {
                                if (base.get(name) !== alias) local.set(name, alias);
                            }
                        } else if (merge) {
                            // 导入备份时保留本地同名项。
                            for (const [name, alias] of incoming) {
                                if (!local.has(name)) local.set(name, alias);
                            }
                        }
                        // 每次重放均按合并后的总数判断，超限时跳过整次写入。
                        limitExceeded = local.size > MAX_ENTRIES;
                        if (limitExceeded) return;
                        const different = previous.size !== local.size
                            || [...local].some(([name, alias]) => previous.get(name) !== alias);
                        if (!replay || different) changed = different;
                        if (!different) return;
                        return JSON.stringify(Object.fromEntries(local));
                    }, { refreshBefore });
                    ok = await pending;
                    if (ok) read();
                }
            } catch {
                ok = false;
            }
            if (ok && limitExceeded) return { ok: false, full: true, limitExceeded, count: entries.size };
            if (ok && changed && origin !== 'remote' && typeof notifyGitHubSyncChange === 'function') {
                notifyGitHubSyncChange('aliases');
            }
            return { ok: !!ok, count: entries.size };
        }

        async function readSyncSnapshot() {
            await init();
            let latest;
            do {
                latest = pending;
                await latest;
                await GMCompat.refreshValues([key]);
            } while (latest !== pending);
            return { items: exportSnapshot(), removed: [] };
        }

        async function applyRemoteSync({ items }, { check, refreshBefore } = {}) {
            const result = await save(items, { origin: 'remote', check, refreshBefore });
            if (!result.ok) throw new Error('Tag aliases write failed');
        }

        // 设置备份先 await refresh() 更新 GM4 的缓存。读取异常时不能把旧数据或空表写入备份。
        function exportSnapshot() {
            if (!read()) throw new Error('Tag aliases unavailable');
            return getAll();
        }

        function lookup(rawName, namespace = '') {
            if (!entries.size || typeof rawName !== 'string') return '';
            const name = rawName.trim().toLowerCase();
            const ns = String(namespace || '').trim().toLowerCase();
            return (ns && entries.get(ns + ':' + name)) || entries.get(name) || '';
        }

        function search(query, limit = 12, scope = '') {
            const needle = String(query ?? '').trim().toLowerCase();
            const qualified = needle.includes(':');
            const matches = new Map();
            if (!needle || !(limit > 0)) return [];
            for (const key of entries.keys()) {
                // 同名项沿用首次出现的位置，但只用当前分类生效的键和译名匹配。
                const scoped = scope && !key.includes(':') ? scope + ':' + key : '';
                const raw = scoped && entries.has(scoped) ? scoped : key;
                if (matches.has(raw)) continue;
                const colon = raw.indexOf(':');
                const namespace = colon < 0 ? '' : raw.slice(0, colon);
                if (scope && namespace && namespace !== scope) continue;
                const name = raw.slice(colon + 1);
                const alias = entries.get(raw);
                // 输入 a 时不能仅因命名空间带 a 就命中全部 tag 和 artist。
                if (!(qualified ? raw : name).includes(needle) && !alias.toLowerCase().includes(needle)) continue;
                matches.set(raw, { raw, namespace, name, alias });
                if (matches.size >= limit) break;
            }
            return [...matches.values()];
        }

        function subscribe(fn) {
            subscribers.add(fn);
            return () => subscribers.delete(fn);
        }

        return {
            readSyncSnapshot, applyRemoteSync, normalizeKey,
            init, refresh, lookup, getAll, setAll: (values, baseEntries) => save(values, { baseEntries }),
            parseLines, formatLines, search, subscribe,
            exportSnapshot, validateSnapshot(raw) { decode(raw); }, importSnapshot: raw => save(raw, { merge: true }),
            get size() { return entries.size; }
        };
    })();
