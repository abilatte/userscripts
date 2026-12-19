    // 只预读同步业务需要的键。旧词库按需迁移，不常驻这份缓存。
    const GMCompat = (() => {
        const gm = typeof GM !== 'undefined' ? GM : null;
        const legacyGet = typeof GM_getValue === 'function' ? GM_getValue : null;
        const legacySet = typeof GM_setValue === 'function' ? GM_setValue : null;
        const legacyDelete = typeof GM_deleteValue === 'function' ? GM_deleteValue : null;
        const capabilities = {
            storage: legacyGet ? 'sync' : typeof gm?.getValue === 'function' ? 'async' : 'memory',
            menuCommand: typeof GM_registerMenuCommand === 'function',
            xhr: typeof GM_xmlhttpRequest === 'function' ? 'legacy'
                : typeof gm?.xmlHttpRequest === 'function' ? 'gm4' : 'none'
        };
        const gmValues = new Map();
        const readErrors = new Set();
        let initialization;
        let writes = Promise.resolve();
        let readTimeout = 2500;
        let batch = { ok: true };
        const pending = new Set();
        const revisions = new Map();
        const watchers = new Map();
        const refreshErrors = new Set();

        function notify(key, value) {
            refreshErrors.delete(key);
            gmValues.set(key, value);
            watchers.get(key)?.();
        }

        function watchValues(keys, callback) {
            const listener = (key, oldValue, value, remote) => {
                if (remote === false) return;
                revisions.set(key, Symbol());
                notify(key, value);
            };
            for (const key of keys) {
                watchers.set(key, callback);
                try {
                    if (typeof GM_addValueChangeListener === 'function') GM_addValueChangeListener(key, listener);
                    else Promise.resolve(gm?.addValueChangeListener?.(key, listener)).catch(() => {});
                } catch {
                    // 部分管理器仅支持主动读取。
                }
            }
            const refresh = () => refreshValues(keys);
            window.addEventListener('focus', refresh);
            globalThis.document?.addEventListener?.('visibilitychange', () => {
                if (!document.hidden) void refresh();
            });
        }

        async function refreshValues(keys) {
            if (capabilities.storage !== 'async') return;
            const versions = keys.map(key => revisions.get(key));
            const results = await Promise.allSettled(keys.map(async key =>
                boundedRead(gm?.getValue ? gm.getValue(key) : legacyGet(key))));
            // 关联记录全部到达后再通知，读取失败不能被当成从未清除。
            for (const [i, key] of keys.entries()) {
                if (versions[i] !== revisions.get(key)) continue;
                if (results[i].status === 'rejected') refreshErrors.add(key);
                else {
                    refreshErrors.delete(key);
                    gmValues.set(key, results[i].value);
                }
            }
            watchers.get(keys[0])?.();
        }

        function boundedRead(result) {
            if (typeof result?.then !== 'function') return result;
            capabilities.storage = 'async';
            let timer;
            return Promise.race([
                Promise.resolve(result),
                new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error('GM read timeout')), readTimeout);
                })
            ]).finally(() => clearTimeout(timer));
        }

        function readFailed(key) {
            readErrors.add(key);
            console.warn('[nHentai Pro] GM 读取失败，本页仅在内存中修改', key);
        }

        async function getValueAsync(key, defaultValue) {
            if (capabilities.storage === 'memory' || readErrors.has(key)
                || (capabilities.storage === 'async' && gmValues.has(key))) {
                return gmValues.has(key) ? gmValues.get(key) : defaultValue;
            }
            try {
                const result = legacyGet ? legacyGet(key, defaultValue) : gm.getValue(key, defaultValue);
                const value = await boundedRead(result);
                return value === undefined ? defaultValue : value;
            } catch {
                readFailed(key);
                return defaultValue;
            }
        }

        function persist(key, operation) {
            if (batch.flushing) batch = { ok: true };
            const group = batch;
            const failed = () => {
                group.ok = false;
                console.warn('[nHentai Pro] GM 写入失败', key);
                return false;
            };
            if (capabilities.storage === 'memory' || readErrors.has(key)) return failed();
            if (capabilities.storage === 'sync') {
                try {
                    const result = operation();
                    if (typeof result?.then !== 'function') return true;
                    capabilities.storage = 'async';
                    writes = Promise.resolve(result);
                } catch {
                    return failed();
                }
            } else {
                writes = writes.then(() => {
                    if (readErrors.has(key)) throw new Error('GM read failed');
                    // 本页队列保证操作次序，Web Locks 让同源标签页的读改写互斥。
                    const locks = globalThis.navigator?.locks;
                    return locks ? locks.request('nh-pro:' + key, operation) : operation();
                });
            }
            const task = writes = writes.then(() => true, failed);
            pending.add(task);
            task.then(() => pending.delete(task));
            return task;
        }

        function write(key, value) {
            const result = capabilities.storage === 'async' && gm?.setValue
                ? gm.setValue(key, value)
                : legacySet ? legacySet(key, value) : gm.setValue(key, value);
            const check = status => {
                if (status === false) throw new Error('GM write rejected');
            };
            return typeof result?.then === 'function' ? Promise.resolve(result).then(check) : check(result);
        }

        // updater 返回 undefined 表示跳过写入。进度允许先在缓存预演，持久化时仍以最新值为准。
        function updateValue(key, updater, { optimistic = false, refreshBefore = [], refreshAfter = [] } = {}) {
            const revision = Symbol();
            if (optimistic || watchers.has(key)) revisions.set(key, revision);
            const cache = value => {
                if ((optimistic || watchers.has(key)) && revision !== revisions.get(key)) return;
                if (refreshAfter.length && capabilities.storage === 'async') return refreshValues(refreshAfter);
                notify(key, value);
            };
            const apply = current => {
                const next = updater(current);
                if (next === undefined) return cache(current);
                const result = write(key, next);
                if (typeof result?.then === 'function') return Promise.resolve(result).then(() => cache(next));
                return cache(next);
            };
            if (capabilities.storage === 'memory' || readErrors.has(key)
                || (optimistic && capabilities.storage === 'async')) {
                try {
                    const next = updater(gmValues.get(key));
                    if (next !== undefined) cache(next);
                } catch {
                    // 缓存损坏时跳过预演，仍由队列重读并报告实际结果。
                }
            }
            const update = () => {
                let current;
                try {
                    current = boundedRead(capabilities.storage === 'async' && gm?.getValue
                        ? gm.getValue(key) : legacyGet(key));
                } catch (error) {
                    readFailed(key);
                    throw error;
                }
                if (typeof current?.then !== 'function') return apply(current);
                // 无锁时，首次读取的快照可能在等待期间已被其他页迁移或清除。
                if (watchers.has(key) && !globalThis.navigator?.locks) {
                    current = current.then(() => boundedRead(gm?.getValue ? gm.getValue(key) : legacyGet(key)));
                }
                return current.then(apply, error => {
                    readFailed(key);
                    throw error;
                });
            };
            return persist(key, () => refreshBefore.length && capabilities.storage === 'async'
                ? refreshValues(refreshBefore).then(update) : update());
        }

        return {
            capabilities,
            async init(keys = ['user_settings', 'nh_api_credentials_v1', 'nh_api_credentials_cleared_v1',
                'nh_api_credentials_legacy_v1', 'nh_api_credentials_test_v1', 'nh_reading_mode_layout_preset_v2',
                'nh_reading_mode_progress_v1'], timeoutMs = 2500) {
                if (!initialization) readTimeout = timeoutMs;
                initialization ??= Promise.all(keys.map(async key => {
                    const revision = revisions.get(key);
                    const value = await getValueAsync(key, undefined);
                    if (value !== undefined && revision === revisions.get(key)) gmValues.set(key, value);
                }));
                await initialization;
            },
            hasReadError: key => readErrors.has(key) || refreshErrors.has(key),
            watchValues,
            refreshValues,
            getValueAsync,
            getValue(key, defaultValue) {
                if (capabilities.storage === 'sync' && !readErrors.has(key)) {
                    try {
                        const value = legacyGet(key, defaultValue);
                        if (typeof value?.then !== 'function') return value === undefined ? defaultValue : value;
                        // 管理器在预读之后才改为返回 Promise，不能把它交给同步 JSON.parse。
                        capabilities.storage = 'async';
                        if (!gmValues.has(key)) readFailed(key);
                        Promise.resolve(value).catch(() => {
                            if (!readErrors.has(key)) readFailed(key);
                        });
                    } catch {
                        readFailed(key);
                    }
                }
                return gmValues.has(key) ? gmValues.get(key) : defaultValue;
            },
            updateValue,
            setValue(key, value) {
                revisions.delete(key);
                gmValues.set(key, value);
                return persist(key, () => write(key, value));
            },
            deleteValue(key) {
                revisions.delete(key);
                gmValues.delete(key);
                return persist(key, () => legacyDelete ? legacyDelete(key) : gm.deleteValue(key));
            },
            async flush() {
                const group = batch;
                // 同一批的保存方和调用方都能看到失败。后续写入单独计入下一批。
                group.flushing = true;
                const results = await Promise.all(pending);
                if (group === batch) batch = { ok: true };
                return group.ok && results.every(Boolean);
            },
            registerMenuCommand(label, callback) {
                if (typeof GM_registerMenuCommand !== 'function') return false;
                GM_registerMenuCommand(label, callback);
                return true;
            },
            xmlhttpRequest(details) {
                // GM4 可能触发回调、返回响应 Promise，或两者都有。终态只通知一次。
                let settled = false;
                const finish = name => result => {
                    if (settled) return;
                    settled = true;
                    details[name]?.(result);
                };
                const callbacks = {
                    onload: finish('onload'), onerror: finish('onerror'),
                    ontimeout: finish('ontimeout'), onabort: finish('onabort')
                };
                try {
                    let request;
                    const options = { ...details, ...callbacks };
                    if (typeof GM_xmlhttpRequest === 'function') request = GM_xmlhttpRequest(options);
                    else if (typeof gm?.xmlHttpRequest === 'function') request = gm.xmlHttpRequest(options);
                    else throw new Error('GM_xmlhttpRequest unavailable');
                    if (typeof request?.then === 'function') {
                        Promise.resolve(request).then(response => {
                            if (response?.responseText !== undefined) callbacks.onload(response);
                        }, callbacks.onerror);
                    }
                    return request;
                } catch (error) {
                    callbacks.onerror(error);
                }
            }
        };
    })();
