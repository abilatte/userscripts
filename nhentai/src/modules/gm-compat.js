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
        let readTimeout = 2500;
        let writeTimeout = 10000;
        let batch = { ok: true };
        const keyQueues = new Map();
        // Config 先迁移旧凭据再清理设置，先提交空凭据再写清除时间。
        const prerequisites = new Map([
            ['user_settings', 'nh_api_credentials_legacy_v1'],
            ['nh_api_credentials_cleared_v1', 'nh_api_credentials_v1']
        ]);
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
            const listener = (key, oldValue, newValue, remote) => {
                if (remote === false || capabilities.storage === 'memory') return;
                // 事件可能迟到，载荷只代表过去一次写入。新通知和本地提交都会使旧读失效。
                const version = Symbol();
                revisions.set(key, version);
                const accept = value => {
                    if (revisions.get(key) === version) notify(key, value);
                };
                const failed = () => {
                    if (revisions.get(key) === version) refreshErrors.add(key);
                };
                const reload = () => {
                    if (revisions.get(key) !== version) return;
                    try {
                        const value = readStorage(key);
                        return typeof value?.then === 'function' ? value.then(accept, failed) : accept(value);
                    } catch {
                        failed();
                    }
                };
                // 部分管理器会在 setValue 返回前等待监听回调，不从回调返回写队列本身。
                const queued = keyQueues.get(key);
                if (queued) void queued.then(reload);
                else return reload();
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

        function bounded(result, timeout, message) {
            let timer;
            return Promise.race([
                Promise.resolve(result),
                new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error(message)), timeout);
                })
            ]).finally(() => clearTimeout(timer));
        }

        function boundedRead(result) {
            if (typeof result?.then !== 'function') return result;
            capabilities.storage = 'async';
            return bounded(result, readTimeout, 'GM read timeout');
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

        async function withLock(locks, key, operation) {
            const name = 'nh-pro:' + key;
            // 原生 Web Locks 可取消排队。仅支持双参数的管理器也不能在超时后执行旧操作。
            const controller = typeof LockManager !== 'undefined' && locks instanceof LockManager
                ? new AbortController() : null;
            let timer, expired = false;
            const deadline = new Promise((_, reject) => {
                timer = setTimeout(() => {
                    expired = true;
                    controller?.abort();
                    reject(new Error('GM lock timeout'));
                }, writeTimeout);
            });
            const acquired = () => {
                clearTimeout(timer);
                if (!expired) return operation(true);
            };
            try {
                const request = controller ? locks.request(name, { signal: controller.signal }, acquired)
                    : locks.request(name, acquired);
                return await Promise.race([request, deadline]);
            } finally {
                clearTimeout(timer);
            }
        }

        function persist(key, operation, transaction = false, refreshBefore = []) {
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
            const previous = [key, prerequisites.get(key), ...refreshBefore]
                .map(k => keyQueues.get(k)).filter(Boolean);
            let result;
            if (capabilities.storage === 'sync' && !locked && !previous.length) {
                try {
                    result = operation(false);
                    if (typeof result?.then !== 'function') return true;
                } catch {
                    return failed();
                }
            } else {
                result = Promise.all(previous).then(() => {
                    if (!transaction && readErrors.has(key)) throw new Error('GM read failed');
                    // 本页队列保证操作次序，Web Locks 让同源标签页的读改写互斥。
                    return locked ? withLock(locks, key, operation) : operation(false);
                });
            }
            const task = Promise.resolve(result).then(() => true, failed);
            keyQueues.set(key, task);
            task.then(() => {
                if (keyQueues.get(key) === task) keyQueues.delete(key);
            });
            return task;
        }

        function checkedWrite(result) {
            const check = status => {
                if (status === false) throw new Error('GM write rejected');
            };
            if (typeof result?.then !== 'function') return check(result);
            capabilities.storage = 'async';
            return bounded(result, writeTimeout, 'GM write timeout').then(check);
        }

        function write(key, value) {
            return checkedWrite(capabilities.storage === 'async' && gm?.setValue
                ? gm.setValue(key, value)
                : legacySet ? legacySet(key, value) : gm.setValue(key, value));
        }

        // updater 返回 undefined 表示跳过写入。进度允许先在缓存预演，持久化时仍以最新值为准。
        function updateValue(key, updater, {
            optimistic = false, keepInMemory = false, refreshBefore = [], refreshAfter = []
        } = {}) {
            let preview;
            if (capabilities.storage === 'memory' || (optimistic && (capabilities.storage === 'async'
                || readErrors.has(key) || globalThis.navigator?.locks || keyQueues.has(key)))) {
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
                function verify(next) {
                    return then(read(), actual => {
                        // GM4 可能在不同任务内依次完成两笔已发出的写入。首次核对命中时，
                        // 再让出一轮事件循环，避免双方都只看到自己刚写的值。
                        if (capabilities.storage === 'async' && Object.is(actual, next)) {
                            return new Promise(resolve => setTimeout(resolve, 0)).then(read);
                        }
                        return actual;
                    });
                }
                function saved(value) {
                    discardPreview();
                    const changed = revision !== revisions.get(key);
                    remember(key, value);
                    if (capabilities.storage === 'async') {
                        if (refreshAfter.length) return refreshValues(refreshAfter);
                        if (changed || (locked && optimistic)) return refreshValues([key]);
                    }
                    watchers.get(key)?.();
                }
                function commit(current, next, retries) {
                    if (revision === revisions.get(key)) gmValues.set(key, current);
                    if (next === undefined || (retries && Object.is(current, next))) return saved(current);
                    return then(write(key, next), () => {
                        if (locked) return saved(next);
                        // 两页可能都已读完旧快照才开始写。核对落盘值，让出微任务后重放。
                        return then(verify(next), actual => {
                            if (Object.is(actual, next)) return saved(actual);
                            if (retries >= 5) {
                                notify(key, actual);
                                throw new Error('GM write conflict');
                            }
                            return Promise.resolve().then(() => attempt(actual, retries + 1));
                        });
                    });
                }
                function attempt(current, retries = 0) {
                    const replay = retries > 0;
                    const apply = () => {
                        const next = updater(current, replay);
                        if (locked || (replay && next === undefined)) return commit(current, next, retries);
                        // 让出期间也可能发生写入，每轮都以第二次读取为准。
                        return then(read(), latest =>
                            commit(latest, Object.is(current, latest) ? next : updater(latest, replay), retries));
                    };
                    // 取得主记录后再复核关联键，避免等待读取摘要时漏掉新进度。重放也须重新复核。
                    return refreshBefore.length && capabilities.storage === 'async'
                        ? refreshValues(refreshBefore).then(apply) : apply();
                }
                return then(read(), attempt);
            }

            const result = persist(key, update, true, refreshBefore);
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
                'nh_reading_mode_progress_v1'], timeoutMs = 2500, writeTimeoutMs = 10000) {
                if (!initialization) {
                    readTimeout = timeoutMs;
                    writeTimeout = writeTimeoutMs;
                }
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
                revisions.set(key, Symbol());
                gmValues.set(key, value);
                return persist(key, () => write(key, value));
            },
            deleteValue(key) {
                revisions.set(key, Symbol());
                gmValues.delete(key);
                return persist(key, () => checkedWrite(legacyDelete ? legacyDelete(key) : gm.deleteValue(key)));
            },
            async flush() {
                const group = batch;
                // 同一批的保存方和调用方都能看到失败。后续写入单独计入下一批。
                group.flushing = true;
                const results = await Promise.all(keyQueues.values());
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
