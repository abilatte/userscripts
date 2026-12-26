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
                        const value = readVisible(key, readStorage(key));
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
            const results = await Promise.allSettled(keys.map(async key => readVisible(key, readStorage(key))));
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
                || (!retry && keyQueues.has(key) && gmValues.has(key))) {
                return cachedValue(key, defaultValue);
            }
            const version = revisions.get(key);
            try {
                const value = await readVisible(key, readStorage(key));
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

        // 租约只决定谁可以写，不能充当提交记录。两个申请者可能同时读到空租约，
        // 甚至在对方提交后才写入自己的申请。独立的提交键不随申请或释放而变化。
        const leaseKey = key => 'nh_pro_lock_' + key;
        const commitKey = key => 'nh_pro_commit_' + key;
        const pendingKey = key => 'nh_pro_pending_' + key;
        const token = () => globalThis.crypto?.randomUUID?.() ?? Date.now() + '-' + Math.random();

        async function acquireLease(name) {
            const owner = token();
            const leaseMs = Math.min(500, Math.max(10, Math.floor(writeTimeout / 2)));
            const deadline = Date.now() + writeTimeout;
            do {
                const last = await readStorage(name);
                const now = Date.now();
                if (!last?.owner || !Number.isFinite(last.exp) || last.exp <= now) {
                    const claim = { owner, exp: now + leaseMs };
                    if (last?.journal) claim.journal = last.journal;
                    await checkedWrite(writeStorage(name, claim));
                    const actual = await readStorage(name);
                    if (actual?.owner === owner && actual.exp > Date.now()) return claim;
                }
                await new Promise(resolve => setTimeout(resolve, 8 + Math.floor(Math.random() * 16)));
            } while (Date.now() < deadline);
            throw new Error('GM lease timeout');
        }

        async function withLease(key, operation) {
            const name = leaseKey(key);
            let stale;
            for (let retry = 0; retry <= 5; retry++) {
                const claim = await acquireLease(name);
                const owns = async () => (await readStorage(name))?.owner === claim.owner;
                const lease = {
                    claim,
                    async check() {
                        if (!await owns()) throw lostLease;
                    }
                };
                try {
                    return await operation(lease, stale);
                } catch (error) {
                    if (error !== lostLease) throw error;
                    stale = lease.written ?? stale;
                } finally {
                    if (await owns()) {
                        // 0 只表示短租约已释放。若管理器拒绝另建键，则在原槽保留完整提交。
                        const release = claim.journal ? { owner: null, exp: 0, journal: claim.journal } : 0;
                        await checkedWrite(writeStorage(name, release));
                    }
                }
            }
            throw new Error('GM lease lost');
        }

        function persist(key, operation, canRetryRead = false, refreshBefore = []) {
            if (batch.flushing) batch = { ok: true };
            const group = batch;
            const failed = () => {
                group.ok = false;
                console.warn('[nHentai Pro] GM 写入失败', key);
                return false;
            };
            // 读改写会先重新读取，允许它从暂时性读取错误中恢复。盲写仍须阻止。
            if (capabilities.storage === 'memory' || (!canRetryRead && readErrors.has(key))) return failed();
            const locks = globalThis.navigator?.locks;
            const locked = typeof locks?.request === 'function';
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
                    if (!canRetryRead && readErrors.has(key)) throw new Error('GM read failed');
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

        // 主键也可能被旧版脚本或同步 GM 修改，不能一见差异就回滚。只标记仍在途的
        // 异步写入，不把未确认的业务数据（可能含凭据）写进提交快照。
        function signature(value) {
            const text = JSON.stringify(value) ?? '';
            let hash = 2166136261;
            for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
            return text.length + '-' + hash;
        }

        // 在途标记和提交快照必须分开写。迟到的登记、撤销或释放都不能改写快照。
        async function readMeta(key, slot, lease) {
            if (lease?.claim.journal) return lease.claim.journal[slot];
            const raw = await readStorage(slot === 'commit' ? commitKey(key) : pendingKey(key));
            if (raw != null) return typeof raw === 'string' ? JSON.parse(raw) : raw;
        }

        async function saveMeta(key, slot, value, lease) {
            await lease?.check();
            if (!lease?.claim.journal) {
                const name = slot === 'commit' ? commitKey(key) : pendingKey(key);
                let timedOut = false;
                try {
                    await checkedWrite(writeStorage(name, JSON.stringify(value)), () => {
                        if (timedOut && slot === 'commit') repairLateWrite(key);
                    }, () => { timedOut = true; });
                    return;
                } catch (error) {
                    // 首次登记就被拒绝时，仍可用已获租约的存储槽。必须先确认可以持久化，
                    // 不得绕过已有的独立快照，也不能在业务写失败后改报成功。
                    if (timedOut || !lease || slot !== 'pending' || await readStorage(name) != null
                        || await readStorage(commitKey(key)) != null) throw error;
                    console.warn('[nHentai Pro] GM 无法创建独立元键，改用租约槽保存快照', key);
                    await lease.check();
                    lease.claim.journal = {};
                }
            }
            lease.claim.journal[slot] = value;
            await checkedWrite(writeStorage(leaseKey(key), lease.claim));
            const actual = await readStorage(leaseKey(key));
            if (actual?.owner !== lease.claim.owner) throw lostLease;
            if (!sameValue(actual.journal, lease.claim.journal)) throw new Error('GM snapshot rejected');
        }

        async function readState(key, raw, lease, stale) {
            const stored = await readMeta(key, 'commit', lease);
            // 首次读取旧数据时，兼容只能把快照保存在租约槽的管理器。
            const journal = !stored && !lease && raw !== undefined && !globalThis.navigator?.locks?.request
                ? (await readStorage(leaseKey(key)))?.journal : null;
            const head = stored ?? journal?.commit ?? { seq: 0 };
            if (!Number.isSafeInteger(head.seq) || head.seq < 0
                || (head.seq && !Object.hasOwn(head, 'value') && !head.deleted)) throw new Error('GM invalid snapshot');
            let current = raw, newer;
            if (head.seq && !sameValue(raw, head.value)) {
                const { writes = [] } = journal?.pending ?? await readMeta(key, 'pending', lease) ?? {};
                const stamp = signature(raw);
                const candidate = writes.map(item => item.signature).lastIndexOf(stamp);
                const published = writes.findIndex(item => item.id === head.id);
                // 先登记后写入。主键比快照更晚登记，说明迟到的是快照本身。
                // 正常提交后，下一次登记会移除已确认的标记，不会落入此分支。
                if (published >= 0 && candidate > published) newer = writes[candidate];
                else if ((stale && (stale.timeout || head.seq !== stale.seq) && sameValue(raw, stale.value))
                    || (candidate >= 0 && candidate !== published && writes[candidate].seq < head.seq)) {
                    current = head.value;
                }
            }
            return { raw, current, head, newer };
        }

        function readVisible(key, raw) {
            if (capabilities.storage !== 'async') return raw;
            return Promise.resolve(raw).then(async value => {
                const { current, newer } = await readState(key, value);
                // 原页可能已经关闭。先返回已确认值，再排队复核；监听回调不能等待写锁。
                if ((newer || !sameValue(current, value)) && !keyQueues.has(key)) repairLateWrite(key);
                return current;
            });
        }

        // 超时只结束前台等待。迟写真正落盘后重新排队取锁，与普通事务共用校验和恢复。
        // 不重做已经向调用者报告失败的编辑，也不使用本页旧缓存覆盖其他页的新提交。
        function repairLateWrite(key, stale) {
            void persist(key, locked => {
                const revision = revisions.get(key);
                return transaction(key, locked, () => undefined, value => {
                    if (revision === revisions.get(key) && !sameValue(value, gmValues.get(key))) notify(key, value);
                }, [], stale);
            }, true);
        }

        async function retire(key, lease, attempt) {
            if (!attempt || capabilities.storage !== 'async') return;
            const pending = await readMeta(key, 'pending', lease);
            if (!pending?.writes.some(item => item.id === attempt.id)) return;
            const writes = pending.writes.filter(item => item.id !== attempt.id);
            await saveMeta(key, 'pending', { writes }, lease);
        }

        // 已确认的标记由下一笔写入回收。失联页面只占有限的短标记，最新提交本身不裁剪。
        async function write(key, value, head, lease, previous) {
            // 原值在发布快照期间被写回时，补写的仍是同一笔提交。
            const restore = previous && previous.id === head.id && sameValue(value, head.value);
            const attempt = { id: restore ? head.id : token(), seq: head.seq, value };
            if (capabilities.storage === 'async') {
                const pending = await readMeta(key, 'pending', lease);
                const active = (pending?.writes ?? []).filter(item => item.id !== head.id);
                active.push({ id: attempt.id, seq: head.seq, signature: signature(value) });
                await saveMeta(key, 'pending', { writes: active.slice(-16) }, lease);
                await lease?.check();
            }
            try {
                await checkedWrite(writeStorage(key, value === undefined ? deleted : value), () => {
                    if (attempt.timeout) repairLateWrite(key, attempt);
                }, () => { attempt.timeout = true; });
            } catch (error) {
                if (!attempt.timeout) await retire(key, lease, attempt);
                throw error;
            }
            if (lease) lease.written = attempt;
            // 修复写也可能挂起，真正落盘前不能撤掉被覆盖值的标记。
            if (previous && previous.id !== attempt.id) await retire(key, lease, previous);
            return attempt;
        }

        // Web Lock 与短租约共用同一提交协议。恢复只重放本次编辑，通用层不猜测 JSON 的合并规则。
        async function mergeAndCommit(key, locked, updater, saved, refreshBefore, lease, stale) {
            const read = async () => {
                try {
                    const state = await readState(key, await readStorage(key), lease, stale);
                    readSucceeded(key);
                    return state;
                } catch (error) {
                    readFailed(key);
                    throw error;
                }
            };
            let state = await read();
            for (let retry = 0; retry <= 5; retry++) {
                const replay = !!stale;
                if (refreshBefore.length) await refreshValues(refreshBefore);
                let next = updater(state.current, replay);
                if (!locked) {
                    const second = await read();
                    if (!sameValue(state.current, second.current)) next = updater(second.current, replay);
                    state = second;
                }
                await lease?.check();
                const { raw, current, head, newer } = state;
                const skip = next === undefined || (replay && sameValue(current, next));
                const alreadyMerged = skip && sameValue(current, raw);
                const confirmDrift = stale && !stale.timeout && stale.seq === head.seq && !sameValue(raw, head.value);
                if (alreadyMerged && !newer && !confirmDrift) {
                    await retire(key, lease, stale);
                    return saved(current);
                }
                // 墓碑拒绝旧进度时 updater 返回 undefined，仍要修正已经被迟写覆盖的主键。
                const value = skip ? current : next === deleted ? undefined : next;
                // 写后发生漂移，远端可能已合入本次操作。只确认完整值，不重复业务写入。
                if (!alreadyMerged) stale = await write(key, value, head, lease, stale);
                await lease?.check();
                let actual = await readStorage(key);
                if (!locked && sameValue(actual, value)) {
                    // 不同任务中的两笔写入可能都在首次核对时命中。
                    await new Promise(resolve => setTimeout(resolve, 0));
                    actual = await readStorage(key);
                }
                const latest = await readMeta(key, 'commit', lease);
                await lease?.check();
                if (sameValue(actual, value) && latest?.id === head.id) {
                    const seq = Math.max(head.seq, newer ? newer.seq + 1 : 0) + 1;
                    const id = alreadyMerged && newer ? newer.id : stale.id;
                    const committed = { seq, id, at: Date.now() };
                    if (value === undefined) committed.deleted = true;
                    else committed.value = value;
                    await saveMeta(key, 'commit', committed, lease);
                    await lease?.check();
                    // 管理器保存快照期间，未使用同一把锁的写入仍可能将主键退回原值。
                    const after = await read();
                    if (after.head.id === committed.id && sameValue(after.raw, value)) return saved(value);
                    if (after.head.id === committed.id && sameValue(after.raw, raw)) {
                        stale = await write(key, value, committed, lease, stale);
                        await lease?.check();
                        const repaired = await read();
                        if (repaired.head.id === committed.id && sameValue(repaired.raw, value)) return saved(value);
                    }
                }
                state = await read();
            }
            await retire(key, lease, stale);
            notify(key, state.current);
            throw new Error('GM write conflict');
        }

        function transaction(key, locked, updater, saved, refreshBefore = [], late) {
            const run = (lease, stale = late) => mergeAndCommit(key, locked, updater, saved, refreshBefore, lease, stale);
            return locked ? run() : withLease(key, run);
        }

        function setValue(key, value) {
            revisions.set(key, Symbol());
            if (value === deleted) gmValues.delete(key);
            else gmValues.set(key, value);
            return persist(key, locked => locked || capabilities.storage === 'async'
                ? transaction(key, locked, () => value, () => {})
                : checkedWrite(writeStorage(key, value)));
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
                function queued() {
                    return transaction(key, locked, (current, replay) => {
                        // 写入失败撤回预演时，需要回到实际读到的值，包括其他页刚提交的删除。
                        if (revision === revisions.get(key)) gmValues.set(key, current);
                        return updater(current, replay);
                    }, saved, refreshBefore);
                }
                if (locked || capabilities.storage === 'async') return queued();
                // 无 Web Locks 的同步 GM 不建任何辅助键，必须在当前调用栈内完成正常读改写。
                function attempt(current, retries = 0) {
                    const replay = retries > 0;
                    const next = updater(current, replay);
                    return then(read(), latest => {
                        const value = sameValue(current, latest) ? next : updater(latest, replay);
                        if (revision === revisions.get(key)) gmValues.set(key, latest);
                        if (value === undefined || (replay && sameValue(latest, value))) return saved(latest);
                        return then(checkedWrite(writeStorage(key, value)), () => then(read(), actual => {
                            if (sameValue(actual, value)) return saved(actual);
                            if (retries >= 5) {
                                notify(key, actual);
                                throw new Error('GM write conflict');
                            }
                            return Promise.resolve().then(() => attempt(actual, retries + 1));
                        }));
                    });
                }
                const first = read();
                return then(first, capabilities.storage === 'async' ? queued : attempt);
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
                        readVisible(key, boundedRead(value)).then(result => {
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
            setValue,
            deleteValue: key => setValue(key, deleted),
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
