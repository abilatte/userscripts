    // 偏好词与站内标签并非一一对应。按 namespace:slug 缓存，按本轮偏好汇总可匹配的 ID。
    function createPreferredTagIndex(refresh, mounted) {
        const storageKey = 'nh_preferred_tag_ids_v1';
        const day = 86400000;
        const records = new Map();
        const learned = new Map(), learnedIds = new Map();
        const hints = new Map();
        const attempted = new Set();
        const failed = new Map();
        const ids = new Set();
        const namespaces = ['tag', 'artist', 'group', 'parody', 'character', 'language', 'category'];
        const candidates = new Set(), pending = new Set();
        let words = [], dataSource;
        let complete = false, ready = false, started = false, dirty = true, waitingDB = false;
        let busy = false, timer, nextAt = 0, scheduled = false, needed = false, expires = Infinity;

        function namespace(raw) {
            const ns = String(raw || '').toLowerCase();
            return namespaces.find(name => name === ns || NS_PLURAL_MAP[name] === ns)
                || (ns === 'categories' ? 'category' : 'tag');
        }

        function tagKey(ns, name) {
            const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
            return slug ? namespace(ns) + ':' + slug : '';
        }

        function valid(id) {
            return (typeof id === 'string' || typeof id === 'number')
                && /^[1-9]\d*$/.test(String(id)) && Number.isSafeInteger(Number(id));
        }

        function invalidate() {
            dirty = true;
            if (scheduled) return;
            scheduled = true;
            queueMicrotask(() => {
                scheduled = false;
                if (mounted()) refresh();
            });
        }

        function load(raw) {
            try {
                const entries = typeof raw === 'string' ? JSON.parse(raw) : raw;
                for (const record of Array.isArray(entries) ? entries.slice(-500) : []) {
                    const { key, id, at } = record || {};
                    if (typeof key !== 'string' || !/^[a-z]+:[a-z0-9-]+$/.test(key)
                        || !Number.isFinite(at) || at > Date.now() || (id !== null && !valid(id))) continue;
                    const until = at + (id === null ? day : 30 * day);
                    if (until > Date.now()) records.set(key, { key, id, at });
                }
            } catch { /* 缓存损坏时按未命中处理。 */ }
            ready = true;
            dirty = true;
        }

        function init() {
            started = true;
            if (typeof DB !== 'undefined' && DB.dataListeners) {
                waitingDB = !DB.initialized && !DB.data?.tag;
                DB.dataListeners.add(() => {
                    waitingDB = false;
                    invalidate();
                });
            }
            try {
                if (GMCompat.capabilities?.storage === 'async') {
                    void GMCompat.getValueAsync(storageKey).catch(() => null).then(raw => {
                        load(raw);
                        invalidate();
                    });
                } else load(GMCompat.getValue(storageKey));
            } catch { load(null); }
        }

        function save(key, id) {
            if (!ready || !key || records.get(key)?.id === id) return;
            records.delete(key);
            records.set(key, { key, id, at: Date.now() });
            expires = Math.min(expires, Date.now() + (id === null ? day : 30 * day));
            if (records.size > 500) records.delete(records.keys().next().value);
            try {
                void Promise.resolve(GMCompat.setValue(storageKey, JSON.stringify([...records.values()]))).catch(() => {});
            } catch { /* 本页仍可使用内存结果。 */ }
        }

        function learn(tag, cn) {
            if (!valid(tag?.id) || typeof tag.name !== 'string') return;
            const key = tagKey(tag.type, tag.name);
            if (key && !learnedIds.has(key)) {
                learnedIds.set(key, String(tag.id));
                if (learnedIds.size > 2000) learnedIds.delete(learnedIds.keys().next().value);
            }
            for (const raw of [tag.name, cn]) {
                if (!raw || typeof raw !== 'string') continue;
                const name = raw.trim().toLowerCase();
                const matches = learned.get(name) || new Map();
                if (matches.has(key)) continue;
                matches.set(key, String(tag.id));
                learned.set(name, matches);
                if (learned.size > 2000) learned.delete(learned.keys().next().value);
                if ((candidates.has(name) || pending.has(key)) && !ids.has(String(tag.id))) invalidate();
            }
        }

        function keysFor(word) {
            const hint = hints.get(word);
            if (hint) return [tagKey(hint, word)];
            if (typeof LANG_IDS !== 'undefined' && valid(LANG_IDS[word.toUpperCase()])) return ['language:' + word];
            const keys = new Set();
            const db = typeof DB !== 'undefined' ? DB : null;
            for (const [ns, bucket] of Object.entries(db?.data || {})) {
                if (!bucket) continue;
                if (Object.hasOwn(bucket, word)) keys.add(tagKey(ns, word));
                const reverse = db.cnByNs?.[ns];
                if (reverse) {
                    const item = reverse[word];
                    if (item) for (const en of [item.value, ...(item.alternatives || [])]) keys.add(tagKey(ns, en));
                } else {
                    // 兼容尚未构建反向索引的词库。
                    for (const [en, cn] of Object.entries(bucket)) {
                        if (String(cn?.cnName || cn).trim().toLowerCase() === word) keys.add(tagKey(ns, en));
                    }
                }
            }
            if (keys.size) return keys;
            if (learned.has(word)) return learned.get(word).keys();
            const key = tagKey('tag', word);
            if (!key) return [];
            const slug = key.slice(4);
            // 只查本地已知 ID。没有命名空间线索时，网络请求只尝试 tag。
            for (const ns of namespaces) {
                const known = ns + ':' + slug;
                if (records.get(known)?.id || knownId(known)) keys.add(known);
            }
            return keys.size ? keys : [key];
        }

        function knownId(key) {
            return learnedIds.get(key) || (typeof GalleryMeta !== 'undefined' && GalleryMeta.knownTagId?.(key));
        }

        function prepare(next) {
            if (next.length && !started) init();
            const data = typeof DB !== 'undefined' && DB.data;
            if (data !== dataSource) {
                dataSource = data;
                dirty = true;
            }
            if (words !== next) {
                attempted.clear();
                for (const [key, until] of failed) if (until <= Date.now()) failed.delete(key);
                words = next;
                dirty = true;
                needed = false;
            }
            if (!dirty && Date.now() < expires) return;
            dirty = false;
            expires = Infinity;
            for (const [key, record] of records) {
                const until = record.at + (record.id === null ? day : 30 * day);
                if (until <= Date.now()) {
                    records.delete(key);
                    attempted.delete(key);
                } else expires = Math.min(expires, until);
            }
            ids.clear();
            pending.clear();
            candidates.clear();
            complete = true;
            const languages = typeof LANG_IDS !== 'undefined' ? LANG_IDS : {};
            for (const word of words) {
                const keys = keysFor(word);
                candidates.add(word);
                let found = false;
                for (const key of keys) {
                    const [ns, slug] = key.split(':');
                    const language = (ns === 'language' || ns === 'tag') && languages[slug?.toUpperCase()];
                    const local = learned.get(word)?.get(key) || knownId(key);
                    const id = valid(language) ? language : records.get(key)?.id || local;
                    if (valid(id)) {
                        ids.add(String(id));
                        found = true;
                        if (local && !valid(language) && !records.get(key)?.id) save(key, String(id));
                    } else if (key && !records.has(key) && typeof requestNhentaiTagId === 'function') {
                        complete = false;
                        const retryAt = failed.get(key) || 0;
                        if (retryAt > Date.now()) expires = Math.min(expires, retryAt);
                        else if (ready && !waitingDB && (attempted.has(key) || attempted.size < 20)) {
                            attempted.add(key);
                            pending.add(key);
                        }
                    }
                }
                if (!found) complete = false;
            }
        }

        function cooldown() {
            return typeof GalleryMeta !== 'undefined' && GalleryMeta.getRateLimitRemainingMs?.() || 0;
        }

        // 整页共用一个串行消费者。等待期间重建候选集，删除的词、刚被动学到的词不再请求。
        async function pump() {
            if (busy || timer || !mounted() || !needed || !ready || !pending.size || waitingDB) return;
            const delay = Math.max(cooldown(), nextAt - Date.now());
            if (delay > 0) {
                timer = setTimeout(() => { timer = null; void pump(); }, delay);
                return;
            }
            const key = pending.values().next().value;
            if (valid(knownId(key))) return invalidate();
            const beforeFetch = () => {
                if (!mounted() || !pending.has(key) || cooldown() > 0) throw Object.assign(new Error(), { paused: true });
            };
            busy = true;
            try {
                const [ns, slug] = key.split(':');
                const id = await requestNhentaiTagId(ns, slug, beforeFetch);
                if (!valid(id)) throw new Error('Missing tag ID');
                save(key, String(id));
            } catch (error) {
                if (error?.status === 429) {
                    if (!error.rateLimitNoted && typeof GalleryMeta !== 'undefined') GalleryMeta.noteRateLimit?.(error.headers, 429);
                    nextAt = Date.now() + (cooldown() || 5000);
                } else if (error?.status === 404 && !valid(knownId(key))) save(key, null);
                else if (!error?.paused) failed.set(key, Date.now() + 30000);
            } finally {
                busy = false;
                nextAt = Math.max(nextAt, Date.now() + 250);
                invalidate();
            }
        }

        return {
            prepare, learn, ids,
            hint(name, ns) {
                const word = name.toLowerCase();
                hints.delete(word);
                hints.set(word, namespace(ns));
                if (hints.size > 200) hints.delete(hints.keys().next().value);
                invalidate();
            },
            cancel() {
                clearTimeout(timer);
                timer = null;
                pending.clear();
                needed = false;
                dirty = true;
            },
            get complete() { return complete; },
            get resolving() { return !complete && (!ready || waitingDB || (needed && pending.size > 0)); },
            get unresolved() { return !complete && needed; },
            needIds() { needed = true; },
            resolve() {
                if (!dirty && needed && pending.size) void pump();
            }
        };
    }
