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
        // 缓存包含预演和排队中的值，只有管理器确认过的提交才能修复迟写。
        const latestCommitted = new Map();
        const deleted = Symbol();
        const lostLease = Symbol();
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

        function bounded(result, timeout, message, onTimeout) {
            let timer;
            return Promise.race([
                Promise.resolve(result),
                new Promise((_, reject) => {
                    timer = setTimeout(() => {
                        onTimeout?.();
                        reject(new Error(message));
                    }, timeout);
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

        // 接管时旧页面可能还有不可取消的写入。待它回来后交接，失联的页面在后续取锁时淘汰。
        function pendingOwners(last, owner, now) {
            const pending = new Map(Object.entries(last?.pending ?? {}));
            if (last?.owner) pending.set(last.owner, last.exp);
            const cutoff = now - Math.max(60000, 2 * writeTimeout);
            for (const [id, time] of pending) {
                if (id !== owner && (!Number.isFinite(time) || time < cutoff)) pending.delete(id);
            }
            return pending;
        }

        // GM4 没有原子比较交换。先写短租约再确认归属，写入前后还要复核，不能替代业务值校验。
        async function acquireLease(name, owner) {
            const leaseMs = Math.min(500, Math.max(10, Math.floor(writeTimeout / 2)));
            const deadline = Date.now() + writeTimeout;
            do {
                const last = await readStorage(name);
                const now = Date.now();
                if (!last?.owner || !Number.isFinite(last.exp) || last.exp <= now) {
                    const claim = { owner, exp: now + leaseMs };
                    const pending = pendingOwners(last, owner, now);
                    if (pending.size) {
                        claim.pending = Object.fromEntries(pending);
                        if (last.committed) claim.committed = last.committed;
                    }
                    await checkedWrite(writeStorage(name, claim));
                    const actual = await readStorage(name);
                    if (actual?.owner === owner && actual.exp > Date.now()) return { pending, committed: claim.committed };
                }
                await new Promise(resolve => setTimeout(resolve, 8 + Math.floor(Math.random() * 16)));
            } while (Date.now() < deadline);
            throw new Error('GM lease timeout');
        }

        async function withLease(key, operation, late) {
            const name = 'nh_pro_lock_' + key;
            const owner = late?.owner ?? globalThis.crypto?.randomUUID?.() ?? Date.now() + '-' + Math.random();
            let stale = late;
            for (let retry = 0; retry <= 5; retry++) {
                const { pending, committed } = await acquireLease(name, owner);
                const returning = pending.delete(owner);
                const owns = async () => (await readStorage(name))?.owner === owner;
                const lease = {
                    owner,
                    async check() {
                        if (!await owns()) throw lostLease;
                    }
                };
                try {
                    // A 的写入跨过租期，B 已提交并释放。若磁盘恰被 A 覆盖，先还原 B，
                    // 再按业务规则重放 A。墓碑等导致重放无操作时，也能留下 B 的值。
                    if (returning && stale && committed && !sameValue(stale.value, committed.value)
                        && sameValue(await readStorage(key), stale.value)) {
                        await lease.check();
                        await write(key, committed.value, lease);
                        await lease.check();
                    }
                    return await operation(false, lease, !!stale);
                } catch (error) {
                    if (error !== lostLease) throw error;
                    stale = lease.written ?? stale;
                } finally {
                    if (await owns()) {
                        if (lease.timedOut) pending.set(owner, Date.now());
                        let release = gm?.deleteValue || legacyDelete ? deleted : null;
                        if (pending.size) {
                            release = { exp: 0, pending: Object.fromEntries(pending) };
                            const latest = lease.committed ?? lease.written ?? committed;
                            if (latest) release.committed = latest;
                        }
                        await checkedWrite(writeStorage(name, release));
                    }
                }
            }
            throw new Error('GM lease lost');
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

        function checkedWrite(result, committed, onTimeout) {
            const check = status => {
                if (status === false) throw new Error('GM write rejected');
                committed?.();
            };
            if (typeof result?.then !== 'function') return check(result);
            capabilities.storage = 'async';
            // 超时只放行队列，无法取消已经交给管理器的写入。始终监听底层 Promise。
            return bounded(Promise.resolve(result).then(check), writeTimeout, 'GM write timeout', onTimeout);
        }

        function writeStorage(key, value) {
            if (value === deleted) return legacyDelete ? legacyDelete(key) : gm.deleteValue(key);
            return capabilities.storage === 'async' && gm?.setValue
                ? gm.setValue(key, value)
                : legacySet ? legacySet(key, value) : gm.setValue(key, value);
        }

        // 业务键通常已序列化。直接保存 JSON 数组或对象的管理器可能每次返回新副本。
        function sameValue(a, b) {
            return Object.is(a, b) || (a !== null && b !== null && typeof a === 'object' && typeof b === 'object'
                && JSON.stringify(a) === JSON.stringify(b));
        }

        // 后继提交也可能还在途中。排到同键队尾复核，避免修复动作覆盖第三笔写入。
        function repairLateWrite(key, value, previous, owner) {
            const repair = async (_, lease) => {
                const revision = revisions.get(key);
                const latest = latestCommitted.get(key);
                let actual = await readStorage(key);
                if (latest && latest !== previous && sameValue(actual, value === deleted ? undefined : value)
                    && !sameValue(value, latest.value)) {
                    await lease?.check();
                    await write(key, latest.value, lease);
                    await lease?.check();
                    actual = await readStorage(key);
                }
                if (revision === revisions.get(key) && !sameValue(actual, gmValues.get(key))) notify(key, actual);
            };
            void persist(key, locked => !locked && owner
                ? withLease(key, repair, { owner, value }) : repair(locked), true);
        }

        function write(key, value, lease) {
            const previous = latestCommitted.get(key);
            let timedOut = false;
            return checkedWrite(writeStorage(key, value), () => {
                if (timedOut) return repairLateWrite(key, value, previous, lease?.owner);
                const committed = { value };
                latestCommitted.set(key, committed);
                if (lease) lease.written = committed;
            }, () => {
                timedOut = true;
                if (lease) lease.timedOut = true;
            });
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

            function update(locked, lease, replaying = false) {
                const revision = revisions.get(key);
                function verify(next) {
                    return then(read(), actual => {
                        // GM4 可能在不同任务内依次完成两笔已发出的写入。首次核对命中时，
                        // 再让出一轮事件循环，避免双方都只看到自己刚写的值。
                        if (capabilities.storage === 'async' && sameValue(actual, next)) {
                            return new Promise(resolve => setTimeout(resolve, 0)).then(read);
                        }
                        return actual;
                    });
                }
                function saved(value) {
                    discardPreview();
                    if (lease && value !== undefined) {
                        // 重放时远端可能已合入本次操作，后续修复应以校验后的完整值为准。
                        lease.committed = { value };
                        if (lease.written) latestCommitted.set(key, lease.committed);
                    }
                    const changed = revision !== revisions.get(key);
                    remember(key, value);
                    if (capabilities.storage === 'async') {
                        if (refreshAfter.length) return refreshValues(refreshAfter);
                        if (changed || (locked && optimistic)) return refreshValues([key]);
                    }
                    watchers.get(key)?.();
                }
                function commit(current, next, retries) {
                    return then(lease?.check(), () => save(current, next, retries));
                }
                function save(current, next, retries) {
                    if (revision === revisions.get(key)) gmValues.set(key, current);
                    if (next === undefined || ((replaying || retries) && sameValue(current, next))) return saved(current);
                    return then(write(key, next, lease), () => {
                        if (locked) return saved(next);
                        // 两页可能都已读完旧快照才开始写。核对落盘值，让出微任务后重放。
                        return then(verify(next), actual => then(lease?.check(), () => {
                            if (sameValue(actual, next)) return saved(actual);
                            if (retries >= 5) {
                                notify(key, actual);
                                throw new Error('GM write conflict');
                            }
                            return Promise.resolve().then(() => attempt(actual, retries + 1));
                        }));
                    });
                }
                function attempt(current, retries = 0) {
                    const replay = replaying || retries > 0;
                    const apply = () => {
                        const next = updater(current, replay);
                        if (locked || (replay && next === undefined)) return commit(current, next, retries);
                        // 让出期间也可能发生写入，每轮都以第二次读取为准。
                        return then(read(), latest =>
                            commit(latest, sameValue(current, latest) ? next : updater(latest, replay), retries));
                    };
                    // 取得主记录后再复核关联键，避免等待读取摘要时漏掉新进度。重放也须重新复核。
                    return refreshBefore.length && capabilities.storage === 'async'
                        ? refreshValues(refreshBefore).then(apply) : apply();
                }
                return then(read(), attempt);
            }

            const result = persist(key, locked => !locked && capabilities.storage === 'async'
                ? withLease(key, update) : update(locked), true, refreshBefore);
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
                return persist(key, () => write(key, deleted));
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
