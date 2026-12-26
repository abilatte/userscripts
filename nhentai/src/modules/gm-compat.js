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
        // 同步 GM 在等待 Web Lock 时也需要即时反馈。预演值不能覆盖可回滚的快照。
        const previews = new Map();
        const readErrors = new Set();
        let initialization;
        let writes = Promise.resolve();
        let readTimeout = 2500;
        let batch = { ok: true };
        const pending = new Set();
        const revisions = new Map();
        const watchers = new Map();
        const refreshErrors = new Set();

        function readSucceeded(key) {
            readErrors.delete(key);
            refreshErrors.delete(key);
        }

        function remember(key, value) {
            revisions.set(key, Symbol());
            readSucceeded(key);
            gmValues.set(key, value);
        }

        function notify(key, value) {
            remember(key, value);
            watchers.get(key)?.();
        }

        function watchValues(keys, callback) {
            const listener = (key, oldValue, value, remote) => {
                if (remote === false) return;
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
            if (capabilities.storage === 'memory'
                || (capabilities.storage === 'sync' && !keys.some(key => readErrors.has(key)))) return;
            const versions = keys.map(key => revisions.get(key));
            const results = await Promise.allSettled(keys.map(async key => readStorage(key)));
            // 关联记录全部到达后再通知，读取失败不能被当成从未清除。
            for (const [i, key] of keys.entries()) {
                if (versions[i] !== revisions.get(key)) continue;
                if (results[i].status === 'rejected') refreshErrors.add(key);
                else remember(key, results[i].value);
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

        function readStorage(key) {
            return boundedRead(capabilities.storage === 'async' && gm?.getValue
                ? gm.getValue(key) : legacyGet(key));
        }

        function cachedValue(key, fallback) {
            const value = previews.has(key) ? previews.get(key).value : gmValues.get(key);
            return value === undefined ? fallback : value;
        }

        async function getValueAsync(key, defaultValue) {
            const retry = readErrors.has(key) || refreshErrors.has(key);
            if (capabilities.storage === 'memory' || previews.has(key)
                || (!retry && capabilities.storage === 'async' && gmValues.has(key))) {
                return cachedValue(key, defaultValue);
            }
            const version = revisions.get(key);
            try {
                const result = legacyGet ? legacyGet(key, defaultValue) : gm.getValue(key, defaultValue);
                const value = await boundedRead(result);
                if (version !== revisions.get(key)) return cachedValue(key, defaultValue);
                if (retry) notify(key, value);
                return value === undefined ? defaultValue : value;
            } catch {
                if (version === revisions.get(key)) readFailed(key);
                return defaultValue;
            }
        }

        function persist(key, operation, transaction = false) {
            if (batch.flushing) batch = { ok: true };
            const group = batch;
            const failed = () => {
                group.ok = false;
                console.warn('[nHentai Pro] GM 写入失败', key);
                return false;
            };
            // 读改写会先重新读取，允许它从暂时性读取错误中恢复。盲写仍须阻止。
            if (capabilities.storage === 'memory' || (!transaction && readErrors.has(key))) return failed();
            const locks = globalThis.navigator?.locks;
            const locked = typeof locks?.request === 'function' && (transaction || capabilities.storage === 'async');
            if (capabilities.storage === 'sync' && !locked && !pending.size) {
                try {
                    const result = operation(false);
                    if (typeof result?.then !== 'function') return true;
                    capabilities.storage = 'async';
                    writes = Promise.resolve(result);
                } catch {
                    return failed();
                }
            } else {
                writes = writes.then(() => {
                    if (!transaction && readErrors.has(key)) throw new Error('GM read failed');
                    // 本页队列保证操作次序，Web Locks 让同源标签页的读改写互斥。
                    return locked ? locks.request('nh-pro:' + key, () => operation(true)) : operation(false);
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
        function updateValue(key, updater, {
            optimistic = false, keepInMemory = false, refreshBefore = [], refreshAfter = []
        } = {}) {
            let preview;
            if (capabilities.storage === 'memory' || (optimistic && (capabilities.storage === 'async'
                || readErrors.has(key) || globalThis.navigator?.locks || pending.size))) {
                try {
                    const next = updater(GMCompat.getValue(key));
                    if (next !== undefined) {
                        preview = { value: next };
                        previews.set(key, preview);
                        watchers.get(key)?.();
                    }
                } catch {
                    // 缓存损坏时跳过预演，仍由队列重读并报告实际结果。
                }
            }

            function discardPreview() {
                if (preview && previews.get(key) === preview) previews.delete(key);
            }

            // 无锁的同步 GM 保持同步返回，异步读取则有相同的校验和错误处理。
            const then = (value, fn) => typeof value?.then === 'function' ? value.then(fn) : fn(value);
            function read() {
                const success = value => {
                    readSucceeded(key);
                    return value;
                };
                const failed = error => {
                    readFailed(key);
                    throw error;
                };
                try {
                    const value = readStorage(key);
                    return typeof value?.then === 'function' ? value.then(success, failed) : success(value);
                } catch (error) {
                    return failed(error);
                }
            }

            function update(locked) {
                const revision = revisions.get(key);
                function commit(current, next) {
                    if (revision === revisions.get(key)) gmValues.set(key, current);
                    const saved = () => {
                        discardPreview();
                        const changed = revision !== revisions.get(key);
                        // 使尚未完成的旧 refresh 失效。远端通知可能早于或晚于本地落盘，
                        // 此时重读最终值，不能仅因版本变化而丢弃本次成功的提交。
                        remember(key, next === undefined ? current : next);
                        if (capabilities.storage === 'async') {
                            if (refreshAfter.length) return refreshValues(refreshAfter);
                            if (changed || (optimistic && next !== undefined)) return refreshValues([key]);
                        }
                        watchers.get(key)?.();
                    };
                    return next === undefined ? saved() : then(write(key, next), saved);
                }
                return then(read(), current => {
                    const next = updater(current);
                    if (locked) return commit(current, next);
                    // 无原子 CAS 时尽量缩短窗口。第二次读取变了，就在新快照上重放本次操作。
                    return then(read(), latest => commit(latest, Object.is(current, latest) ? next : updater(latest)));
                });
            }

            const result = persist(key, locked => refreshBefore.length && capabilities.storage === 'async'
                ? refreshValues(refreshBefore).then(() => update(locked)) : update(locked), true);
            if (preview) then(result, ok => {
                if (ok || previews.get(key) !== preview) return;
                discardPreview();
                // 进度在管理器从未可读时可暂存；拉黑等操作即使首次读取失败也要撤销。
                if (capabilities.storage === 'memory' || (keepInMemory && readErrors.has(key) && !gmValues.has(key))) {
                    gmValues.set(key, preview.value);
                }
                watchers.get(key)?.();
            });
            return result;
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
                if (previews.has(key)) return cachedValue(key, defaultValue);
                if (capabilities.storage === 'sync') {
                    try {
                        const value = legacyGet(key, defaultValue);
                        if (typeof value?.then !== 'function') {
                            readSucceeded(key);
                            if (watchers.has(key)) gmValues.set(key, value);
                            return value === undefined ? defaultValue : value;
                        }
                        // 管理器在预读之后才改为返回 Promise，不能把它交给同步 JSON.parse。
                        capabilities.storage = 'async';
                        if (!gmValues.has(key)) readFailed(key);
                        const revision = revisions.get(key);
                        boundedRead(value).then(result => {
                            if (revision === revisions.get(key)) notify(key, result);
                        }, () => {
                            if (revision === revisions.get(key) && !readErrors.has(key)) readFailed(key);
                        });
                    } catch {
                        readFailed(key);
                    }
                }
                return cachedValue(key, defaultValue);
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
