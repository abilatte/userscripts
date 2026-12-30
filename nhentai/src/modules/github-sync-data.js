    // 只由各存储的提交完成路径调用。watchValues、预演和 UI 订阅均不参与写日志。
    const gitHubSyncListeners = new Set();
    function notifyGitHubSyncChange(domain) {
        const failed = () => console.warn('[nHentai Pro] Sync listener failed');
        for (const listener of gitHubSyncListeners) {
            try { Promise.resolve(listener(domain)).catch(failed); } catch (error) { failed(error); }
        }
    }

    const GitHubSyncData = (() => {
        const DOMAINS = Object.freeze(['blocklist', 'reading', 'bookmarks', 'aliases', 'savedSearches']);
        const FILE_DOMAINS = Object.freeze({
            blocklist: Object.freeze(['blocklist']),
            profile: Object.freeze(DOMAINS.slice(1))
        });
        const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
        const numeric = (a, b) => Number(a) - Number(b);
        const byQuery = (a, b) => compare(a.query, b.query);
        const byHash = (a, b) => compare(a.hash, b.hash);
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        const union = (...sets) => new Set(sets.flatMap(set => Array.from(set)));
        const idKeys = (...tables) => [...union(...tables.map(Object.keys))].filter(key => key !== '_meta').sort(numeric);
        const limit = 200;
        const capacity = 'CAPACITY_EXCEEDED';

        function bindLocalChanges(callback) {
            gitHubSyncListeners.add(callback);
            return () => gitHubSyncListeners.delete(callback);
        }

        function requireValid(ok) {
            if (!ok) throw Object.assign(new Error('INVALID_REMOTE'), { code: 'INVALID_REMOTE' });
        }

        // JSON.parse 负责语法；另外按对象作用域核对原文。先解码键再比较，不能用转义绕过重复检查。
        function parseUnique(text) {
            const parsed = JSON.parse(text);
            const scopes = [];
            const tokens = /[{}]|"(?:[^"\\]|\\.)*"(?:\s*:)?/g;
            for (const [token] of text.matchAll(tokens)) {
                if (token === '{') scopes.push(new Set());
                else if (token === '}') scopes.pop();
                else if (token.endsWith(':')) {
                    const key = JSON.parse(token.slice(0, -1));
                    const names = scopes.at(-1);
                    requireValid(!names.has(key));
                    names.add(key);
                }
            }
            return parsed;
        }

        function keys(value) {
            requireValid(value && typeof value === 'object' && !Array.isArray(value));
            const proto = Object.getPrototypeOf(value);
            requireValid(proto === null || (Object.getPrototypeOf(proto) === null && Object.hasOwn(proto, 'constructor')));
            const names = Object.keys(value);
            requireValid(Reflect.ownKeys(value).length === names.length
                && names.every(name => Object.hasOwn(Object.getOwnPropertyDescriptor(value, name), 'value')));
            return names;
        }

        function fields(value, expected) {
            requireValid(keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key)));
        }

        function array(value, max = Infinity) {
            requireValid(Array.isArray(value) && value.length <= max && Reflect.ownKeys(value).length === value.length + 1);
            for (let i = 0; i < value.length; i++) requireValid(Object.hasOwn(value, i));
            return value;
        }

        function id(value) {
            requireValid(typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)));
            return value;
        }

        function integer(value, min = 0) {
            requireValid(Number.isSafeInteger(value) && value >= min);
            return value;
        }

        function time(value) {
            requireValid(integer(value) <= Date.now() + 86400000);
            return value;
        }

        function meta(value, bookmarks = false) {
            const hasClear = bookmarks && Object.hasOwn(value, 'clearedAt');
            fields(value, hasClear ? ['floor', 'clearedAt'] : ['floor']);
            const floor = time(value.floor);
            const clearedAt = hasClear ? time(value.clearedAt) : 0;
            return clearedAt ? { floor, clearedAt } : { floor };
        }

        function tombstone(record) {
            fields(record, ['deletedAt']);
            return { deletedAt: time(record.deletedAt) };
        }

        function title(text) {
            requireValid(typeof text === 'string' && text.length <= 512 && text === text.trim());
            return text;
        }

        function removals(input, writing) {
            const result = array(input).map(item => {
                fields(item, ['hash', 'deletedAt']);
                requireValid(typeof item.hash === 'string' && /^[0-9a-f]{64}$/.test(item.hash));
                return { hash: item.hash, deletedAt: time(item.deletedAt) };
            });
            if (writing) result.sort(byHash);
            for (let i = 1; i < result.length; i++) requireValid(result[i - 1].hash < result[i].hash);
            return result;
        }

        function blocks(values, writing) {
            const items = {};
            for (const key of keys(values).sort(numeric)) {
                const record = values[key];
                const names = ['id', 'title', 'blockedAt'];
                const hasCover = Object.hasOwn(record, 'cover');
                if (hasCover) names.push('cover');
                fields(record, names);
                requireValid(id(key) === record.id);
                const item = { id: key, title: title(record.title), blockedAt: time(record.blockedAt) };
                if (hasCover) {
                    const cover = normalizeBlockCover(record.cover);
                    requireValid(writing || (cover && cover === record.cover));
                    if (cover) item.cover = cover;
                }
                items[key] = item;
            }
            return items;
        }

        function progress(values) {
            const names = keys(values);
            requireValid(names.includes('_meta'));
            const all = { _meta: meta(values._meta) };
            let active = 0, deleted = 0;
            for (const key of names.filter(key => key !== '_meta').sort(numeric)) {
                const record = values[id(key)];
                if (Object.hasOwn(record, 'deletedAt')) {
                    requireValid(++deleted <= limit);
                    all[key] = tombstone(record);
                } else {
                    requireValid(++active <= limit);
                    fields(record, ['page', 'total', 'updatedAt']);
                    const page = integer(record.page, 1), total = integer(record.total);
                    requireValid(!total || page <= total);
                    all[key] = { page, total, updatedAt: time(record.updatedAt) };
                }
            }
            return all;
        }

        function summary(record, key) {
            fields(record, ['galleryId', 'title', 'total', 'languageIds', 'lastOpenedAt', 'readLater', 'readLaterAt']);
            requireValid(key === record.galleryId && typeof record.readLater === 'boolean');
            const languageIds = array(record.languageIds, 32).map(id);
            requireValid(new Set(languageIds).size === languageIds.length);
            return {
                galleryId: key, title: title(record.title), total: integer(record.total), languageIds,
                lastOpenedAt: time(record.lastOpenedAt), readLater: record.readLater, readLaterAt: time(record.readLaterAt)
            };
        }

        function bookmark(record) {
            fields(record, Object.hasOwn(record, 'notes') ? ['pages', 'updatedAt', 'notes'] : ['pages', 'updatedAt']);
            const pages = array(record.pages, 50).map((page, i) => {
                requireValid(integer(page, 1) > (i ? record.pages[i - 1] : 0));
                return page;
            });
            requireValid(pages.length);
            const result = { pages, updatedAt: time(record.updatedAt) };
            if (Object.hasOwn(record, 'notes')) {
                const notes = {};
                for (const key of keys(record.notes)) {
                    const note = record.notes[key];
                    requireValid(String(Number(key)) === key && pages.includes(Number(key))
                        && typeof note === 'string' && note.length <= 120 && note.trim() === note && note.length > 0);
                    notes[key] = note;
                }
                if (Object.keys(notes).length) result.notes = notes;
            }
            return result;
        }

        function records(data, name, clean) {
            const items = {}, deleted = {};
            const activeIds = keys(data[name]), deletedIds = keys(data.deleted);
            requireValid(activeIds.length <= limit && deletedIds.length <= limit);
            for (const key of activeIds.sort(numeric)) items[id(key)] = clean(data[name][key], key);
            for (const key of deletedIds.sort(numeric)) {
                requireValid(!Object.hasOwn(items, key));
                deleted[id(key)] = tombstone(data.deleted[key]);
            }
            return { [name]: items, deleted, _meta: meta(data._meta, clean === bookmark) };
        }

        function aliases(items) {
            const names = keys(items).sort(compare);
            requireValid(names.length <= 500);
            if (names.length) TagAliases.validateSnapshot(items);
            return Object.fromEntries(names.map(key => {
                requireValid(key && TagAliases.normalizeKey(key) === key && items[key] === items[key].trim());
                return [key, items[key]];
            }));
        }

        function searches(items, preserveOrder = false) {
            const seen = new Set();
            const result = array(items, 30).map(item => {
                const names = ['name', 'raw', 'query'];
                fields(item, names);
                requireValid(names.every(key => typeof item[key] === 'string' && item[key].trim()));
                requireValid(!seen.has(item.query));
                seen.add(item.query);
                return { name: item.name, raw: item.raw, query: item.query };
            });
            return preserveOrder ? result : result.sort(byQuery);
        }

        // 文件头后直接列出同名域。进度沿用 parse(raw, true) 的内联墓碑；
        // 阅读库及书签将整本删除单列，removed 只存无本地时间戳的身份或单页删除。
        function cleanDomain(domain, data, { writing = false, preserveOrder = false } = {}) {
            requireValid(DOMAINS.includes(domain));
            if (domain === 'reading') {
                fields(data, ['progress', 'library']);
                fields(data.library, ['entries', 'deleted', '_meta']);
                return { progress: progress(data.progress), library: records(data.library, 'entries', summary) };
            }
            if (domain === 'bookmarks') {
                fields(data, ['items', 'deleted', '_meta', 'removed']);
                return { ...records(data, 'items', bookmark), removed: removals(data.removed, writing) };
            }
            fields(data, ['items', 'removed']);
            const items = domain === 'blocklist' ? blocks(data.items, writing)
                : domain === 'aliases' ? aliases(data.items) : searches(data.items, preserveOrder);
            return { items, removed: removals(data.removed, writing) };
        }

        function validate(file, rawTextOrObject) {
            try {
                requireValid(typeof file === 'string' && Object.hasOwn(FILE_DOMAINS, file));
                const data = typeof rawTextOrObject === 'string' ? parseUnique(rawTextOrObject) : rawTextOrObject;
                fields(data, ['app', 'kind', 'schema', ...FILE_DOMAINS[file]]);
                requireValid(data.app === 'nhentai-pro' && data.kind === file && data.schema === 1);
                const result = { app: data.app, kind: file, schema: 1 };
                // 先完整校验，保留云端数组顺序。只有实际参与合并的域才能重新排序。
                for (const domain of FILE_DOMAINS[file]) {
                    result[domain] = cleanDomain(domain, data[domain], { preserveOrder: true });
                }
                return result;
            } catch {
                requireValid(false);
            }
        }

        // 每行只放一个记录。不能依赖 JSON.stringify 对整数形键的枚举顺序：
        // 数字别名仍按 UTF-16 码元排序，作品 ID 按数字排序（包括 > 2^32 的 ID）。
        function format(value, depth = 0, field = '', domain = '') {
            const list = Array.isArray(value);
            if (!value || typeof value !== 'object' || field === '_meta') return JSON.stringify(value);
            const indent = '  '.repeat(depth);
            const rows = ['items', 'entries', 'deleted', 'removed', 'progress'].includes(field);
            const names = Object.keys(value);
            if (rows && !list) {
                if (domain === 'aliases') names.sort(compare);
                else names.sort((a, b) => a === '_meta' ? -1 : b === '_meta' ? 1 : numeric(a, b));
            }
            const body = names.map(name => {
                const text = rows ? JSON.stringify(value[name]) : format(value[name], depth + 1, name, domain || name);
                return indent + '  ' + (list ? '' : JSON.stringify(name) + ': ') + text;
            });
            const content = body.length ? '\n' + body.join(',\n') + '\n' + indent : '';
            return list ? '[' + content + ']' : '{' + content + '}';
        }

        function serialize(file, data, activeDomains = FILE_DOMAINS[file]) {
            requireValid(typeof file === 'string' && Object.hasOwn(FILE_DOMAINS, file));
            const result = { app: 'nhentai-pro', kind: file, schema: 1 };
            for (const domain of FILE_DOMAINS[file]) {
                const value = file === 'blocklist' && !Object.hasOwn(data, domain) ? data : data[domain];
                const active = activeDomains.includes(domain);
                result[domain] = cleanDomain(domain, value, { writing: active, preserveOrder: !active });
            }
            return format(result) + '\n';
        }

        // 非安全上下文、部分用户脚本沙箱和无 Web Crypto 的离线 VM 使用标准 SHA-256。
        const roundConstants = new Uint32Array([
            0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
            0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
            0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
            0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
            0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
            0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
            0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
            0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
        ]);

        function sha256(bytes) {
            const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
            const data = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
            const view = new DataView(data.buffer);
            data.set(bytes);
            data[bytes.length] = 0x80;
            view.setUint32(data.length - 8, Math.floor(bytes.length / 0x20000000));
            view.setUint32(data.length - 4, bytes.length * 8);
            const rotate = (x, n) => (x >>> n) | (x << (32 - n));
            const w = new Uint32Array(64);
            for (let offset = 0; offset < data.length; offset += 64) {
                for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + 4 * i);
                for (let i = 16; i < 64; i++) {
                    const x = w[i - 15], y = w[i - 2];
                    const s0 = rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3);
                    const s1 = rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10);
                    w[i] = w[i - 16] + s0 + w[i - 7] + s1;
                }
                let [a, b, c, d, e, f, g, z] = h;
                for (let i = 0; i < 64; i++) {
                    const s1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
                    const t1 = z + s1 + ((e & f) ^ (~e & g)) + roundConstants[i] + w[i];
                    const s0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
                    const t2 = s0 + ((a & b) ^ (a & c) ^ (b & c));
                    z = g; g = f; f = e; e = (d + t1) >>> 0;
                    d = c; c = b; b = a; a = (t1 + t2) >>> 0;
                }
                const state = [a, b, c, d, e, f, g, z];
                for (let i = 0; i < h.length; i++) h[i] += state[i];
            }
            return Array.from(h, n => n.toString(16).padStart(8, '0')).join('');
        }

        async function hashIdentity(domain, identity) {
            const text = JSON.stringify([domain, identity]);
            const bytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(text)
                : Uint8Array.from(encodeURIComponent(text).replace(/%([0-9A-F]{2})/g,
                    (_, hex) => String.fromCharCode(parseInt(hex, 16))), char => char.charCodeAt(0));
            if (!globalThis.crypto?.subtle?.digest) return sha256(bytes);
            const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
            return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
        }

        function empty(domain) {
            const meta = () => ({ floor: 0 });
            if (domain === 'reading') return {
                progress: { _meta: meta() }, library: { entries: {}, deleted: {}, _meta: meta() }
            };
            if (domain === 'bookmarks') return { items: {}, deleted: {}, _meta: meta(), removed: [] };
            return { items: domain === 'savedSearches' ? [] : {}, removed: [] };
        }

        function normalized(domain, data) {
            return cleanDomain(domain, data ?? empty(domain), { writing: true });
        }

        function keyed(domain, data) {
            return domain === 'savedSearches' ? new Map(data.items.map(item => [item.query, item]))
                : new Map(Object.entries(data.items));
        }

        // 日志仅含字符串。单页身份在日志中作 JSON 元组往返，计算哈希时恢复成数组。
        function identities(domain, data) {
            if (domain === 'bookmarks') {
                const result = new Map();
                for (const [id, item] of Object.entries(data.items)) {
                    for (const page of item.pages) result.set(JSON.stringify([id, page]), true);
                }
                return result;
            }
            if (domain !== 'reading') return keyed(domain, data);
            const { progress, library } = data;
            const result = new Map();
            for (const id of idKeys(progress, library.entries, library.deleted)) {
                result.set(id, [progress[id], library.entries[id] ?? library.deleted[id]]);
            }
            return result;
        }

        // removed 由远端和基线保存，不能因本地存储没有该字段就重复生成变更。
        function localPart(domain, data) {
            if (domain === 'reading') return data;
            if (domain === 'bookmarks') return { items: data.items, deleted: data.deleted, _meta: data._meta };
            return data.items;
        }

        function diff(domain, before, after) {
            const previous = normalized(domain, before), next = normalized(domain, after);
            const changed = !same(localPart(domain, previous), localPart(domain, next));
            const upsert = [], remove = [];
            if (changed) {
                const left = identities(domain, previous), right = identities(domain, next);
                for (const key of union(left.keys(), right.keys())) {
                    const value = right.get(key);
                    if (same(left.get(key), value)) continue;
                    const deleted = domain === 'reading' && value?.every(item => !item || item.deletedAt != null);
                    if (value === undefined || deleted) remove.push(key);
                    else upsert.push(key);
                }
            }
            return { upsert, remove, changed };
        }

        // 只保留哈希和删除时间。未见过该墓碑的离线设备不能用旧副本复活条目；
        // 看过墓碑后重新添加的条目会在成功同步时撤销对应哈希。
        function deletionLog(domain, base, local, remote, journal) {
            const known = new Map(base.removed.map(item => [item.hash, item.deletedAt]));
            const removed = new Map(known);
            const now = Date.now();
            for (const list of [local.removed, remote.removed]) {
                for (const { hash, deletedAt } of list) removed.set(hash, Math.max(deletedAt, removed.get(hash) ?? 0));
            }
            const deletes = new Set(journal?.remove ?? []);
            const identity = key => domain === 'bookmarks' ? JSON.parse(key) : key;

            async function keep(key, had, left, right, blockedAt) {
                const erase = deletes.has(key) || (had && (!left || !right));
                if (!erase && !removed.size) return true;
                const id = identity(key);
                const hash = await hashIdentity(domain, id);
                if (erase) {
                    // 慢钟设备的删除也必须晚于它见过的记录。已有墓碑在重试时不随墙钟漂移。
                    const previous = domain === 'bookmarks' ? base.items[id[0]]?.updatedAt
                        : domain === 'blocklist' ? base.items[key]?.blockedAt : 0;
                    const last = Math.max(previous ?? 0, blockedAt ?? 0);
                    removed.set(hash, Math.max(removed.get(hash) ?? now, last + 1));
                    return false;
                }
                if (!removed.has(hash)) return true;
                const deletedAt = removed.get(hash);
                const readded = known.get(hash) === deletedAt && !had && (left || right);
                if (readded || blockedAt > deletedAt) {
                    removed.delete(hash);
                    return true;
                }
                return false;
            }

            return { deletes, keep, entries: () => Array.from(removed, ([hash, deletedAt]) => ({ hash, deletedAt })).sort(byHash) };
        }

        // 有明确的本地 upsert 时按日志写入，删除在 keep 中优先裁决。
        // 缺少日志时，先采用相对基线有变化的一侧；双方都有编辑时固定裁决顺序。
        function choose(base, left, right, upsert = false) {
            if (upsert && left !== undefined) return left;
            if (left === undefined || same(left, base)) return right ?? left;
            if (right === undefined || same(right, base)) return left;
            return JSON.stringify(left) >= JSON.stringify(right) ? left : right;
        }

        function blockRecord(base, left, right, upsert) {
            let item = choose(base, left, right, upsert);
            if (left && right && left.blockedAt !== right.blockedAt) {
                item = left.blockedAt > right.blockedAt ? left : right;
            }
            if (!item || item.cover) return item;
            const cover = left?.cover || right?.cover || base?.cover;
            return cover ? { ...item, cover } : item;
        }

        async function mergeItems(domain, base, local, remote, journal) {
            const previous = keyed(domain, base), left = keyed(domain, local), right = keyed(domain, remote);
            const log = deletionLog(domain, base, local, remote, journal);
            const upserts = new Set(journal?.upsert ?? []);
            const result = new Map();
            const pick = domain === 'blocklist' ? blockRecord : choose;
            for (const key of union(previous.keys(), left.keys(), right.keys(), log.deletes)) {
                const value = pick(previous.get(key), left.get(key), right.get(key), upserts.has(key));
                if (!await log.keep(key, previous.has(key), left.has(key), right.has(key), value?.blockedAt)) continue;
                if (value !== undefined) result.set(key, value);
            }
            if ((domain === 'aliases' && result.size > 500) || (domain === 'savedSearches' && result.size > 30)) {
                return null;
            }
            const items = domain === 'savedSearches' ? [...result.values()].sort(byQuery) : Object.fromEntries(result);
            return { items, removed: log.entries() };
        }

        // 三种按作品留存的数据各保留 200 条活动记录和 200 条墓碑。只用淘汰的墓碑抬高下界。
        function retain(rows, floor, activity) {
            const recent = list => list.sort((a, b) => activity(b[1]) - activity(a[1]) || numeric(a[0], b[0]));
            const active = recent(rows.filter(([, item]) => item.deletedAt == null));
            const deleted = recent(rows.filter(([, item]) => item.deletedAt != null));
            if (deleted.length > limit) floor = Math.max(floor, deleted[limit][1].deletedAt);
            return {
                items: Object.fromEntries(active.slice(0, limit)),
                deleted: Object.fromEntries(deleted.slice(0, limit)),
                _meta: { floor }
            };
        }

        const version = item => item.deletedAt ?? item.updatedAt;
        const activity = item => item.deletedAt ?? Math.max(item.lastOpenedAt, item.readLaterAt);
        // 取消稍后阅读可以更新标记，但不能凭这一操作重新创建已经删除的摘要。
        const summaryVersion = item => item.deletedAt ?? Math.max(item.lastOpenedAt, item.readLater ? item.readLaterAt : 0);
        const maxFloor = (...states) => Math.max(...states.map(state => state._meta.floor));
        // 0 表示尚无下界，允许旧版时间未知的记录。
        const aboveFloor = (item, floor, stamp) => item && (!floor || stamp(item) > floor) ? item : undefined;

        function newest(base, left, right, stamp) {
            if (!left || !right) return left ?? right;
            const delta = stamp(left) - stamp(right);
            if (delta) return delta > 0 ? left : right;
            if (left.deletedAt != null || right.deletedAt != null) return left.deletedAt != null ? left : right;
            return choose(base, left, right);
        }

        function libraryCutoff(entry, floor) {
            if (!entry) return floor;
            // 旧版重开摘要可能没有写入取消标记的时间。已有标记不能被其他作品的淘汰下界覆盖。
            if (entry.readLater === false && !entry.readLaterAt && entry.lastOpenedAt > floor) return floor;
            return entry.deletedAt ?? 0;
        }

        function mergeLibraryEntry(base, left, right, localFloor, remoteFloor) {
            const cutoff = Math.max(base?.deletedAt ?? 0, libraryCutoff(left, localFloor), libraryCutoff(right, remoteFloor));
            if (!left || !right || left.deletedAt != null || right.deletedAt != null) {
                const entry = newest(base, left, right, summaryVersion);
                if (!entry || entry.deletedAt != null || !cutoff || entry.readLaterAt > cutoff) return entry;
                return { ...entry, readLater: false, readLaterAt: cutoff };
            }
            // 同毫秒内一端修改标题，另一端只切换标记时，后者不算改过摘要。
            const stripFlag = ({ readLater, readLaterAt, ...summary }) => summary;
            const summary = newest(base && stripFlag(base), stripFlag(left), stripFlag(right), item => item.lastOpenedAt);
            const readLaterAt = Math.max(left.readLaterAt, right.readLaterAt, cutoff);
            if (cutoff && readLaterAt === cutoff) return { ...summary, readLater: false, readLaterAt };
            const readLater = left.readLaterAt === right.readLaterAt ? left.readLater && right.readLater
                : left.readLaterAt === readLaterAt ? left.readLater : right.readLater;
            return { ...summary, readLater, readLaterAt };
        }

        function mergeReadingTable(previous, local, remote, library) {
            const table = state => library ? { ...state.entries, ...state.deleted } : state;
            const base = table(previous), left = table(local), right = table(remote);
            const stamp = library ? summaryVersion : version;
            const floor = maxFloor(previous, local, remote);
            const rows = [];
            for (const key of idKeys(left, right)) {
                // 进度与摘要的下界来自墓碑淘汰，双方仍有记录时按各自版本裁决。
                const a = right[key] ? left[key] : aboveFloor(left[key], remote._meta.floor, stamp);
                const b = left[key] ? right[key] : aboveFloor(right[key], local._meta.floor, stamp);
                const value = library ? mergeLibraryEntry(base[key], a, b, local._meta.floor, remote._meta.floor)
                    : newest(base[key], a, b, stamp);
                if (value) rows.push([key, value]);
            }
            const { items, deleted, _meta } = retain(rows, floor, library ? activity : version);
            return library ? { entries: items, deleted, _meta } : { ...items, ...deleted, _meta };
        }

        function mergeReading(base, local, remote) {
            return {
                progress: mergeReadingTable(base.progress, local.progress, remote.progress, false),
                library: mergeReadingTable(base.library, local.library, remote.library, true)
            };
        }

        function bookmarkCutoff({ floor, clearedAt = 0 }, entry) {
            // 全清对所有作品生效。只有本侧缺少该作品时，才用淘汰下界代替可能已丢弃的墓碑。
            return entry ? clearedAt : Math.max(clearedAt, floor);
        }

        async function mergeBookmarks(base, local, remote, journal) {
            const log = deletionLog('bookmarks', base, local, remote, journal);
            const rows = [];
            const table = state => ({ ...state.items, ...state.deleted });
            const left = table(local), right = table(remote);
            const ids = idKeys(base.items, left, right);
            const pending = new Set(log.deletes);
            for (const id of ids) {
                // 清空后可以再次收藏同一本。另一侧清空前的整组页码不能参与并集。
                const localFloor = bookmarkCutoff(local._meta, left[id]);
                const remoteFloor = bookmarkCutoff(remote._meta, right[id]);
                const a = aboveFloor(left[id], remoteFloor, version);
                const b = aboveFloor(right[id], localFloor, version);
                const latest = newest(base.items[id], a, b, version);
                const before = new Set(aboveFloor(base.items[id], Math.max(localFloor, remoteFloor), version)?.pages);
                const l = new Set(a?.pages), r = new Set(b?.pages);
                const pages = [];
                // 旧页必须两边都保留，新页取并集。整本已删除时不再接收旧页。
                for (const page of union(before, l, r)) {
                    const key = JSON.stringify([id, page]);
                    pending.delete(key);
                    if (await log.keep(key, before.has(page), l.has(page), r.has(page))
                        && latest?.pages && (l.has(page) || r.has(page))) pages.push(page);
                }
                if (pages.length > 50) return null;
                if (!latest) continue;
                const item = pages.length ? { pages: pages.sort(numeric), updatedAt: latest.updatedAt }
                    : { deletedAt: latest.deletedAt ?? Math.max(Date.now(), latest.updatedAt + 1) };
                // 双端编辑不同页时逐页合并。只有同一页同时改动才用较新一侧。
                for (const page of pages) {
                    const prior = base.items[id]?.notes?.[page];
                    const x = a?.notes?.[page], y = b?.notes?.[page];
                    const note = !l.has(page) ? y : !r.has(page) ? x : x === prior ? y : y === prior ? x : latest.notes?.[page];
                    if (note) (item.notes ??= {})[page] = note;
                }
                rows.push([id, item]);
            }
            // 基线生成前添加又取消的页，三份快照中可能都没有。
            for (const key of pending) await log.keep(key, false, false, false);
            const result = retain(rows, maxFloor(base, local, remote), version);
            const clearedAt = Math.max(local._meta.clearedAt ?? 0, remote._meta.clearedAt ?? 0);
            if (clearedAt) result._meta.clearedAt = clearedAt;
            return { ...result, removed: log.entries() };
        }

        const mergeInputs = new WeakMap();
        async function merge(domain, base, local, remote, journal) {
            const previous = normalized(domain, base);
            const left = normalized(domain, local);
            const right = remote == null ? previous : normalized(domain, remote);
            let result;
            if (domain === 'reading') result = mergeReading(previous, left, right);
            else if (domain === 'bookmarks') result = await mergeBookmarks(previous, left, right, journal);
            else result = await mergeItems(domain, previous, left, right, journal);
            if (!result) {
                return { merged: null, changedLocal: false, changedRemote: false, nextBase: base, errorCode: capacity };
            }
            const merged = cleanDomain(domain, result);
            mergeInputs.set(merged, left);
            return {
                merged,
                changedLocal: !same(localPart(domain, left), localPart(domain, merged)),
                changedRemote: remote == null || !same(right, merged),
                nextBase: cleanDomain(domain, merged)
            };
        }

        function store(domain) {
            switch (domain) {
                case 'blocklist': return GalleryBlocklist;
                case 'bookmarks': return PageBookmarks;
                case 'aliases': return TagAliases;
                case 'savedSearches': return SavedSearches;
                default: throw new Error('Unknown sync domain');
            }
        }

        async function snapshot(domain) {
            if (typeof GMCompat !== 'undefined' && GMCompat.capabilities?.storage === 'memory') {
                throw new Error('Persistent storage unavailable');
            }
            if (domain === 'reading') {
                const [progress, library] = await Promise.all([
                    ReadingModeStorage.readSyncSnapshot(), ReadingLibrary.readSyncSnapshot()
                ]);
                return cleanDomain(domain, { progress, library });
            }
            return cleanDomain(domain, await store(domain).readSyncSnapshot());
        }

        async function applyRemote(domain, mergedData, { shouldApply, refreshBefore } = {}) {
            const next = cleanDomain(domain, mergedData);
            const before = mergeInputs.get(mergedData);
            let cancelled = false;
            // 网络请求期间的本地编辑不能被旧合并结果覆盖。每次重读及重放都在对应键内核对，
            // 已是目标值也可安全重放。对比不含暂停、缩略图、搜索排列等本地信息。
            function options(key) {
                const project = data => key ? data[key] : localPart(domain, data);
                return { origin: 'remote', refreshBefore, check(current) {
                    // 这里在各业务键的 updater 内执行。过期时跳过写入，避免把取消误报成存储故障。
                    if (cancelled || (shouldApply && !shouldApply())) {
                        cancelled = true;
                        return false;
                    }
                    if (!before) return;
                    if (key === 'progress') current = progress(current);
                    else if (key === 'library') current = records(current, 'entries', summary);
                    else if (domain === 'blocklist') current = blocks(current);
                    else if (domain === 'savedSearches') current = searches(current);
                    else if (domain === 'aliases') current = aliases(current);
                    else if (domain === 'bookmarks') current = records(current, 'items', bookmark);
                    if (!same(current, project(before)) && !same(current, project(next))) {
                        throw new Error('Local sync data changed');
                    }
                } };
            }
            if (domain === 'reading') {
                // 在同一调用栈内将两笔写入都排队。并发快照会等待两个键，不会在第一笔
                // 提交后读到尚未入队的旧摘要。即使其中一键失败，也要等待另一键结束。
                const writes = [];
                if (!before || !same(before.progress, next.progress)) {
                    writes.push(ReadingModeStorage.applyRemoteSync(next.progress, options('progress')));
                }
                if (!before || !same(before.library, next.library)) {
                    writes.push(ReadingLibrary.applyRemoteSync(next.library, options('library')));
                }
                const failed = (await Promise.allSettled(writes)).find(result => result.status === 'rejected');
                if (failed) throw failed.reason;
            } else {
                await store(domain).applyRemoteSync(next, options());
            }
            if (cancelled) throw new Error('INVALID_CONFIG');
        }

        return {
            DOMAINS, FILE_DOMAINS, bindLocalChanges, snapshot, validate, hashIdentity, merge, applyRemote, serialize, diff
        };
    })();
