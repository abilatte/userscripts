// ==UserScript==
// @name nhentai Pro
// @name:en nhentai Pro
// @namespace https://github.com/abilatte
// @homepageURL https://github.com/abilatte/userscripts
// @version 3.1.0
// @description 中文搜索标签、全站标签汉化、封面悬停预览、卷轴阅读、无限滚动与语言筛选
// @description:en Chinese tag search, site-wide tag translation, cover hover preview, scroll reader, infinite scroll and language filter.
// @author abilatte
// @match https://nhentai.net/*
// @icon https://nhentai.net/favicon.png
// @require https://nhentai.net/userscript/v1.js
// @connect raw.githubusercontent.com
// @grant GM_setValue
// @grant GM_getValue
// @grant GM_addValueChangeListener
// @grant GM_deleteValue
// @grant GM_xmlhttpRequest
// @grant GM_registerMenuCommand
// @grant GM.setValue
// @grant GM.getValue
// @grant GM.addValueChangeListener
// @grant GM.deleteValue
// @grant GM.xmlHttpRequest
// @license GPL-3.0-only
// @run-at document-end
// @downloadURL https://raw.githubusercontent.com/abilatte/userscripts/main/nhentai/nhentai-pro.user.js
// @updateURL https://raw.githubusercontent.com/abilatte/userscripts/main/nhentai/nhentai-pro.user.js
// ==/UserScript==

(function() {
    'use strict';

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
        const commitSlots = 4;
        // 旧版单槽的序号不一定是 4 的倍数，保留原键作为物理槽 0。
        const commitKey = (key, slot) => 'nh_pro_commit_' + key + (slot ? '_' + slot : '');
        const pendingKey = key => 'nh_pro_pending_' + key;
        const reservationsKey = key => 'nh_pro_reservations_' + key;
        const isCredential = key => key.startsWith('nh_api_credentials');
        const credentialVersionKey = key => 'nh_pro_credential_version_' + key;
        const confirmedVersionKey = key => credentialVersionKey(key) + '_confirmed';
        const deletedVersionKey = key => credentialVersionKey(key) + '_deleted';
        const token = () => globalThis.crypto?.randomUUID?.() ?? Date.now() + '-' + Math.random();

        async function acquireLease(name, keepJournal) {
            const owner = token();
            const leaseMs = Math.min(500, Math.max(10, Math.floor(writeTimeout / 2)));
            const deadline = Date.now() + writeTimeout;
            do {
                const last = await readStorage(name);
                const now = Date.now();
                if (!last?.owner || !Number.isFinite(last.exp) || last.exp <= now) {
                    const claim = { owner, exp: now + leaseMs };
                    if (keepJournal && last?.journal) claim.journal = last.journal;
                    await checkedWrite(writeStorage(name, claim));
                    const actual = await readStorage(name);
                    if (actual?.owner === owner && actual.exp > Date.now()) return claim;
                }
                await new Promise(resolve => setTimeout(resolve, 8 + Math.floor(Math.random() * 16)));
            } while (Date.now() < deadline);
            throw new Error('GM lease timeout');
        }

        async function withLease(key, operation, repairing = false) {
            const name = leaseKey(key);
            let stale;
            for (let retry = 0; retry <= 5; retry++) {
                const claim = await acquireLease(name, !isCredential(key));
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
                    // 凭据不是可合并的编辑。接管后只能重新读取、补偿和退登记，不能再调用旧 updater。
                    if (isCredential(key) && !repairing) {
                        repairCredential(key, lease.written, lease.written?.landed);
                        throw new Error('GM credential lease lost');
                    }
                    stale = lease.written ?? stale;
                } finally {
                    if (await owns()) {
                        // 0 只表示短租约已释放。若管理器拒绝另建键，则在原槽保留完整提交。
                        const release = claim.journal ? { owner: null, exp: 0, journal: claim.journal }
                            : isCredential(key) && (legacyDelete || gm?.deleteValue) ? deleted : 0;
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

        function checkedWrite(result, onLate, onTimeout) {
            const check = status => {
                if (status === false) throw new Error('GM write rejected');
            };
            if (typeof result?.then !== 'function') return check(result);
            capabilities.storage = 'async';
            // 超时只放行队列。迟写需要补偿，迟到的拒写也要回收预留。
            const write = Promise.resolve(result).then(check);
            return bounded(write, writeTimeout, 'GM write timeout', () => {
                onTimeout?.();
                if (onLate) void write.then(() => onLate(true), () => onLate(false));
            });
        }

        function writeStorage(key, value) {
            if (value === deleted) return legacyDelete ? legacyDelete(key) : gm.deleteValue(key);
            return capabilities.storage === 'async' && gm?.setValue
                ? gm.setValue(key, value)
                : legacySet ? legacySet(key, value) : gm.setValue(key, value);
        }

        const then = (value, fn) => typeof value?.then === 'function' ? value.then(fn) : fn(value);

        // 凭据不使用历史槽。兼容从旧版或其他管理器切换过来的独立快照和内联日志。
        // 普通异步删除保留无值墓碑和在途标记，防止旧写入在删除后才落盘。
        function clearHistory(key, lease, tombstone) {
            const names = Array.from({ length: commitSlots }, (_, slot) => slot)
                .filter(slot => slot !== tombstone?.slot).map(slot => commitKey(key, slot));
            if (!tombstone || capabilities.storage === 'sync' || lease?.claim.journal) {
                names.push(pendingKey(key), reservationsKey(key));
            }
            if (!lease) names.push(leaseKey(key));
            const tasks = [];
            let failure;
            for (const name of names) {
                try {
                    const task = then(readStorage(name), raw => {
                        if (raw == null) return;
                        if (name === leaseKey(key) && raw?.owner && raw.exp > Date.now()) throw lostLease;
                        return checkedWrite(writeStorage(name, legacyDelete || gm?.deleteValue ? deleted : null));
                    });
                    if (typeof task?.then === 'function') tasks.push(task);
                } catch (error) {
                    // 混合同步/异步管理器：后续同步异常不能让先启动的 Promise 失去接收者。
                    failure ??= { reason: error };
                }
            }
            const finish = results => {
                const rejected = failure ?? results.find(result => result.status === 'rejected');
                if (rejected) throw rejected.reason;
            };
            return tasks.length ? Promise.allSettled(tasks).then(finish) : finish([]);
        }

        function writeDirect(key, value) {
            if (isCredential(key)) {
                const actual = value === deleted ? undefined : value;
                return then(credentialVersion(key), head => saveCredential(key, actual, head));
            }
            return then(checkedWrite(writeStorage(key, value)), () => {
                if (value === deleted) return clearHistory(key);
            });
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

        // 正常读取仍然只查主键。版本写一旦交给管理器便不可撤回，独立确认记录先落盘，
        // 每一步都核实租约。即使旧写落盘后原页冻结，补偿也能辨别最新墓碑。
        function parseCredentialVersion(raw) {
            const head = typeof raw === 'string' ? JSON.parse(raw) : raw ?? { seq: 0 };
            if (!Number.isSafeInteger(head.seq) || head.seq < 0
                || !Number.isSafeInteger(head.rev ?? 0) || (head.rev ?? 0) < 0) {
                throw new Error('GM invalid credential version');
            }
            return head;
        }

        // seq 是提交序号，同一提交下的登记和退登记由 rev 排序。同号冲突时墓碑优先。
        function compareCredentialVersions(a, b) {
            return a.seq - b.seq || Number(!!a.deleted) - Number(!!b.deleted) || (a.rev ?? 0) - (b.rev ?? 0);
        }

        function credentialRecords(key) {
            function resolve(raw, copy, floor) {
                floor ??= 0;
                if (!Number.isSafeInteger(floor) || floor < 0) throw new Error('GM invalid credential tombstone');
                const version = parseCredentialVersion(raw), confirmed = parseCredentialVersion(copy);
                const head = compareCredentialVersions(confirmed, version) > 0 ? confirmed : version;
                // 两个版本键可能各有一笔迟写。独立下界只存删除序号，普通保存永不改写它。
                if (floor > head.seq || (floor && floor === head.seq && !head.deleted)) {
                    return { head: { seq: floor, rev: 0, deleted: true }, dirty: true };
                }
                return { head, dirty: !sameValue(version, confirmed) || (head.deleted && floor < head.seq) };
            }
            const names = [credentialVersionKey(key), confirmedVersionKey(key), deletedVersionKey(key)];
            if (capabilities.storage === 'async') {
                return Promise.all(names.map(async name => readStorage(name))).then(records => resolve(...records));
            }
            return then(readStorage(names[0]), raw => then(readStorage(names[1]), copy =>
                then(readStorage(names[2]), floor => resolve(raw, copy, floor))));
        }

        function credentialVersion(key) {
            return then(credentialRecords(key), records => records.head);
        }

        function saveCredentialVersion(key, head, lease, registration) {
            if (!Number.isSafeInteger(head.rev ?? 0)) throw new Error('GM invalid credential revision');
            const serialized = JSON.stringify(head);
            const check = () => {
                if (lease) return lease.check();
                if (capabilities.storage === 'async') return then(credentialVersion(key), current => {
                    if (compareCredentialVersions(current, head) > 0) throw lostLease;
                });
            };
            const publish = (name, data = serialized) => then(check(), () => checkedWrite(writeStorage(name, data), landed => {
                // 超时后才落盘的版本也要重新取锁核对，绝不能从旧闭包重写 head。
                if (landed) repairCredential(key, registration, false);
            }));
            const versions = () => then(publish(confirmedVersionKey(key)),
                () => then(publish(credentialVersionKey(key)), check));
            if (!head.deleted) return versions();
            const name = deletedVersionKey(key);
            return then(readStorage(name), floor => {
                if (floor > head.seq) throw lostLease;
                return floor === head.seq ? versions() : then(publish(name, head.seq), versions);
            });
        }

        function credentialCleared(value) {
            if (value == null || value === '') return true;
            // Config 清空时仍在主键保存带时间的空凭据。版本键只需无值墓碑。
            try { return (typeof value === 'string' ? JSON.parse(value) : value)?.apiKey === ''; }
            catch { return false; }
        }

        function saveCredential(key, value, head, locked, lease) {
            const pending = head.pending ?? [];
            const seq = Math.max(head.seq, ...pending) + 1;
            if (!Number.isSafeInteger(seq)) throw new Error('GM invalid credential sequence');
            const stamp = signature(value);
            const attempt = { id: token(), seq, stamp };
            const writePrimary = () => checkedWrite(writeStorage(key, value === undefined ? deleted : value),
                landed => repairCredential(key, attempt, landed), () => { attempt.timeout = true; });
            const commit = base => {
                const next = credentialCleared(value) ? { seq, deleted: true } : { seq, signature: stamp };
                next.rev = (base.rev ?? 0) + 1;
                // 仅在旧主键写仍可能落盘时保留这一版恢复值。清空、删除绝不复制明文。
                if (pending.length) {
                    next.pending = pending;
                    if (head.ids) next.ids = head.ids;
                    if (!next.deleted) next.value = value;
                }
                return then(saveCredentialVersion(key, next, lease), () => clearHistory(key, lease));
            };
            // 无锁同步 GM 保持同步返回。个别管理器直到首次写主键才暴露异步接口。
            const started = locked === undefined && writePrimary();
            if (locked === undefined && !started) return commit(head);

            // 先分配 ID 再开始任何异步写。旧登记挂起时接管者可能分到同一 seq，退登记须核对 ID。
            if (lease) lease.written = attempt;
            const registered = { ...head, rev: (head.rev ?? 0) + 1, pending: [...pending, seq],
                ids: { ...head.ids, [seq]: attempt.id } };
            const register = () => saveCredentialVersion(key, registered, lease, attempt);
            return persistAttempt();

            async function persistAttempt() {
                try {
                    if (started) {
                        // 主键已经发出，立即补登记。任何一方失败都要等待另一方结束。
                        const [primary, registration] = await Promise.allSettled([started, Promise.resolve().then(register)]);
                        attempt.landed = primary.status === 'fulfilled';
                        if (!attempt.landed) throw primary.reason;
                        if (registration.status === 'rejected') throw registration.reason;
                    } else {
                        await register();
                        await writePrimary();
                        attempt.landed = true;
                    }
                    const actual = await readWritten(key, locked, lease, value);
                    const latest = await credentialVersion(key);
                    await lease?.check();
                    if (!sameValue(actual, value)) throw lostLease;
                    if (!sameValue(latest, registered)) {
                        // 同步 GM 可能已独立完成完全相同的迁移。只确认现值，不能再次提交。
                        if (latest.seq > seq && !latest.deleted && latest.signature === stamp) {
                            return await retireCredential(key, lease, attempt);
                        }
                        throw lostLease;
                    }
                    await commit(registered);
                    await lease?.check();
                } catch (error) {
                    if (error === lostLease) {
                        if (!lease) repairCredential(key, attempt, attempt.landed);
                    } else if (!attempt.timeout) {
                        // 主键已结束（含回读抛错），本次预留不再需要。未决超时由底层回调回收。
                        try { await retireCredential(key, lease, attempt); }
                        catch { repairCredential(key, attempt, attempt.landed); }
                    }
                    throw error;
                }
            }
        }

        function notifyCredential(key, value) {
            if (key !== 'nh_api_credentials_v1' || value !== undefined || previews.has(key)) return notify(key, value);
            // Config 把缺失视为尚未迁移，会保留内存中的旧值。明确删除时仅向同步监听器
            // 展示空凭据，通知结束后 getValue 仍返回实际的缺失状态。
            const empty = { value: '' };
            previews.set(key, empty);
            try { notify(key, undefined); }
            finally { if (previews.get(key) === empty) previews.delete(key); }
        }

        function registeredCredential(head, attempt) {
            return attempt && head.pending?.includes(attempt.seq) && head.ids?.[attempt.seq] === attempt.id;
        }

        async function retireCredential(key, lease, attempt) {
            const { head, dirty } = await credentialRecords(key);
            if (registeredCredential(head, attempt)) {
                const next = { ...head, rev: head.rev + 1, ids: { ...head.ids },
                    pending: head.pending.filter(seq => seq !== attempt.seq) };
                delete next.ids[attempt.seq];
                if (!next.pending.length) {
                    delete next.ids;
                    delete next.pending;
                    delete next.value;
                }
                await saveCredentialVersion(key, next, lease);
            } else if (dirty) {
                await saveCredentialVersion(key, head, lease);
            }
        }

        function repairCredential(key, attempt, landed) {
            let stamp = attempt?.stamp;
            const repair = async lease => {
                const revision = revisions.get(key);
                const latest = await credentialVersion(key);
                let current = await readStorage(key);
                await lease?.check();
                if (landed && latest.seq > attempt.seq && (latest.deleted || registeredCredential(latest, attempt))
                    && signature(current) === stamp) {
                    if (!latest.deleted && (!Object.hasOwn(latest, 'value') || signature(latest.value) !== latest.signature)) {
                        throw new Error('GM invalid credential recovery value');
                    }
                    const value = latest.deleted ? (legacyDelete || gm?.deleteValue ? undefined : '') : latest.value;
                    if (!sameValue(value, current)) {
                        const target = value === undefined ? deleted : value;
                        stamp = signature(value);
                        await checkedWrite(writeStorage(key, target),
                            ok => repairCredential(key, { ...attempt, stamp }, ok));
                        current = await readStorage(key);
                        await lease?.check();
                        if (!sameValue(current, value)) throw new Error('GM credential repair failed');
                    }
                }
                await retireCredential(key, lease, attempt);
                if (revision === revisions.get(key)) notifyCredential(key, current);
            };
            void persist(key, locked => locked ? repair() : withLease(key, repair, true), true);
        }

        function validCommit(record) {
            return Number.isSafeInteger(record?.seq) && record.seq > 0
                && (Object.hasOwn(record, 'value') || record.deleted === true);
        }

        // 一轮并行读。单个坏记录不遮住其他有效提交，读取失败则不能拿旧槽冒充最新值。
        async function readCommit(key, lease) {
            const slots = await Promise.all(Array.from({ length: commitSlots },
                async (_, slot) => readStorage(commitKey(key, slot))));
            const inline = lease?.claim.journal?.commit;
            if (inline) slots.push(inline);
            const committedIds = new Set();
            let head;
            for (const [slot, raw] of slots.entries()) {
                if (raw == null) continue;
                let record;
                try { record = typeof raw === 'string' ? JSON.parse(raw) : raw; }
                catch { continue; }
                if (!validCommit(record)) continue;
                committedIds.add(record.id);
                if (!head || record.seq > head.seq || (record.seq === head.seq && (record.at ?? 0) > (head.at ?? 0))) {
                    head = { ...record, slot, committedIds };
                }
            }
            if (!head && slots.some(raw => raw != null)) throw new Error('GM invalid snapshot');
            return head;
        }

        // 先在原有在途标记中预留序号。主键或快照尚未落盘时，接管者也能看到它。
        // 失联写不再占槽，但不能重新分配其序号，也不能覆盖最新提交的物理槽。
        function reserveSequence(head, { writes, late }, previous) {
            const occupied = new Set([head.slot]);
            let seq = Math.max(head.seq, previous?.reserved ?? 0, ...late.map(item => item.reserved));
            for (const item of writes) {
                // 旧标记只有写入前的 seq，旧快照只能落在槽 0。
                seq = Math.max(seq, item.reserved ?? item.seq + 1);
                if (item.id !== previous?.id) occupied.add(item.reserved == null ? 0 : item.reserved % commitSlots);
            }
            for (let i = 0; i < commitSlots; i++) {
                seq++;
                if (!Number.isSafeInteger(seq)) throw new Error('GM invalid sequence');
                if (!occupied.has(seq % commitSlots)) return seq;
            }
            // 最新提交和在途写已占满整环，必须在修改主键前报告失败。
            throw new Error('GM commit slots busy');
        }

        // pending 和确认副本依次写完才允许写主键。第一笔登记超时后，接管者可能
        // 从相同的修订号起步，因此同号时以第二份为准。两份都只存标记，不存业务值。
        async function readPending(key, lease) {
            if (lease?.claim.journal) return lease.claim.journal.pending;
            const [pending, confirmed] = await Promise.all([pendingKey(key), reservationsKey(key)].map(async name => {
                const raw = await readStorage(name);
                return typeof raw === 'string' ? JSON.parse(raw) : raw;
            }));
            if (!confirmed) return pending;
            if (pending && !pending.rev) {
                // 旧版只写 pending，仍须避让其中未完成的预留。
                const entries = [...confirmed.writes, ...(pending.writes ?? [])];
                return { ...confirmed, writes: [...new Map(entries.map(item => [item.id, item])).values()] };
            }
            return pending?.rev > confirmed.rev ? pending : confirmed;
        }

        // 页面刷新会丢失本地清理队列。超期且已无对应租约时释放槽，只留有限的
        // 迟写签名，供原页仍冻结时的新页面识别被覆盖的主键。
        async function collectPending(key, lease, pending, head) {
            const finished = deferredRetirements.get(key);
            const keep = item => !head?.committedIds?.has(item.id) && !finished?.has(item.id);
            const now = Date.now(), cutoff = now - Math.max(writeTimeout * 6, 60000);
            const writes = [], late = (pending?.late ?? []).filter(keep);
            let claim = lease?.claim;
            for (const item of pending?.writes ?? []) {
                if (!keep(item)) continue;
                if (Number.isFinite(item.at) && item.at < cutoff) {
                    if (item.owner) claim ??= await readStorage(leaseKey(key)) ?? {};
                    const held = item.owner && claim.owner === item.owner && claim.exp > now;
                    if (!held) {
                        late.push({ id: item.id, reserved: item.reserved ?? item.seq + 1, signature: item.signature });
                        continue;
                    }
                }
                writes.push(item);
            }
            return { rev: pending?.rev, writes, late };
        }

        async function savePending(key, lease, pending, attempt) {
            const rev = (pending.rev ?? 0) + 1;
            if (!Number.isSafeInteger(rev)) throw new Error('GM invalid reservation revision');
            const writes = pending.writes.slice(-16).map(({ id, seq, reserved, signature, at, owner }) =>
                ({ id, seq, reserved, signature, at: Number.isFinite(at) ? at : Date.now(), owner }));
            const markers = { rev, writes };
            if (pending.late.length) markers.late = pending.late.slice(-16);
            await saveMeta(key, 'pending', markers, lease, attempt);
            pending.rev = rev;
        }

        async function saveMeta(key, slot, value, lease, attempt) {
            await lease?.check();
            if (!lease?.claim.journal) {
                const name = slot === 'commit' ? commitKey(key, value.seq % commitSlots) : pendingKey(key);
                let timedOut = false;
                try {
                    const serialized = JSON.stringify(value);
                    const publish = target => checkedWrite(writeStorage(target, serialized), landed => {
                        if (slot === 'pending') {
                            if (landed) repairPending(key, attempt?.id);
                        } else if (landed) repairLateWrite(key, { ...value, timeout: true });
                        else repairPending(key, value.id);
                    }, () => { timedOut = true; });
                    await publish(name);
                    if (slot === 'pending') {
                        await lease?.check();
                        await publish(reservationsKey(key));
                    }
                    return;
                } catch (error) {
                    if (!timedOut && slot === 'commit') await retire(key, lease, value.id);
                    // 首次登记就被拒绝时，仍可用已获租约的存储槽。必须先确认可以持久化，
                    // 不得绕过已有的独立快照，也不能在业务写失败后改报成功。
                    if (timedOut || !lease || slot !== 'pending' || await readStorage(name) != null
                        || await readCommit(key)) throw error;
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
            if (isCredential(key)) return { raw, current: raw, head: await credentialVersion(key) };
            const stored = await readCommit(key, lease);
            // 首次读取旧数据时，兼容只能把快照保存在租约槽的管理器。
            const journal = !stored && !lease && raw !== undefined && !globalThis.navigator?.locks?.request
                ? (await readStorage(leaseKey(key)))?.journal : null;
            if (journal?.commit && !validCommit(journal.commit)) throw new Error('GM invalid snapshot');
            const head = stored ?? journal?.commit ?? { seq: 0 };
            let current = raw, newer;
            if (head.seq && !sameValue(raw, head.value)) {
                const { writes = [], late = [] } = journal?.pending ?? await readPending(key, lease) ?? {};
                const stamp = signature(raw);
                const candidate = writes.map(item => item.signature).lastIndexOf(stamp);
                const published = writes.findIndex(item => item.id === head.id);
                // 先登记后写入。主键比快照更晚登记，说明迟到的是快照本身。
                // 正常提交后，下一次登记会移除已确认的标记，不会落入此分支。
                if (published >= 0 && candidate > published) newer = writes[candidate];
                else if ((stale && (stale.timeout || head.seq !== stale.seq) && sameValue(raw, stale.value))
                    || (candidate < 0 && late.some(item => item.signature === stamp && item.reserved < head.seq))
                    || (candidate >= 0 && candidate !== published && writes[candidate].seq < head.seq)) {
                    current = head.value;
                }
            }
            return { raw, current, head, newer };
        }

        function readVisible(key, raw) {
            if (capabilities.storage !== 'async' || isCredential(key)) return raw;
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

        // 清理本身也可能遇到存储故障。只记下已结束的 ID，本页下次登记时一并移除。
        const deferredRetirements = new Map();

        async function retire(key, lease, id, rewrite = false) {
            if ((!id && !rewrite) || capabilities.storage !== 'async') return;
            const finished = deferredRetirements.get(key) ?? new Set();
            if (id) {
                finished.add(id);
                deferredRetirements.set(key, finished);
            }
            const pending = await readPending(key, lease);
            if (pending) {
                const active = await collectPending(key, lease, pending);
                if (rewrite || active.writes.length !== pending.writes.length
                    || active.late.length !== (pending.late?.length ?? 0)) {
                    await savePending(key, lease, active);
                }
            }
            deferredRetirements.delete(key);
        }

        // 登记迟到或在途写最终被拒绝。重新取锁后以最新预留为准，不能重放旧列表。
        function repairPending(key, id) {
            const repair = lease => retire(key, lease, id, true);
            void persist(key, locked => locked ? repair() : withLease(key, repair), true);
        }

        // 旧快照可能已经落盘但原页仍冻结，按各槽的提交 ID 回收已完成的预留。
        async function write(key, value, head, lease, previous, { restore = false, alreadyMerged = false } = {}) {
            const pending = capabilities.storage === 'async'
                ? await collectPending(key, lease, await readPending(key, lease), head) : { writes: [], late: [] };
            // 旧版没有登记时间。即使已满槽，也要先持久化首次观察时间，避免永远无法回收。
            if (pending.writes.some(item => !Number.isFinite(item.at))) await savePending(key, lease, pending);
            // seq 仍表示读改写基于哪次提交，reserved 才是本次快照要发布的序号。
            const reserved = restore ? head.seq : reserveSequence(head, pending, previous);
            const attempt = { id: restore ? head.id : token(), seq: head.seq, reserved, value };
            try {
                if (capabilities.storage === 'async') {
                    pending.writes.push({ id: attempt.id, seq: head.seq, reserved, signature: signature(value),
                        at: Date.now(), owner: lease?.claim.owner });
                    await savePending(key, lease, pending, attempt);
                    deferredRetirements.delete(key);
                    await lease?.check();
                }
                if (!alreadyMerged) {
                    await checkedWrite(writeStorage(key, value === undefined ? deleted : value), landed => {
                        if (landed) repairLateWrite(key, attempt);
                        else repairPending(key, attempt.id);
                    }, () => { attempt.timeout = true; });
                }
                if (lease) lease.written = attempt;
                // 修复写也可能挂起，真正落盘前不能撤掉被覆盖值的标记。
                if (previous && previous.id !== attempt.id) await retire(key, lease, previous.id);
                return attempt;
            } catch (error) {
                if (!attempt.timeout && error !== lostLease) await retire(key, lease, attempt.id);
                throw error;
            }
        }

        async function readWritten(key, locked, lease, value) {
            await lease?.check();
            const actual = await readStorage(key);
            if (locked || !sameValue(actual, value)) return actual;
            // 不同任务中的两笔写入可能都在首次核对时命中。
            await new Promise(resolve => setTimeout(resolve, 0));
            return readStorage(key);
        }

        async function verifyWrite(key, locked, lease, attempt, head) {
            try {
                const actual = await readWritten(key, locked, lease, attempt.value);
                const latest = await readCommit(key, lease);
                await lease?.check();
                return sameValue(actual, attempt.value) && latest?.id === head.id && (latest?.seq ?? 0) === head.seq;
            } catch (error) {
                // 主键已结束，快照尚未发出。回读失败可以释放本次预留，仍向调用方报告失败。
                if (error !== lostLease) await retire(key, lease, attempt.id);
                throw error;
            }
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
                    await retire(key, lease, stale?.id);
                    if (head.deleted && current === undefined && stale) await clearHistory(key, lease, head);
                    return saved(current);
                }
                // 墓碑拒绝旧进度时 updater 返回 undefined，仍要修正已经被迟写覆盖的主键。
                const value = skip ? current : next === deleted ? undefined : next;
                if (isCredential(key)) {
                    await saveCredential(key, value, head, locked, lease);
                    return saved(value);
                }
                // 写后发生漂移，远端可能已合入本次操作。只确认完整值，不重复业务写入。
                stale = await write(key, value, head, lease, stale, { alreadyMerged });
                if (await verifyWrite(key, locked, lease, stale, head)) {
                    const committed = { seq: stale.reserved, id: stale.id, at: Date.now() };
                    if (value === undefined) committed.deleted = true;
                    else committed.value = value;
                    await saveMeta(key, 'commit', committed, lease);
                    await lease?.check();
                    // 管理器保存快照期间，未使用同一把锁的写入仍可能将主键退回原值。
                    let after = await read();
                    if (after.head.id === committed.id && !sameValue(after.raw, value) && sameValue(after.raw, raw)) {
                        stale = await write(key, value, after.head, lease, stale, { restore: true });
                        await lease?.check();
                        after = await read();
                    }
                    if (after.head.id === committed.id && sameValue(after.raw, value)) {
                        if (committed.deleted) await clearHistory(key, lease, after.head);
                        return saved(value);
                    }
                }
                state = await read();
            }
            await retire(key, lease, stale?.id);
            notify(key, state.current);
            throw new Error('GM write conflict');
        }

        function transaction(key, locked, updater, saved, refreshBefore = [], late) {
            const run = (lease, stale = late) => mergeAndCommit(key, locked, updater, saved, refreshBefore, lease, stale);
            return locked ? run() : withLease(key, run);
        }

        function setValue(key, value) {
            revisions.set(key, Symbol());
            if (value === deleted) {
                previews.delete(key);
                gmValues.delete(key);
            } else gmValues.set(key, value);
            const saved = actual => {
                // 排在删除之前的 updateValue 可能已重新填充缓存。只让队尾确认最终值。
                if (keyQueues.get(key) !== task) return;
                if (isCredential(key)) return notifyCredential(key, actual);
                if (value === deleted) {
                    revisions.set(key, Symbol());
                    gmValues.delete(key);
                } else remember(key, actual);
            };
            const task = persist(key, locked => locked || capabilities.storage === 'async'
                ? transaction(key, locked, () => value, saved)
                : writeDirect(key, value));
            if (task === true && value === deleted && isCredential(key)) notifyCredential(key, undefined);
            return task;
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
                    return then(writeDirect(key, value), () => then(read(), actual => {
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

    // 设置面板、旧配置迁移与阅读器共用数值边界，空输入不等于零间距。
    const ReaderSettings = {
        scale: { min: 40, max: 160, initial: 100 },
        gap: { min: 0, max: 80, initial: 10 },
        speed: { min: 10, max: 600, initial: 80 },
        preload: { min: 0, max: 15, initial: null },
        concurrency: { min: 0, max: 6, initial: 0 },
        step: { min: 40, max: 100, step: 5, initial: 90 },
        backgrounds: { dark: '#0e0e10', black: '#000000', warm: '#1a1815', gray: '#222428' },

        number(name, value) {
            const { min, max, initial, step = 1 } = this[name];
            if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return initial;
            const n = Number(value);
            return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n / step) * step)) : initial;
        },

        normalize(raw) {
            const width = Number(raw.readingModeImageMaxWidth);
            const legacyScale = width > 0 ? width * 100 / READING_MODE_BASE_WIDTH : undefined;
            return {
                readingModePreloadAhead: this.number('preload', raw.readingModePreloadAhead),
                readingModeImageConcurrency: this.number('concurrency', raw.readingModeImageConcurrency),
                readingModeBackground: typeof raw.readingModeBackground === 'string' && Object.hasOwn(this.backgrounds, raw.readingModeBackground)
                    ? raw.readingModeBackground : 'dark',
                readingModeShowCornerPage: raw.readingModeShowCornerPage === true,
                readingModeScrollStepPercent: this.number('step', raw.readingModeScrollStepPercent),
                readingModeImageScalePercent: this.number('scale', raw.readingModeImageScalePercent ?? legacyScale),
                readingModeImageGap: this.number('gap', raw.readingModeImageGap),
                readingModeFitMode: raw.readingModeFitMode === 'height' ? 'height' : 'width',
                readingModeAutoScrollSpeed: this.number('speed', raw.readingModeAutoScrollSpeed)
            };
        }
    };

    function readingPreloadCount(mobile, value) {
        return ReaderSettings.number('preload', value) ?? (mobile ? 2 : 3);
    }

    function nearbyReadingOffsets(mobile, value) {
        const count = readingPreloadCount(mobile, value);
        if (!count) return [0];
        const offsets = [0, 1, -1];
        for (let i = 2; i <= count; i++) offsets.push(i);
        return offsets;
    }

    // 只读取二分查找涉及的页面位置，长卷轴无需逐页扫描。
    function findReadingPage(pages, scrollTop, clientHeight, scrollHeight) {
        if (scrollTop <= 0 || pages.length <= 1) return 1;
        if (scrollTop + clientHeight >= scrollHeight - 1) return pages.length;
        let low = 0;
        let high = pages.length - 1;
        while (low < high) {
            const mid = Math.ceil((low + high) / 2);
            const advance = Math.min(clientHeight / 3, pages[mid - 1].offsetHeight / 2);
            if (pages[mid].offsetTop <= scrollTop + advance) low = mid;
            else high = mid - 1;
        }
        return low + 1;
    }

    // ===== 1. 脚本头与全局常量 =====
    // 词库主源：EhTagTranslation 官方发布的单文件 db.text.json（纯文本），sha 文件用于判断是否有更新；
    // 运行时解析为 nhentai 命名空间。旧 abilatte/nhentaiTags 仅作主源失败时的兜底镜像。
    const EHTAG_RELEASE_BASE = 'https://raw.githubusercontent.com/EhTagTranslation/DatabaseReleases/master';
    const EHTAG_RELEASE_DB_URL = `${EHTAG_RELEASE_BASE}/db.text.json`;
    const EHTAG_RELEASE_SHA_URL = `${EHTAG_RELEASE_BASE}/sha`;
    const LEGACY_TAG_REPO_BASE = 'https://raw.githubusercontent.com/abilatte/nhentaiTags/main';
    // 升版本：强制重拉词库，应用 gender 冲突合并策略。
    const DB_VERSION = 7;
    // nhentai 的 tag 无 male/female 命名空间；EhTag 同名英文条冲突时按优先级取一。
    // female 优先于 male，避免 mesugaki 等被「雄*」覆盖成错误译名。
    const EHTAG_TAG_FILE_PRIORITY = {
        female: 100,
        mixed: 80,
        other: 70,
        location: 60,
        male: 40
    };
    // release 中的 EhTag 命名空间 → nhentai 命名空间；未列出的（rows、reclass、cosplayer 等）忽略。
    const EHTAG_RELEASE_NAMESPACES = {
        artist: { ns: 'artist' },
        group: { ns: 'group' },
        character: { ns: 'character' },
        parody: { ns: 'parody' },
        language: { ns: 'language' },
        male: { ns: 'tag', priority: EHTAG_TAG_FILE_PRIORITY.male },
        location: { ns: 'tag', priority: EHTAG_TAG_FILE_PRIORITY.location },
        other: { ns: 'tag', priority: EHTAG_TAG_FILE_PRIORITY.other },
        mixed: { ns: 'tag', priority: EHTAG_TAG_FILE_PRIORITY.mixed },
        female: { ns: 'tag', priority: EHTAG_TAG_FILE_PRIORITY.female }
    };
    const LEGACY_TAG_DB_SOURCES = [
        { ns: 'artist', urls: [`${LEGACY_TAG_REPO_BASE}/Artists_all.md`] },
        { ns: 'group', urls: [`${LEGACY_TAG_REPO_BASE}/Groups_all.md`] },
        { ns: 'character', urls: [`${LEGACY_TAG_REPO_BASE}/Characters_all.md`] },
        { ns: 'parody', urls: [`${LEGACY_TAG_REPO_BASE}/Parodies_all.md`] },
        { ns: 'language', urls: [`${LEGACY_TAG_REPO_BASE}/Languages_all.md`] },
        { ns: 'tag', urls: [`${LEGACY_TAG_REPO_BASE}/Tags_all.md`] }
    ];

    const NS_PLURAL_MAP = {
        'tag': 'tags',
        'artist': 'artists',
        'group': 'groups',
        'parody': 'parodies',
        'character': 'characters',
        'language': 'languages'
    };

    const LANG_IDS = {
        ALL: '0',
        CHINESE: '29963',
        ENGLISH: '12227',
        JAPANESE: '6346'
    };

    const LANG_LABELS = {
        '29963': 'CN',
        '12227': 'EN',
        '6346': 'JP'
    };

    const API_ENDPOINTS = {
        galleryV2: (id) => `/api/v2/galleries/${id}`,
        legacyGallery: (id) => `/api/gallery/${id}`,
        popularGalleries: '/api/v2/galleries/popular',
        cdnConfig: '/api/v2/cdn',
        blacklist: '/api/v2/blacklist',
        blacklistIds: '/api/v2/blacklist/ids'
    };

    const LANG_CLASS_MAP = {
        [LANG_IDS.CHINESE]: ['lang-cn'],
        [LANG_IDS.ENGLISH]: ['lang-gb', 'lang-en'],
        [LANG_IDS.JAPANESE]: ['lang-jp']
    };

    const GALLERY_SELECTORS = {
        gallery: '.gallery',
        coverLink: 'a.cover',
        coverImage: 'a.cover img',
        listContainer: '.index-container, #favcontainer, .gallery-grid',
        pagination: '.pagination, section.pagination',
        dynamicRoot: '.gallery, a.cover, .index-container, #content',
        uninitializedGallery: '.gallery:not([data-init])'
    };

    const GALLERY_STATE_CLASSES = {
        hidden: 'nh-helper-hidden',
        blacklisted: 'nh-site-blacklisted',
        previewing: 'is-previewing'
    };

    const TOKEN_REGEX = /(-?)([a-zA-Z0-9_]+):("[^"]*"|[^"\s]+)|(-?"[^"]*"|[^"\s]+)/g;
    const EXT_MAP = { 'j': 'jpg', 'p': 'png', 'g': 'gif', 'w': 'webp' };

    // ===== 2. 配置与文案字典 =====
    const READING_MODE_LAYOUT_PRESET_V2_KEY = 'nh_reading_mode_layout_preset_v2';
    const READING_MODE_BASE_WIDTH = 1360;

    const DEFAULT_CONFIG = {
        enableTranslation: true,
        enableSuggestions: true,
        searchSuggestionMode: 'auto',
        enableQuickTags: true,
        showPageSettingsButton: true,
        showLangDropDown: true,
        showPageNumbers: true,
        previewMode: 'click',
        enableHoverPreview: false,
        enablePopupHoverPreview: false,
        popupHoverPreviewImageScalePercent: 100,
        popupHoverPreviewPosition: 'auto',
        enableReadingMode: true,
        readingModeImageScalePercent: ReaderSettings.scale.initial,
        readingModeImageGap: ReaderSettings.gap.initial,
        readingModeFitMode: 'width',
        readingModeAutoScrollSpeed: ReaderSettings.speed.initial,
        readingModePreloadAhead: ReaderSettings.preload.initial,
        readingModeImageConcurrency: ReaderSettings.concurrency.initial,
        readingModeBackground: 'dark',
        readingModeShowCornerPage: false,
        readingModeScrollStepPercent: ReaderSettings.step.initial,
        enableInfiniteScroll: true,
        enableFullBlacklistHide: true,
        enableDetailQuickBlacklist: true,
        enableUserSettingsBlacklistFilter: true,
        showDevPanel: false,
        enableMetaPersistentCache: true,
        disableAutoDbUpdate: true,
        apiKey: '',
        apiKeyTestStatus: '',
        apiKeyTestedAt: 0,
        translationMode: 'append',
        uploadTimeDisplayMode: 'combined',
        langFilter: [],
        updateInterval: 7 * 24 * 60 * 60 * 1000,
        settingsLanguage: 'zh',
        quickTagsSettings: {
            'parodies': true,
            'characters': true,
            'tags': true,
            'artists': true,
            'groups': true,
            'languages': true,
            'pages': true
        }
    };

    function normalizePreviewMode(raw) {
        if (['click', 'inline', 'hover', 'off'].includes(raw.previewMode)) return raw.previewMode;
        if (raw.enableHoverPreview === false) return 'off';
        if (raw.enablePopupHoverPreview === true) return 'hover';
        return 'enableHoverPreview' in raw || 'enablePopupHoverPreview' in raw ? 'inline' : 'click';
    }

    function normalizeLanguageFilter(raw) {
        const values = Array.isArray(raw) ? raw : [raw];
        const ids = values.filter(value => typeof value === 'string' || typeof value === 'number').map(String);
        if (ids.includes(LANG_IDS.ALL)) return [];
        return [...new Set(ids.filter(id => Object.hasOwn(LANG_LABELS, id)))];
    }

    const API_CREDENTIALS_KEY = 'nh_api_credentials_v1';
    const API_CLEARED_KEY = 'nh_api_credentials_cleared_v1';
    const API_LEGACY_KEY = 'nh_api_credentials_legacy_v1';
    const API_TEST_KEY = 'nh_api_credentials_test_v1';
    const CREDENTIAL_KEYS = [API_CREDENTIALS_KEY, API_CLEARED_KEY, API_LEGACY_KEY, API_TEST_KEY];
    const CREDENTIAL_FIELDS = ['apiKey', 'apiKeyTestStatus', 'apiKeyTestedAt'];

    function parseSettingsRecord(raw) {
        const record = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('Invalid GM record');
        return { ...record };
    }

    function credentialsOf(settings) {
        return Object.fromEntries(CREDENTIAL_FIELDS.map(key => [key, settings[key] ?? DEFAULT_CONFIG[key]]));
    }

    function parseCredentials(raw) {
        if (raw == null || raw === '') return null;
        const record = parseSettingsRecord(raw);
        if (Object.keys(record).length === 0) return null;
        if (typeof record.apiKey !== 'string') throw new Error('Invalid credentials');
        return { ...credentialsOf(record), source: record.source, updatedAt: Number(record.updatedAt) || 0 };
    }

    function parseClearedAt(raw) {
        if (raw === undefined) return 0;
        const time = Number(parseSettingsRecord(raw).clearedAt);
        if (!Number.isSafeInteger(time) || time < 0) throw new Error('Invalid credential tombstone');
        return time;
    }

    function isCleared(record, clearedAt) {
        // 没有清除记录时，仍允许首次迁移的零时间戳和旧版凭据。
        return clearedAt > 0 && (!record || record.source === 'legacy' || record.updatedAt <= clearedAt);
    }

    const Config = {
        settings: {},
        get baseline() { return this.committedSettings; },
        dirty: new Set(),
        deferredKeys: new Set(),
        credentialTime: 0,
        clearedAt: 0,
        readClearedAt() {
            const raw = GMCompat.getValue(API_CLEARED_KEY);
            if (GMCompat.hasReadError(API_CLEARED_KEY)) throw new Error('Credential tombstone unavailable');
            this.clearedAt = Math.max(this.clearedAt, parseClearedAt(raw));
            return this.clearedAt;
        },
        readCredentials() {
            const raw = GMCompat.getValue(API_CREDENTIALS_KEY);
            try {
                const clearedAt = this.readClearedAt();
                if (GMCompat.hasReadError(API_CREDENTIALS_KEY)) return { readable: false };
                let record;
                if (raw !== undefined) {
                    record = parseCredentials(raw);
                    if (!record || record.updatedAt <= clearedAt || isCleared(record, clearedAt)) {
                        return { readable: true, record: null };
                    }
                } else {
                    if (clearedAt) return { readable: true, record: null };
                    const legacy = GMCompat.getValue(API_LEGACY_KEY);
                    if (GMCompat.hasReadError(API_LEGACY_KEY)) return { readable: false };
                    if (legacy === undefined) return { readable: true, missing: true };
                    record = parseCredentials(legacy);
                }
                // 测试状态按凭据版本关联，状态损坏不影响凭据读取。
                if (record?.apiKey) {
                    try {
                        const test = parseSettingsRecord(GMCompat.getValue(API_TEST_KEY, '{}'));
                        if (test.updatedAt === record.updatedAt) {
                            record.apiKeyTestStatus = test.apiKeyTestStatus;
                            record.apiKeyTestedAt = test.apiKeyTestedAt;
                        }
                    } catch { /* 保留原状态 */ }
                }
                return { readable: true, record };
            } catch {
                return { readable: false };
            }
        },
        syncCredentials() {
            const { record, missing } = this.readCredentials();
            if (missing) return;
            this.credentialTime = Math.max(this.credentialTime, record?.updatedAt || 0, this.clearedAt);
            Object.assign(this.settings, credentialsOf(record || DEFAULT_CONFIG));
        },
        refreshCredentials() {
            return GMCompat.refreshValues(CREDENTIAL_KEYS);
        },
        notifyCredentialsChange(previousKey) {
            if (this.settings.apiKey === previousKey) return;
            this.onCredentialsChange?.();
            // 事件只表示凭据已变化，绝不向页面传递 Key。
            if (typeof Event === 'function') window.dispatchEvent?.(new Event('nhentai:credentials-change'));
        },
        snapshot() {
            const values = { ...this.settings };
            CREDENTIAL_FIELDS.forEach(key => delete values[key]);
            return JSON.parse(JSON.stringify(values));
        },
        normalizeSettings(raw) {
            return this.normalize(parseSettingsRecord(raw));
        },
        load() {
            this.dirty.clear();
            this.deferredKeys.clear();
            let parsed;
            const { record: credentials, missing, readable } = this.readCredentials();
            this.credentialTime = Math.max(credentials?.updatedAt || 0, this.clearedAt);
            try {
                parsed = parseSettingsRecord(GMCompat.getValue('user_settings', '{}'));
            } catch {
                this.settings = this.normalize(credentialsOf(credentials || DEFAULT_CONFIG));
                this.committedSettings = this.snapshot();
                return;
            }
            // 独立记录即使已清空也优先，避免旧标签页或中断的迁移复活已删除的 Key。
            const fallback = missing ? parsed : DEFAULT_CONFIG;
            this.settings = this.normalize({ ...parsed, ...credentialsOf(credentials ?? fallback) });
            this.committedSettings = this.snapshot();
            if (GMCompat.hasReadError('user_settings')) return;
            const legacy = CREDENTIAL_FIELDS.some(key => key in parsed);
            if (legacy && !readable) return;
            if (legacy) {
                if (missing) {
                    const initial = { ...credentialsOf(this.settings), source: 'legacy', updatedAt: 0 };
                    // 无锁时即使迁移迟到，也只能写入低优先级的旧凭据。
                    GMCompat.updateValue(API_LEGACY_KEY, current => {
                        if (current !== undefined) return undefined;
                        return JSON.stringify(initial);
                    }, { refreshAfter: CREDENTIAL_KEYS });
                }
                this.save(true);
            }
            const parsedReadingModeWidth = Number(parsed.readingModeImageMaxWidth);
            const parsedReadingModeGap = Number(parsed.readingModeImageGap);
            const shouldAutoTuneReadingModeLayout =
                !GMCompat.getValue(READING_MODE_LAYOUT_PRESET_V2_KEY, false) &&
                !GMCompat.hasReadError(READING_MODE_LAYOUT_PRESET_V2_KEY) &&
                parsed.readingModeImageScalePercent == null &&
                (!Number.isFinite(parsedReadingModeWidth) || parsedReadingModeWidth === 1120) &&
                (!Number.isFinite(parsedReadingModeGap) || parsedReadingModeGap === 18);
            if (shouldAutoTuneReadingModeLayout) {
                this.setMany({
                    readingModeImageScalePercent: ReaderSettings.scale.initial,
                    readingModeImageGap: ReaderSettings.gap.initial
                });
                GMCompat.setValue(READING_MODE_LAYOUT_PRESET_V2_KEY, true);
            }
        },
        normalize(parsed) {
            const previewMode = normalizePreviewMode(parsed);
            const settings = {
                ...DEFAULT_CONFIG,
                ...parsed,
                settingsLanguage: parsed.settingsLanguage === 'en' ? 'en' : 'zh',
                previewMode,
                enableHoverPreview: ['inline', 'hover'].includes(previewMode),
                enablePopupHoverPreview: previewMode === 'hover'
            };
            settings.quickTagsSettings = { ...DEFAULT_CONFIG.quickTagsSettings };
            for (const key of Object.keys(settings.quickTagsSettings)) {
                const value = parsed.quickTagsSettings?.[key];
                if (typeof value === 'boolean') settings.quickTagsSettings[key] = value;
            }
            if (!['append', 'replace', 'clean', 'original'].includes(settings.translationMode)) {
                settings.translationMode = DEFAULT_CONFIG.translationMode;
            }
            if (!['relative', 'absolute', 'combined'].includes(settings.uploadTimeDisplayMode)) {
                settings.uploadTimeDisplayMode = DEFAULT_CONFIG.uploadTimeDisplayMode;
            }
            if (!['auto', 'helper', 'off'].includes(settings.searchSuggestionMode)) {
                settings.searchSuggestionMode = DEFAULT_CONFIG.searchSuggestionMode;
            }

            // 导航会就地修改选项，避免污染默认数组，也避免重复 ID 误触发“显示全部”。
            settings.langFilter = normalizeLanguageFilter(settings.langFilter);
            if (typeof settings.enableMetaPersistentCache !== 'boolean') {
                settings.enableMetaPersistentCache = DEFAULT_CONFIG.enableMetaPersistentCache;
            }
            if (typeof settings.apiKey !== 'string') {
                settings.apiKey = '';
            }
            settings.apiKey = settings.apiKey.trim();
            if (!['success', 'failure'].includes(settings.apiKeyTestStatus)) {
                settings.apiKeyTestStatus = '';
            }
            if (!Number.isFinite(Number(settings.apiKeyTestedAt))) {
                settings.apiKeyTestedAt = 0;
            }

            if (parsed.popupHoverPreviewImageScalePercent == null || !Number.isFinite(Number(parsed.popupHoverPreviewImageScalePercent))) {
                const popupWidthRaw = Number(parsed.popupHoverPreviewWidth);
                if (Number.isFinite(popupWidthRaw) && popupWidthRaw > 0) {
                    if (popupWidthRaw > 100) {
                        const viewportWidth = Math.max(window.innerWidth || 0, 1024);
                        settings.popupHoverPreviewImageScalePercent = Math.round((popupWidthRaw / viewportWidth) / 0.34 * 100);
                    } else {
                        settings.popupHoverPreviewImageScalePercent = Math.round((popupWidthRaw / 34) * 100);
                    }
                } else {
                    settings.popupHoverPreviewImageScalePercent = 100;
                }
            }
            settings.popupHoverPreviewImageScalePercent = Math.max(60, Math.min(160, Number(settings.popupHoverPreviewImageScalePercent) || 100));
            if (!['auto', 'top', 'right', 'left'].includes(settings.popupHoverPreviewPosition)) {
                settings.popupHoverPreviewPosition = 'auto';
            }
            // 先读取原始字段，避免 DEFAULT_CONFIG 的默认比例覆盖旧版像素宽度。
            Object.assign(settings, ReaderSettings.normalize(parsed));
            return settings;
        },
        saveTimer: null,
        async save(cleanLegacy = false, keys = null) {
            if (!keys && this.saveTimer) {
                clearTimeout(this.saveTimer);
                this.saveTimer = null;
                this.deferredKeys.clear();
            }
            // 兼容先直接改 settings 再 save()，同时冻结本次写入的数组和嵌套对象。
            const values = this.snapshot();
            for (const key of Object.keys(values)) {
                if (JSON.stringify(values[key]) !== JSON.stringify(this.baseline[key])) this.dirty.add(key);
            }
            const baseline = this.baseline;
            // 单次操作只落盘自己的字段，避免顺带提交另一次失败的导入或设置草稿。
            const patch = Object.fromEntries([...(keys ?? this.dirty)].map(key => [key, values[key]]));
            if (!cleanLegacy && !Object.keys(patch).length) return GMCompat.flush();
            GMCompat.updateValue('user_settings', raw => {
                const latest = parseSettingsRecord(raw ?? '{}');
                if (CREDENTIAL_FIELDS.some(key => key in latest)) {
                    // 队列里凭据写入成功后才会更新缓存。失败时保留唯一的旧副本。
                    const { readable, record } = this.readCredentials();
                    if (!readable || (!record && !this.clearedAt)) {
                        throw new Error('Credentials migration incomplete');
                    }
                    CREDENTIAL_FIELDS.forEach(key => delete latest[key]);
                }
                return JSON.stringify({ ...latest, ...patch });
            });
            if (!await GMCompat.flush()) return false;
            if (baseline === this.baseline) {
                for (const [key, value] of Object.entries(patch)) {
                    baseline[key] = value;
                    if (JSON.stringify(this.settings[key]) === JSON.stringify(value)) this.dirty.delete(key);
                }
            }
            return true;
        },
        // 高频调整（如 Ctrl+滚轮缩放）先改内存值，停止操作后再落盘一次。
        setDeferred(key, val, delay = 400) {
            if (CREDENTIAL_FIELDS.includes(key)) return this.set(key, val);
            this.settings[key] = val;
            this.dirty.add(key);
            this.deferredKeys.add(key);
            clearTimeout(this.saveTimer);
            this.saveTimer = setTimeout(() => this.flush(), delay);
        },
        // 有待落盘的延迟写入时立即写入（离开页面、退出阅读时调用）。
        flush() {
            if (!this.saveTimer) return;
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
            const keys = this.deferredKeys;
            this.deferredKeys = new Set();
            return this.save(false, keys);
        },
        get(key) {
            if (CREDENTIAL_FIELDS.includes(key) && GMCompat.capabilities.storage === 'sync') this.syncCredentials();
            return this.settings[key];
        },
        set(key, val) {
            return this.setMany({ [key]: val });
        },
        rollbackDraft(draft) {
            // 只回滚本弹窗仍未提交的值。其他模块随后写入的值和独立凭据不受影响。
            const committed = JSON.parse(JSON.stringify(this.committedSettings));
            for (const [key, value] of draft) {
                if (!this.dirty.has(key) || JSON.stringify(this.settings[key]) !== value) continue;
                this.settings[key] = committed[key];
                this.dirty.delete(key);
            }
            draft.clear();
        },
        setMany(patch, draft = null) {
            const raw = { ...this.settings, ...patch };
            if (!('previewMode' in patch) && ['enableHoverPreview', 'enablePopupHoverPreview']
                .some(key => key in patch && patch[key] !== this.settings[key])) {
                delete raw.previewMode;
            }
            const previous = this.settings;
            this.settings = this.normalize(raw);
            const keys = new Set(Object.keys(patch).filter(key => !CREDENTIAL_FIELDS.includes(key)));
            if (['previewMode', 'enableHoverPreview', 'enablePopupHoverPreview'].some(key => key in patch)) {
                keys.add('previewMode').add('enableHoverPreview').add('enablePopupHoverPreview');
            }
            keys.forEach(key => {
                this.dirty.add(key);
                draft?.set(key, JSON.stringify(this.settings[key]));
            });
            if (CREDENTIAL_FIELDS.some(key => key in patch)) this.saveCredentials(patch, previous);
            return this.save(false, keys);
        },
        saveCredentials(patch, previous) {
            const replacing = 'apiKey' in patch;
            // setMany 已经替换 settings，本页同步写入的监听回调也只能看到新值。
            const previousKey = previous.apiKey;
            if (replacing && previousKey !== this.settings.apiKey) {
                if (!('apiKeyTestStatus' in patch)) this.settings.apiKeyTestStatus = '';
                if (!('apiKeyTestedAt' in patch)) this.settings.apiKeyTestedAt = 0;
            }
            const next = credentialsOf(this.settings.apiKey ? this.settings : DEFAULT_CONFIG);
            next.updatedAt = Math.max(Date.now(), this.credentialTime + 1);
            const clearing = replacing && !next.apiKey;
            const revision = this.credentialRevision = Symbol();
            let cleared = false;
            const result = !replacing ? GMCompat.updateValue(API_TEST_KEY, () => {
                const { record } = this.readCredentials();
                if (!next.apiKey || record?.apiKey !== next.apiKey) return undefined;
                return JSON.stringify({ updatedAt: record.updatedAt,
                    apiKeyTestStatus: next.apiKeyTestStatus, apiKeyTestedAt: next.apiKeyTestedAt });
            }, { refreshBefore: CREDENTIAL_KEYS }) : GMCompat.updateValue(API_CREDENTIALS_KEY, current => {
                const clearedAt = this.readClearedAt();
                const latest = parseCredentials(current);
                next.updatedAt = Math.max(next.updatedAt, clearedAt + 1);
                if (clearing) next.updatedAt = Math.max(next.updatedAt, (latest?.updatedAt || 0) + 1);
                else {
                    if (latest && !isCleared(latest, clearedAt) && (latest.updatedAt > next.updatedAt
                        || (latest.updatedAt === next.updatedAt && !latest.apiKey))) return undefined;
                    next.source = 'explicit';
                }
                return JSON.stringify(next);
            }, { refreshBefore: [API_CLEARED_KEY], optimistic: true });
            const pending = typeof result?.then === 'function';
            const reconcile = ok => {
                cleared = clearing && ok;
                if (ok || this.credentialRevision !== revision || GMCompat.capabilities.storage === 'memory') return;
                const pendingKey = this.settings.apiKey;
                Object.assign(this.settings, credentialsOf(previous));
                this.syncCredentials();
                if (pending) this.notifyCredentialsChange(pendingKey);
            };
            if (pending) result.then(reconcile);
            else reconcile(result);
            if (replacing) this.notifyCredentialsChange(previousKey);
            if (clearing) {
                // 同页串行队列在空凭据写入成功后才更新独立墓碑，迁移永远不会写这个键。
                GMCompat.updateValue(API_CLEARED_KEY, current => {
                    if (!cleared) return undefined;
                    const clearedAt = Math.max(next.updatedAt, parseClearedAt(current) + 1);
                    return JSON.stringify({ clearedAt });
                });
            }
        }
    };
    Config.settings = Config.normalize({});
    Config.committedSettings = Config.snapshot();
    GMCompat.watchValues(CREDENTIAL_KEYS, () => {
        const previousKey = Config.settings.apiKey;
        Config.syncCredentials();
        Config.notifyCredentialsChange(previousKey);
    });
    window.addEventListener('pagehide', () => Config.flush());

    const Dict = {
        Nav: {
            "Login": "登录",
            "Sign in": "登录",
            "Sign In": "登录",
            "Register": "注册",
            "Log out": "注销",
            "Log Out": "注销",
            "Profile": "个人资料",
            "Settings": "设置",
            "Favorites": "收藏",
            "New Uploads": "最新上传",
            "Popular Now": "当前热门",
            "Uploaded": "上传时间",
            "Popular": "热门",
            "Community": "社区",
            "Taxonomy": "标签分类",
            "GTS Backlog": "待审标签"
        },
        Meta: {
            "Title": "标题",
            "Artists": "作者",
            "Artist": "作者",
            "Tags": "标签",
            "Tag": "标签",
            "tags": "标签",
            "Languages": "语言",
            "Language": "语言",
            "Pages": "页数",
            "Groups": "社团",
            "Group": "社团",
            "Categories": "分类",
            "Parodies": "原作",
            "Parody": "原作",
            "Characters": "角色",
            "Character": "角色",
            "Uploaded": "上传时间",
            "Info": "介绍信息",
            "Blacklist": "黑名单",
            "Joined": "注册时间",
            "Username": "用户名",
            "Email": "邮箱",
            "Avatar": "头像",
            "avatar": "头像",
            "About": "关于",
            "Theme": "主题"
        },
        Action: {
            "Favorite": "收藏",
            "Unfavorite": "取消收藏",
            "Download": "下载",
            "Remove": "移除",
            "Confirm": "确认",
            "Save": "保存",
            "Delete Account": "删除账号",
            "Submit": "提交",
            "Cancel": "取消",
            "Sort by": "排序方式",
            "Reset": "重置",
            "Apply": "应用",
            "Show All": "显示全部",
            "Show More": "显示更多",
        "Post New Comment": "发布新评论"
        ,"No comments yet. Be the first to comment!": "还没有评论，来成为第一个评论的人吧！"
        },
        General: {
            "today": "今天",
            "week": "本周",
            "month": "本月",
            "all time": "全部时间",
            "Recent": "最新的",
            "Newest First": "最新优先",
            "Tags": "标签",
            "Artists": "作者",
            "Characters": "角色",
            "Parodies": "原作",
            "Groups": "社团",
            "A-Z": "A-Z",
            "Old Password": "旧密码",
            "New Password": "新密码",
            "Forgot password?": "忘记密码？",
            "Random": "随机",
            "Doujinshi": "同人志",
            "Manga": "漫画",
            "Artist CG": "画师CG",
            "Game CG": "游戏CG",
            "Western": "西方",
            "Non-H": "一般向",
            "Image Set": "图集",
            "Cosplay": "Cosplay",
            "Asian Porn": "亚洲色情",
            "Misc": "杂项",
            "Popular": "热门",
            "Popular:": "热门：",
            "Tag": "标签",
            "Artist": "作者",
            "Character": "角色",
            "Parody": "原作",
            "Group": "社团",
            "Language": "语言",
            "Category": "分类",
            "Black": "黑色",
            "Blue": "蓝色",
            "Light": "浅色",
            "Pending": "待定",
            "pending": "待定"
        },
        SiteUI: {
            "Username": "用户名",
            "Email": "邮箱",
            "Avatar": "头像",
            "About": "介绍",
            "Favorite Tags": "喜欢的标签",
            "Theme": "主题",
            "Old Password": "旧密码",
            "New Password": "新密码",
            "Save Settings": "保存设置",
            "Delete Account": "删除账号",
            "Light": "浅色",
            "Dark": "黑色",
            "Blue": "蓝色",
        "Username (or Email)": "用户名 (或邮箱)",
        "Username or Email": "用户名或邮箱",
        "Password": "密码",
        "Confirm Password": "确认密码",
        "Login": "登录",
        "Register": "注册",
        "Reset it": "立即重置",
        "Don't have an account?": "还没有账户？",
        "Already have an account?": "已有账号？",
        "Forgot your password?": "忘记密码了？",
        "Abandon all hope, ye who enter here": "进入此地者，请抛弃一切希望",
        "Remember me": "记住我",
            "Lost password?": "忘记密码？",
            "Download Torrent": "下载种子",
            "Show all": "显示全部",
            "More like this": "相似推荐",
            "More Like This": "相似推荐",
            "Save this search": "保存此搜索",
            "☆ Save this search": "☆ 保存此搜索",
            "★ Saved": "★ 已保存",
            "Saved searches": "已保存的搜索",
            "Recent searches": "最近搜索",
            "Search for": "搜索",
            "Search title text": "搜索标题文本",
            "Search Japanese title": "搜索日文标题",
            "Name (optional)": "名称（选填）",
            "Leave blank to use the query": "留空则使用搜索词本身",
            "You need to log in to add favorites": "登录后才能添加收藏",
            "You need to log in to download": "登录后才能下载",
            "Log in to vote": "登录后参与投票",
            "help shape this gallery's tags": "协助完善本画廊的标签",
            "You're leaving nhentai": "即将离开 nhentai",
            "Open in new tab": "在新标签页打开",
            "Are you sure you want to log out?": "真的要注销吗？",
            "No, take me back": "不，回到之前的页面",
            "No, take me back.": "不，回到之前的页面。",
            "Recent Favorites": "最近收藏",
            "Recent Comments": "最近评论",
            "View Profile": "查看资料",
            "Profile & Security": "资料与安全",
            "Change Avatar": "更换头像",
            "Change Password": "修改密码",
        "Remove avatar": "移除头像",
        "Delete my account": "删除我的账户",
        "You're about to delete your account. This cannot be undone.": "你即将删除你的账户。此操作无法撤销。",
        "Enter your password": "输入你的密码",
        "Enter your username to confirm": "输入你的用户名以确认",
        "Take me away": "带我离开这里",
            "Save": "保存",
            "Danger Zone": "危险区域",
            "Blacklist Tags": "黑名单标签",
        "API Keys": "API 密钥",
        "Key Name": "密钥名称",
        "Sessions": "会话",
            "Search tags to add...": "搜索要添加的标签...",
            "e.g. nakadashi": "例如：nakadashi",
            "e.g. My Script": "例如：我的脚本",
            "Optional — tell us about your project": "选填：介绍一下你的项目",
            "We're curious — what are you building?": "我们很好奇：你在构建什么？",
            "Create Key": "创建密钥",
            "API Documentation": "API 文档",
            "No API keys yet.": "还没有 API 密钥。",
            "Revoke": "撤销",
            "Revoke All Sessions": "撤销全部会话",
            "Current": "当前",
            "Signed in": "登录于",
            "Expires": "过期于"
        },
        // 仅用于 <label> 内文本：同一英文在表单标签与按钮中含义不同（密码表单的 "Confirm" vs 确认按钮）。
        Label: {
            "Confirm": "确认密码"
        }
    };

    const uiTranslations = {
        ...Dict.Nav,
        ...Dict.Meta,
        ...Dict.Action,
        ...Dict.General,
        ...Dict.SiteUI
    };

    function getUITranslation(text, element = null) {
        if (element?.closest?.('label') && Dict.Label[text]) return Dict.Label[text];
        return uiTranslations[text];
    }

    const mapTagHeaders = {
        'Parodies': 'parody',
        '原作': 'parody',
        'Characters': 'character',
        '角色': 'character',
        'Tags': 'tag',
        '标签': 'tag',
        'Artists': 'artist',
        '作者': 'artist',
        '艺术家': 'artist',
        'Groups': 'group',
        '社团': 'group',
        'Languages': 'language',
        '语言': 'language',
        'Categories': 'tag',
        '分类': 'tag',
        'Pages': 'pages',
        '页数': 'pages'
    };

    const mapMenu = {
        'Random': '随机',
        'Tags': '标签',
        'Artists': '作者',
        'Characters': '角色',
        'Parodies': '原作',
        'Groups': '社团',
        'Info': '关于',
        'Favorites': '收藏',
        'Log out': '注销',
        'Sign in': '登录',
        'Register': '注册',
        'Community': '社区',
        'Taxonomy': '标签分类',
        'GTS Backlog': '待审标签'
    };

    const specialTagValueTranslations = {
        'translated': '已翻译',
        'chinese': '中文',
        'english': '英文',
        'japanese': '日文',
        'doujinshi': '同人志',
        'manga': '漫画',
        'artist cg': '画师CG',
        'game cg': '游戏CG',
        'western': '西方',
        'non-h': '一般向',
        'image set': '图集',
        'cosplay': 'Cosplay',
        'asian porn': '亚洲色情',
        'misc': '杂项'
    };

    // ===== 3.1 LRU 缓存 =====
    // LRU 缓存实现，限制最大条目数防止内存膨胀
    class LRUCache {
        constructor(maxSize = 500) {
            this.maxSize = maxSize;
            this.cache = new Map();
        }
        has(key) {
            return this.cache.has(key);
        }
        get(key) {
            if (!this.cache.has(key)) return undefined;
            // 访问时移到末尾（最近使用）
            const value = this.cache.get(key);
            this.cache.delete(key);
            this.cache.set(key, value);
            return value;
        }
        set(key, value) {
            if (this.cache.has(key)) {
                this.cache.delete(key);
            } else if (this.cache.size >= this.maxSize) {
                // 删除最旧的条目（Map 迭代器第一个）
                const oldestKey = this.cache.keys().next().value;
                this.cache.delete(oldestKey);
            }
            this.cache.set(key, value);
        }
        get size() {
            return this.cache.size;
        }
    }

    // ===== 3.2 DOM 与运行时通用工具 =====
    function debounce(func, wait) {
        let timeout;
        return function(...args) {
            clearTimeout(timeout);
            timeout = setTimeout(() => func.apply(this, args), wait);
        };
    }

    // 拼进 innerHTML 的外部数据（词库、API、页面属性）统一转义。
    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, ch => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        })[ch]);
    }

    // 快捷键不能劫持输入框里的按键（光标移动、数值步进等）。
    function isEditableKeyTarget(target) {
        return Boolean(target?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]'));
    }

    // 页面内轻提示：替代 alert()，不阻塞操作，到时自动消失；duration 为 0 时常驻，由调用方移除。
    function showToast(message, { type = 'info', duration = 3200 } = {}) {
        if (!message || !document.body) return null;
        let root = document.getElementById('nh-toast-root');
        if (!root) {
            root = document.createElement('div');
            root.id = 'nh-toast-root';
            root.setAttribute('role', 'status');
            root.setAttribute('aria-live', 'polite');
            document.body.appendChild(root);
        }
        const toast = document.createElement('div');
        toast.className = `nh-toast nh-toast-${type}`;
        toast.textContent = message;
        root.appendChild(toast);
        if (duration > 0) setTimeout(() => toast.remove(), Math.max(1000, duration));
        return toast;
    }

    function queryAll(context, selector) {
        return context && context.querySelectorAll ? Array.from(context.querySelectorAll(selector)) : [];
    }

    function queryOne(context, selector) {
        return context && context.querySelector ? context.querySelector(selector) : null;
    }

    function hasGuestNavigation() {
        return !!queryOne(document, '.menu-sign-in a[href^="/login"], nav a[href^="/login"], nav a[href^="/register"]');
    }

    function isUserLoggedIn() {
        const bridgeUser = window.nhentai_userscript_v1?.get?.()?.user || window.nhentai_data_v1?.user;
        if (bridgeUser && Number(bridgeUser.id) > 0) return true;
        if (hasGuestNavigation()) return false;
        const app = window._n_app ?? window.n ?? null;
        const tags = app?.options?.blacklisted_tags;
        if (Number(app?.user?.id) > 0 || (Array.isArray(tags) && tags.length > 0)) return true;
        // 导航栏尚未渲染时，缺少登录链接不能证明用户已登录。
        return !!queryOne(document, 'a[href^="/logout"], nav a[href^="/user/settings"], .menu.right a[href^="/users/"]');
    }

    // 各遮罩共享首次打开前的位置。交接时先加新锁，再释放旧锁。
    const OverlayScrollLock = (() => {
        const owners = new Map();
        let snapshot = null;
        let pendingCheck = null;

        function visibleAnchorTop(anchor) {
            if (!anchor?.isConnected) return;
            if (typeof anchor.getClientRects === 'function' && !anchor.getClientRects().length) return;
            const rect = anchor.getBoundingClientRect?.();
            if (rect && (rect.width > 0 || rect.height > 0)) return rect.top;
        }

        function acquire(owner, { anchor } = {}) {
            pendingCheck?.abort();
            if (snapshot) {
                owners.set(owner, (owners.get(owner) || 0) + 1);
                return;
            }
            const root = document.documentElement;
            const scroller = document.scrollingElement;
            const gap = Math.max(0, window.innerWidth - root.clientWidth);
            snapshot = {
                x: window.scrollX, y: window.scrollY, scrollingElement: scroller,
                scrollLeft: scroller?.scrollLeft, scrollTop: scroller?.scrollTop,
                route: location.href, anchor, anchorTop: visibleAnchorTop(anchor)
            };
            owners.set(owner, 1);
            if (gap > 0) {
                snapshot.padding = root.style.paddingRight;
                snapshot.priority = root.style.getPropertyPriority('padding-right');
                const padding = parseFloat(getComputedStyle(root).paddingRight) || 0;
                root.style.setProperty('padding-right', (padding + gap) + 'px', 'important');
            }
            root.classList.add('nh-scroll-locked');
        }

        function restorePosition(s, force = false) {
            if (force || Math.abs(window.scrollX - s.x) > 1 || Math.abs(window.scrollY - s.y) > 1) {
                window.scrollTo({ left: s.x, top: s.y, behavior: 'instant' });
            }
            // 通常 scrollingElement 已随 window 同步，仅在独立滚动时补齐。
            const el = s.scrollingElement;
            if (!el || el !== document.scrollingElement) return;
            if (Math.abs(el.scrollLeft - s.scrollLeft) > 1) el.scrollLeft = s.scrollLeft;
            if (Math.abs(el.scrollTop - s.scrollTop) > 1) el.scrollTop = s.scrollTop;
        }

        function ensurePosition() {
            if (snapshot?.route === location.href) restorePosition(snapshot);
        }

        function release(owner, { restore = true } = {}) {
            const count = owners.get(owner);
            if (!count) return;
            if (count > 1) {
                owners.set(owner, count - 1);
                return;
            }
            owners.delete(owner);
            if (owners.size) return;
            const s = snapshot;
            snapshot = null;
            const root = document.documentElement;
            root.classList.remove('nh-scroll-locked');
            if (s.padding !== undefined) root.style.setProperty('padding-right', s.padding, s.priority);
            if (!restore || location.href !== s.route) return;

            restorePosition(s, true);
            const check = pendingCheck = new AbortController();
            for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'popstate', 'pagehide']) {
                window.addEventListener(type, () => check.abort(), { capture: true, passive: true, signal: check.signal });
            }
            requestAnimationFrame(() => {
                if (pendingCheck === check) pendingCheck = null;
                if (check.signal.aborted) return;
                check.abort();
                if (snapshot || location.href !== s.route) return;
                restorePosition(s);
                if (!Number.isFinite(s.anchorTop)) return;
                const currentTop = visibleAnchorTop(s.anchor);
                if (!Number.isFinite(currentTop)) return;
                const drift = currentTop - s.anchorTop;
                if (Math.abs(drift) <= 1) return;
                const max = (document.scrollingElement || root).scrollHeight - root.clientHeight;
                const top = Math.max(0, Math.min(max, window.scrollY + drift));
                window.scrollTo({ left: s.x, top, behavior: 'instant' });
            });
        }

        return { acquire, release, ensurePosition, isLocked: () => owners.size > 0 };
    })();

    // ===== 3.3 官方 userscript bridge 与原始事件兜底 =====
    const NhentaiUserscriptBridge = {
        updateUnsubscribe: null,
        paginationUnsubscribe: null,
        rawEventName: 'nhentai:update',
        readyTimeoutMs: 1500,
        getApi() {
            return window.nhentai_userscript_v1 || null;
        },
        getData() {
            const api = this.getApi();
            const apiData = api?.get?.();
            return apiData || window.nhentai_data_v1 || null;
        },
        waitForRawData(timeoutMs = this.readyTimeoutMs) {
            const currentData = this.getData();
            if (currentData) return Promise.resolve(currentData);

            return new Promise(resolve => {
                let timeoutId = null;
                const finish = () => {
                    window.removeEventListener(this.rawEventName, handleUpdate);
                    if (timeoutId) clearTimeout(timeoutId);
                    resolve(this.getData());
                };
                const handleUpdate = () => finish();
                timeoutId = setTimeout(finish, timeoutMs);
                window.addEventListener(this.rawEventName, handleUpdate, { once: true });
            });
        },
        async ready() {
            const api = this.getApi();
            if (api?.ready) {
                try {
                    const data = await Promise.race([
                        api.ready(),
                        this.waitForRawData()
                    ]);
                    if (data) return data;
                } catch (error) {}
            }
            return await this.waitForRawData();
        },
        getPaginationPage(data = this.getData()) {
            const page = Number(data?.pagination?.page || data?.search?.page || 1);
            return Number.isFinite(page) && page > 0 ? page : 1;
        },
        getCurrentPageName(data = this.getData()) {
            return typeof data?.page === 'string' ? data.page : '';
        },
        isPageName(pageName, candidates = []) {
            return candidates.includes(String(pageName || ''));
        },
        getCurrentTag(data = this.getData()) {
            return data?.tag || null;
        },
        matchesListContext(context, data = this.getData()) {
            if (!context || !data) return false;
            const pageName = this.getCurrentPageName(data);
            const currentPage = this.getPaginationPage(data);
            if (currentPage !== Number(context.page || 1)) return false;

            if (context.type === 'home') {
                return this.isPageName(pageName, ['homepage']);
            }
            if (context.type === 'search') {
                return this.isPageName(pageName, ['search'])
                    && String(data.search?.query || '') === String(context.query || '');
            }
            if (context.type === 'namespace') {
                const tag = this.getCurrentTag(data);
                return this.isPageName(pageName, ['tagDetail'])
                    && String(tag?.type || '') === String(context.namespace || '')
                    && String(tag?.slug || '') === String(context.slug || '');
            }
            if (context.type === 'favorites') {
                return this.isPageName(pageName, ['favorites', 'userFavorites']);
            }
            if (context.type === 'profile') {
                return this.isPageName(pageName, ['profile', 'userProfile']);
            }
            return false;
        },
        getCurrentListEntries(context, data = this.getData()) {
            if (!this.matchesListContext(context, data)) return [];
            return Array.isArray(data?.galleries) ? data.galleries : [];
        },
        getCurrentGallery(data = this.getData()) {
            return data?.gallery || null;
        },
        getCurrentGalleryMeta(id) {
            const data = this.getData();
            const gallery = this.getCurrentGallery(data);
            if (!gallery) return null;
            if (String(gallery.id || '') !== String(id || '')) return null;
            return normalizeGalleryMeta(gallery);
        },
        getCurrentTagId(context, data = this.getData()) {
            if (!this.matchesListContext(context, data)) return 0;
            const tagId = Number(this.getCurrentTag(data)?.id || 0);
            return Number.isFinite(tagId) && tagId > 0 ? tagId : 0;
        },
        onRawUpdate(callback) {
            if (typeof callback !== 'function') return () => {};
            const dispatch = () => {
                const data = this.getData();
                if (data) callback(data);
            };
            window.addEventListener(this.rawEventName, dispatch);
            dispatch();
            return () => {
                window.removeEventListener(this.rawEventName, dispatch);
            };
        },
        onUpdate(callback) {
            const api = this.getApi();
            if (!api?.onUpdate || typeof callback !== 'function') return this.onRawUpdate(callback);
            return api.onUpdate((data) => {
                callback(data || this.getData());
            });
        },
        onPagination(callback) {
            if (typeof callback !== 'function') return () => {};
            const api = this.getApi();
            if (!api?.onPagination) {
                return this.onUpdate((data) => {
                    const pagination = data?.pagination || null;
                    if (pagination) callback(pagination);
                });
            }
            return api.onPagination((pagination) => {
                callback(pagination || this.getData()?.pagination || null);
            });
        },
        onGallery(callback) {
            if (typeof callback !== 'function') return () => {};
            const api = this.getApi();
            if (!api?.onGallery) {
                return this.onUpdate((data) => {
                    const gallery = data?.gallery || null;
                    if (gallery) callback(gallery, data);
                });
            }
            return api.onGallery((gallery) => {
                const data = this.getData();
                callback(gallery || data?.gallery || null, data);
            });
        },
        onGalleries(callback) {
            if (typeof callback !== 'function') return () => {};
            const api = this.getApi();
            if (!api?.onGalleries) {
                return this.onUpdate((data) => {
                    if (Array.isArray(data?.galleries)) callback(data.galleries, data);
                });
            }
            return api.onGalleries((galleries) => {
                const data = this.getData();
                callback(Array.isArray(galleries) ? galleries : (Array.isArray(data?.galleries) ? data.galleries : []), data);
            });
        },
        whilePage(predicate, setup) {
            const api = this.getApi();
            if (api?.whilePage && typeof setup === 'function') {
                return api.whilePage(predicate, setup) || (() => {});
            }
            if (typeof setup !== 'function') return () => {};

            const matches = typeof predicate === 'function'
                ? predicate
                : (data) => data?.page === predicate;
            let cleanup = null;

            const teardown = () => {
                if (!cleanup) return;
                try {
                    cleanup();
                } catch (error) {
                    console.error('[nHentai Pro] userscript page cleanup failed:', error);
                }
                cleanup = null;
            };

            const dispatch = (data = this.getData()) => {
                const shouldMount = Boolean(data && matches(data));
                if (shouldMount && !cleanup) {
                    try {
                        cleanup = setup(data) || null;
                    } catch (error) {
                        console.error('[nHentai Pro] userscript page setup failed:', error);
                        cleanup = null;
                    }
                } else if (!shouldMount && cleanup) {
                    teardown();
                }
            };

            const unsubscribe = this.onUpdate(dispatch);
            return () => {
                unsubscribe();
                teardown();
            };
        },
        buildPageUrl(pageNumber, baseUrl = location.href) {
            const parsed = new URL(baseUrl, location.origin);
            const nextPage = Number(pageNumber || 1);
            if (!Number.isFinite(nextPage) || nextPage <= 1) {
                parsed.searchParams.delete('page');
            } else {
                parsed.searchParams.set('page', String(nextPage));
            }
            return `${parsed.origin}${parsed.pathname}${parsed.search}`;
        },
        getImageUrl(path = '', attempt = 0) {
            if (!path) return '';
            const api = this.getApi();
            const url = api?.cdn?.image?.(path, attempt);
            return typeof url === 'string' ? url : '';
        },
        getThumbUrl(path = '', attempt = 0) {
            if (!path) return '';
            const api = this.getApi();
            const url = api?.cdn?.thumb?.(path, attempt);
            return typeof url === 'string' ? url : '';
        },
        syncCdnFromPageData() {
            const data = this.getData();
            const servers = data?.cdn?.image_servers;
            const thumbServers = data?.cdn?.thumb_servers;
            let synced = false;
            if (Array.isArray(servers) && servers.length) {
                CDN.imageServers = servers;
                synced = true;
            }
            if (Array.isArray(thumbServers) && thumbServers.length) {
                CDN.thumbServers = thumbServers;
                synced = true;
            }
            return synced;
        }
    };

    // ===== 3.4 CDN 与图片候选地址 =====
    const CDN = {
        imageServers: ['https://i1.nhentai.net', 'https://i2.nhentai.net', 'https://i3.nhentai.net', 'https://i4.nhentai.net'],
        thumbServers: ['https://t1.nhentai.net', 'https://t2.nhentai.net', 'https://t3.nhentai.net', 'https://t4.nhentai.net'],
        loadPromise: null,
        ensure(timeoutMs = 5000) {
            if (this.loadPromise) return this.loadPromise;
            if (NhentaiUserscriptBridge.syncCdnFromPageData()) {
                this.loadPromise = Promise.resolve(this.imageServers);
                return this.loadPromise;
            }
            this.loadPromise = requestNhentaiApiJson(API_ENDPOINTS.cdnConfig, { timeoutMs })
                .then(data => {
                    if (!data || typeof data !== 'object') throw new Error('Invalid CDN response');
                    if (Array.isArray(data.image_servers) && data.image_servers.length) {
                        this.imageServers = data.image_servers;
                    }
                    if (Array.isArray(data.thumb_servers) && data.thumb_servers.length) {
                        this.thumbServers = data.thumb_servers;
                    }
                    return this.imageServers;
                })
                .catch(err => {
                    this.loadPromise = null;
                    console.warn('[nHentai Pro] Failed to load CDN config, fallback to default image server:', err);
                    return this.imageServers;
                });
            return this.loadPromise;
        }
    };

    // 元数据、页面 CDN 接口和封面属性都可能给出完整 URL。用当前页解析，绝不依赖 <base>。
    function trustedImageUrl(candidate) {
        if (typeof candidate !== 'string' || /[\\\x00-\x1f]/.test(candidate)) return '';
        const value = candidate.trim();
        if (!value || value.startsWith('//')) return '';
        if (/^[a-z][a-z\d+.-]*:/i.test(value)) {
            const authority = value.match(/^https?:\/\/([^/?#]+)/i)?.[1];
            if (!authority || authority.includes('@') || authority.endsWith(':')) return '';
        }
        try {
            const url = new URL(value, location.href);
            if (!/^https?:$/.test(url.protocol) || url.username || url.password) return '';
            if (url.origin === location.origin) return url.href;
            if (url.protocol !== 'https:' || url.port) return '';
            if (/^[it]\d*\.nhentai\.net$/.test(url.hostname)) return url.href;
            // 页面也能提供 CDN 列表，不能据此信任任意第三方域名。
            if (!url.hostname.endsWith('.nhentai.net')) return '';
            const configured = server => typeof server === 'string' && server.replace(/\/+$/, '') === url.origin;
            return CDN.thumbServers.some(configured) || CDN.imageServers.some(configured) ? url.href : '';
        } catch {
            return '';
        }
    }

    const PREFERRED_IMAGE_SERVERS = [
        'https://i.nhentai.net',
        'https://i1.nhentai.net',
        'https://i2.nhentai.net',
        'https://i3.nhentai.net',
        'https://i4.nhentai.net'
    ];

    function buildCdnCandidateUrls(path, thumbnail) {
        // 先排除伪装成路径的站外 URL，再逐项校验页面接口及配置生成的候选。
        const direct = trustedImageUrl(path);
        if (!direct) return [];
        path = path.trim();
        if (/^https?:/i.test(path)) return [direct];

        const servers = thumbnail ? CDN.thumbServers : CDN.imageServers;
        const urls = new Set();
        const attempts = Math.max(3, servers.length || 4);
        for (let attempt = 0; attempt < attempts; attempt += 1) {
            urls.add(thumbnail ? NhentaiUserscriptBridge.getThumbUrl(path, attempt)
                : NhentaiUserscriptBridge.getImageUrl(path, attempt));
        }
        const suffix = '/' + path.replace(/^\/+/, '');
        const fallback = thumbnail ? ['https://t1.nhentai.net'] : PREFERRED_IMAGE_SERVERS;
        for (const server of [...servers, ...fallback]) {
            if (typeof server !== 'string' || !/^https?:\/\//i.test(server)) continue;
            urls.add(server.replace(/\/+$/, '') + suffix);
        }
        return [...new Set([...urls].map(trustedImageUrl).filter(Boolean))];
    }

    function buildImageCandidateUrls(path = '') {
        return buildCdnCandidateUrls(path, false);
    }

    function buildThumbCandidateUrls(path = '') {
        return buildCdnCandidateUrls(path, true);
    }

    // ===== 3.5 画廊元数据归一化与列表辅助 =====
    const galleryListMetaCache = new LRUCache(1500);
    // bridge 在切号后可能再次交出同一批旧对象。只复用公共字段，不重新认领屏蔽标记。
    const galleryBlacklistGenerations = new WeakMap();

    function galleryBlacklistFlag(entry, sessionGeneration) {
        if (typeof entry?.blacklisted !== 'boolean') return undefined;
        const generation = (pageSession || currentPageSession()).generation;
        const received = sessionGeneration ?? generation;
        if (!galleryBlacklistGenerations.has(entry)) galleryBlacklistGenerations.set(entry, received);
        return received === generation && galleryBlacklistGenerations.get(entry) === generation ? entry.blacklisted : undefined;
    }

    // 除了防抖回调，其他刷新入口也会重新读取 bridge 中的同一批对象。
    function captureGalleryBlacklistGeneration(data, sessionGeneration) {
        galleryBlacklistFlag(data?.gallery, sessionGeneration);
        for (const entries of [data?.galleries, data?.gallery?.related]) {
            if (Array.isArray(entries)) entries.forEach(entry => galleryBlacklistFlag(entry, sessionGeneration));
        }
    }

    function normalizeGalleryTagIds(data) {
        const source = Array.isArray(data?.tag_ids) ? data.tag_ids
            : Array.isArray(data?.tags) ? data.tags.map(tag => tag?.id || tag?.tag_id) : null;
        if (!source) return undefined;
        const ids = Array.from(new Set(
            source
                .map(tagId => Number(tagId))
                .filter(tagId => Number.isSafeInteger(tagId) && tagId > 0)
        ));
        return source.length && !ids.length ? undefined : ids;
    }

    function normalizeGalleryMeta(data, sessionGeneration) {
        const mediaId = data.media_id || null;
        const rawPages = Array.isArray(data.pages)
            ? data.pages
            : (Array.isArray(data.images?.pages) ? data.images.pages : []);
        const pages = rawPages.map((page, index) => {
            if (page && typeof page.path === 'string') {
                return {
                    number: Number(page.number) || (index + 1),
                    path: page.path,
                    width: Number(page.width) || 0,
                    height: Number(page.height) || 0,
                    thumbnail: page.thumbnail || '',
                    thumbnailWidth: Number(page.thumbnail_width) || 0,
                    thumbnailHeight: Number(page.thumbnail_height) || 0
                };
            }

            // 旧版有效类型码可推导路径，缺少路径和类型时不能补造 jpg。
            const ext = Object.hasOwn(EXT_MAP, page?.t) && EXT_MAP[page.t];
            if (!ext) return { number: index + 1, path: '' };
            return {
                number: index + 1,
                path: mediaId ? `galleries/${mediaId}/${index + 1}.${ext}` : '',
                width: Number(page?.w || page?.width) || 0,
                height: Number(page?.h || page?.height) || 0,
                thumbnail: mediaId ? `galleries/${mediaId}/${index + 1}t.${ext}` : '',
                thumbnailWidth: Number(page?.tw || page?.thumbnail_width) || 0,
                thumbnailHeight: Number(page?.th || page?.thumbnail_height) || 0
            };
        }).filter(Boolean);

        const tagIds = normalizeGalleryTagIds(data);
        const thumbnail = typeof data.thumbnail === 'string'
            ? data.thumbnail
            : (data.thumbnail?.path || data.cover?.path || '');
        return {
            galleryId: data.id || null,
            mediaId,
            pages,
            total: Number(data.num_pages ?? data.total_pages ?? pages.length),
            tag_ids: tagIds,
            tagIds,
            blacklisted: galleryBlacklistFlag(data, sessionGeneration),
            tags: Array.isArray(data.tags) ? data.tags : [],
            thumbnail,
            thumbnailWidth: Number(data.thumbnail_width || data.thumbnail?.width || data.cover?.width) || 0,
            thumbnailHeight: Number(data.thumbnail_height || data.thumbnail?.height || data.cover?.height) || 0,
            englishTitle: data.english_title || data.title?.english || '',
            japaneseTitle: data.japanese_title || data.title?.japanese || '',
            title: data.title?.english || data.title?.japanese || data.title?.pretty || data.english_title || data.japanese_title || ''
        };
    }

    function rememberGalleryListEntries(entries = []) {
        if (!Array.isArray(entries)) return [];
        const normalizedList = [];
        entries.forEach(entry => {
            const id = String(entry?.id || entry?.galleryId || '');
            if (!id) return;
            const meta = entry.galleryId ? { ...entry, blacklisted: galleryBlacklistFlag(entry) } : normalizeGalleryMeta(entry);
            const previous = galleryListMetaCache.get(id);
            // 缺失仅代表这次没有返回，显式的 [] / false 才能清除已有证据。
            if (!Array.isArray(meta.tag_ids)) meta.tag_ids = previous?.tag_ids;
            meta.tagIds = meta.tag_ids;
            if (typeof meta.blacklisted !== 'boolean') meta.blacklisted = previous?.blacklisted;
            galleryListMetaCache.set(id, meta);
            normalizedList.push(meta);
        });
        return normalizedList;
    }

    function getSameOriginUrl(href, base = location.origin) {
        if (typeof href !== 'string' || !href.trim()) return null;
        try {
            const url = new URL(href, base);
            return /^https?:$/.test(url.protocol) && url.origin === location.origin
                && !url.username && !url.password ? url : null;
        } catch {
            return null;
        }
    }

    function getGalleryNodeId(gallery) {
        if (!gallery) return '';
        const cover = gallery.querySelector?.(GALLERY_SELECTORS.coverLink);
        const href = cover?.getAttribute?.('href') ?? cover?.href ?? '';
        const match = getSameOriginUrl(href)?.pathname.match(/^\/g\/([1-9]\d*)\/$/);
        return match && Number.isSafeInteger(Number(match[1])) ? match[1] : '';
    }

    function isPrivateFavoritesPath(pathname = location.pathname) {
        return /^\/user\/favorites\/?$/.test(pathname);
    }

    function isPrivateFavoritesAccessBlocked(session) {
        return !session.loggedIn || session.conflict || session.accountMismatch || session.expired || session.privateFavoritesBlocked;
    }

    function getGalleryNodeListMeta(gallery, session = currentPageSession()) {
        // 卡片刷新也会独立回读 Bridge，必须在缓存命中和补种列表之前检查私人页面。
        if (isPrivateFavoritesPath() && isPrivateFavoritesAccessBlocked(session)) return null;
        const id = getGalleryNodeId(gallery);
        if (!id) return null;
        const cached = galleryListMetaCache.get(id);
        if (cached) return cached;
        const data = NhentaiUserscriptBridge.getData();
        if (Array.isArray(data?.galleries) && data.galleries.length) {
            rememberGalleryListEntries(data.galleries);
        }
        if (Array.isArray(data?.gallery?.related) && data.gallery.related.length) {
            rememberGalleryListEntries(data.gallery.related);
        }
        return galleryListMetaCache.get(id) || null;
    }

    function clearGalleryBlacklistState(gallery) {
        delete gallery.dataset.nhBlacklisted;
        delete gallery.dataset.nhUnblacklisted;
        delete gallery.dataset.nhBlacklistGen;
        if (gallery.classList?.contains(GALLERY_STATE_CLASSES.blacklisted)) {
            gallery.classList.toggle(GALLERY_STATE_CLASSES.blacklisted, false);
        }
    }

    function syncGalleryNodeMetaState(gallery, session = currentPageSession()) {
        if (!gallery) return null;
        const generation = String(session.generation);
        // 切号时可能不在文档中。即使没有作品 ID 或缓存，仍须先清掉上一代的屏蔽和解除标记。
        const { dataset } = gallery;
        if (dataset.nhBlacklistGen !== generation && (dataset.nhBlacklistGen !== undefined
            || dataset.nhBlacklisted !== undefined || dataset.nhUnblacklisted !== undefined
            || gallery.classList?.contains(GALLERY_STATE_CLASSES.blacklisted))) {
            clearGalleryBlacklistState(gallery);
        }
        const meta = getGalleryNodeListMeta(gallery, session);
        if (!meta) return null;

        if (Array.isArray(meta.tag_ids) && meta.tag_ids.length) {
            gallery.dataset.nhTagIds = meta.tag_ids.join(' ');
        } else if (Array.isArray(meta.tag_ids)) {
            delete gallery.dataset.nhTagIds;
        }
        if (meta.blacklisted === true) {
            if (dataset.nhBlacklistGen !== generation) dataset.nhBlacklistGen = generation;
            if (dataset.nhBlacklisted !== 'true') dataset.nhBlacklisted = 'true';
        } else if (meta.blacklisted === false && dataset.nhBlacklisted === 'true') {
            delete dataset.nhBlacklisted;
            if (!dataset.nhUnblacklisted && !gallery.classList?.contains(GALLERY_STATE_CLASSES.blacklisted)) {
                delete dataset.nhBlacklistGen;
            }
        }
        return meta;
    }

    function resolveGalleryLanguageMatch(gallery, langIds = []) {
        if (!gallery) return true;

        const legacyTags = (gallery.getAttribute('data-tags') || '').split(/\s+/).filter(Boolean);
        const metaTags = (gallery.dataset?.nhTagIds || '').split(/\s+/).filter(Boolean);
        const tagIds = Array.from(new Set([...legacyTags, ...metaTags]));
        return langIds.some(id => {
            if (tagIds.includes(id)) return true;
            const classNames = LANG_CLASS_MAP[id] || [];
            return classNames.some(className => gallery.classList.contains(className));
        });
    }

    function resolvePreviewImageUrl(meta, pageData) {
        if (pageData?.path) {
            return buildImageCandidateUrls(pageData.path)[0] || '';
        }
        if (!meta?.mediaId || !pageData?.number) return '';
        const ext = EXT_MAP[pageData.t] || 'jpg';
        const path = `galleries/${meta.mediaId}/${pageData.number}.${ext}`;
        return buildImageCandidateUrls(path)[0] || '';
    }

    const baseCss = `
:root {
    --nh-cinema: #0e0e10;
    --nh-cinema-bar: rgba(24,24,28,.94);
    --nh-color-bg: #1c1c21;
    --nh-color-bg-elevated: #303036;
    --nh-color-bg-muted: #2b2b2b;
    --nh-color-bg-strong: #222;
    --nh-color-bg-hover: #2f2f2f;
    --nh-color-border: #333;
    --nh-color-border-strong: #3e3e3e;
    --nh-color-text: #f1f1f1;
    --nh-color-text-soft: #ccc;
    --nh-color-text-muted: #aaa;
    --nh-color-text-subtle: #888;
    --nh-color-accent: #ed2553;
    --nh-range-shadow: 0 1px 6px rgba(0,0,0,.55), 0 0 0 2px rgba(237,37,83,.22);
    --nh-color-accent-hover: #c01c42;
    --nh-color-accent-soft: rgba(237, 37, 83, 0.1);
    --nh-color-danger: #d92020;
    --nh-focus-ring: rgba(237, 37, 83, 0.45);
    --nh-shadow-sm: 0 4px 8px rgba(0,0,0,0.5);
    --nh-shadow-md: 0 5px 15px rgba(0,0,0,0.5);
    --nh-shadow-lg: 0 10px 25px rgba(0,0,0,0.8);
    --nh-radius-sm: 4px;
    --nh-radius-md: 6px;
    --nh-radius-lg: 8px;
    --nh-font-size-sm: 12px;
    --nh-font-size-md: 13px;
    --nh-font-size-lg: 14px;
    --nh-font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}

.nh-helper-suggestion-box, #nh-helper-quick-tags { box-sizing: border-box; text-align: left; }
.nh-helper-suggestion-box { position: absolute; top: 100%; left: 0; right: 0; background: var(--nh-color-bg); border: 1px solid var(--nh-color-border); border-top: none; font-size: var(--nh-font-size-lg); color: var(--nh-color-text); z-index: 1001; width: 100%; max-height: 300px; overflow-y: auto; box-shadow: 0 8px 16px rgba(0,0,0,0.6); border-radius: 0 0 5px 5px; }
.nh-helper-suggestion-box::-webkit-scrollbar { width: 6px; }
.nh-helper-suggestion-box::-webkit-scrollbar-thumb { background: var(--nh-color-border); border-radius: 3px; }
/* 快捷栏独占一行。原站收藏和历史可能位于同一个 listbox，偏移只作用一次。 */
form[action="/search/"].nh-quick-open { --nh-quick-height: 56px; }
form[action="/search/"].nh-quick-open > :is([role="listbox"], nh-saved-searches, nh-recent-searches, .nh-saved-searches, .nh-recent-searches, #nh-saved-searches, #nh-recent-searches):not(.nh-helper-suggestion-box) {
    translate: 0 var(--nh-quick-height);
}
form[action="/search/"]:is(.nh-saved-open, .nh-helper-cn-suggestion-active, :has(.nh-helper-suggestion-box))
    > :is([role="listbox"], nh-saved-searches, nh-recent-searches, .nh-saved-searches, .nh-recent-searches, #nh-saved-searches, #nh-recent-searches):not(.nh-helper-suggestion-box) { display: none !important; }
.nh-quick-open .nh-helper-suggestion-box { top: calc(100% + var(--nh-quick-height)); overscroll-behavior: contain; }
.nh-exclude-next .nh-helper-suggestion-item .type-badge::before { content: "− "; color: #ff91aa; }
.nh-helper-suggestion-item { min-height: 42px; box-sizing: border-box; padding: 6px 12px; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; border-bottom: 1px solid var(--nh-color-bg-elevated); display: flex; align-items: center; transition: background-color 0.1s; }
.nh-helper-suggestion-item:hover, .nh-helper-suggestion-item.active { background-color: var(--nh-color-accent); color: #fff; }
body.nh-shift-pressed .nh-helper-suggestion-item:hover, body.nh-shift-pressed .nh-helper-suggestion-item.active { background-color: var(--nh-color-danger); }
body.nh-shift-pressed .nh-helper-suggestion-item:hover::after { content: attr(data-exclude-hint); font-size: 10px; margin-left: auto; opacity: 0.8; }
.nh-helper-loading { padding: 10px; text-align: center; color: var(--nh-color-text-subtle); font-style: italic; }
.nh-helper-suggestion-item .type-badge { display: inline-block; font-size: 10px; font-weight: bold; padding: 2px 6px; border-radius: var(--nh-radius-sm); background: var(--nh-color-border); color: var(--nh-color-text-muted); margin-right: 10px; width: 70px; text-align: center; text-transform: uppercase; flex-shrink: 0; }
.nh-helper-suggestion-item:hover .type-badge, .nh-helper-suggestion-item.active .type-badge { background: rgba(0,0,0,0.2); color: #fff; }
.nh-helper-suggestion-item .content-wrapper { flex-grow: 1; overflow: hidden; text-overflow: ellipsis; }
.nh-helper-suggestion-item .meta { font-size: var(--nh-font-size-sm); opacity: 0.82; margin-left: 8px; }
.nh-helper-suggestion-item:hover .meta { opacity: 0.9; color: #eee; }

#nh-helper-quick-tags {
    display: none; position: absolute; top: 100%; left: 0; right: 0; z-index: 1000;
    height: var(--nh-quick-height); padding: 6px; align-items: center; gap: 6px;
    background: var(--nh-color-bg); border: 1px solid var(--nh-color-border); border-top: none;
    box-shadow: var(--nh-shadow-sm); border-radius: 0 0 5px 5px;
}
.nh-quick-open #nh-helper-quick-tags { display: flex; }
.nh-quick-scroll { display: flex; gap: 6px; min-width: 0; overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: thin; }
#nh-helper-quick-tags button { flex: none; white-space: nowrap; font-family: var(--nh-font-family); }
#nh-helper-quick-tags button[aria-pressed=true] { background: var(--nh-color-danger); border-color: transparent; color: white; }
#nh-helper-quick-tags button[aria-expanded=true] { color: #ff91aa; border-color: currentColor; }
#nh-helper-quick-tags .nh-saved-panel {
    position: absolute; top: 100%; inset-inline: -1px; overflow-y: auto; overscroll-behavior: contain;
    box-sizing: border-box; padding: 8px; color: var(--nh-color-text); background: var(--nh-color-bg);
    border: 1px solid var(--nh-color-border); border-radius: 0 0 8px 8px; box-shadow: var(--nh-shadow-md);
    font: 14px/1.5 var(--nh-font-family);
}
#nh-helper-quick-tags .nh-saved-panel[hidden] { display: none; }
.nh-saved-editor, .nh-saved-row { display: flex; gap: 6px; }
#nh-helper-quick-tags .nh-saved-editor input {
    flex: 1; min-width: 0; width: 0; height: 42px; box-sizing: border-box; font-size: 16px; padding: 6px 8px;
    background: var(--nh-color-bg-muted); color: white; border-radius: 6px; border: 1px solid var(--nh-color-border-strong);
}
#nh-helper-quick-tags .nh-saved-panel button {
    appearance: none; cursor: pointer; border: none; border-radius: 6px; background: transparent; color: inherit;
    font-size: 14px; min-width: 42px; min-height: 42px; padding: 6px 10px; text-align: center;
}
#nh-helper-quick-tags .nh-saved-editor button { background: var(--nh-color-accent); color: white; }
.nh-saved-list { margin-top: 8px; color: var(--nh-color-text-muted); text-align: center; }
.nh-saved-row { border-top: 1px solid var(--nh-color-border); }
#nh-helper-quick-tags .nh-saved-row button:first-child {
    flex: 1; min-width: 0; text-align: left; color: white; overflow: hidden; text-overflow: ellipsis;
}
.nh-saved-row small { display: block; overflow: hidden; text-overflow: ellipsis; color: var(--nh-color-text-muted); }
#nh-helper-quick-tags .nh-saved-row button:last-child { font-size: 20px; }
#nh-helper-quick-tags .nh-saved-row button:hover { background: var(--nh-color-bg-muted); }
#nh-helper-quick-tags :is(input, button):focus-visible { outline: 2px solid #ff91aa; outline-offset: -2px; }
@keyframes nh-fade-in { from { opacity: 0; transform: translateY(-5px); } to { opacity: 1; transform: translateY(0); } }
/* 仅重置脚本控件，避免覆盖宿主表单。 */
#nh-settings-overlay button,
#nh-settings-modal .nh-mode-options input[type="radio"],
#nh-helper-quick-tags .nh-helper-tag-btn,
#nh-lang-filter :is(.nh-lang-btn,.nh-lang-item,.nh-lang-all),
button.nh-tag-blacklist-btn, button.nh-blacklist-filter-btn,
#nh-infinite-sentinel { appearance: none; }
#nh-helper-quick-tags .nh-helper-tag-btn { padding: 7px 12px; line-height: 20px; font-size: var(--nh-font-size-sm); background: var(--nh-color-bg-muted); border: 1px solid var(--nh-color-border-strong); border-radius: 6px; cursor: pointer; color: #ddd; transition: all 0.2s; }
#nh-helper-quick-tags .nh-helper-tag-btn:hover { background: var(--nh-color-accent); border-color: var(--nh-color-accent); color: #fff; }
body.nh-shift-pressed #nh-helper-quick-tags .nh-helper-tag-btn:not([data-no-exclude="1"]):hover { background: var(--nh-color-danger); border-color: var(--nh-color-danger); }
body.nh-shift-pressed #nh-helper-quick-tags .nh-helper-tag-btn:not([data-no-exclude="1"]):hover::after { content: " (-)"; }

.nh-translated-tag { font-size: 90%; color: var(--nh-color-text-muted); margin-left: 4px; }
.nh-original-tag { font-size: 90%; color: var(--nh-color-text-muted); margin-left: 4px; }
.nh-inline-subtag { font-size: 85%; opacity: 0.7; margin-left: 2px; }
.tag:hover .nh-translated-tag, .tag:hover .nh-original-tag,
.tagchip:hover .nh-translated-tag, .tagchip:hover .nh-original-tag { color: inherit; opacity: .94; }
#nh-toast-root { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 10101; display: flex; flex-direction: column; align-items: center; gap: 8px; width: max-content; max-width: calc(100vw - 32px); pointer-events: none; }
.nh-toast { padding: 9px 16px; border-radius: var(--nh-radius-md); background: rgba(20,20,20,0.94); color: var(--nh-color-text); border: 1px solid var(--nh-color-border-strong); box-shadow: var(--nh-shadow-md); font-family: var(--nh-font-family); font-size: var(--nh-font-size-md); line-height: 1.4; animation: nh-fade-in 0.2s ease-out; }
.nh-toast-error { color: #ffd3dd; border-color: rgba(255, 99, 132, 0.55); }
#nh-db-status button, .nh-toast .nh-blacklist-undo { pointer-events: auto; margin-left: 8px; padding: 4px 8px; background: transparent; color: inherit; border: 1px solid currentColor; border-radius: var(--nh-radius-sm); cursor: pointer; }
.nh-toast .nh-blacklist-undo { min-height: 36px; color: #ff91aa; }

/* ===== Settings modal (preference sheet) ===== */
/* 原站 html/body 为 height:100%；仅锁 html，避免锁 body 导致视口 scrollHeight 塌缩、scrollY 归零。 */
html.nh-scroll-locked { overflow: hidden !important; overscroll-behavior: none; }
#nh-settings-overlay {
    position: fixed; inset: 0; z-index: 10100; background: #050507aa;
    display: grid; place-items: center; color-scheme: dark;
}
#nh-settings-modal, #nh-settings-modal * { box-sizing: border-box; }
#nh-settings-modal {
    --nh-settings-pad-x: 22px;
    --nh-line: 1px solid rgba(255,255,255,.08);
    display: grid; grid-template-columns: 180px minmax(0,1fr); grid-template-rows: auto minmax(0,1fr) auto;
    width: min(92vw,760px); height: min(88dvh,720px); overflow: hidden;
    color: #fafafa; font: 14px/1.45 var(--nh-font-family); text-align: left;
    background: #141417; border: var(--nh-line); border-radius: 16px; box-shadow: 0 18px 70px #0007;
}
.nh-modal-header, .nh-settings-actions { grid-column: 1 / -1; }
.nh-modal-header { display: flex; align-items: center; justify-content: space-between; border-bottom: var(--nh-line); padding: 16px var(--nh-settings-pad-x); }
#nh-settings-title { font: 700 18px/1.4 var(--nh-font-family); margin: 0; color: #fff; }
.nh-modal-tools { display: flex; gap: 12px; align-items: center; }
.nh-modal-tools .version { order: -1; color: #aaaab5; font: 12px monospace; }
.nh-tabs { display: flex; flex-direction: column; padding: 22px 12px; gap: 4px; border-right: var(--nh-line); overflow: auto; }
.nh-tab-btn {
    background: transparent; color: #bcbcc7; border: 0; border-radius: 6px;
    padding: 0 16px; min-height: 42px; font: 600 14px var(--nh-font-family);
    flex: none; text-align: left; cursor: pointer; white-space: nowrap;
}
.nh-tab-btn:hover { background: #ffffff0a; color: white; }
.nh-tab-btn.active { background: #29292f; color: white; box-shadow: inset 3px 0 var(--nh-color-accent); }
#nh-settings-modal:focus, .nh-tab-btn:focus:not(:focus-visible) { outline: none; }
.nh-tab-btn:focus-visible { outline: 2px solid #ff88a3; outline-offset: 2px; }
.nh-modal-body { min-height: 0; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; padding: 20px var(--nh-settings-pad-x) 24px; }
.nh-tab-content { display: none; background: #1c1c21; border-radius: 10px; }
.nh-tab-content.active { display: flow-root; }
.nh-setting-group-title { padding: 14px 16px; font-weight: 700; font-size: 16px; color: #fff; }
.nh-tab-content > .nh-setting-group-title:first-child { background: #141417; padding: 0 0 12px; }
.nh-tab-content > :is(.nh-info-text,.nh-force-update-wrap,.nh-setting-sub-group) { margin: 10px 16px; }
.nh-setting-item, .nh-mode-group { padding: 13px 16px; border-bottom: var(--nh-line); }
.nh-setting-item { display: flex; gap: 16px; align-items: center; justify-content: space-between; }
.nh-setting-item:last-child { border-bottom: none; }
.nh-mode-options { display: flex; background: #111114; padding: 3px; border-radius: 8px; margin: 10px 0 8px; }
.nh-mode-options label { position: relative; flex: 1; cursor: pointer; margin: 0; }
.nh-mode-options input { position: absolute; inset: 0; opacity: 0; width: 100%; height: 100%; cursor: pointer; margin: 0; }
.nh-mode-options span { display: grid; place-items: center; min-height: 38px; font-size: 13px; border-radius: 6px; color: #c1c1ca; }
.nh-mode-options input:checked + span { background: var(--nh-color-accent); color: white; font-weight: bold; }
.nh-mode-options input:focus-visible + span, .nh-switch input:focus-visible + .nh-slider { outline: 2px solid white; }
.nh-setting-content {
    text-align: left;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 3px;
    min-width: 0;
    flex: 1 1 auto;
    max-width: none;
}
.nh-setting-label {
    font-size: 14px;
    line-height: 1.35;
    font-weight: 650;
    color: #f7f7f8;
}
.nh-info-text {
    color: #b2b2be;
    font-size: 12px;
    line-height: 1.45;
    margin-top: 0;
}

.nh-setting-sub-group {
    margin: 0 0 8px;
    padding: 10px;
    background: rgba(0, 0, 0, 0.18);
    border: 1px solid rgba(255, 255, 255, 0.06);
    border-radius: 12px;
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
}
.nh-setting-sub-group-3 { display: flex; flex-wrap: wrap; }
.nh-setting-sub-item {
    display: inline-flex;
    align-items: center;
    gap: 0;
    margin: 0;
    padding: 7px 12px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.04);
    color: #cfcfd6;
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
    user-select: none;
    transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
.nh-setting-sub-item:hover {
    border-color: rgba(237, 37, 83, 0.35);
    color: #fff;
}
.nh-setting-sub-item:has(input:checked) {
    background: rgba(237, 37, 83, 0.18);
    border-color: rgba(237, 37, 83, 0.45);
    color: #fff;
}
.nh-setting-sub-item input {
    position: absolute;
    opacity: 0;
    width: 0;
    height: 0;
    pointer-events: none;
}

.nh-switch {
    position: relative;
    display: inline-block;
    width: 44px;
    height: 26px;
    flex: 0 0 auto;
}
.nh-switch input { opacity: 0; width: 0; height: 0; }
.nh-slider {
    position: absolute;
    cursor: pointer;
    inset: 0;
    background: #3a3a42;
    border: 1px solid rgba(255,255,255,0.06);
    transition: background 0.18s ease, box-shadow 0.18s ease;
    border-radius: 999px;
}
.nh-slider:before {
    position: absolute;
    content: "";
    height: 20px;
    width: 20px;
    left: 2px;
    top: 2px;
    background: #fff;
    transition: transform 0.18s ease;
    border-radius: 50%;
    box-shadow: 0 1px 3px rgba(0,0,0,0.35);
}
input:checked + .nh-slider {
    background: var(--nh-color-accent);
    border-color: transparent;
}
input:checked + .nh-slider:before { transform: translateX(18px); }

.nh-select[hidden] { display: none !important; }
.nh-select-trigger {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    width: 100%; min-width: 0; height: 36px; padding: 0 11px; margin: 0;
    background: #17171c; border: 1px solid #ffffff1a; border-radius: 10px;
    color: #f4f4f6; font: 600 13px/1.4 var(--nh-font-family); text-align: left;
    cursor: pointer; outline: none; box-shadow: none; -webkit-tap-highlight-color: transparent;
    transition: background .15s, border-color .15s, box-shadow .15s;
}
.nh-select-trigger span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.nh-select-trigger svg { flex: none; color: #bdbdc8; transition: transform .18s ease; }
.nh-select-trigger:enabled:hover { background: #24242b; border-color: #ffffff38; }
.nh-select-trigger:disabled { opacity: .5; cursor: default; }
.nh-setting-item.nh-disabled { opacity: .55; }
.nh-setting-item.nh-disabled .nh-slider, .nh-switch input:disabled + .nh-slider { cursor: not-allowed; }
.nh-select-trigger:focus-visible { box-shadow: 0 0 0 3px rgba(255,94,131,.38); }
.nh-select-trigger[aria-expanded=true]:enabled { border-color: rgba(237,37,83,.65); box-shadow: none; }
.nh-select-trigger[aria-expanded=true] svg { transform: rotate(180deg); color: #ff88a3; }

.nh-select-menu, .nh-lang-menu {
    box-sizing: border-box; padding: 6px; background: #1e1e24; border: 1px solid #ffffff1f;
    border-radius: 12px; box-shadow: 0 10px 28px #0006, 0 2px 6px #0003;
    overflow: auto; overscroll-behavior: contain; scrollbar-width: thin;
}
.nh-select-menu { position: fixed; z-index: 10101; top: 0; left: 0; width: max-content; }
.nh-select-option, .nh-lang-item, .nh-lang-all {
    box-sizing: border-box; display: flex; align-items: center; justify-content: space-between;
    width: 100%; min-height: 34px; padding: 5px 9px; gap: 12px; margin: 0;
    background: transparent; border: 0; border-radius: 7px; box-shadow: none;
    color: #e8e8ef; font: 500 13px/1.4 var(--nh-font-family); text-align: left;
    white-space: normal; overflow-wrap: anywhere; cursor: pointer; user-select: none;
}
.nh-select-option::after, .nh-lang-item::after {
    content: ""; flex: none; width: 10px; height: 5px; margin: 0 2px 3px;
    border: solid transparent; border-width: 0 0 2px 2px; transform: rotate(-45deg);
}
.nh-select-option[aria-selected=true], .nh-lang-item[aria-checked=true] { color: #ff91aa; }
.nh-select-option[aria-selected=true]::after, .nh-lang-item[aria-checked=true]::after { border-color: #ff557c; }
.nh-select-option:disabled { opacity: .45; cursor: default; }
.nh-select-option.is-active, .nh-select-option:enabled:hover, .nh-lang-menu button:is(:hover, :focus-visible) {
    background: rgba(255,255,255,.07);
}
.nh-lang-menu button:focus-visible { outline: 1px solid #ff88a3; outline-offset: -1px; }
.nh-lang-all { justify-content: center; margin-top: 4px; min-height: 40px; color: #ff91aa; background: #ffffff08; }

.nh-settings-actions {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 10px;
    flex: 0 0 auto;
    margin: 0;
    padding: 14px var(--nh-settings-pad-x) 16px;
    border-top: 1px solid rgba(255, 255, 255, 0.06);
    padding-bottom: max(16px,env(safe-area-inset-bottom));
}
.nh-btn {
    padding: 9px 16px;
    border-radius: 10px;
    border: none;
    cursor: pointer;
    font-size: 13px;
    font-weight: 700;
    transition: background 0.15s ease, transform 0.12s ease, box-shadow 0.15s ease;
}
.nh-btn:active { transform: translateY(1px); }
.nh-btn-primary {
    background: var(--nh-color-accent);
    color: white;
    margin-left: 0;
}
.nh-btn-primary:hover { background: var(--nh-color-accent-hover); }
.nh-btn-secondary {
    background: rgba(255, 255, 255, 0.06);
    color: #d8d8de;
    border: 1px solid rgba(255, 255, 255, 0.08);
}
.nh-btn-secondary:hover {
    background: rgba(255, 255, 255, 0.1);
    color: #fff;
}
.nh-force-update-wrap { margin: 12px 0 4px; text-align: center; }
.nh-btn-block {
    width: 100%;
    font-size: 13px;
    padding: 11px 14px;
    border-radius: 12px;
}
.nh-api-key-card {
    margin: 0 0 8px;
    padding: 14px;
    border: 1px solid rgba(255, 255, 255, 0.07);
    border-radius: 14px;
    background: #1c1c21;
}
.nh-api-key-content { max-width: none; margin-bottom: 10px; }
#nh-settings-modal input.nh-password-input,
#nh-settings-modal input.nh-password-input:where(:hover,:focus) {
    appearance: none;
    width: 100%;
    box-sizing: border-box;
    padding: 10px 12px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 10px;
    background: rgba(0, 0, 0, 0.28);
    color: var(--nh-color-text);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 13px;
}
#nh-settings-modal input.nh-password-input:focus {
    outline: none;
    border-color: rgba(237, 37, 83, 0.55);
}
.nh-api-key-status {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    margin-top: 10px;
    color: #9a9aa3;
    font-size: 12px;
}
.nh-api-key-status strong { color: #f0f0f3; font-weight: 700; }
.nh-api-key-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.nh-api-key-actions .nh-btn { margin-left: 0; }
.nh-api-key-message {
    min-height: 16px;
    margin-top: 10px;
    color: #8f8f98;
    font-size: 12px;
}
.nh-api-key-message[data-state="success"] { color: #8bdc9b; }
.nh-api-key-message[data-state="failure"] { color: #ff9a9a; }

.nh-quicktags-list {
    margin: 0 0 10px;
    padding: 12px;
    border: 1px solid rgba(255, 255, 255, 0.06);
    border-left: 3px solid rgba(237, 37, 83, 0.55);
    border-radius: 12px;
    background: rgba(0, 0, 0, 0.16);
}
.nh-quicktags-list.is-hidden { display: none; }
.nh-quicktags-label {
    font-size: 12px;
    color: #8f8f98;
    margin-bottom: 8px;
    font-weight: 600;
}
.nh-preview-popup-settings {
    margin: 0 0 10px;
    padding: 12px;
    border: 1px solid rgba(255, 255, 255, 0.06);
    border-left: 3px solid rgba(237, 37, 83, 0.45);
    background: rgba(0, 0, 0, 0.16);
    border-radius: 12px;
}
.nh-preview-popup-settings.is-hidden { display: none; }

.nh-setting-control {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    min-width: 108px;
    min-height: 36px;
    padding: 0 10px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 10px;
    background: rgba(0, 0, 0, 0.22);
    box-shadow: inset 0 1px 0 rgba(255,255,255,0.03);
    flex: 0 0 auto;
}
.nh-setting-control-select {
    min-width: 148px; max-width: 200px;
    padding: 0; border: 0; background: none; box-shadow: none;
}
.nh-setting-unit {
    margin-left: 6px;
    color: #8f8f98;
    font-size: 12px;
    font-weight: 700;
}
#nh-settings-modal input.nh-number-input,
#nh-settings-modal input.nh-number-input:hover {
    width: 56px;
    padding: 2px 0;
    border: none;
    background: transparent;
    color: #fff;
    font-size: 16px;
    line-height: 1;
    font-weight: 700;
    text-align: right;
    font-variant-numeric: tabular-nums;
    appearance: textfield;
    -moz-appearance: textfield;
}
#nh-settings-modal input.nh-number-input:focus { outline: none; }
#nh-settings-modal #cfg-reading-mode-preload:placeholder-shown { width: 120px; }
#nh-settings-modal #cfg-reading-mode-preload::placeholder { color: #d2d2da; font-size: 13px; font-weight: 500; opacity: 1; }
#cfg-reading-mode-preload:placeholder-shown + .nh-setting-unit { display: none; }
.nh-number-input::-webkit-outer-spin-button,
.nh-number-input::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
.nh-setting-control:not(.nh-setting-control-select):focus-within {
    border-color: rgba(237, 37, 83, 0.55);
}

/* 原站决定导航排列与折叠状态，只调整注入的两个控件。 */
:is(nav, #site-menu) ul.menu.left > li.dropdown:has(> a .fa-bars, > button .fa-bars):has(> .dropdown-menu):not(:is(main, #content, article) *) { display: none !important; }
#nh-web-settings-btn, #nh-lang-filter { box-sizing: border-box; max-width: 100%; vertical-align: middle; }
#nh-web-settings-btn > a {
    box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center;
    gap: 6px; padding: 0 12px; white-space: nowrap; color: inherit; text-decoration: none;
    font-weight: bold; transition: color 0.2s;
}
#nh-web-settings-btn > a:hover { background: #80808026; }
#nh-web-settings-btn i { flex: none; margin: 0; font-size: var(--nh-font-size-lg); }
ul.menu.left[data-nh-nav-layout="inline"] > :is(#nh-web-settings-btn, #nh-lang-filter) {
    display: inline-flex; align-items: center; flex: 0 0 auto; height: 100%;
}
ul.menu.left[data-nh-nav-layout="inline"] > #nh-lang-filter { margin-inline-start: auto; }
ul.menu.left[data-nh-nav-layout="inline"] > #nh-web-settings-btn > a { height: 100%; min-height: 40px; }

.nh-lang-container { position: relative; margin-left: 10px; margin-right: 5px; z-index: 1002; }
.nh-lang-btn { background: rgba(20,22,28,.80); color: #fafafa; border: 1px solid rgba(255,255,255,.14); min-height: 34px; border-radius: var(--nh-radius-sm); padding: 5px 10px; font-size: var(--nh-font-size-md); font-weight: bold; cursor: pointer; display: flex; align-items: center; justify-content: space-between; min-width: 90px; transition: all 0.2s; }
.nh-lang-btn:hover, .nh-lang-btn.active { background-color: var(--nh-color-bg-hover); border-color: var(--nh-color-accent); color: #fff; }
.nh-lang-arrow { margin-left: 8px; font-size: 10px; color: var(--nh-color-accent); }
.nh-lang-menu {
    position: absolute; top: calc(100% + 6px); right: 0; display: none;
    min-width: 144px; max-width: calc(100vw - 16px); max-height: calc(100dvh - 64px);
}
.nh-lang-menu.show { display: block; }
.nh-lang-short { display: none; }

/* 抽屉中的语言选项随列表一起滚动，展开时把账号入口往下推。 */
ul.menu.left[data-nh-nav-layout="drawer"] > :is(#nh-web-settings-btn, #nh-lang-filter) {
    display: block; float: none; width: 100%; height: auto; margin: 0; padding: 0;
}
ul.menu.left[data-nh-nav-layout="drawer"] > #nh-web-settings-btn > a {
    display: flex; width: 100%; min-height: 44px; padding: 0 14px;
}
ul.menu.left[data-nh-nav-layout="drawer"] .nh-lang-container {
    box-sizing: border-box; position: static; width: 100%; margin: 0; padding: 6px 10px;
}
ul.menu.left[data-nh-nav-layout="drawer"] .nh-lang-btn {
    box-sizing: border-box; width: 100%; min-width: 0; min-height: 44px; padding: 8px 12px;
}
ul.menu.left[data-nh-nav-layout="drawer"] .nh-lang-menu {
    position: static; width: 100%; min-width: 0; max-width: 100%; margin-top: 6px; box-shadow: none;
}
ul.menu.left[data-nh-nav-layout="drawer"] .nh-lang-menu button { min-height: 44px; }
ul.menu.left[data-nh-nav-layout="drawer"] #nh-lang-label { display: inline; }
ul.menu.left[data-nh-nav-layout="drawer"] .nh-lang-short { display: none; }
.nh-helper-hidden { display: none !important; }
.ad-slot, .ad-wrapper, .advertisement { display: none !important; }
html.nh-full-blacklist-hide .gallery.blacklisted:not([data-nh-unblacklisted="1"]),
.gallery.nh-site-blacklisted {
    display: none !important;
}
.nh-page-number { position: absolute; top: 5px; right: 5px; background-color: rgba(0,0,0,0.6); color: #fff; padding: 2px 6px; border-radius: 3px; font-size: 11px; font-weight: bold; z-index: 10; pointer-events: none; }
.nh-read-progress { position: absolute; top: 28px; right: 5px; background-color: rgba(237, 37, 83, 0.88); color: #fff; padding: 2px 6px; border-radius: 3px; font-size: 11px; font-weight: bold; z-index: 10; pointer-events: none; }
.nh-read-progress.is-finished { background-color: rgba(70, 70, 70, 0.88); }
.nh-scroll-page-marker {
    width: fit-content;
    min-width: 96px;
    margin: 12px auto 14px;
    padding: 4px 14px;
    border-radius: 999px;
    background: linear-gradient(180deg, rgba(35,35,35,0.95), rgba(22,22,22,0.95));
    color: #fff;
    border: 1px solid rgba(255,255,255,0.08);
    box-shadow: 0 6px 14px rgba(0,0,0,0.35);
    font-size: 12px;
    font-weight: bold;
    text-align: center;
    letter-spacing: 0.4px;
}
.gallery > button.nh-unfavorite {
    position: absolute; bottom: 5px; right: 5px; z-index: 3; width: 32px; height: 32px;
    padding: 0; border: 0; border-radius: 5px; color: #fff; background: #292929; cursor: pointer;
}
.gallery > button.nh-unfavorite:hover { background: var(--nh-color-danger); }
.gallery > button.nh-unfavorite:disabled { opacity: .55; cursor: wait; }
#nh-infinite-sentinel {
    display: block;
    margin: 16px auto 10px;
    padding: 10px 14px;
    width: min(100%, 420px);
    text-align: center;
    color: var(--nh-color-text-soft);
    font-size: var(--nh-font-size-md);
    background: linear-gradient(180deg, #24272e, #191b21);
    border: 1px solid var(--nh-color-border);
    border-radius: var(--nh-radius-md);
    box-shadow: var(--nh-shadow-sm);
}
#nh-infinite-sentinel.is-loading {
    color: #fff;
    border-color: rgba(237, 37, 83, 0.45);
}
#nh-infinite-sentinel.is-loading::after {
    content: "";
    display: block;
    width: 24px;
    height: 24px;
    margin: 10px auto 0;
    border-radius: 999px;
    border: 2px solid rgba(255,255,255,0.15);
    border-top-color: var(--nh-color-accent);
    animation: nh-infinite-spin 0.8s linear infinite;
}
#nh-infinite-sentinel.is-error {
    color: #ffd3dd;
    border-color: rgba(255, 99, 132, 0.4);
}
#nh-infinite-sentinel.is-actionable {
    cursor: pointer;
    color: #fff;
    border-color: var(--nh-color-accent);
}
#nh-infinite-sentinel.is-actionable:hover {
    background: #48212e;
}
[data-nh-infinite-appended="1"].index-container,
[data-nh-infinite-appended="1"].gallery-grid {
    contain-intrinsic-size: auto 1200px;
}
.nh-offscreen-page {
    content-visibility: auto;
}
#nh-infinite-sentinel.is-done {
    color: var(--nh-color-text-muted);
    opacity: 0.85;
}
@keyframes nh-infinite-spin {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
}

/* detail / blacklist tools (settings modal styles defined above) */
.nh-detail-tag-tools { display: inline-flex; align-items: center; gap: 4px; margin-left: 4px; }
.nh-tag-blacklist-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    width: 18px;
    height: 18px;
    margin-left: 4px;
    border: none;
    border-radius: 999px;
    background: #34343c;
    color: #eeeef3;
    cursor: pointer;
    vertical-align: middle;
    transition: background-color 0.15s ease, color 0.15s ease, opacity 0.15s ease;
}
.nh-tag-blacklist-btn:hover {
    background: #532336;
    color: #ff9fb4;
}
.nh-tag-blacklist-btn.is-blacklisted {
    background: #532336;
    color: #ff9fb4;
}
.nh-tag-blacklist-btn.is-loading,
.nh-tag-blacklist-btn:disabled {
    opacity: 0.7;
    cursor: wait;
}
.nh-tag-blacklist-btn i {
    font-size: 10px;
    line-height: 1;
    pointer-events: none;
}
@media (pointer: coarse), (max-width: 720px) {
    .nh-tag-blacklist-btn { position: relative; touch-action: manipulation; }
    .nh-tag-blacklist-btn::before { content: ""; position: absolute; inset: -9px -5px; }
    #nh-helper-quick-tags .nh-helper-tag-btn { padding-inline: 9px; }
    .nh-quick-scroll { scrollbar-width: none; }
}
.nh-blacklist-filter-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin: 12px 0 10px;
}
.nh-blacklist-filter-btn {
    padding: 4px 10px;
    border: 1px solid rgba(255,255,255,0.08);
    border-radius: 999px;
    background: #292930;
    color: var(--nh-color-text-soft);
    cursor: pointer;
    font-size: 12px;
    line-height: 1.2;
    transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
.nh-blacklist-filter-btn:hover {
    background: #383841;
    color: #fff;
}
.nh-blacklist-filter-btn.is-active {
    background: #532336;
    border-color: rgba(237, 37, 83, 0.45);
    color: #ff9fb4;
}
.nh-blacklist-filter-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 18px;
    height: 18px;
    margin-left: 6px;
    padding: 0 5px;
    border-radius: 999px;
    background: rgba(255,255,255,0.08);
    color: inherit;
    font-size: 11px;
    line-height: 1;
}
.nh-blacklist-filter-empty {
    margin: 8px 0 0;
    color: var(--nh-color-text-subtle);
    font-size: 12px;
}
.nh-btn:focus-visible,
.nh-lang-btn:focus-visible,
.nh-helper-tag-btn:focus-visible,
.nh-preview-hotzone:focus-visible,
#nh-web-settings-btn a:focus-visible,
:where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup) .tag-trigger:focus-visible {
    outline: 2px solid var(--nh-color-accent);
    outline-offset: 2px;
    box-shadow: 0 0 0 3px var(--nh-focus-ring);
}
.nh-setting-sub-item input:focus-visible,
.nh-switch input:focus-visible + .nh-slider {
    outline: 2px solid var(--nh-color-accent);
    outline-offset: 2px;
    box-shadow: 0 0 0 3px var(--nh-focus-ring);
}

@media (max-width: 900px) {
    .nh-preview-popup { display: none !important; }
}
@media (max-width: 768px) {
    #nh-settings-overlay { align-items: end; }
    #nh-settings-modal {
        width: 100vw; height: 96dvh; border-radius: 16px 16px 0 0;
        grid-template-columns: minmax(0,1fr); grid-template-rows: auto auto minmax(0,1fr) auto;
        --nh-settings-pad-x: 14px;
    }
    .nh-tabs { flex-direction: row; overflow-x: auto; overscroll-behavior-x: contain; scroll-padding-inline: 10px; border-bottom: var(--nh-line); padding: 4px 10px; scrollbar-width: none; }
    .nh-tab-btn { padding-inline: 10px; font-size: 13px; }
    .nh-tab-btn.active { box-shadow: inset 0 -2px var(--nh-color-accent); }
    .nh-setting-item, .nh-mode-group { padding: 12px; gap: 10px; }
    .nh-mode-options span { font-size: 12px; min-height: 42px; }
    .nh-helper-suggestion-item .content-wrapper { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; white-space: normal; overflow-wrap: anywhere; }
    .nh-helper-tag-btn { min-height: 40px; }
    .nh-helper-suggestion-item .type-badge { width: auto; min-width: 36px; }
    .nh-setting-control-select { min-width: 128px; max-width: 160px; }
    .nh-select-trigger { height: 44px; }
    .nh-select-option, .nh-lang-item { min-height: 40px; }
    .nh-api-key-status { grid-template-columns: 1fr; }
    .nh-settings-actions { gap: 8px; }
    .nh-settings-actions .nh-btn { flex: 1 1 auto; text-align: center; }
    .inline-preview-ui[data-nh-owned="1"] .hotzone { width: 34%; }
    .inline-preview-ui[data-nh-owned="1"] .tag-popup {
        box-sizing: border-box; width: min(220px, 100% - 10px, 100vw - 20px);
        max-height: 180px; left: 5px; top: 22px; overflow-wrap: anywhere;
    }
}
@media (max-width: 520px) {
    #nh-lang-label { display: none; }
    .nh-lang-short { display: inline; }
    .nh-helper-suggestion-box, #nh-helper-quick-tags { animation: none; }
    .nh-lang-arrow { margin-left: 4px; }
    :where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup) .seek-container { height: 16px; }
    :where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup) .seek-bg { height: 2px; }
    :where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup) .seek-container:hover .seek-bg { height: 10px; }
}
@media (prefers-reduced-motion: reduce) {
    .nh-helper-suggestion-item,
    .nh-helper-tag-btn,
    .nh-slider,
    .nh-slider:before,
    .nh-tab-btn,
    :where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup) .seek-bg,
    :where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup) .seek-fill,
    :where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup) .seek-tooltip,
    :where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup) .tag-trigger,
    :where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup, #nh-light-drawer) .tag-pill,
    .nh-select-trigger,
    .nh-select-trigger svg,
    .nh-lang-btn,
    .nh-lang-item,
    #nh-helper-quick-tags,
    .nh-toast,
    .nh-tab-content {
        transition: none !important;
        animation: none !important;
    }
}
`;
    const readerCss = `
#nh-reading-mode-btn.nh-reading-mode-entry {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    box-sizing: border-box;
    height: var(--nh-entry-btn-height, 40px);
    padding: 0 var(--nh-entry-btn-pad-x, 14px);
    margin: 0;
    border: 0;
    border-radius: var(--nh-entry-btn-radius, 3px);
    background: var(--nh-entry-btn-bg, #4d4d4d);
    color: var(--nh-entry-btn-color, #ffffff);
    font-family: var(--nh-font-family);
    font-size: var(--nh-entry-btn-font-size, 14px);
    font-weight: var(--nh-entry-btn-font-weight, 700);
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
    appearance: none;
    text-decoration: none;
    vertical-align: middle;
    transition: filter 0.15s ease, background-color 0.15s ease, opacity 0.15s ease;
}
#nh-reading-mode-btn.nh-reading-mode-entry:hover { filter: brightness(1.12); }
#nh-reading-mode-btn.nh-reading-mode-entry:active { filter: brightness(0.96); }
#nh-reading-mode-btn.nh-reading-mode-entry:focus-visible {
    outline: 2px solid #ff5c83;
    outline-offset: 3px;
}
#nh-reading-mode-btn.nh-reading-mode-entry > i { margin: 0; line-height: 1; }
.nh-reading-mode-entry.is-loading {
    opacity: 0.75;
    pointer-events: none;
}
#nh-reading-overlay {
    position: fixed;
    inset: 0;
    height: 100%;
    height: 100dvh;
    z-index: 10060;
    background: var(--nh-cinema);
    color: #fafafa;
    font: 14px/1.35 var(--nh-font-family);
    font-variant-numeric: tabular-nums;
    color-scheme: dark;
    outline: none;
    --nh-reading-edge: clamp(10px, 2vw, 24px);
    --nh-reading-bottom: max(12px, env(safe-area-inset-bottom));
    --nh-reading-top: max(10px, env(safe-area-inset-top));
}
#nh-reading-overlay *,
#nh-reading-overlay *::before,
#nh-reading-overlay *::after { box-sizing: border-box; }
#nh-reading-overlay [hidden] { display: none !important; }
.nh-reading-scroller {
    position: relative;
    height: 100%;
    overflow: auto;
    overscroll-behavior: contain;
    scrollbar-width: none;
    outline: none;
}
.nh-reading-scroller::-webkit-scrollbar { display: none; }
.nh-reading-pages {
    width: min(var(--nh-reading-scale, 100%), var(--nh-reading-max-width, 1360px));
    margin: 0 auto;
}
.nh-reading-page {
    position: relative;
    margin: 0 0 var(--nh-reading-gap, 10px);
}
.nh-reading-page:last-child { margin-bottom: 0; }
.nh-reading-page img {
    display: block;
    width: 100%;
    height: auto;
    margin: 0 auto;
    background: #18181b;
    border-radius: 0;
    box-shadow: none;
}
/* 比例已知时由 figure 独立占位，移除 src 和短横页都不会触发最小高度变化。 */
.nh-reading-page.has-ratio { width: 100%; }
.nh-reading-page.has-ratio img { position: absolute; inset: 0; height: 100%; }
.nh-reading-page:not(.has-ratio) img { min-height: 120px; }
.nh-reading-page img:not([src]) { color: transparent; font-size: 0; }
#nh-reading-overlay[data-fit="height"] .nh-reading-pages { width: 100%; }
#nh-reading-overlay[data-fit="height"] .nh-reading-page.has-ratio,
#nh-reading-overlay[data-fit="height"] .nh-reading-page img {
    /* 横页按实际高度连续排版，不强制补齐一屏。 */
    max-height: 100vh;
    max-height: 100dvh;
    object-fit: contain;
    background: transparent;
}

/* 工具栏叠放，不占用漫画的排版高度。 */
.nh-reading-topbar,
.nh-reading-dock {
    opacity: 0;
    visibility: hidden;
    transition: opacity .18s ease, visibility .18s;
}
.is-tools-visible .nh-reading-topbar,
.is-tools-visible .nh-reading-dock {
    visibility: visible;
    opacity: 1;
}
.nh-reading-topbar {
    position: absolute;
    z-index: 5;
    top: max(14px, env(safe-area-inset-top));
    left: max(16px, env(safe-area-inset-left));
    max-width: min(460px, calc(100vw - 72px));
    height: 44px;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px;
    background: var(--nh-cinema-bar);
    border: 1px solid #ffffff24;
    border-radius: 14px;
    box-shadow: 0 4px 18px #0003;
    backdrop-filter: blur(16px);
}
.nh-reading-title {
    display: flex;
    align-items: center;
    flex: 1;
    min-width: 0;
    margin-left: 4px;
    font-size: 14px;
    font-weight: 600;
}
.nh-reading-extra-actions { display: flex; align-items: center; gap: 4px; }
.nh-reading-favorite:empty { display: none; }
.nh-reading-favorite .nh-favorite-btn { padding: 0; font-size: 24px; }
.nh-reading-favorite .nh-favorite-btn[aria-pressed="true"] { color: #ff88a3; background: #ed25532b; }
.nh-reading-title-text {
    flex: 1;
    min-width: 0;
    margin-right: 14px;
    white-space: nowrap;
    text-overflow: ellipsis;
    overflow: hidden;
    text-align: left;
}
#nh-reading-overlay .nh-reading-action { appearance: none; }
.nh-reading-action {
    display: inline-flex;
    justify-content: center;
    align-items: center;
    flex: none;
    gap: 7px;
    min-width: 42px;
    height: 42px;
    padding: 0 12px;
    background: transparent;
    color: #f5f5f7;
    border: none;
    border-radius: 10px;
    font: 500 14px/1 var(--nh-font-family);
    white-space: nowrap;
    cursor: pointer;
}
.nh-reading-action svg {
    width: 20px;
    height: 20px;
    fill: none;
    stroke: currentColor;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-width: 1.85;
}
[data-fit="height"] .nh-reading-fit svg { transform: rotate(90deg); }
.nh-reading-autoscroll svg { width: 17px; height: 17px; fill: currentColor; }
.nh-reading-close,
.nh-reading-prev,
.nh-reading-next { padding: 0; }
:where(.nh-reading-topbar) .nh-reading-close { background: rgba(255,255,255,.09); }
#nh-reading-overlay .nh-reading-counter input.nh-reading-tool-input { color: #ff89a3; }
.nh-reading-action:disabled { opacity: .35; cursor: default; }
@media (hover: hover) {
    .nh-reading-action:enabled:hover { background: rgba(255,255,255,.12); }
    .nh-reading-close:hover { background: var(--nh-color-accent); }
}
.nh-reading-action.is-active,
.nh-reading-action:enabled:active {
    color: #ff88a3;
    background: rgba(237,37,83,.18);
}
.nh-reading-action:focus-visible,
.nh-reading-range:focus-visible,
.nh-reading-tool-input-wrap:focus-within,
.nh-reading-counter:focus-within {
    outline: 2px solid #ff7797;
    outline-offset: 1px;
}
.nh-reading-dock {
    position: absolute;
    z-index: 5;
    display: flex;
    align-items: center;
    bottom: calc(var(--nh-reading-bottom) + var(--nh-reading-kb-offset, 0px));
    left: calc(50% + (env(safe-area-inset-left) - env(safe-area-inset-right)) / 2);
    transform: translateX(-50%);
    width: min(820px, calc(100% - 2 * var(--nh-reading-edge) - env(safe-area-inset-left) - env(safe-area-inset-right) - 24px));
    border-radius: 18px;
    border: 1px solid rgba(255,255,255,.16);
    background: var(--nh-cinema-bar);
    box-shadow: 0 5px 24px #0004;
    backdrop-filter: blur(18px);
}
.nh-reading-navigation,
.nh-reading-counter,
.nh-reading-tool-input-wrap {
    display: flex;
    align-items: center;
}
.nh-reading-navigation { flex: 1; min-width: 0; padding: 7px; gap: 4px; }
.nh-reading-actions {
    display: flex;
    align-items: center;
    flex: none;
    padding: 0 7px;
    border-left: 1px solid #ffffff24;
    gap: 2px;
}
.nh-reading-topbar .nh-reading-close { height: 38px; min-width: 38px; }
.nh-reading-topbar .nh-reading-close span, .nh-reading-short { display: none; }
@media (max-width: 960px) {
    .nh-reading-actions .nh-reading-long { display: none; }
    .nh-reading-actions .nh-reading-action { padding: 0; }
}
.nh-reading-counter,
.nh-reading-tool-input-wrap {
    height: 40px;
    gap: 6px;
    border-radius: 9px;
    padding: 0 12px 0 6px;
    color: #ceced5;
    background: rgba(255,255,255,.075);
    font-size: 14px;
    font-weight: 500;
    margin: 0;
}
.nh-reading-counter span { color: #96969f; }
#nh-reading-overlay input.nh-reading-tool-input,
#nh-reading-overlay input.nh-reading-tool-input:where(:hover, :focus) {
    display: block;
    width: 4ch;
    height: 100%;
    margin: 0;
    padding: 0;
    border: 0;
    outline: none;
    background: transparent;
    color: #fff;
    font: 600 16px/1 var(--nh-font-family);
    font-variant-numeric: tabular-nums;
    text-align: right;
    appearance: textfield;
}
.nh-reading-tool-input::-webkit-outer-spin-button,
.nh-reading-tool-input::-webkit-inner-spin-button { appearance: none; margin: 0; }
#nh-reading-overlay input[type="range"].nh-reading-range,
#nh-reading-overlay input[type="range"].nh-reading-range:where(:hover, :focus) {
    min-width: 0; flex: 1; height: 40px; margin: 0 10px;
    padding: 0;
    border: 0;
    background: transparent;
    appearance: none;
    cursor: pointer;
    touch-action: pan-y;
    --nh-track: linear-gradient(to right, var(--nh-color-accent) var(--nh-reading-fill, 0%), rgba(255,255,255,.30) var(--nh-reading-fill, 0%));
}
#nh-reading-overlay input[type="range"].nh-reading-range:hover { --nh-thumb-scale: 1.1; }
#nh-reading-overlay input[type="range"].nh-reading-range:active { --nh-thumb-scale: 1.16; }
#nh-reading-overlay input[type="range"].nh-reading-range::-webkit-slider-runnable-track {
    height: 6px;
    border: 0;
    border-radius: 999px;
    background: var(--nh-track);
}
#nh-reading-overlay input[type="range"].nh-reading-range::-webkit-slider-thumb {
    appearance: none;
    width: 16px;
    height: 16px;
    margin-top: -5px;
    border: 0;
    border-radius: 50%;
    background: #fff;
    box-shadow: var(--nh-range-shadow);
    transform: scale(var(--nh-thumb-scale, 1));
}
#nh-reading-overlay input[type="range"].nh-reading-range::-moz-range-track {
    height: 6px;
    border: 0;
    border-radius: 999px;
    background: var(--nh-track);
}
#nh-reading-overlay input[type="range"].nh-reading-range::-moz-range-thumb {
    appearance: none;
    width: 16px;
    height: 16px;
    border: 0;
    border-radius: 50%;
    background: #fff;
    box-shadow: var(--nh-range-shadow);
    transform: scale(var(--nh-thumb-scale, 1));
}
#nh-reading-overlay input[type="range"].nh-reading-range:disabled { opacity: .4; cursor: default; }
.nh-reading-adjustments {
    position: absolute;
    bottom: calc(100% + 8px);
    left: 50%;
    transform: translateX(-50%);
    width: min(390px, 100%);
    box-sizing: border-box;
    padding: 10px 14px;
    border: 1px solid #ffffff24;
    border-radius: 16px;
    background: #1c1d21f7;
    box-shadow: 0 8px 26px #0005;
    max-height: calc(100vh - 150px);
    max-height: calc(100dvh - 128px - var(--nh-reading-top) - var(--nh-reading-bottom) - var(--nh-reading-kb-offset, 0px));
    overflow: auto;
    overscroll-behavior: contain;
}
.nh-reading-tool-field {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 0;
}
#nh-reading-overlay.is-tools-visible .nh-reading-corner { display: none !important; }
.nh-reading-corner {
    position: absolute;
    left: max(12px, env(safe-area-inset-left));
    bottom: var(--nh-reading-bottom);
    padding: 4px 10px;
    border-radius: 999px;
    color: #ffffffcf;
    background: #08080a80;
    font-size: 12px;
    user-select: none;
    pointer-events: none;
}
.nh-reading-group {
    display: flex;
    flex: 1;
    gap: 3px;
    min-width: 0;
    padding: 3px;
    background: #101114;
    border-radius: 11px;
}
#nh-reading-overlay button.nh-reading-choice {
    appearance: none;
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 4px;
    flex: 1;
    min-width: 0;
    min-height: 34px;
    margin: 0;
    padding: 0;
    border: none;
    border-radius: 8px;
    background: transparent;
    color: #bfc0ca;
    font: 500 13px/1.2 var(--nh-font-family);
    cursor: pointer;
    touch-action: manipulation;
}
#nh-reading-overlay .nh-reading-choice:hover { background: #ffffff12; }
#nh-reading-overlay .nh-reading-choice[aria-pressed="true"] { background: #40424a; color: white; }
#nh-reading-overlay .nh-reading-choice:focus-visible { outline: 2px solid #c9e2ff; }
#nh-reading-overlay .nh-reading-choice[data-choice="concurrency"][data-value="0"] { flex: 1.65; }
.nh-reading-choice i { width: 11px; height: 11px; border: 1px solid #ffffff70; border-radius: 50%; }
.nh-reading-tool-field > span { flex: 0 0 5em; font-size: 13px; }
.nh-reading-tool-field:has([data-choice="corner"]) .nh-reading-group { flex: 0 0 60px; margin-left: auto; }
.nh-reading-tool-input-wrap { width: 86px; }
.nh-reading-tool-input-wrap span { font-size: 12px; white-space: nowrap; }
@media (max-width: 720px), (max-height: 460px) {
    .nh-reading-topbar { display: none; }
    .nh-reading-dock {
        width: min(680px, calc(100% - 24px - env(safe-area-inset-left) - env(safe-area-inset-right)));
    }
    .nh-reading-adjustments {
        max-height: calc(100dvh - 70px - var(--nh-reading-top) - var(--nh-reading-bottom) - var(--nh-reading-kb-offset, 0px));
    }
    .nh-reading-adjustments .nh-reading-title { margin: 0 2px 8px; }
    .nh-reading-adjustments .nh-reading-title-text {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        white-space: normal;
        overflow-wrap: anywhere;
        margin-right: 0;
        line-height: 1.4;
    }
    .nh-reading-action { min-width: 44px; height: 44px; padding: 0; }
    .nh-reading-actions .nh-reading-long { display: none; }
    .nh-reading-actions .nh-reading-action { padding: 0; }
    .nh-reading-navigation { gap: 0; padding: 5px; }
    .nh-reading-counter { padding: 0 9px 0 3px; gap: 4px; }
    #nh-reading-overlay input[type="range"].nh-reading-range { margin: 0 6px; }
}
@media (max-width: 720px) and (height > 460px) {
    .nh-reading-dock { display: block; padding: 4px; }
    .nh-reading-navigation { padding: 0 0 4px; border-bottom: 1px solid #ffffff24; }
    .nh-reading-dock.is-adjusting .nh-reading-navigation { display: none; }
    .nh-reading-actions { padding: 0; border: 0; }
    .nh-reading-actions .nh-reading-action {
        flex: 1 1 0;
        flex-direction: column;
        gap: 4px;
        height: 52px;
        font-size: 12px;
    }
    .nh-reading-actions .nh-reading-short { display: block; }
    .nh-reading-actions .nh-reading-autoscroll svg { height: 20px; }
}
@media (prefers-reduced-motion: reduce) {
    .nh-reading-topbar, .nh-reading-dock { transition: none; }
}
.nh-reading-page.is-loading img {
    opacity: 0.82;
    filter: saturate(0.9);
}
.nh-reading-page.is-error img {
    opacity: 0.45;
}
.nh-reading-page.is-error {
    cursor: pointer;
}
.nh-reading-page .nh-reading-retry {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    padding: 13px 18px;
    border-radius: var(--nh-radius-md);
    background: var(--nh-cinema-bar);
    border: 1px solid rgba(255, 99, 132, 0.45);
    color: #ffd3dd;
    max-width: 95%;
    min-height: 42px;
    height: auto;
    font-size: 14px;
    white-space: normal;
}
.nh-reading-page.is-error:hover .nh-reading-retry {
    background: #46232e;
    border-color: var(--nh-color-accent);
}
.nh-reading-failure-count,
.nh-reading-failures {
    position: absolute;
    right: max(30px, calc(26px + env(safe-area-inset-right)));
    top: calc(var(--nh-reading-top) + 4px);
    z-index: 6;
    background: var(--nh-cinema-bar);
    border: 1px solid #ffffff24;
    border-radius: 12px;
    box-shadow: 0 4px 18px #0003;
    backdrop-filter: blur(16px);
}
#nh-reading-overlay:not(.is-tools-visible) :is(.nh-reading-failure-count, .nh-reading-failures) {
    visibility: hidden;
}
.nh-reading-failure-count {
    color: #ffb1bf;
    padding-inline: 12px;
    font-size: 13px;
}
.nh-reading-failure-count:enabled:hover,
.nh-reading-failure-count[aria-expanded="true"] { background: #46232e; }
.nh-reading-failures {
    top: calc(var(--nh-reading-top) + 56px);
    display: flex;
    flex-direction: column;
    width: min(320px, calc(100% - 52px - env(safe-area-inset-left) - env(safe-area-inset-right)));
    max-height: min(460px, calc(100dvh - var(--nh-reading-top) - var(--nh-reading-bottom) - 188px));
    padding: 6px;
    background: #1c1d21f7;
}
@media (max-height: 460px) {
    .nh-reading-failures { max-height: calc(100dvh - var(--nh-reading-top) - var(--nh-reading-bottom) - 120px); }
}
.nh-reading-failure-list { overflow-y: auto; overscroll-behavior: contain; }
.nh-reading-failure-header, .nh-reading-failure-row, .nh-reading-end-failures, .nh-reading-end-actions {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
}
.nh-reading-failure-header { justify-content: space-between; }
.nh-reading-failure-header .nh-reading-action:first-child, .nh-reading-end-failures {
    color: #ffb1bf;
}
.nh-reading-failure-row { border-top: 1px solid #ffffff16; }
.nh-reading-failure-row span { margin: 0 auto 0 10px; }
.nh-reading-failures .nh-reading-action, .nh-reading-end .nh-reading-action {
    padding-inline: 10px;
    font-size: 13px;
}
.nh-reading-end {
    position: sticky;
    left: 0;
    width: 100%;
    text-align: center;
    padding: 36px 20px calc(80px + var(--nh-reading-bottom));
    color: #ceced5;
}
.nh-reading-end strong { display: block; margin-bottom: 10px; font-size: 15px; }
.nh-reading-end-actions { flex-wrap: wrap; }
@media (max-width: 720px) and (height > 460px) {
    .nh-reading-end { padding-bottom: calc(126px + var(--nh-reading-bottom)); }
}
.nh-reading-scrollbar {
    position: absolute;
    top: max(10px, env(safe-area-inset-top));
    bottom: max(10px, env(safe-area-inset-bottom));
    right: max(0px, env(safe-area-inset-right));
    width: 20px;
    padding: 0 4px 0 8px;
    display: flex;
    justify-content: flex-end;
    cursor: ns-resize;
    z-index: 2;
    touch-action: none;
    user-select: none;
}
.nh-reading-scrollbar-track {
    position: relative;
    flex: none;
    width: 8px;
    height: 100%;
    border-radius: 999px;
    background: rgba(15,15,19,.9);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    box-shadow: 0 0 0 1px #ffffff18, 0 0 4px #0006;
}
.nh-reading-scrollbar-popper {
    position: absolute;
    top: 0;
    right: 24px;
    padding: 6px 10px;
    border-radius: 7px;
    background: #222229f7;
    color: #fafafa;
    font-size: 12px;
    font-weight: 600;
    line-height: 1.35;
    white-space: nowrap;
    box-shadow: 0 5px 16px #0006;
    border: 1px solid #ffffff24;
    opacity: 0;
    pointer-events: none;
    transform: translateY(var(--nh-reading-scrollbar-popper-y, 0px));
}
.nh-reading-scrollbar.is-hovering .nh-reading-scrollbar-popper { opacity: 1; }
.nh-reading-scrollbar-thumb {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    border-radius: 999px;
    background: #ffffff;
    box-shadow: 0 1px 5px #0009;
    pointer-events: none;
    z-index: 3;
}
.nh-reading-scrollbar-item {
    flex: 1 1 0;
    min-height: 0;
    background: rgba(255,255,255,.12);
    pointer-events: none;
}
.nh-reading-scrollbar-item[data-state="wait"] {
    background-image: linear-gradient(rgba(255,255,255,.36), rgba(255,255,255,.36));
    background-size: 100% 0;
    background-repeat: no-repeat;
}
.nh-reading-scrollbar-item[data-state="loading"] { background: rgba(56,189,248,.78); }
.nh-reading-scrollbar-item[data-state="loaded"],
.nh-reading-scrollbar-item[data-state="evicted"] { background: rgba(255,255,255,.36); }
.nh-reading-scrollbar-track .nh-reading-scrollbar-item[data-state="error"] { background: #ef4444; }

@media (max-width: 720px), (max-height: 460px) {
    .nh-reading-scrollbar { display: none; }
}

@media (max-height: 460px) {
    .nh-reading-dock { padding-block: 3px; }
    .nh-reading-adjustments { padding: 6px 10px; }
    .nh-reading-tool-field { padding: 0; }
    .nh-reading-navigation {
        padding-block: 0;
        overflow-x: auto;
        overscroll-behavior-x: contain;
        scrollbar-width: none;
    }
    .nh-reading-navigation .nh-reading-counter { flex: none; }
    #nh-reading-overlay input[type="range"].nh-reading-seek { min-width: 56px; }
    .nh-reading-actions { gap: 0; padding: 0 3px 0 11px; }
}

/* 在滑块末尾留出方形点击区，横屏保持原来的 44px 控件和 52px 底栏。 */
.nh-reading-navigation .nh-reading-thumbnails { padding: 0; }
@media (max-width: 359px), (max-height: 460px) and (max-width: 600px) {
    .nh-reading-navigation .nh-reading-counter { padding-inline: 2px 5px; gap: 2px; }
    #nh-reading-overlay .nh-reading-counter input.nh-reading-tool-input { width: 3.3ch; }
    #nh-reading-overlay input[type="range"].nh-reading-seek { margin-inline: 3px; }
}

.nh-reading-jump-back {
    position: absolute;
    z-index: 4;
    left: 50%;
    transform: translateX(-50%);
    bottom: calc(var(--nh-reading-bottom) + var(--nh-reading-kb-offset, 0px) + 4px);
    display: flex;
    align-items: center;
    border: 1px solid #ffffff30;
    border-radius: 999px;
    overflow: hidden;
    background: #16171cca;
    box-shadow: 0 3px 16px #0004;
    backdrop-filter: blur(12px);
    opacity: 0;
    visibility: hidden;
    transition: opacity .2s, visibility .2s, bottom .18s;
}
.nh-reading-jump-back.is-visible { opacity: 1; visibility: visible; }
.is-tools-visible .nh-reading-jump-back {
    bottom: calc(var(--nh-reading-bottom) + var(--nh-reading-kb-offset, 0px) + 68px);
}
.nh-reading-jump-back .nh-reading-action { height: 38px; border-radius: 0; }
.nh-reading-jump-back .nh-reading-action:focus-visible { outline-offset: -3px; }
.nh-reading-jump-back .nh-reading-return { padding: 0 12px 0 16px; font-size: 13px; }
.nh-reading-jump-back .nh-reading-return-dismiss {
    min-width: 38px;
    padding: 0;
    font-size: 19px;
    color: #ceced5;
    border-left: 1px solid #ffffff24;
}
#nh-reading-overlay:has(.is-adjusting, .nh-reading-failures:not([hidden])) .nh-reading-jump-back {
    visibility: hidden;
    opacity: 0;
}
@media (max-width: 720px) and (height > 460px) {
    .is-tools-visible .nh-reading-jump-back {
        bottom: calc(var(--nh-reading-bottom) + var(--nh-reading-kb-offset, 0px) + 124px);
    }
}

#nh-reading-thumbnails {
    position: absolute;
    inset: 0;
    z-index: 8;
    display: grid;
    place-items: center;
    background: #05060ab3;
    overscroll-behavior: contain;
}
.nh-reading-thumb-sheet {
    width: min(660px, 94vw);
    padding: 0 10px 4px;
    border: 1px solid #ffffff24;
    border-radius: 18px;
    background: #1c1d21;
    box-shadow: 0 12px 38px #0006;
}
.nh-reading-thumb-header {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 5px 4px 5px 9px;
}
.nh-reading-thumb-header strong { font-size: 16px; }
.nh-reading-thumb-header span { margin-right: auto; color: #bfc0ca; font-size: 13px; }
.nh-reading-thumb-scroll {
    overflow: auto;
    overscroll-behavior: contain;
    overflow-anchor: none;
    max-height: min(70vh, 624px);
    padding: 0 5px;
    scrollbar-width: thin;
    scrollbar-color: #ffffff40 transparent;
    outline: none;
}
.nh-reading-thumb-grid { display: grid; align-content: start; gap: 10px; }
#nh-reading-overlay .nh-reading-thumb-card {
    position: relative;
    display: grid;
    place-items: center;
    min-width: 0;
    padding: 0;
    margin: 0;
    border: 2px solid transparent;
    border-radius: 10px;
    overflow: hidden;
    background: #101114;
    color: #e4e4eb;
    font: 600 17px/1.3 var(--nh-font-family);
    font-variant-numeric: tabular-nums;
    appearance: none;
    cursor: pointer;
}
.nh-reading-thumb-card img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
}
.nh-reading-thumb-card.has-image span {
    position: absolute;
    left: 4px;
    bottom: 4px;
    z-index: 1;
    border-radius: 6px;
    padding: 2px 6px;
    background: #07080bea;
    color: white;
    font-size: 12px;
}
#nh-reading-overlay .nh-reading-thumb-card[aria-current] { border-color: #ff7797; }
#nh-reading-overlay .nh-reading-thumb-card[aria-current] span { background: #bb1643; color: #fff; }
#nh-reading-overlay .nh-reading-thumb-card.is-error::after {
    content: '';
    position: absolute;
    top: 6px;
    right: 6px;
    width: 12px;
    height: 12px;
    border: 2px solid #200308;
    border-radius: 50%;
    background: #ff4040;
    box-shadow: 0 0 0 1px #fff9;
}
#nh-reading-overlay .nh-reading-thumb-card:is(:focus-visible, :hover) {
    outline: 2px solid #fff;
    outline-offset: -4px;
}
@media (max-width: 720px), (max-height: 460px) {
    #nh-reading-thumbnails { place-items: end center; }
    .nh-reading-thumb-sheet {
        width: min(100%, 640px);
        padding: 0 max(8px, env(safe-area-inset-right)) var(--nh-reading-bottom) max(8px, env(safe-area-inset-left));
        border-radius: 20px 20px 0 0;
        animation: nh-reading-sheet-in .16s ease-out;
    }
    .nh-reading-thumb-scroll { max-height: min(62dvh, 426px); }
    .nh-reading-jump-back .nh-reading-action { min-width: 44px; height: 44px; }
}
@media (max-width: 720px) and (min-width: 500px), (max-height: 460px) {
    .nh-reading-thumb-scroll { max-height: min(62dvh, 284px); }
}
@keyframes nh-reading-sheet-in { from { transform: translateY(12%); opacity: .6; } }
@media (prefers-reduced-motion: reduce) {
    .nh-reading-thumb-sheet { animation: none; }
    .nh-reading-jump-back { transition: none; }
}
`;
    const previewCss = `
/* Preview Feature Styles */
.gallery.is-previewing .cover { padding-bottom: 0 !important; height: auto !important; display: flex; flex-direction: column; }
.gallery.is-previewing .cover img:not(.inline-preview-ui *, .tag-popup *) { position: relative !important; height: auto !important; width: 100% !important; max-height: none !important; object-fit: contain; }
.inline-preview-ui[data-nh-owned="1"] { position: absolute; top: 0; left: 0; width: 100%; height: 100%; z-index: 10; pointer-events: none; }
.gallery:is(:hover, .is-previewing) .inline-preview-ui[data-nh-owned="1"] { pointer-events: auto; }
.gallery.is-previewing { vertical-align: top !important; }
.gallery:not(:hover, .is-previewing) .inline-preview-ui[data-nh-owned="1"]:not(.is-dragging) :is(.hotzone, .seek-container) { visibility: hidden; }
.inline-preview-ui[data-nh-owned="1"] .hotzone { position: absolute; top: 0; height: calc(100% - 15px); width: 40%; cursor: default; z-index: 20; }
.inline-preview-ui[data-nh-owned="1"] .hotzone-left { left: 0; } .inline-preview-ui[data-nh-owned="1"] .hotzone-right { right: 0; }
:where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup) .seek-container { position: absolute; bottom: 0; left: 0; width: 100%; height: 20px; z-index: 40; cursor: pointer; display: flex; align-items: flex-end; }
.inline-preview-ui[data-nh-owned="1"] .seek-container { touch-action: none; user-select: none; }
.inline-preview-ui[data-nh-owned="1"].is-dragging { display: block; }
.inline-preview-ui[data-nh-owned="1"].is-dragging .seek-tooltip { opacity: 1; }
:where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup) .seek-bg { width: 100%; height: 3px; background: rgba(255,255,255,0.2); transition: height 0.1s; position: relative; backdrop-filter: blur(2px); }
:where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup) .seek-container:hover .seek-bg { height: 15px; background: rgba(255,255,255,0.3); }
:where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup) .seek-fill { height: 100%; background: var(--nh-color-accent); width: 0%; transition: width 0.1s; }
:where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup) .seek-tooltip { position: absolute; bottom: 17px; transform: translateX(-50%); background: var(--nh-color-accent); color: #fff; font-size: 10px; padding: 2px 4px; border-radius: .3em; opacity: 0; pointer-events: none; white-space: nowrap; font-weight: bold; transition: opacity 0.1s; }
:where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup) .seek-container:hover .seek-tooltip { opacity: 1; }
:where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup) .tag-trigger { position: absolute; top: 5px; left: 5px; background: rgba(0,0,0,0.6); color: #fff; font-size: 10px; padding: 2px 6px; border-radius: .3em; cursor: help; z-index: 50; font-family: var(--nh-font-family); opacity: 0.7; border: 1px solid rgba(255,255,255,0.2); transition: all 0.2s; }
:where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup) .tag-trigger:hover { opacity: 1; background: var(--nh-color-accent); border-color: var(--nh-color-accent); }
:where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup) .tag-popup { display: none; position: absolute; top: 25px; left: 5px; width: 215px; max-height: 250px; overflow-y: auto; background: rgba(15,15,15,0.95); color: #ddd; border: 1px solid var(--nh-color-border); border-radius: .3em; padding: 8px; font-size: 11px; z-index: 60; box-shadow: var(--nh-shadow-sm); text-align: left; line-height: 1.4; }
.nh-preview-popup .tag-trigger:hover + .tag-popup, .nh-preview-popup .tag-popup:hover { display: block; }
.inline-preview-ui[data-nh-owned="1"] .tag-trigger {
    appearance: none; box-sizing: border-box; height: 24px; min-width: 32px; margin: 0;
    line-height: 1; cursor: pointer; pointer-events: auto;
}
@media (hover: hover) and (pointer: fine) {
    .gallery:not(:hover, :focus-within, .is-previewing) .inline-preview-ui[data-nh-owned="1"] .tag-trigger {
        opacity: 0; pointer-events: none;
    }
}
.inline-preview-ui[data-nh-owned="1"] .tag-popup { top: 29px; }
.gallery:has(> .nh-block-gallery-btn) .inline-preview-ui[data-nh-owned="1"] .tag-popup { top: 65px; }
.inline-preview-ui[data-nh-owned="1"].is-tags-open .tag-popup { display: block; pointer-events: auto; }
@media (pointer: coarse) {
    .inline-preview-ui[data-nh-owned="1"] .tag-trigger { height: 36px; min-width: 44px; }
    .inline-preview-ui[data-nh-owned="1"] .tag-popup { top: 41px; }
    .gallery:has(> .nh-block-gallery-btn) .inline-preview-ui[data-nh-owned="1"] .tag-popup { top: 81px; }
}
:where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup, #nh-light-drawer) .tag-category { color: var(--nh-color-accent); font-weight: bold; margin-bottom: 2px; margin-top: 6px; font-size: 10px; text-transform: uppercase; }
:where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup, #nh-light-drawer) .tag-category:first-child { margin-top: 0; }
:where(.inline-preview-ui[data-nh-owned="1"], .nh-preview-popup, #nh-light-drawer) .tag-pill { display: inline-block; transition: all 0.2s; background: var(--nh-color-border); padding: 1px 4px; margin: 1px; border-radius: .3em; color: var(--nh-color-text-soft); }
.nh-tag-popup-state { padding: 10px; text-align: center; color: var(--nh-color-text-subtle); font-style: italic; }
.nh-empty-state { padding: 5px; color: var(--nh-color-text-subtle); }
.nh-preview-popup {
    --nh-preview-popup-width: 34vw;
    --nh-preview-popup-max-height: 70vh;
    --nh-preview-popup-media-width: auto;
    --nh-preview-popup-media-height: var(--nh-preview-popup-max-height);
    position: fixed;
    top: 0;
    left: 0;
    width: min(var(--nh-preview-popup-width), calc(100vw - 24px));
    padding: 10px 10px 12px;
    border-radius: 14px;
    background: var(--nh-cinema-bar);
    border: 1px solid rgba(255,255,255,0.08);
    box-shadow: 0 18px 44px rgba(0,0,0,0.42);
    z-index: 10020;
    opacity: 0;
    pointer-events: none;
    transform: translate3d(0, 8px, 0) scale(0.98);
    transition: opacity 0.16s ease, transform 0.16s ease;
    visibility: hidden;
}
.nh-preview-popup.is-visible {
    visibility: visible;
    opacity: 1;
    pointer-events: auto;
    transform: translate3d(0, 0, 0) scale(1);
}
.nh-preview-media {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    width: min(100%, var(--nh-preview-popup-media-width));
    height: var(--nh-preview-popup-media-height);
    margin: 0 auto;
    border-radius: 10px;
    background: var(--nh-cinema);
}
.nh-preview-image {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
    background: #101010;
}
.nh-preview-image.is-empty {
    visibility: hidden;
}
.nh-preview-hotzone {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 24%;
    border: none;
    padding: 0;
    background: transparent;
    cursor: pointer;
    z-index: 2;
}
.nh-preview-hotzone::before {
    content: "";
    position: absolute;
    inset: 0;
    opacity: 0;
    transition: opacity 0.18s ease;
}
.nh-preview-hotzone:hover::before,
.nh-preview-hotzone:focus-visible::before {
    opacity: 1;
}
.nh-preview-hotzone-left { left: 0; }
.nh-preview-hotzone-left::before { background: linear-gradient(90deg, rgba(0,0,0,0.34), transparent); }
.nh-preview-hotzone-right { right: 0; }
.nh-preview-hotzone-right::before { background: linear-gradient(270deg, rgba(0,0,0,0.34), transparent); }
.nh-preview-popup .tag-trigger {
    top: 8px;
    left: 8px;
    z-index: 4;
}
.nh-preview-popup .tag-popup {
    top: 34px;
    left: 8px;
    width: min(320px, calc(100vw - 48px));
    max-height: 240px;
    z-index: 5;
}
.nh-preview-popup .seek-container {
    position: relative;
    left: auto;
    bottom: auto;
    width: 100%;
    height: 24px;
    margin-top: 10px;
    align-items: center;
}
.nh-preview-popup .seek-bg {
    height: 4px;
    border-radius: 999px;
    overflow: hidden;
}
.nh-preview-popup .seek-container:hover .seek-bg,
.nh-preview-popup.is-dragging .seek-bg {
    height: 12px;
}
.nh-preview-popup .seek-tooltip {
    bottom: 18px;
}

.gallery:has(> .nh-preview-launch-btn) { position: relative; }
/* 收藏页移除键可能仅在悬停时出现，覆盖尺寸观察器写入的右侧偏移。 */
.gallery:has(.remove-button) > .nh-preview-launch-btn { left: 8px; right: auto !important; }
.gallery > .nh-preview-launch-btn { appearance: none; }
.nh-preview-launch-btn {
    position: absolute; bottom: 8px; right: 8px; z-index: 12;
    display: grid; place-items: center; width: 40px; height: 40px; padding: 0;
    background: #101014de; border: 1px solid #ffffff55; color: white;
    border-radius: 9px; cursor: pointer; transition: opacity .16s, background .16s;
    opacity: 0; pointer-events: none;
}
.gallery:hover .nh-preview-launch-btn, .gallery:focus-within .nh-preview-launch-btn {
    opacity: 1; pointer-events: auto;
}
.nh-preview-launch-btn:is(:hover,:focus-visible) { background: var(--nh-color-accent); }
@media (hover: none), (pointer: coarse), (max-width: 900px) {
    .nh-preview-launch-btn { opacity: .88; pointer-events: auto; }
}
@media (prefers-reduced-motion: reduce) { .nh-preview-launch-btn { transition: none; } }
#nh-preview-modal {
    position: fixed; inset: 0; margin: 0; padding: 0; border: 0;
    max-width: none; max-height: none; width: 100%; height: 100dvh;
    display: grid; grid-template-columns: minmax(0,1fr); grid-template-rows: auto minmax(0,1fr) auto;
    background: var(--nh-cinema); color: #fafafa; overflow: hidden;
    font: 14px/1.4 var(--nh-font-family); font-variant-numeric: tabular-nums; color-scheme: dark;
}
#nh-preview-modal [hidden] { display: none !important; }
#nh-preview-modal :is(button,a) {
    display: inline-flex; align-items: center; justify-content: center; flex: none;
    min-height: 36px; min-width: 36px; border-radius: 7px; padding: 0 12px;
    appearance: none; background: #ffffff0d; color: #fafafa; font: inherit; font-weight: 600;
    border: none; text-decoration: none; cursor: pointer;
}
#nh-preview-modal :disabled { opacity: .4; cursor: default; }
#nh-preview-modal :is(button:enabled,a):hover { background: #ffffff24; }
#nh-preview-modal .nh-light-read:enabled { background: var(--nh-color-accent); }
#nh-preview-modal button.nh-light-tags[aria-expanded=true]:enabled {
    background: rgba(237,37,83,.18);
    box-shadow: inset 0 0 0 1px rgba(237,37,83,.48);
    color: #ff88a3;
}
#nh-preview-modal .nh-light-read:enabled:hover { background: var(--nh-color-accent-hover); }
#nh-preview-modal :focus-visible { outline: 2px solid #fff; outline-offset: 1px; }
.nh-light-top, .nh-light-bottom {
    display: flex; align-items: center; gap: 8px; min-width: 0;
    background: var(--nh-cinema-bar); padding: 6px max(14px,env(safe-area-inset-right)) 6px max(14px,env(safe-area-inset-left));
}
.nh-light-top { padding-top: max(6px,env(safe-area-inset-top)); }
.nh-light-actions { display: flex; gap: 6px; }
.nh-light-quick { display: flex; gap: 4px; }
#nh-preview-modal .nh-light-quick button { padding: 0; width: 36px; }
#nh-preview-modal .nh-light-favorite { font: 24px/1 var(--nh-font-family); }
#nh-preview-modal .nh-light-favorite[aria-pressed=true] { color: #ff7092; background: #ed25532b; }
#nh-preview-modal .nh-light-later[aria-pressed=true] { color: #ffcf80; background: #ffc0611f; }
#nh-preview-modal .nh-light-later[aria-pressed=true] svg { fill: currentColor; }
#nh-preview-modal .nh-light-block:hover { color: #ff98ab; }
#nh-preview-modal > .nh-toast {
    position: absolute; z-index: 2; top: 50%; left: 50%; transform: translate(-50%,-50%);
    box-sizing: border-box; width: max-content; max-width: calc(100% - 32px); pointer-events: none;
}
#nh-preview-title { flex: 1; margin: 0 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 15px; }
#nh-preview-modal .nh-light-close { font-size: 25px; padding: 0; font-weight: 400; }
.nh-light-stage { display: grid; place-items: center; min-height: 0; grid-template: 100% / 100%; touch-action: pan-y pinch-zoom; }
.nh-light-stage > * { grid-area: 1 / 1; }
.nh-light-stage img { width: auto; height: auto; max-height: 100%; max-width: 100%; object-fit: contain; }
.nh-light-wait { display: grid; place-items: center; height: 85%; width: min(80%,54vh); background: #18181b; color: #bfbfc6; }
.nh-light-stage img:not([hidden]) ~ .nh-light-wait {
    align-self: end; margin-bottom: 12px; padding: 5px 12px; border-radius: 16px;
    width: auto; height: auto; background: #101014db; color: white; font-size: 12px; pointer-events: none;
}
#nh-preview-modal .nh-light-retry { background: #221820f2; color: #ffb8c7; border: 1px solid #ed255380; }
#nh-preview-modal .nh-light-retry:enabled:hover { background: #482330; }
#nh-preview-modal :is(.nh-light-prev,.nh-light-next) { font: 32px/1 Arial; padding: 0; width: 44px; height: 44px; }
@media (min-width: 901px) and (hover: hover) and (pointer: fine) {
    #nh-preview-modal :is(.nh-light-prev,.nh-light-next) { position: absolute; top: calc(50% - 22px); background: #252529e8; }
    #nh-preview-modal .nh-light-prev { left: 3vw; }
    #nh-preview-modal .nh-light-next { right: 3vw; }
}
.nh-light-bottom { justify-self: center; width: min(100%,740px); box-sizing: border-box; border-radius: 10px 10px 0 0; gap: 12px; }
.nh-light-bottom output { color: inherit; font: inherit; min-width: 5.5em; text-align: center; }
.nh-light-slider { position: relative; flex: 1; min-width: 0; }
#nh-preview-modal .nh-light-slider input[type="range"],
#nh-preview-modal .nh-light-slider input[type="range"]:hover,
#nh-preview-modal .nh-light-slider input[type="range"]:focus {
    display: block; width: 100%; height: 34px; margin: 0;
    padding: 0;
    border: 0;
    background: transparent;
    appearance: none;
    cursor: pointer;
    touch-action: none;
    --nh-track: linear-gradient(to right, var(--nh-color-accent) var(--nh-fill, 0%), rgba(255,255,255,.30) var(--nh-fill, 0%));
}
#nh-preview-modal .nh-light-slider input[type="range"]:hover { --nh-thumb-scale: 1.1; }
#nh-preview-modal .nh-light-slider input[type="range"]:active { --nh-thumb-scale: 1.16; }
#nh-preview-modal .nh-light-slider input[type="range"]::-webkit-slider-runnable-track {
    height: 6px;
    border: 0;
    border-radius: 999px;
    background: var(--nh-track);
}
#nh-preview-modal .nh-light-slider input[type="range"]::-webkit-slider-thumb {
    appearance: none;
    width: 16px;
    height: 16px;
    margin-top: -5px;
    border: 0;
    border-radius: 50%;
    background: #fff;
    box-shadow: var(--nh-range-shadow);
    transform: scale(var(--nh-thumb-scale, 1));
}
#nh-preview-modal .nh-light-slider input[type="range"]::-moz-range-track {
    height: 6px;
    border: 0;
    border-radius: 999px;
    background: var(--nh-track);
}
#nh-preview-modal .nh-light-slider input[type="range"]::-moz-range-thumb {
    appearance: none;
    width: 16px;
    height: 16px;
    border: 0;
    border-radius: 50%;
    background: #fff;
    box-shadow: var(--nh-range-shadow);
    transform: scale(var(--nh-thumb-scale, 1));
}
.nh-light-slider span { position: absolute; bottom: 100%; transform: translateX(-50%); background: var(--nh-color-accent); padding: 4px 8px; border-radius: 5px; pointer-events: none; }
#nh-light-drawer {
    position: absolute; top: calc(54px + env(safe-area-inset-top)); right: 12px;
    box-sizing: border-box; width: min(330px,100% - 24px); max-height: 60%;
    overflow: auto; overscroll-behavior: contain; background: #1c1c21;
    border: 1px solid #ffffff24; border-radius: 10px; padding: 16px; box-shadow: var(--nh-shadow-md);
}
#nh-light-drawer .tag-category { font-size: 13px; margin: 14px 0 5px; color: #ff809c; }
#nh-light-drawer .tag-category:first-child { margin-top: 0; }
#nh-light-drawer .tag-pill { padding: 4px 7px; margin: 2px; color: #fafafa; background: #313137; overflow-wrap: anywhere; }
:is(#nh-light-drawer, .nh-preview-popup, .inline-preview-ui[data-nh-owned="1"]) .tag-pill :is(.nh-inline-subtag, .nh-translated-tag, .nh-original-tag) {
    color: #d4d4dc;
    opacity: .92;
}
@media (max-width: 900px), (hover: none), (pointer: coarse) {
    .nh-light-top, .nh-light-bottom { gap: 4px; padding-inline: 8px; }
    #nh-preview-modal :is(button,a) { padding-inline: 8px; min-height: 40px; }
    #nh-preview-title { margin: 0 4px; font-size: 14px; }
    .nh-light-bottom { display: grid; grid-template-columns: auto auto auto 1fr; padding: 0 12px max(8px,env(safe-area-inset-bottom)); }
    .nh-light-slider { grid-area: 1 / 1 / 2 / -1; margin-inline: 10px; }
    .nh-light-actions { justify-self: end; }
    .nh-light-actions:has(.nh-light-resume) {
        grid-column: 1 / -1; justify-self: stretch; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .nh-light-bottom:has(.nh-light-resume) { grid-template-columns: auto 1fr auto; }
    .nh-light-bottom:has(.nh-light-quick) { grid-template-columns: auto minmax(0,1fr) auto auto; }
    .nh-light-bottom:has(.nh-light-quick) output { min-width: 0; font-size: 13px; }
    .nh-light-bottom:has(.nh-light-quick) .nh-light-actions {
        grid-column: 1 / -1; justify-self: stretch; display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0,1fr);
    }
    #nh-preview-modal .nh-light-bottom .nh-light-quick button { width: 40px; }
    #nh-preview-modal .nh-light-actions button { line-height: 1.25; padding-block: 4px; }
    .nh-light-top, .nh-light-bottom { padding-left: max(8px,env(safe-area-inset-left)); padding-right: max(8px,env(safe-area-inset-right)); }
}
`;
    const diagnosticsCss = `
#nh-dev-panel { position: fixed; right: 12px; bottom: 12px; width: min(300px, calc(100vw - 24px)); background: rgba(20,20,20,0.92); border: 1px solid var(--nh-color-border); border-radius: var(--nh-radius-md); z-index: 10050; color: #ddd; font-size: 11px; line-height: 1.35; font-family: Consolas, monospace; box-shadow: 0 8px 20px rgba(0,0,0,0.45); pointer-events: none; }
#nh-dev-panel .hd { padding: 6px 8px; border-bottom: 1px solid var(--nh-color-border); color: var(--nh-color-accent); font-weight: bold; }
#nh-dev-panel .groups { padding: 6px; display: flex; flex-direction: column; gap: 6px; }
#nh-dev-panel .group { border: 1px solid var(--nh-color-border); border-radius: var(--nh-radius-sm); background: rgba(255,255,255,0.02); overflow: hidden; }
#nh-dev-panel .gh { padding: 4px 6px; border-bottom: 1px solid var(--nh-color-border); color: var(--nh-color-accent); font-weight: bold; background: rgba(255,255,255,0.03); }
#nh-dev-panel .gsh { padding: 4px 6px; color: var(--nh-color-text-subtle); font-size: 10px; text-transform: uppercase; letter-spacing: 0.3px; border-top: 1px solid rgba(255,255,255,0.04); background: rgba(255,255,255,0.015); }
#nh-dev-panel .gsh:first-of-type { border-top: none; }
#nh-dev-panel .gsb { padding: 4px 6px; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 1px 6px; }
#nh-dev-panel .gb { padding: 5px 6px; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 1px 6px; }
#nh-dev-panel .gsb .k { color: var(--nh-color-text-muted); }
#nh-dev-panel .gsb .v { color: var(--nh-color-text); text-align: right; max-width: 132px; word-break: break-all; }
#nh-dev-panel .gb .k { color: var(--nh-color-text-muted); }
#nh-dev-panel .gb .v { color: var(--nh-color-text); text-align: right; max-width: 132px; word-break: break-all; }
`;
    const libraryCss = `
/* 只控制注入的菜单项，折叠、滚动和抽屉开关由站点管理。 */
ul.menu.left > li.nh-library-nav {
    display: inline-flex; align-items: center; height: 100%; vertical-align: middle; flex: 0 0 auto;
}
#nh-library-nav-btn {
    appearance: none; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    box-sizing: border-box; height: 100%; min-height: 40px; padding: 0 10px; margin: 0;
    background: transparent; border: 0; color: inherit; font: inherit; font-weight: 500;
    white-space: nowrap; cursor: pointer;
}
#nh-library-nav-btn:hover { background: #80808026; }
ul.menu.left[data-nh-nav-layout="drawer"] > li.nh-library-nav {
    display: block; float: none; width: 100%; height: auto; margin: 0; padding: 0;
}
ul.menu.left[data-nh-nav-layout="drawer"] #nh-library-nav-btn { width: 100%; min-height: 44px; padding: 0 14px; }
@media (max-width: 1199px) {
    ul.menu.left[data-nh-nav-layout="inline"] #nh-library-nav-btn span { display: none; }
}

#nh-library-overlay {
    position: fixed; inset: 0; z-index: 10100; width: 100%; height: 100dvh; max-width: none; max-height: none;
    margin: 0; padding: 0; border: 0; background: #050507aa; overflow: hidden; color-scheme: dark;
    color: var(--nh-color-text); text-align: left; font: 14px/1.45 var(--nh-font-family);
}
#nh-library-overlay[open] { display: grid; place-items: center; }
#nh-library-overlay::backdrop { background: transparent; }
#nh-library-overlay, #nh-library-overlay * { box-sizing: border-box; }
#nh-library-overlay [hidden] { display: none; }
.nh-library-panel {
    --nh-library-pad: 24px;
    --nh-library-line: 1px solid #ffffff16;
    display: flex; flex-direction: column; width: min(92vw, 860px); height: min(88dvh, 740px);
    border: var(--nh-library-line); border-radius: 16px; box-shadow: 0 18px 70px #0007;
    background: #141417; overflow: auto; overscroll-behavior: contain;
}
.nh-library-panel > * { flex: none; }
#nh-library-overlay :is(input, select, button) {
    margin: 0; padding: 0 10px; min-height: 36px; border: 1px solid transparent; border-radius: var(--nh-radius-md);
    font: inherit; font-size: 13px; color: var(--nh-color-text-soft); background: transparent;
    cursor: pointer; box-shadow: none; text-shadow: none;
}
#nh-library-overlay button {
    appearance: none; display: inline-flex; gap: 6px; justify-content: center; align-items: center; white-space: nowrap;
}
#nh-library-overlay button:hover:enabled { background: var(--nh-color-bg-elevated); color: white; }
#nh-library-overlay button:disabled { opacity: .48; cursor: default; }
#nh-library-overlay :is(button, a, input, select):focus-visible, #nh-library-nav-btn:focus-visible {
    outline: 2px solid #ff91aa; outline-offset: -2px;
}
.nh-library-header, .nh-library-tools, .nh-library-tabs, .nh-library-confirm {
    display: flex; align-items: center; padding-inline: var(--nh-library-pad);
}
.nh-library-header { padding-block: 14px 10px; justify-content: space-between; }
#nh-library-overlay .nh-library-heading { font-size: 20px; font-weight: 650; line-height: 1.4; margin: 0; padding: 0; color: #fafafa; }
.nh-library-tools { gap: 4px; }
#nh-library-overlay :is(.nh-library-search, .nh-library-scope) {
    min-width: 0; height: 38px; background: var(--nh-color-bg); border: 1px solid var(--nh-color-border-strong);
    color: var(--nh-color-text);
}
#nh-library-overlay .nh-library-search { flex: 1; width: auto; margin-right: 8px; cursor: text; font-size: 14px; }
#nh-library-overlay .nh-library-search::placeholder { color: var(--nh-color-text-muted); }
.nh-library-note { color: #ffc2ce; margin: 10px var(--nh-library-pad) 0; font-size: 13px; }
.nh-library-confirm {
    margin-top: 10px; padding-block: 10px; background: var(--nh-color-accent-soft);
    gap: 8px; font-size: 13px; flex-wrap: wrap;
}
.nh-library-question { flex: 1 1 200px; }
#nh-library-overlay .nh-library-accept { background: var(--nh-color-accent-hover); color: #fff; }
#nh-library-overlay .nh-library-accept:hover:enabled { background: var(--nh-color-accent); }
.nh-library-tabs { gap: 20px; border-bottom: var(--nh-library-line); margin-top: 10px; }
#nh-library-overlay .nh-library-tab { height: 46px; padding: 0 4px; font-size: 14px; border: 0; border-radius: 0; }
#nh-library-overlay .nh-library-tab[aria-selected="true"] {
    box-shadow: inset 0 -3px var(--nh-color-accent); color: white; font-weight: 600;
}
.nh-library-count {
    min-width: 21px; padding: 1px 5px; background: #ffffff12; color: #c2c2ca;
    font-size: 12px; font-variant-numeric: tabular-nums; border-radius: 6px;
}
.nh-library-tab[aria-selected="true"] .nh-library-count { color: #ff9fb4; background: #ed255328; }
.nh-library-panel > .nh-library-list {
    flex: 1 1 auto; min-height: 120px; overflow: auto; overscroll-behavior: contain;
    padding-inline: var(--nh-library-pad); scrollbar-width: thin; background: var(--nh-color-bg);
}
.nh-library-empty { margin: 0; padding: 60px 0; text-align: center; color: var(--nh-color-text-muted); }
.nh-library-card { display: flex; gap: 16px; align-items: center; padding-block: 16px; }
.nh-library-card + .nh-library-card { border-top: var(--nh-library-line); }
.nh-library-cover {
    position: relative; display: grid; place-items: center; width: 68px; aspect-ratio: 5/7;
    border-radius: 5px; background: #2a2a31; overflow: hidden; flex: none;
}
.nh-library-cover::before {
    content: ""; width: 30%; height: 32%; border: 2px solid #696972;
    border-radius: 3px; box-shadow: inset 4px 0 #696972;
}
.nh-library-cover :is(img, canvas) { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.nh-library-info { min-width: 0; flex: 1; }
#nh-library-overlay a.nh-library-title {
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;
    font-size: 15px; font-weight: 600; color: #fafafa; overflow-wrap: anywhere; text-decoration: none;
}
#nh-library-overlay a.nh-library-title:hover { color: #ff91aa; }
.nh-library-meta {
    display: flex; justify-content: space-between; flex-wrap: wrap; gap: 2px 8px; margin: 8px 0 6px;
    font-size: 13px; font-variant-numeric: tabular-nums; color: var(--nh-color-text-soft); overflow-wrap: anywhere;
}
.nh-library-time { color: var(--nh-color-text-muted); }
.nh-library-track { height: 4px; background: #ffffff1c; border-radius: 4px; overflow: hidden; }
.nh-library-fill { height: 100%; background: var(--nh-color-accent); }
.nh-library-actions { display: flex; align-items: center; gap: 4px; margin-left: 14px; }
#nh-library-overlay .nh-library-read {
    color: #ffafc0; background: var(--nh-color-accent-soft); border-color: #ed255349;
    font-weight: 600; margin-right: 4px; padding: 0 14px;
}
#nh-library-overlay .nh-library-read:hover:enabled { background: var(--nh-color-accent-hover); color: white; }
#nh-library-overlay :is(.nh-library-close, .nh-library-mark, .nh-library-remove) { width: 36px; padding: 0; }
#nh-library-overlay .nh-library-mark[aria-pressed="true"],
#nh-library-overlay .nh-library-remove:hover:enabled, #nh-library-overlay .nh-library-clear:hover:enabled { color: #ff91aa; }
.nh-library-mark[aria-pressed="true"] svg { fill: currentColor; }
dialog[open] .nh-library-toast {
    position: fixed; bottom: max(24px, env(safe-area-inset-bottom)); left: 50%; transform: translateX(-50%);
    width: max-content; max-width: calc(100vw - 32px); z-index: 1; pointer-events: none;
}

@media (max-width: 700px) {
    .nh-library-panel {
        --nh-library-pad: 14px;
        width: 100%; height: 100dvh; border: 0; border-radius: 0;
        padding: env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left);
    }
    .nh-library-header { padding-block: 6px; }
    .nh-library-tools { flex-wrap: wrap; justify-content: space-between; gap: 2px; }
    #nh-library-overlay .nh-library-search { flex: 1 0 100%; margin: 0 0 3px; font-size: 16px; }
    #nh-library-overlay button { min-height: 42px; padding-inline: 6px; }
    #nh-library-overlay :is(.nh-library-close, .nh-library-mark, .nh-library-remove) { width: 42px; }
    .nh-library-confirm { margin-top: 0; justify-content: end; }
    .nh-library-question { flex-basis: 100%; }
    #nh-library-overlay .nh-library-scope { width: 100%; }
    .nh-library-tabs { justify-content: space-between; gap: 0; margin-top: 0; }
    #nh-library-overlay .nh-library-tab { gap: 4px; padding: 0 2px; font-size: 13px; }
    .nh-library-list { padding-bottom: env(safe-area-inset-bottom); }
    .nh-library-card { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 10px; padding-block: 14px; }
    .nh-library-cover { grid-row: 1 / 3; width: 80px; align-self: start; }
    .nh-library-info, .nh-library-actions { grid-column: 2; }
    .nh-library-info:first-child, .nh-library-info:first-child + .nh-library-actions { grid-column: 1 / 3; }
    .nh-library-actions { margin: 0; }
    #nh-library-overlay .nh-library-read { margin-right: auto; }
}
@media (max-width: 370px) {
    .nh-library-panel { --nh-library-pad: 10px; }
    .nh-library-cover { width: 64px; }
    #nh-library-overlay .nh-library-tools button { padding-inline: 3px; font-size: 12px; }
    #nh-library-overlay .nh-library-tab { flex-direction: column; gap: 1px; height: 50px; flex: 1; }
}
@media (max-height: 460px) {
    .nh-library-panel > .nh-library-list { flex: none; overflow: visible; }
}
`;
    const filtersCss = `
/* 列表工具条保持在网格外，隐藏卡片交给 base.css 的 .nh-helper-hidden。 */
#nh-gallery-filters, #nh-block-manager {
    box-sizing: border-box;
    color-scheme: dark;
    background: var(--nh-color-bg, #1c1c21);
    color: var(--nh-color-text-soft, #ccc);
    border: 1px solid var(--nh-color-border, #333);
    border-radius: 6px;
    font: 13px/1.45 var(--nh-font-family, sans-serif);
    text-align: left;
}
#nh-gallery-filters {
    margin: 10px auto 14px;
    width: min(100%, 1180px);
    padding: 5px 8px;
}
.nh-filters-row, .nh-filter-chips, #nh-filter-panel, #nh-block-manager :is(header, footer, .nh-block-tools, .nh-block-item) {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
}
:is(#nh-gallery-filters, #nh-block-manager) [hidden], .nh-filter-chips:empty { display: none; }
:is(#nh-gallery-filters, #nh-block-manager) button, #nh-block-detail, .gallery > .nh-block-gallery-btn {
    appearance: none;
}
:is(#nh-gallery-filters, #nh-block-manager) :is(button, input, select), #nh-block-detail {
    box-sizing: border-box;
    color: inherit;
    font: inherit;
    border: 1px solid transparent;
    border-radius: 4px;
    background: transparent;
    padding: 5px 9px;
    min-height: 31px;
    width: auto;
    margin: 0;
    cursor: pointer;
}
:is(#nh-gallery-filters, #nh-block-manager) :is(input:not([type=checkbox]), select) {
    background: #121215;
    color: #eee;
    border-color: var(--nh-color-border-strong, #3e3e3e);
    min-width: 0;
}
:is(#nh-gallery-filters, #nh-block-manager) input:not([type=checkbox]) { cursor: text; }
:is(#nh-gallery-filters, #nh-block-manager) input[type=checkbox] {
    width: 16px;
    height: 16px;
    min-height: 0;
    padding: 0;
    accent-color: var(--nh-color-accent, #ed2553);
}
:is(#nh-gallery-filters, #nh-block-manager) button:disabled { opacity: .48; cursor: default; }
:is(#nh-gallery-filters, #nh-block-manager) button:enabled:hover, #nh-block-detail:hover {
    color: white;
    background: var(--nh-color-bg-elevated, #303036);
}
:is(#nh-gallery-filters, #nh-block-manager) :focus-visible, #nh-block-detail:focus-visible,
.gallery > .nh-block-gallery-btn:focus-visible { outline: 2px solid #ff7291; outline-offset: 1px; }
#nh-gallery-filters .nh-filter-toggle {
    font-weight: 600;
    background: var(--nh-color-bg-elevated, #303036);
    color: #fff;
}
.nh-filter-toggle::after {
    content: "";
    display: inline-block;
    width: 6px;
    height: 6px;
    border: solid #ff7795;
    border-width: 0 1.5px 1.5px 0;
    transform: translateY(-2px) rotate(45deg);
    margin-left: 10px;
}
.nh-filter-toggle[aria-expanded=true]::after { transform: translateY(1px) rotate(225deg); }
#nh-gallery-filters :is(.nh-filter-chip, [aria-pressed=true]), #nh-block-detail[aria-pressed=true] {
    background: var(--nh-color-accent-soft, #411e2b);
    color: #ff92ab;
    border-color: #783047;
}
#nh-gallery-filters .nh-filter-chip { border-radius: 20px; padding: 2px 10px; min-height: 26px; }
.nh-filter-count {
    flex: 1 1 auto;
    color: #bbb;
    text-align: center;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
}
#nh-filter-panel {
    padding: 12px 4px 6px;
    margin-top: 5px;
    border-top: 1px solid var(--nh-color-border, #333);
    gap: 12px 20px;
}
#nh-filter-panel label, .nh-block-item label {
    display: flex;
    align-items: center;
    gap: 7px;
    margin: 0;
    font: inherit;
    cursor: pointer;
    max-width: 100%;
}
#nh-filter-panel input[type=number] { width: 76px; }
#nh-filter-panel .nh-preference-field { flex: 1 1 292px; }
#nh-filter-panel input[type=text] { flex: 1; width: 100px; }
#nh-filter-panel small { color: #aaa; font-size: 12px; }

/* 按钮是封面链接的兄弟节点。页数/进度在右上，预览与移除键分占下方两角。 */
.gallery:has(> .nh-block-gallery-btn) { position: relative; }
.gallery > .nh-block-gallery-btn {
    position: absolute;
    top: 6px;
    left: 6px;
    z-index: 13;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    margin: 0;
    padding: 0;
    cursor: pointer;
    background: #111116dc;
    color: #f5f5f5;
    border: 1px solid #ffffff42;
    border-radius: 5px;
    opacity: 0;
    pointer-events: none;
}
.gallery:not(.nh-block-revealed) > .nh-block-gallery-btn::before {
    content: "";
    width: 13px;
    height: 13px;
    border: 1.6px solid currentColor;
    border-radius: 50%;
    background: linear-gradient(45deg, transparent 45%, currentColor 46% 54%, transparent 55%);
}
@media (hover: hover) and (pointer: fine) {
    .gallery:is(:hover, :focus-within) > .nh-block-gallery-btn { opacity: 1; pointer-events: auto; }
}
.nh-quick-block .gallery > .nh-block-gallery-btn,
.gallery > .nh-block-gallery-btn:focus-visible,
.gallery.nh-block-revealed > .nh-block-gallery-btn { opacity: 1; pointer-events: auto; }
.gallery > .nh-block-gallery-btn:hover { background: var(--nh-color-accent, #ed2553); color: #fff; }
.gallery:has(> .nh-block-gallery-btn) .inline-preview-ui[data-nh-owned="1"] .tag-trigger { top: 41px; }
.gallery:has(> .nh-block-gallery-btn) .inline-preview-ui[data-nh-owned="1"] .tag-popup {
    top: 61px;
    box-sizing: border-box;
    max-width: calc(100% - 10px);
}
.gallery.nh-block-revealed { outline: 1px dashed #ef849e; outline-offset: -1px; }
.gallery.nh-block-revealed > .cover { opacity: .4; }
.gallery.nh-block-revealed > .nh-block-gallery-btn {
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    width: max-content;
    max-width: calc(100% - 8px);
    height: auto;
    min-height: 34px;
    padding: 5px 8px;
    font: 600 12px/1.4 var(--nh-font-family, sans-serif);
    color: #ffb1c4;
    border-color: #be5772;
    white-space: normal;
}
.gallery > .nh-preferred-badge {
    position: absolute;
    top: 10px;
    left: 42px;
    z-index: 9;
    background: var(--nh-color-accent, #ed2553);
    color: #fff;
    width: 22px;
    border-radius: 4px;
    text-align: center;
    font: bold 14px/22px sans-serif;
    pointer-events: none;
}
.buttons:has(> #nh-block-detail) { flex-wrap: wrap; }
#nh-block-detail {
    font-size: 14px;
    line-height: 20px;
    min-height: 38px;
    padding: 8px 12px;
    background: #28282e;
    color: #ddd;
    border-color: #444;
    vertical-align: middle;
    white-space: nowrap;
}

#nh-block-manager {
    width: min(580px, calc(100vw - 24px));
    max-height: 84vh;
    max-height: 84dvh;
    margin: auto;
    padding: 16px;
    box-shadow: 0 20px 72px #0009;
}
#nh-block-manager[open] { display: flex; flex-direction: column; gap: 12px; }
#nh-block-manager::backdrop { background: #000b; }
#nh-block-manager header { justify-content: space-between; color: white; font-size: 16px; }
#nh-block-manager .nh-block-close { font-size: 22px; line-height: 1; }
#nh-block-manager .nh-block-tools { flex-wrap: nowrap; }
#nh-block-manager input[type=search] { flex: 1; width: 90px; }
.nh-block-list { min-height: 44px; overflow: auto; overscroll-behavior: contain; }
.nh-block-item { padding: 5px 0; border-top: 1px solid #343439; }
.nh-block-item label { flex: 1; min-width: 0; }
.nh-block-item input { flex: none; }
.nh-block-item span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
#nh-block-manager [role=status]:empty { display: none; }
#nh-block-manager .nh-block-single, #nh-block-manager .nh-block-clear { color: #ff94ab; }
#nh-block-manager .nh-block-bulk { background: #bd2046; color: #fff; margin-left: auto; }
@media (pointer: coarse) {
    .nh-quick-block .gallery:not(.nh-block-revealed) > .nh-block-gallery-btn { width: 36px; height: 36px; }
    .nh-quick-block .gallery:has(> .nh-block-gallery-btn) .inline-preview-ui[data-nh-owned="1"] .tag-trigger { top: 45px; }
    .nh-quick-block .gallery > .nh-preferred-badge { left: 48px; top: 13px; }
}
@media (max-width: 720px) {
    #nh-gallery-filters { padding: 4px; }
    .nh-filters-row { gap: 2px; justify-content: space-between; }
    .nh-filter-count, .nh-filter-chips { order: 1; flex-basis: 100%; justify-content: center; padding: 3px; }
    :is(#nh-gallery-filters, #nh-block-manager) button { padding: 6px; min-height: 36px; }
    #nh-filter-panel { gap: 10px 14px; }
    #nh-filter-panel label { min-height: 34px; }
    #nh-block-manager { padding: 12px; }
    :is(#nh-gallery-filters, #nh-block-manager) :is(input:not([type=checkbox]), select) { font-size: 16px; }
}
`;
    const exploreCss = `
/* 详情页组合搜索及本页推荐开关 */
.nh-explore-bar, .nh-related-actions {
    display: flex; align-items: center; flex-wrap: wrap; gap: 6px;
    font: 13px/1.4 var(--nh-font-family); color: #dddde4; font-variant-numeric: tabular-nums;
}
.nh-explore-bar { margin: 4px 0 10px; }
.nh-explore-bar:has(.nh-explore-start[hidden]) {
    position: sticky; top: 6px; z-index: 15; padding: 6px 8px; border-radius: 9px;
    background: #202025f5; box-shadow: 0 2px 9px #0003;
}
.nh-explore-bar [hidden] { display: none !important; }
.nh-explore-bar span { margin-right: 4px; }
#tags .nh-explore-bar button, #related-container .nh-related-actions button {
    appearance: none; min-height: 32px; padding: 4px 10px; border-radius: 7px;
    background: #ffffff0d; border: 1px solid #ffffff24; color: #e6e6eb;
    cursor: pointer; font: inherit; font-weight: 600;
}
#tags .nh-explore-bar .nh-explore-start, #related-container .nh-related-actions [aria-pressed=true] {
    background: #ed25531c; border-color: #ed255375; color: #ff91ab;
}
#tags .nh-explore-bar .nh-explore-search:enabled { background: var(--nh-color-accent); color: white; }
#tags .nh-explore-bar button:disabled { opacity: .5; cursor: default; }
#tags .nh-explore-bar button:enabled:hover, #related-container .nh-related-actions button:hover { border-color: #ff91ab; }
:is(.nh-explore-bar, .nh-related-actions) button:focus-visible { outline: 2px solid white; outline-offset: 1px; }
#tags a[data-nh-pick] { background: var(--nh-color-accent); color: white; }
#tags a[data-nh-pick]::before { content: '✓'; font-weight: bold; margin-right: .3em; }
#tags a[data-nh-pick=exclude] { background: #593629; color: #ffd29b; box-shadow: inset 0 0 0 1px #ffc07180; }
#tags a[data-nh-pick=exclude]::before { content: '⊖'; }
#tags a[data-nh-pick=exclude] .name, #tags a[data-nh-pick=exclude]:not(:has(.name)) { text-decoration: line-through; }
#tags a[data-nh-pick] .name { color: inherit; background: transparent; }
#related-container :is(h2,h3):has(+ .nh-related-actions) { display: inline-block; vertical-align: middle; }
.nh-related-actions { display: inline-flex; vertical-align: middle; margin: 6px 10px; }
#related-container .gallery.nh-explore-read { display: none !important; }
#related-container .gallery:has(> .nh-related-badge) { position: relative; }
.nh-related-badge {
    position: absolute; top: auto; bottom: 42px; left: 6px; z-index: 9; pointer-events: none;
    max-width: calc(100% - 54px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    padding: 2px 6px; border-radius: 4px; font: 600 11px/1.5 var(--nh-font-family);
    color: #ffb5c7; background: #360f1aeb; border: 1px solid #ff91ab80;
}
@media (pointer: coarse) {
    #tags .nh-explore-bar button, #related-container .nh-related-actions button { min-height: 40px; }
}
`;
    // ===== 3.6 标签命名空间辅助与样式注入 =====
    function detectTagNamespaceFromText(text = '') {
        const normalizedText = String(text).toLowerCase();
        if (normalizedText.includes('parodies') || normalizedText.includes('原作')) return 'parody';
        if (normalizedText.includes('characters') || normalizedText.includes('角色')) return 'character';
        if (normalizedText.includes('artists') || normalizedText.includes('作者')) return 'artist';
        if (normalizedText.includes('groups') || normalizedText.includes('社团')) return 'group';
        if (normalizedText.includes('languages') || normalizedText.includes('语言')) return 'language';
        return 'tag';
    }

    function detectTagNamespaceFromHref(href = '', fallbackNs = null) {
        if (fallbackNs && !href.includes('/g/')) return fallbackNs;
        if (href.includes('/artist/') || href.includes('/artists/')) return 'artist';
        if (href.includes('/character/') || href.includes('/characters/')) return 'character';
        if (href.includes('/parody/') || href.includes('/parodies/')) return 'parody';
        if (href.includes('/group/') || href.includes('/groups/')) return 'group';
        if (href.includes('/language/') || href.includes('/languages/')) return 'language';
        if (href.includes('/category/') || href.includes('/categories/')) return 'tag';
        if (href.includes('/tag/') || href.includes('/tags/')) return 'tag';
        return fallbackNs || 'tag';
    }

    // 由构建清单显式绑定样式，选择器改名不会影响模块边界。
    const Styles = {
        featureCss: { readingMode: readerCss, preview: previewCss, diagnostics: diagnosticsCss },
        styleElements: new Map(),
        appendStyleText(key, cssText) {
            if (!cssText || this.styleElements.has(key)) return;
            const styleEl = document.createElement('style');
            styleEl.dataset.nhStyleKey = key;
            styleEl.textContent = cssText;
            document.head.appendChild(styleEl);
            this.styleElements.set(key, styleEl);
        },
        ensureFeatureStyles(featureName) {
            this.appendStyleText(`feature-${featureName}`, this.featureCss[featureName]);
        },
        inject() {
            this.appendStyleText('critical-base', baseCss);
        }
    };

    // ===== 4. 词库存储、下载、索引 =====
    const IDB_Helper = {
        dbName: 'nh_helper_db',
        storeName: 'keyval',
        dbPromise: null,
        memory: new Map(),
        open() {
            if (this.dbPromise) return this.dbPromise;
            this.dbPromise = new Promise(resolve => {
                let settled = false;
                const finish = db => {
                    if (settled) return db?.close();
                    settled = true;
                    clearTimeout(timer);
                    if (!db) console.warn('[nHentai Pro] 词库存储不可用，改用内存');
                    resolve(db);
                };
                const timer = setTimeout(() => finish(null), 3000);
                try {
                    const request = indexedDB.open(this.dbName, 1);
                    request.onupgradeneeded = () => {
                        const db = request.result;
                        if (!db.objectStoreNames.contains(this.storeName)) db.createObjectStore(this.storeName);
                    };
                    request.onsuccess = () => finish(request.result);
                    request.onerror = request.onblocked = () => finish(null);
                } catch {
                    finish(null);
                }
            });
            return this.dbPromise;
        },
        async access(method, key, value) {
            const db = await this.open();
            if (db) {
                try {
                    const result = await new Promise((resolve, reject) => {
                        const tx = db.transaction(this.storeName, method === 'get' ? 'readonly' : 'readwrite');
                        const store = tx.objectStore(this.storeName);
                        const request = method === 'put' ? store.put(value, key) : store[method](key);
                        tx.oncomplete = () => resolve(request.result);
                        tx.onabort = tx.onerror = () => reject(tx.error);
                    });
                    if (method === 'get') this.memory.set(key, result);
                } catch (error) {
                    console.warn('[nHentai Pro] 词库读写失败，改用内存', error);
                    db.close();
                    this.dbPromise = Promise.resolve(null);
                }
            }
            if (method === 'get') return this.memory.get(key);
            if (method === 'put') this.memory.set(key, value);
            else this.memory.delete(key);
        },
        // 多标签页同时启动时，用同一个读写事务领取探测机会。
        async claimPrimaryProbe(now) {
            const eligible = meta => meta && (meta.sourceProvider !== 'ehtag' || !meta.sha)
                && now - (Number(meta.lastPrimaryProbeAt) || 0) >= 86400000;
            const db = await this.open();
            if (!db) {
                const meta = this.memory.get('db_meta');
                if (!eligible(meta)) return false;
                this.memory.set('db_meta', { ...meta, lastPrimaryProbeAt: now });
                return true;
            }
            return new Promise((resolve, reject) => {
                const tx = db.transaction(this.storeName, 'readwrite');
                const store = tx.objectStore(this.storeName);
                const request = store.get('db_meta');
                let claimed = null;
                request.onsuccess = () => {
                    if (!eligible(request.result)) return;
                    claimed = { ...request.result, lastPrimaryProbeAt: now };
                    store.put(claimed, 'db_meta');
                };
                tx.oncomplete = () => {
                    if (claimed) this.memory.set('db_meta', claimed);
                    resolve(Boolean(claimed));
                };
                tx.onabort = tx.onerror = () => reject(tx.error);
            });
        },
        get(key) { return this.access('get', key); },
        set(key, value) { return this.access('put', key, value); },
        delete(key) { return this.access('delete', key); }
    };

    // 数据库模块负责本地缓存、远端同步和搜索索引三件事。
    const DB = {
        data: {},
        revision: 0,
        cnToItem: Object.create(null),
        cnByNs: Object.create(null),
        indexReady: false,
        workerListeners: new Set(),
        notifyWorkerState() {
            this.workerListeners.forEach(listener => listener(this.indexReady));
        },
        worker: null,
        workerUrl: null,
        // 搜索索引只在用户第一次聚焦搜索框后才构建；之前只需要 data / cnToItem。
        workerWanted: false,
        pendingSearches: new Map(),
        searchId: 0,
        searchTimeoutMs: 3000,
        // GM_xmlhttpRequest 默认不超时；不设上限时请求挂起会让 DB.init 永不返回。
        fetchTimeoutMs: 30000,
        releaseTimeoutMs: 60000,
        probeTimeoutMs: 15000,
        slugIndex: {},
        slugIndexSource: null,
        hasRequiredNamespaces(data) {
            if (!data || typeof data !== 'object') return false;
            const requiredNamespaces = ['tag', 'artist', 'group', 'parody', 'character', 'language'];
            return requiredNamespaces.every(ns => data[ns] && Object.keys(data[ns]).length > 0);
        },
        async init() {
            GMCompat.registerMenuCommand(getUIText('menu_force_update'), () => this.update(true));
            let dbMeta = (await IDB_Helper.get('db_meta')) || {
                lastUpdate: 0,
                version: 0
            };
            const now = Date.now();
            let idbData = await IDB_Helper.get('tag_db');
            if (!idbData) {
                const legacyData = await GMCompat.getValueAsync('tag_db', null);
                if (legacyData) {
                    try {
                        idbData = JSON.parse(legacyData);
                        await IDB_Helper.set('tag_db', idbData);
                        dbMeta = {
                            lastUpdate: await GMCompat.getValueAsync('last_update', now),
                            version: await GMCompat.getValueAsync('db_version', DB_VERSION)
                        };
                        await IDB_Helper.set('db_meta', dbMeta);
                        if (await IDB_Helper.open()) GMCompat.deleteValue('tag_db');
                    } catch (e) {}
                }
            }
            const hasLocalDb = !!idbData;
            const disableAutoDbUpdate = Config.get('disableAutoDbUpdate');
            const shouldAutoIntervalUpdate = hasLocalDb && !disableAutoDbUpdate && (now - dbMeta.lastUpdate > Config.get('updateInterval'));
            const needsVersionUpdate = hasLocalDb && dbMeta.version < DB_VERSION;
            const needsIntegrityUpdate = hasLocalDb && !this.hasRequiredNamespaces(idbData);
            const needsFirstInit = !hasLocalDb;

            if (needsFirstInit) {
                await this.update();
                return;
            }

            this.data = idbData;
            this.rebuildCnIndex();
            runContentTranslation();
            this.syncWorker();
            const needsPrimary = dbMeta.sourceProvider !== 'ehtag' || !dbMeta.sha;
            if (needsPrimary && !needsVersionUpdate && !needsIntegrityUpdate) {
                void this.probePrimary(now).catch(error => console.warn('[nHentai Pro] 主源探测失败', error));
            } else if (shouldAutoIntervalUpdate || needsVersionUpdate || needsIntegrityUpdate) {
                // 本地已有词库时先启用再后台更新，远端慢或不可达都不阻塞汉化与搜索联想。
                this.update().catch(error => console.error('[nHentai Pro] 词库后台更新失败:', error));
            }
        },
        async probePrimary(now) {
            if (!await IDB_Helper.claimPrimaryProbe(now)) return;
            const revision = this.revision;
            const sha = await this.fetchReleaseSha();
            if (sha && revision === this.revision) await this.update(false, true);
        },
        statusToast: null,
        statusHideTimer: null,
        // 词库状态用页面底部的轻提示展示，不再塞进搜索表单挤占搜索框。
        // hideAfterMs 为 0 时常驻（下载中、彻底失败），大于 0 时到时收起。
        setStatus(key, { hideAfterMs = 0, error = false } = {}) {
            clearTimeout(this.statusHideTimer);
            this.statusHideTimer = null;
            const english = getSettingsLanguage() === 'en';
            let message = getUIText(key);
            if (key === 'db_status_failed') {
                message = english
                    ? 'Translation database download failed. Other features still work. Retry in Settings.'
                    : '汉化词库下载失败，其他功能仍可使用。可在设置中重试更新。';
            } else if (key === 'db_status_memory') {
                message = english
                    ? 'Database updated. Storage is unavailable, so this update applies only to the current page.'
                    : '词库已更新。由于本地存储不可用，本次更新仅在当前页面生效。';
            }
            if (!this.statusToast?.isConnected) {
                this.statusToast = showToast(message, { duration: 0 });
            }
            if (!this.statusToast) return;
            this.statusToast.id = 'nh-db-status';
            this.statusToast.textContent = message;
            this.statusToast.classList.toggle('nh-toast-error', error);
            if (error && !hideAfterMs) {
                const close = document.createElement('button');
                close.type = 'button';
                close.textContent = english ? 'Close' : '关闭';
                close.onclick = () => {
                    this.statusToast.remove();
                    this.statusToast = null;
                };
                this.statusToast.appendChild(close);
            }
            if (hideAfterMs > 0) {
                this.statusHideTimer = setTimeout(() => {
                    this.statusToast?.remove();
                    this.statusToast = null;
                }, hideAfterMs);
            }
        },
        async update(force = false, primaryOnly = false) {
            this.setStatus('db_status_downloading');
            const currentMeta = (await IDB_Helper.get('db_meta')) || {
                lastUpdate: 0,
                version: 0,
                sha: '',
                sourceProvider: ''
            };
            const currentData = this.hasRequiredNamespaces(this.data)
                ? this.data
                : await IDB_Helper.get('tag_db');

            if (!primaryOnly && !force && this.hasRequiredNamespaces(currentData) && currentMeta.version >= DB_VERSION) {
                this.setStatus('db_status_checking');
                // 只比对 40 字节的 sha；取不到 sha 或本地来自备用源（无 sha）时按有更新处理。
                const remoteSha = await this.fetchReleaseSha();
                if (remoteSha && remoteSha === currentMeta.sha) {
                    await IDB_Helper.set('db_meta', {
                        ...currentMeta,
                        lastUpdate: Date.now(),
                        version: DB_VERSION
                    });
                    if (this.data !== currentData) {
                        this.data = currentData;
                        this.rebuildCnIndex();
                    }
                    // 已有 Worker（可能正在建索引）时不要重启。
                    this.syncWorker();
                    this.setStatus('db_status_latest', { hideAfterMs: 2000 });
                    return;
                }
                this.setStatus('db_status_downloading');
            }

            try {
                let download = await this.downloadReleaseDatabase();
                if (!this.hasRequiredNamespaces(download.data)) {
                    if (primaryOnly) throw new Error('EhTag database incomplete');
                    console.warn('[nHentai Pro] EhTag 词库不完整，尝试兜底镜像...');
                    this.setStatus('db_status_fallback');
                    download = await this.downloadTagDatabase(LEGACY_TAG_DB_SOURCES, 'legacy');
                }
                if (!this.hasRequiredNamespaces(download.data)) {
                    throw new Error('primary and legacy tag database incomplete');
                }

                await IDB_Helper.set('tag_db', download.data);
                await IDB_Helper.set('db_meta', {
                    lastUpdate: Date.now(),
                    version: DB_VERSION,
                    sha: download.sha,
                    sourceProvider: download.provider,
                    lastPrimaryProbeAt: Date.now()
                });
                this.data = download.data;
                this.rebuildCnIndex();
                this.revision++;
                resetTagTranslationState(document);
                previewStates.forEach(state => { state.tagsHtml = ''; });
                runContentTranslation(document);
                this.terminateWorker();
                this.syncWorker();
                if (force && !(await IDB_Helper.open())) {
                    this.setStatus('db_status_memory', { hideAfterMs: 6000 });
                    return;
                }
                this.setStatus(download.provider === 'ehtag' ? 'db_status_done' : 'db_status_done_fallback', { hideAfterMs: 2000 });
                if (force) {
                    await GMCompat.flush();
                    location.reload();
                }
            } catch (e) {
                console.error(e);
                // 远端失败时继续使用本地已有词库，避免版本升级/完整性检查失败后汉化与联想整体失效。
                const canUseLocal = this.hasRequiredNamespaces(currentData);
                if (!canUseLocal) {
                    this.workerFailed = true;
                    this.notifyWorkerState();
                }
                if (canUseLocal && this.data !== currentData) {
                    this.data = currentData;
                    this.rebuildCnIndex();
                    runContentTranslation();
                    this.terminateWorker();
                    this.syncWorker();
                }
                // 本地词库可用时功能不受影响，提示几秒后收起；完全不可用时保留提示。
                this.setStatus(canUseLocal ? 'db_status_failed_local' : 'db_status_failed', {
                    hideAfterMs: canUseLocal ? 5000 : 0,
                    error: true
                });
            }
        },
        createEmptyTagData() {
            return {
                tag: {},
                artist: {},
                group: {},
                parody: {},
                character: {},
                language: {}
            };
        },
        removeCommonLanguageTags(data) {
            ['chinese', 'japanese', 'english'].forEach(lang => {
                if (data.tag[lang]) delete data.tag[lang];
            });
            return data;
        },
        async fetchReleaseSha() {
            const result = await this.fetchText(EHTAG_RELEASE_SHA_URL, this.probeTimeoutMs);
            const sha = result.ok ? result.text.trim().toLowerCase() : '';
            return /^[0-9a-f]{40}$/.test(sha) ? sha : '';
        },
        // 主源：EhTag 单文件 release；结构为 { head: { sha }, data: [{ namespace, data: { 原始标签: { name } } }] }。
        async downloadReleaseDatabase() {
            const failed = { data: this.createEmptyTagData(), sha: '', provider: 'ehtag' };
            const result = await this.fetchText(EHTAG_RELEASE_DB_URL, this.releaseTimeoutMs);
            if (!result.ok || !result.text) return failed;
            let release;
            try {
                release = JSON.parse(result.text);
            } catch (error) {
                console.warn('[nHentai Pro] EhTag release 解析失败:', error);
                return failed;
            }
            const sha = String(release?.head?.sha || '').trim().toLowerCase();
            return {
                data: this.convertReleaseDatabase(release),
                sha: /^[0-9a-f]{40}$/.test(sha) ? sha : '',
                provider: 'ehtag'
            };
        },
        convertReleaseDatabase(release) {
            const data = this.createEmptyTagData();
            const priorityMaps = {};
            // 与原逐文件合并一致：低优先级先写、高优先级后写，再叠加 priority 比较（female > mixed > other > location > male）。
            (Array.isArray(release?.data) ? release.data : [])
                .map(block => ({ block, target: EHTAG_RELEASE_NAMESPACES[block?.namespace] }))
                .filter(({ target }) => target)
                .sort((a, b) => (a.target.priority || 0) - (b.target.priority || 0))
                .forEach(({ block, target }) => {
                    const priorityMap = priorityMaps[target.ns] || (priorityMaps[target.ns] = {});
                    Object.entries(block.data || {}).forEach(([raw, entry]) => {
                        this.mergeTranslationEntry(
                            data[target.ns],
                            raw,
                            this.cleanTranslationText(entry?.name),
                            target.priority || 0,
                            priorityMap
                        );
                    });
                });
            return this.removeCommonLanguageTags(data);
        },
        // 兜底镜像：按命名空间下载 markdown 表格。
        async downloadTagDatabase(sources, provider) {
            const results = await Promise.all(sources.map(src => this.fetchAndParseNamespace(src.ns, src.urls)));
            const newData = this.createEmptyTagData();
            results.forEach(res => {
                if (newData[res.ns]) Object.assign(newData[res.ns], res.data);
                else newData[res.ns] = res.data;
            });
            return { data: this.removeCommonLanguageTags(newData), sha: '', provider };
        },
        containsChinese(text) {
            return /[\u4e00-\u9fff]/.test(String(text || ''));
        },
        // 主源 name 与兜底 markdown 单元格共用：去掉图片/链接/HTML 标记与装饰性 emoji（含变体选择符）。
        cleanTranslationText(text) {
            let value = String(text || '');
            value = value.replace(/!\[[^\]]*]\([^)]*\)/g, '');
            value = value.replace(/\[([^\]]*)]\([^)]*\)/g, '$1');
            value = value.replace(/<[^>]+>/g, '');
            try {
                value = value.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '');
            } catch (error) {
                value = value.replace(/[\uD83C-\uDBFF][\uDC00-\uDFFF]/g, '');
            }
            return value.replace(/\s+/g, ' ').trim();
        },
        normalizeSourceUrlEntry(entry) {
            if (typeof entry === 'string') {
                return { url: entry, priority: 0 };
            }
            if (entry && typeof entry === 'object' && entry.url) {
                return {
                    url: String(entry.url),
                    priority: Number.isFinite(Number(entry.priority)) ? Number(entry.priority) : 0
                };
            }
            return null;
        },
        mergeTranslationEntry(map, enName, cnName, priority = 0, priorityMap = null) {
            const en = String(enName || '').trim().toLowerCase();
            const cn = String(cnName || '').trim();
            if (!en || en === 'name' || en === '名称' || en.includes('tag (')) return;
            if (!cn || cn === '-') return;

            const current = map[en];
            const isNewChinese = this.containsChinese(cn);
            const isOldChinese = current ? this.containsChinese(current) : false;
            const nextPriority = Number.isFinite(Number(priority)) ? Number(priority) : 0;

            // 带优先级：低优先级不得覆盖高优先级（解决 female/male 同名冲突）。
            if (priorityMap) {
                const prevPriority = Object.prototype.hasOwnProperty.call(priorityMap, en)
                    ? priorityMap[en]
                    : Number.NEGATIVE_INFINITY;

                if (nextPriority < prevPriority) return;

                if (nextPriority > prevPriority) {
                    map[en] = cn;
                    priorityMap[en] = nextPriority;
                    return;
                }

                // 同优先级：中文优先，且不互相覆盖已有中文。
                if (!current) {
                    map[en] = cn;
                    priorityMap[en] = nextPriority;
                    return;
                }
                if (!isOldChinese && isNewChinese) {
                    map[en] = cn;
                    priorityMap[en] = nextPriority;
                }
                return;
            }

            // 无优先级：先到的中文保留，避免后加载 gender 文件覆盖。
            if (isNewChinese) {
                if (!current || !isOldChinese) map[en] = cn;
            } else if (!current) {
                map[en] = cn;
            } else if (!isOldChinese) {
                map[en] = cn;
            }
        },
        parseTranslationMarkdown(text, priority = 0, priorityMap = null) {
            const data = {};
            String(text || '').split(/\r?\n/).forEach(line => {
                const trimmed = line.trim();
                if (!trimmed.startsWith('|') || trimmed.includes('---|')) return;
                const parts = trimmed.split('|');
                if (parts.length < 3) return;
                const en = this.cleanTranslationText(parts[1]);
                const cn = this.cleanTranslationText(parts[2]);
                this.mergeTranslationEntry(data, en, cn, priority, priorityMap);
            });
            return data;
        },
        fetchText(url, timeoutMs = this.fetchTimeoutMs) {
            return new Promise((resolve) => {
                const fail = () => resolve({ text: '', ok: false });
                GMCompat.xmlhttpRequest({
                    method: 'GET',
                    url: url + (url.includes('?') ? '&' : '?') + 't=' + Date.now(),
                    timeout: timeoutMs,
                    onload: (response) => {
                        if (response.status && response.status >= 400) {
                            fail();
                            return;
                        }
                        resolve({
                            text: response.responseText || '',
                            ok: true
                        });
                    },
                    onerror: fail,
                    ontimeout: fail,
                    onabort: fail
                });
            });
        },
        async fetchAndParseNamespace(ns, urls = []) {
            const data = {};
            const priorityMap = {};
            const list = (Array.isArray(urls) ? urls : [])
                .map(entry => this.normalizeSourceUrlEntry(entry))
                .filter(Boolean);
            // 并行下载；合并仍按低优先级先写、高优先级后写，再叠加 priority 比较，结果与串行一致。
            list.sort((a, b) => a.priority - b.priority);
            const results = await Promise.all(list.map(({ url }) => this.fetchText(url)));
            list.forEach(({ priority }, index) => {
                const result = results[index];
                if (!result.ok || !result.text) return;
                const parsed = this.parseTranslationMarkdown(result.text);
                Object.keys(parsed).forEach(en => {
                    this.mergeTranslationEntry(data, en, parsed[en], priority, priorityMap);
                });
            });
            return { ns, data };
        },
        // 兼容旧调用名
        fetchAndParse(url, ns) {
            return this.fetchAndParseNamespace(ns, [url]);
        },
        rebuildCnIndex() {
            const map = Object.create(null);
            const byNs = Object.create(null);
            Object.keys(this.data || {}).forEach(ns => {
                const bucket = this.data[ns];
                if (!bucket) return;
                const nsMap = byNs[ns] = Object.create(null);
                Object.keys(bucket).forEach(en => {
                    const cn = bucket[en];
                    if (!cn || cn === '-') return;
                    const key = String(cn).trim().toLowerCase();
                    if (!key) return;
                    const item = { value: en, namespace: ns, cn };
                    if (!nsMap[key]) nsMap[key] = item;
                    if (!map[key]) map[key] = item;
                });
            });
            this.cnToItem = map;
            this.cnByNs = byNs;
        },
        lookupCnItem(term, nsHint = '', strictNs = false) {
            const key = String(term || '').trim().toLowerCase();
            if (!key) return null;
            const item = nsHint ? this.cnByNs[nsHint]?.[key] : null;
            if (item || strictNs) return item || null;
            return this.cnToItem[key] || null;
        },
        // 标签链接只有 slug（x-ray 与 big breasts 都写成 a-b），按 slug 反查词库原始英文名；按命名空间懒构建。
        findKeyBySlug(ns, slug) {
            const bucket = this.data?.[ns];
            if (!slug || !bucket) return '';
            if (this.slugIndexSource !== this.data) {
                this.slugIndex = {};
                this.slugIndexSource = this.data;
            }
            if (!this.slugIndex[ns]) {
                const map = {};
                Object.keys(bucket).forEach(en => {
                    const key = slugifyTagName(en);
                    if (key && !map[key]) map[key] = en;
                });
                this.slugIndex[ns] = map;
            }
            return this.slugIndex[ns][slug] || '';
        },
        terminateWorker() {
            clearTimeout(this.workerInitTimer);
            if (this.worker) {
                this.worker.terminate();
                this.worker = null;
            }
            if (this.workerUrl) {
                URL.revokeObjectURL(this.workerUrl);
                this.workerUrl = null;
            }
            this.indexReady = false;
            this.pendingSearches.forEach(resolve => resolve([]));
            this.pendingSearches.clear();
            this.notifyWorkerState();
        },
        // 搜索框首次聚焦时调用：标记需要索引，并在词库就绪时启动 Worker。
        ensureWorker() {
            this.workerWanted = true;
            this.syncWorker();
        },
        // 需要索引、词库已加载且尚无 Worker 时才启动；其余情况不做事。
        syncWorker() {
            if (!this.workerWanted || this.worker || !this.data?.tag) return;
            this.workerFailed = false;
            try {
                this.initWorker();
            } catch (error) {
                this.workerFailed = true;
                this.terminateWorker();
                console.warn('[nHentai Pro] 搜索索引启动失败', error);
            }
        },
        // Worker 只负责搜索索引匹配，避免大词库检索阻塞主线程。
        initWorker() {
            if (this.worker) this.terminateWorker();
            const workerScript = `
            const NS_PLURAL_MAP = {
                'tag': 'tags',
                'artist': 'artists',
                'group': 'groups',
                'parody': 'parodies',
                'character': 'characters',
                'language': 'languages'
            };
            const QUERY_CACHE_SIZE = 32;
            const PREFIX_WINDOW = 256;
            const TOP_K = 20;
            const queryCache = new Map();
            let index;
            ${hasCjkText}

            function bucket() {
                return { han: [], other: [] };
            }

            function addTerm(item) {
                const han = hasCjkText(item.term);
                // 混合译名仍可通过其中的英文或数字检索。
                if (han) index.all.han.push(item);
                if (!han || /[^\u3400-\u9fff\uf900-\ufaff]/.test(item.term)) index.all.other.push(item);
            }

            const TOKEN_REGEX = ${TOKEN_REGEX};
            ${parseSearchTokens}
            ${normalizeSearchNamespace}

            self.onmessage = function(e) {
                const msg = e.data;
                if (msg.type === 'init') {
                    const rawData = msg.data;
                    index = { all: bucket() };
                    queryCache.clear();
                    const nsDisplayMap = { 'tag': 'TAG', 'artist': 'ARTIST', 'group': 'GROUP', 'parody': 'PARODY', 'character': 'CHAR', 'language': 'LANG' };

                    for (const ns of Object.keys(rawData)) {
                        index[ns] = bucket();
                        const map = rawData[ns];
                        const nsBadge = nsDisplayMap[ns] || ns.toUpperCase();

                        for (const en in map) {
                            if (ns === 'tag' && ['chinese', 'english', 'japanese'].includes(en)) continue;
                            const cn = map[en];
                            // 展示用 HTML 不在建索引时生成（8 万多条），只在返回结果时为命中项生成。
                            const item = { term: en.toLowerCase(), value: en, namespace: ns, badge: nsBadge, cn, isCnInput: false };
                            addTerm(item);
                            if (cn && cn.toLowerCase() !== item.term) {
                                addTerm({ ...item, term: cn.toLowerCase(), isCnInput: true });
                            }
                        }
                    }
                    // 全局索引只排一次序，各分类线性分发并保留相同顺序。
                    for (const [key, items] of Object.entries(index.all)) {
                        items.sort(compareIndexItems);
                        for (const item of items) index[item.namespace][key].push(item);
                    }
                    self.postMessage({ type: 'initReady' });
                } else if (msg.type === 'search') {
                    const { id, query } = msg;
                    // 范围和负号与原始输入绑定，不能用规整后的词作为缓存键。
                    const results = queryCache.get(query) ?? getSuggestions(query);
                    if (query.length <= 512) {
                        queryCache.delete(query);
                        queryCache.set(query, results);
                        if (queryCache.size > QUERY_CACHE_SIZE) queryCache.delete(queryCache.keys().next().value);
                    }
                    self.postMessage({ type: 'searchResult', id, results });
                }
            };

            // 联想项以 innerHTML 渲染，词库文本需转义。
            function escapeHtml(value) {
                return String(value == null ? '' : value).replace(/[&<>"']/g, function(ch) {
                    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
                });
            }

            function buildDisplay(item) {
                const safeEn = escapeHtml(item.value);
                const safeCn = escapeHtml(item.cn);
                let contentHtml = safeEn;
                if (item.cn) {
                    contentHtml = item.isCnInput
                        ? safeCn + ' <span class="meta">' + safeEn + '</span>'
                        : safeEn + ' <span class="meta">' + safeCn + '</span>';
                }
                return '<span class="type-badge">' + escapeHtml(item.badge) + '</span><span class="content-wrapper">' + contentHtml + '</span>';
            }

            function compareIndexItems(a, b) {
                if (a.term < b.term) return -1;
                if (a.term > b.term) return 1;
                if (a.value < b.value) return -1;
                if (a.value > b.value) return 1;
                return 0;
            }

            function lowerBound(items, term) {
                let left = 0;
                let right = items.length;
                while (left < right) {
                    const mid = Math.floor((left + right) / 2);
                    if (items[mid].term < term) left = mid + 1;
                    else right = mid;
                }
                return left;
            }

            function compareMatches(a, b) {
                return a.rank - b.rank || b.lookBackSize - a.lookBackSize
                    || a.item.term.length - b.item.term.length || compareIndexItems(a.item, b.item);
            }

            function matchSlice(items, term, lookBackSize, originalMatch, nsPrefix) {
                const best = [];
                function offer(item, rank) {
                    const hit = { item, rank, lookBackSize, originalMatch, nsPrefix };
                    if (best.length === TOP_K && compareMatches(hit, best.at(-1)) >= 0) return;
                    const duplicate = best.findIndex(m => m.item.namespace === item.namespace && m.item.value === item.value);
                    if (duplicate !== -1) {
                        if (compareMatches(hit, best[duplicate]) >= 0) return;
                        best.splice(duplicate, 1);
                    }
                    const pos = best.findIndex(m => compareMatches(hit, m) < 0);
                    best.splice(pos === -1 ? best.length : pos, 0, hit);
                    if (best.length > TOP_K) best.pop();
                }

                const start = lowerBound(items, term);
                const end = Math.min(items.length, start + PREFIX_WINDOW);
                for (let i = start; i < end && items[i].term.startsWith(term); i++) {
                    offer(items[i], items[i].term === term ? 0 : 1);
                }
                // 前缀已占满时，不会有更优的非前缀。否则扫描整个对应语言桶，边评分边保留前 K。
                if (best.length < TOP_K) {
                    for (const item of items) {
                        let pos = item.term.indexOf(term);
                        if (pos <= 0) continue;
                        while (pos > 0 && /[\\p{L}\\p{N}]/u.test(item.term[pos - 1])) {
                            pos = item.term.indexOf(term, pos + 1);
                        }
                        offer(item, pos > 0 ? 2 : 3);
                    }
                }
                return best;
            }

            function getSuggestions(inputStr) {
                const tokens = parseSearchTokens(inputStr);
                const last = tokens.at(-1);
                if (!last || (last.quoted && last.end < inputStr.length)) return [];

                const matches = [];
                const collectForSlice = (first, term, lookBackSize) => {
                    const searchNs = normalizeSearchNamespace(first.namespace);
                    if (first.namespace && !searchNs) return;
                    const cleanTerm = term.toLowerCase();
                    if (!cleanTerm) return;
                    const source = index[searchNs || 'all'];
                    if (!source) return;
                    const items = hasCjkText(cleanTerm) ? source.han : source.other;
                    matches.push(...matchSlice(items, cleanTerm, lookBackSize, inputStr.slice(first.start), first.prefix));
                };

                // 只规整检索词的空白，回填范围保留用户输入的空格与负号。
                if (last.quoted) {
                    collectForSlice(last, last.term, 2);
                } else {
                    let start = tokens.length - 1;
                    while (start > 0 && !tokens[start].namespace && !tokens[start].prefix && !tokens[start - 1].quoted) start--;
                    // 显式分类约束整个末尾词组，不能将分类内的片段作为全局查询。
                    const scoped = tokens[start].namespace;
                    const first = scoped ? start : Math.max(start, tokens.length - 4);
                    for (let i = first; i < tokens.length; i++) {
                        const term = tokens.slice(i).map(token => token.term).join(' ');
                        collectForSlice(tokens[i], term, tokens.length - i);
                        if (scoped) break;
                    }
                }

                const uniqueMap = new Map();
                matches.sort(compareMatches);
                matches.forEach(m => {
                    const uniqueKey = m.item.namespace + ':' + m.item.value;
                    if (!uniqueMap.has(uniqueKey)) {
                        const pluralNs = NS_PLURAL_MAP[m.item.namespace] || m.item.namespace;
                        const excludePrefix = m.nsPrefix && m.nsPrefix.startsWith('-') ? '-' : '';
                        const finalVal = \`\${excludePrefix}\${pluralNs}:"\${m.item.value}"\`;
                        uniqueMap.set(uniqueKey, {
                            item: m.item,
                            finalValue: finalVal,
                            originalMatch: m.originalMatch,
                            start: inputStr.length - m.originalMatch.length,
                            end: inputStr.length,
                            namespace: m.item.namespace,
                            value: m.item.value,
                            cn: m.item.cn || '',
                            isCnInput: m.item.isCnInput === true
                        });
                    }
                });
                return Array.from(uniqueMap.values()).slice(0, 50).map(result => {
                    const { item, ...rest } = result;
                    return { display: buildDisplay(item), ...rest };
                });
            }
        `;
            const blob = new Blob([workerScript], {
                type: 'application/javascript'
            });
            this.workerUrl = URL.createObjectURL(blob);
            this.worker = new Worker(this.workerUrl);
            const worker = this.worker;
            const fail = () => {
                if (worker !== this.worker) return;
                this.workerFailed = true;
                this.terminateWorker();
            };
            worker.onerror = worker.onmessageerror = fail;
            this.workerInitTimer = setTimeout(fail, 15000);
            worker.onmessage = (e) => {
                if (worker !== this.worker) return;
                const msg = e.data;
                if (msg.type === 'initReady') {
                    clearTimeout(this.workerInitTimer);
                    URL.revokeObjectURL(this.workerUrl);
                    this.workerUrl = null;
                    this.indexReady = true;
                    this.notifyWorkerState();
                } else if (msg.type === 'searchResult') {
                    const { id, results } = msg;
                    if (this.pendingSearches.has(id)) {
                        this.pendingSearches.get(id)(results);
                        this.pendingSearches.delete(id);
                    }
                }
            };
            this.worker.postMessage({ type: 'init', data: this.data });
        },
        search(query) {
             if (!this.worker || !this.indexReady) return Promise.resolve([]);
             return new Promise(resolve => {
                 const id = ++this.searchId;
                 const timeout = setTimeout(() => {
                     if (!this.pendingSearches.has(id)) return;
                     this.pendingSearches.delete(id);
                     resolve([]);
                 }, this.searchTimeoutMs);
                 this.pendingSearches.set(id, (results) => {
                     clearTimeout(timeout);
                     resolve(results);
                 });
                 try {
                     this.worker.postMessage({ type: 'search', id, query });
                 } catch (e) {
                     clearTimeout(timeout);
                     this.pendingSearches.delete(id);
                     resolve([]);
                 }
             });
        }
    };

    // ===== 5. 搜索、翻译、语言筛选、设置 UI =====
    const SettingsUIDict = {
        'zh': {
            "preview_mode": "封面预览",
            "preview_off": "关闭",
            "preview_inline": "封面内联",
            "preview_hover": "悬停弹窗",
            "preview_click": "点击大图",
            "hint_click": "点击封面右下角放大预览，点封面仍打开详情。预览不记录阅读进度。",
            "hint_hover": "鼠标悬停时弹出大图。窄屏或触屏设备改用封面内联。",
            "hint_inline": "直接在封面上翻页，拖动底部进度条跳页。",
            "hint_off": "封面只保留原有链接。",
            "preview_close": "关闭预览",
            "preview_detail": "详情",
            "preview_read_current": "从当前预览页读",
            "preview_resume_page": "继续第 {page} 页",
            "desc_mirror": "主源不可用时会尝试备用词库。启动时每隔至少 24 小时重试主源，期间保留本地译名。",
            "title": "nHentai Pro 设置",
            "tab_browse": "浏览",
            "tab_reading": "阅读",
            "grp_reading": "卷轴阅读器",
            "tab_translate": "翻译",
            "tab_search": "搜索与筛选",
            "tab_blacklist": "黑名单",
            "tab_data": "数据与调试",
            "grp_browse": "浏览体验",
            "lbl_btn": "在网页显示设置按钮",
            "desc_btn": "在左侧导航栏添加齿轮图标",
            "desc_btn_forced_no_menu": "脚本管理器不提供菜单，网页设置按钮将始终显示",
            "lbl_pg": "显示页数",
            "desc_pg": "在封面图右上角显示总页数",
            "grp_hover_popup": "弹窗预览设置",
            "lbl_hover_popup_scale": "图片显示比例",
            "desc_hover_popup_scale": "设置桌面端弹窗预览的整体显示比例（百分比）",
            "lbl_hover_popup_position": "弹窗位置",
            "desc_hover_popup_position": "设置弹窗优先显示在封面上方、左侧、右侧或自动选择",
            "opt_hover_popup_auto": "自动",
            "opt_hover_popup_top": "上方居中",
            "opt_hover_popup_right": "封面右侧",
            "opt_hover_popup_left": "封面左侧",
            "lbl_reading_mode": "启用卷轴阅读模式",
            "desc_reading_mode": "在详情页显示阅读入口，以覆盖层方式连续阅读整本漫画",
            "lbl_reading_mode_width": "阅读模式图片缩放",
            "desc_reading_mode_width": "设置卷轴阅读模式下图片显示缩放比例（%）",
            "lbl_reading_mode_gap": "阅读模式图片间距",
            "desc_reading_mode_gap": "设置卷轴阅读模式下相邻图片之间的垂直间距（像素）",
            "lbl_reading_mode_fit": "阅读模式适应方式",
            "desc_reading_mode_fit": "适应宽度：按缩放比例铺满宽度；适应高度：每页完整显示在一屏内",
            "opt_reading_fit_width": "适应宽度",
            "opt_reading_fit_height": "适应高度",
            "lbl_reading_mode_autoscroll_speed": "自动滚动速度",
            "desc_reading_mode_autoscroll_speed": "阅读模式中按 A 或点击“自动滚动”时的滚动速度",
            "reading_mode_display": "显示",
            "reading_mode_behavior": "行为",
            "reading_mode_background": "阅读背景",
            "reading_mode_corner": "常驻页码",
            "reading_mode_preload": "预加载页数",
            "reading_mode_concurrency": "加载并发",
            "reading_mode_step": "按键翻屏幅度",
            "reading_mode_dark": "深炭",
            "reading_mode_black": "纯黑",
            "reading_mode_warm": "暖暗",
            "reading_mode_gray": "柔灰",
            "reading_mode_auto": "自动",
            "reading_mode_pages": "页",
            "reading_mode_on": "开",
            "reading_mode_off": "关",
            "reading_mode_desc_background": "选择图片周围的底色",
            "reading_mode_desc_corner": "收起工具栏后在左下角显示当前页码",
            "reading_mode_desc_preload": "留空使用自动值，填 0 关闭预取",
            "reading_mode_desc_concurrency": "限制阅读器同时加载的图片数量",
            "reading_auto_preload": "自动 · 当前 {count} 页",
            "reading_auto_concurrency": "自动 · 当前 {count} 张",
            "reading_mode_desc_step": "适宽时每次按键滚动的屏幕比例",
            "reading_mode_tool_step_label": "翻屏",
            "reading_mode_tool_step_tip": "适宽模式下按键翻屏幅度",
            "reading_mode_tool_preload_label": "预加载",
            "reading_mode_tool_preload_tip": "设为 0 关闭预取",
            "lbl_infinite": "启用无限滚动",
            "desc_infinite": "滚动到底部时自动加载下一页列表",
            "lbl_blacklist_hide": "彻底屏蔽黑名单",
            "desc_blacklist_hide": "将站点黑名单漫画直接隐藏，不再保留半透明占位",
            "grp_translate": "翻译设置",
            "lbl_trans": "启用全站汉化",
            "lbl_mode": "翻译显示模式",
            "opt_append": "原文优先 (原文+译文)",
            "opt_replace": "译文优先 (译文+原文)",
            "opt_clean": "仅显示译文",
            "opt_original": "仅显示原文",
            "lbl_time_mode": "上传时间显示",
            "opt_time_relative": "仅相对时间",
            "opt_time_absolute": "仅绝对时间",
            "opt_time_combined": "相对时间 + 绝对时间",
            "grp_search": "搜索增强",
            "grp_filter": "筛选",
            "lbl_drop": "导航栏筛选菜单",
            "desc_drop": "在右上角显示语言快速筛选器",
            "lbl_def_lang": "默认显示的语言 (留空则全显)",
            "lbl_auto_db_update": "词库后台自动更新",
            "desc_auto_db_update": "定期在后台检查词库更新。关闭后仍可手动更新",
            "btn_update": "强制更新汉化数据库",
            "lbl_sugg": "搜索自动联想",
            "desc_sugg": "输入时显示汉化标签建议",
            "lbl_sugg_mode": "联想兼容模式",
            "desc_sugg_mode": "控制 nHentai Pro 联想与官方搜索联想的协作方式",
            "opt_sugg_auto": "自动兼容",
            "opt_sugg_helper": "强制助手联想",
            "opt_sugg_off": "关闭助手联想",
            "grp_blacklist": "黑名单工具",
            "lbl_dev_panel": "开发者诊断面板",
            "desc_dev_panel": "显示请求、预取与无限滚动实时指标",
            "lbl_meta_cache": "本地缓存画廊信息",
            "desc_meta_cache": "把页数、标签等画廊信息缓存在浏览器本地 7 天，减少重复请求和限流；关闭时会清空已缓存的数据",
            "lbl_qt": "搜索栏快捷标签",
            "lbl_qt_sel": "选择要显示的快捷按钮:",
            "lbl_quick_blacklist": "详情页快捷屏蔽",
            "desc_quick_blacklist_ready": "已登录时，可在详情页标签后直接加入或取消黑名单",
            "desc_quick_blacklist_login_required": "未登录时不显示快捷屏蔽按钮，请先登录 nhentai 账号",
            "lbl_blacklist_filter_tools": "黑名单页类型筛选",
            "desc_blacklist_filter_tools": "在账号设置黑名单页显示独立的类型筛选条，并支持数量徽标",
            "quick_blacklist_add": "加入黑名单",
            "quick_blacklist_remove": "取消黑名单",
            "quick_blacklist_added": "已屏蔽「{tag}」",
            "quick_blacklist_removed": "已取消屏蔽「{tag}」",
            "quick_blacklist_undo": "撤销",
            "quick_blacklist_error": "快捷屏蔽操作失败，请检查网络后重试",
            "quick_blacklist_auth": "无法更改黑名单，请重新登录或检查 API Key 权限",
            "quick_blacklist_limited": "黑名单请求过于频繁，请稍后重试",
            "unfavorite": "取消收藏",
            "unfavorite_auth": "无法取消收藏，请重新登录或检查 API Key 权限",
            "unfavorite_limited": "取消收藏请求过于频繁，请稍后重试",
            "unfavorite_error": "取消收藏失败，请检查网络后重试",
            "cache_clear_failed": "未能清空画廊缓存，请关闭其他标签页后重试",
            "blacklist_filter_all": "全部",
            "blacklist_filter_tag": "标签",
            "blacklist_filter_artist": "作者",
            "blacklist_filter_character": "角色",
            "blacklist_filter_parody": "原作",
            "blacklist_filter_group": "社团",
            "blacklist_filter_language": "语言",
            "blacklist_filter_category": "分类",
            "blacklist_filter_empty": "当前筛选下没有黑名单标签",
            "grp_data": "数据与调试",
            "grp_api_key": "API Key",
            "lbl_api_key": "可选 API Key",
            "desc_api_key": "已保存的 API Key 不会回填或明文展示，仅用于本站 /api/v2/* 请求",
            "ph_api_key": "输入 API Key",
            "btn_api_key_save": "保存 API Key",
            "btn_api_key_clear": "清除",
            "btn_api_key_test": "测试",
            "storage_write_failed": "保存失败，请检查脚本管理器存储后重试。",
            "api_key_saved": "API Key 已保存",
            "api_key_cleared": "API Key 已清除",
            "api_key_empty": "请先输入或保存 API Key",
            "api_key_testing": "测试中...",
            "api_key_test_success": "测试成功",
            "api_key_test_failure": "测试失败",
            "api_key_configured": "已配置",
            "api_key_not_configured": "未配置",
            "btn_cancel": "取消",
            "btn_save": "保存设置",
            "btn_save_reload": "保存并刷新",
            "confirm_update": "确定要从 EhTagTranslation 重新下载汉化词库吗？将直接拉取社区维护的最新数据。",
            "btn_confirm_again": "再次点击确认",
            "grp_backup": "备份与重置",
            "desc_backup": "备份包含全部设置（含暂停记录和隐藏封面），不含 API Key。导入时按文件覆盖对应设置，合并阅读进度、阅读摘要、稍后阅读、单本黑名单、偏好标签和常用搜索。常用搜索优先保留本地组合，最多 30 条。",
            "btn_export": "导出设置",
            "btn_import": "导入设置",
            "btn_reset": "恢复默认",
            "confirm_reset": "恢复默认设置并刷新页面。保留界面语言、API Key、阅读记录及独立保存的列表。",
            "msg_export_done": "已导出设置文件",
            "msg_export_failed": "导出失败，请检查脚本管理器存储后重试。",
            "msg_import_invalid": "导入失败：不是有效的 nHentai Pro 设置文件",
            "msg_import_incomplete": "部分数据未能导入。已保存的更改会保留，请检查脚本管理器存储后重新导入。",
            "menu_force_update": "强制更新汉化数据库",
            "menu_toggle_settings_button": "显示/隐藏网页设置按钮",
            "menu_open_settings": "打开助手设置",
            "qt_parodies": "原作",
            "qt_characters": "角色",
            "qt_tags": "标签",
            "qt_artists": "作者",
            "qt_groups": "社团",
            "qt_languages": "语言",
            "qt_pages": "页数",
            "qt_exclude": "⊖ 排除",
            "qt_exclude_hint": "下次选择联想词或快捷标签时排除该词，页数除外",
            "qt_saved": "★ 常用",
            "saved_searches": "常用检索组合",
            "saved_search_name": "组合名称（可选）",
            "saved_search_add": "保存当前搜索",
            "saved_search_empty": "还没有常用组合",
            "saved_search_no_query": "请先在搜索框输入检索词",
            "saved_search_full": "最多保存 30 条，请先删除一条组合",
            "saved_search_delete": "删除「{name}」",
            "saved_search_read_failed": "无法读取常用组合，请检查脚本管理器存储",
            "lang_all": "全部语言",
            "btn_settings": "设置",
            "library_nav": "阅读记录",
            "library_title": "阅读中心",
            "library_continue": "继续阅读",
            "library_later": "稍后阅读",
            "library_finished": "已读完",
            "library_search": "搜索标题或作品 ID",
            "library_pause": "暂停记录",
            "library_resume": "恢复记录",
            "library_paused": "已暂停保存阅读摘要，阅读器仍会保存页码。",
            "library_hide": "隐藏封面",
            "library_show": "显示封面",
            "library_clear": "清空记录",
            "library_current": "当前页签 · {tab}（{count}）",
            "library_all": "全部记录",
            "library_confirm_progress": "清空此页签的所有阅读进度？稍后阅读标记会保留。",
            "library_confirm_later": "移除全部稍后阅读标记？阅读进度会保留。",
            "library_confirm_all": "永久删除所有阅读进度、摘要和稍后阅读标记？",
            "library_confirm": "确认清空",
            "library_remove": "删除此作品的进度和记录",
            "library_unmark": "移出稍后阅读",
            "library_added": "已加入稍后阅读",
            "library_removed": "已移出稍后阅读",
            "library_empty": "此页签还没有记录",
            "library_no_match": "此页签没有匹配的作品",
            "library_not_started": "未开始",
            "library_no_time": "时间未知",
            "library_read_failed": "读取记录失败，请检查脚本存储后重试。",
            "gallery_block_added": "已拉黑 #{id}",
            "gallery_block": "拉黑本子",
            "gallery_block_restore": "已拉黑 · 恢复",
            "gallery_unblock": "已拉黑（取消）",
            "gallery_block_search": "搜索标题或 ID",
            "gallery_block_sort": "排序",
            "gallery_block_time": "最近拉黑",
            "gallery_block_title": "按标题",
            "gallery_block_clear": "清空",
            "gallery_block_confirm": "确定清空单本黑名单？",
            "gallery_block_export": "导出",
            "gallery_block_import": "合并导入",
            "gallery_block_merged": "已合并 {n} 本",
            "gallery_block_import_error": "导入失败，请检查文件和存储。",
            "gallery_block_bulk": "恢复所选 ({n})",
            "gallery_block_list": "单本黑名单",
            "gallery_restore": "恢复",
            "gallery_block_more": "显示更多",
            "gallery_block_empty": "没有符合条件的作品",
            "gallery_preferred": "偏好标签",
            "gallery_later_error": "无法读取稍后阅读列表",
            "gallery_filter_count": "已加载 {total} 本 · 显示 {shown} 本（已拉黑 {blocked} 本）",
            "gallery_filter": "筛选",
            "gallery_block_manage": "管理拉黑",
            "gallery_filter_clear": "清除",
            "gallery_unread": "未读",
            "gallery_reading": "阅读中",
            "gallery_status": "阅读状态",
            "gallery_pages": "页数下限",
            "gallery_any": "不限",
            "gallery_custom": "自定义",
            "gallery_later": "稍后阅读",
            "gallery_quick_block": "快速拉黑模式",
            "gallery_keywords": "用逗号分隔关键词",
            "gallery_only_preferred": "仅看命中",
            "gallery_local_note": "仅筛选已加载的数据，页数或标签未知时保留显示。",
            "gallery_hide_again": "恢复隐藏",
            "gallery_reveal": "临时显示",
            "reading_mode_thumbnails": "缩略图",
            "reading_mode_jump_back": "返回第 {page} 页",
            "reading_mode_thumbnail_error": "第 {page} 页原图加载失败",
            "favorite_auth": "登录已失效，请重新登录或检查 API Key",
            "favorite_forbidden": "没有收藏权限，请检查账号或 API Key 权限",
            "favorite_limited": "收藏请求过于频繁，请稍后重试",
            "favorite_timeout": "收藏请求超时，请重新查询状态",
            "favorite_error": "无法确认收藏状态，请检查网络后重新查询",
            "favorite_remove": "取消收藏",
            "favorite_add": "收藏",
            "favorite_login": "登录后可收藏",
            "favorite_pending": "正在更新收藏状态",
            "favorite_unknown": "收藏状态未知，点击查询",
            "explore_search": "组合搜索",
            "explore_clear": "清空",
            "explore_exit": "退出",
            "explore_count": "已选 {include} 项 · 排除 {exclude} 项",
            "explore_hide_read": "隐藏已读",
            "explore_highlight_artist": "高亮同作者",
            "explore_same_artist": "同作者",
            "preview_later_remove": "移出稍后阅读",
            "preview_later_add": "稍后阅读",
            "preview_later_error": "无法更新稍后阅读，请重试",
            "preview_block": "屏蔽这本作品",
            "preview_block_error": "屏蔽失败，请重试",
            "lbl_all_lang": "全部语言",
            "lang_cn": "中文",
            "lang_en": "英文",
            "lang_jp": "日文",
            "loading_index": "正在后台准备索引...",
            "preview_tags": "标签",
            "preview_loading": "加载中...",
            "preview_no_tags": "暂无标签",
            "preview_page_prefix": "页 ",
            "preview_group_artists": "作者",
            "preview_group_parodies": "原作",
            "preview_group_characters": "角色",
            "preview_group_tags": "标签",
            "reading_mode_enter": "卷轴阅读",
            "reading_mode_continue": "继续阅读",
            "reading_mode_retry": "加载失败，点击重试",
            "reading_mode_page_number": "第 {page} 页",
            "reading_mode_failed_count": "{count} 页失败",
            "reading_mode_locate": "定位",
            "reading_mode_retry_page": "重试",
            "reading_mode_retry_all": "全部重试",
            "reading_mode_cancel_retry": "取消重试",
            "reading_mode_dismiss": "关闭",
            "reading_mode_finished": "已读完",
            "reading_mode_back_list": "返回列表",
            "reading_mode_detail": "作品详情",
            "reading_mode_restart": "从头再读",
            "reading_mode_close": "退出阅读",
            "reading_mode_short_close": "退出",
            "reading_mode_short_width": "适宽",
            "reading_mode_short_height": "适高",
            "reading_mode_short_fullscreen": "全屏",
            "reading_mode_prev": "上一页",
            "reading_mode_next": "下一页",
            "reading_mode_adjust": "调整",
            "reading_mode_open_failed": "阅读模式加载失败，请稍后重试",
            "reading_mode_tool_scale_label": "缩放",
            "reading_mode_tool_gap_label": "间距",
            "reading_mode_tool_scale_tip": "可直接输入百分比，或按住 Ctrl 使用滚轮实时缩放",
            "reading_mode_tool_gap_tip": "可直接输入图片间距（像素）",
            "reading_mode_tool_page_label": "页码",
            "reading_mode_tool_page_tip": "输入页码后按回车跳转",
            "reading_mode_tool_speed_label": "滚速",
            "reading_mode_tool_speed_tip": "自动滚动速度（像素/秒）",
            "reading_mode_fit_width": "适应宽度",
            "reading_mode_fit_height": "适应高度",
            "reading_mode_fit_tip": "切换适应宽度 / 适应高度",
            "reading_mode_autoscroll": "自动滚动",
            "reading_mode_autoscroll_tip": "自动滚动（A）；点击画面或再按一次停止",
            "reading_mode_fullscreen": "全屏",
            "reading_mode_fullscreen_tip": "全屏（F）",
            "reading_mode_fullscreen_failed": "浏览器拒绝了全屏请求",
            "reading_progress_finished": "已读完",
            "infinite_ready": "点击或向下滚动加载下一页",
            "infinite_limited": "请求过于频繁（429），请等待 {seconds} 秒",
            "infinite_auth": "登录或 API Key 权限失效，检查后点击重试",
            "infinite_sync": "正在同步分页状态...",
            "infinite_loading": "正在加载下一页...",
            "infinite_done": "已加载全部页面",
            "infinite_error": "网络或服务器异常，稍后自动重试",
            "infinite_error_manual": "下一页连续加载失败，点击此处重试",
            "infinite_paused_empty": "连续 {count} 页没有符合筛选的内容，点击此处继续加载",
            "infinite_page_marker": "第 {page} 页",
            "db_status_downloading": "正在下载汉化词库...",
            "db_status_checking": "正在检查词库更新...",
            "db_status_latest": "词库已是最新",
            "db_status_fallback": "主源失败，尝试备用词库...",
            "db_status_done": "更新完成!",
            "db_status_done_fallback": "更新完成（备用源）",
            "db_status_failed_local": "更新失败，继续使用本地词库",
            "db_status_failed": "更新失败"
        },
        'en': {
            "preview_mode": "Cover preview",
            "preview_off": "Off",
            "preview_inline": "Inline",
            "preview_hover": "Hover",
            "preview_click": "Lightbox",
            "hint_click": "Use the lower-right button to preview without saving progress. The cover opens details.",
            "hint_hover": "Hover to enlarge. Narrow screens and touch devices use inline previews.",
            "hint_inline": "Page through the cover or drag its seek bar.",
            "hint_off": "Keep the original cover link only.",
            "preview_close": "Close preview",
            "preview_detail": "Details",
            "preview_read_current": "Read from this page",
            "preview_resume_page": "Resume at page {page}",
            "desc_mirror": "If the primary database is unavailable, a mirror is tried. The script checks the primary again on a later launch (at most daily) and keeps local translations.",
            "title": "nHentai Pro Settings",
            "tab_browse": "Browse",
            "tab_reading": "Reading",
            "grp_reading": "Scroll reader",
            "tab_translate": "Translate",
            "tab_search": "Search",
            "tab_blacklist": "Blacklist",
            "tab_data": "Data",
            "grp_browse": "Browsing",
            "lbl_btn": "Show Settings Button",
            "desc_btn": "Show a gear icon in the left navigation menu",
            "desc_btn_forced_no_menu": "The settings button stays visible because your userscript manager has no menu",
            "lbl_pg": "Show Page Numbers",
            "desc_pg": "Show page count on cover",
            "grp_hover_popup": "Popup Preview Settings",
            "lbl_hover_popup_scale": "Image Scale",
            "desc_hover_popup_scale": "Set the overall desktop popup preview display scale in percent",
            "lbl_hover_popup_position": "Popup Position",
            "desc_hover_popup_position": "Prefer showing the popup above, left, right, or let it choose automatically",
            "opt_hover_popup_auto": "Auto",
            "opt_hover_popup_top": "Top Center",
            "opt_hover_popup_right": "Right Side",
            "opt_hover_popup_left": "Left Side",
            "lbl_reading_mode": "Enable Scroll Reader",
            "desc_reading_mode": "Show a reading entry on gallery detail pages and open a continuous scroll reader overlay",
            "lbl_reading_mode_width": "Reader Image Scale",
            "desc_reading_mode_width": "Set the image display scale in scroll reader mode (%)",
            "lbl_reading_mode_gap": "Reader Image Gap",
            "desc_reading_mode_gap": "Set the vertical gap between images in scroll reader mode (px)",
            "lbl_reading_mode_fit": "Reader fit mode",
            "desc_reading_mode_fit": "Fit width: fill the width at the chosen scale. Fit height: show each page fully within one screen",
            "opt_reading_fit_width": "Fit width",
            "opt_reading_fit_height": "Fit height",
            "lbl_reading_mode_autoscroll_speed": "Auto-scroll speed",
            "desc_reading_mode_autoscroll_speed": "Scroll speed used when you press A or click Auto scroll in the reader",
            "reading_mode_display": "Display",
            "reading_mode_behavior": "Behavior",
            "reading_mode_background": "Background",
            "reading_mode_corner": "Page badge",
            "reading_mode_preload": "Preload",
            "reading_mode_concurrency": "Parallel loads",
            "reading_mode_step": "Keyboard scroll",
            "reading_mode_dark": "Dark",
            "reading_mode_black": "Black",
            "reading_mode_warm": "Warm",
            "reading_mode_gray": "Gray",
            "reading_mode_auto": "Auto",
            "reading_mode_pages": "pages",
            "reading_mode_on": "On",
            "reading_mode_off": "Off",
            "reading_mode_desc_background": "Choose the color around the pages",
            "reading_mode_desc_corner": "Show the page number when the toolbar is hidden",
            "reading_mode_desc_preload": "Leave blank for auto. Use 0 to disable preloading",
            "reading_mode_desc_concurrency": "Limit how many images the reader loads at once",
            "reading_auto_preload": "Auto · {count} pages",
            "reading_auto_concurrency": "Auto · {count} images",
            "reading_mode_desc_step": "Percentage of the viewport per keypress in fit width mode",
            "reading_mode_tool_step_label": "Scroll",
            "reading_mode_tool_step_tip": "Keyboard scroll in fit width mode",
            "reading_mode_tool_preload_label": "Preload",
            "reading_mode_tool_preload_tip": "Set to 0 to disable preloading",
            "lbl_infinite": "Enable Infinite Scroll",
            "desc_infinite": "Automatically load the next list page at the bottom",
            "lbl_blacklist_hide": "Hide blacklisted galleries",
            "desc_blacklist_hide": "Completely hide blacklisted galleries instead of leaving dimmed placeholders",
            "grp_translate": "Translation",
            "lbl_trans": "Enable Site Translation",
            "lbl_mode": "Display Mode",
            "opt_append": "Original Priority",
            "opt_replace": "Translated Priority",
            "opt_clean": "Translated Only",
            "opt_original": "Original Only",
            "lbl_time_mode": "Upload Time Display",
            "opt_time_relative": "Relative Only",
            "opt_time_absolute": "Absolute Only",
            "opt_time_combined": "Relative + Absolute",
            "grp_search": "Search",
            "grp_filter": "Filter",
            "lbl_drop": "Navbar Filter Menu",
            "desc_drop": "Show language filter in top-right",
            "lbl_def_lang": "Default Languages (Empty=All)",
            "lbl_auto_db_update": "Automatic translation database updates",
            "desc_auto_db_update": "Check for updates periodically in the background. You can still update manually when this is off",
            "btn_update": "Redownload translation database",
            "lbl_sugg": "Search Suggestions",
            "desc_sugg": "Show translated tags while typing",
            "lbl_sugg_mode": "Suggestion Compatibility",
            "desc_sugg_mode": "Control how nHentai Pro suggestions work with the official search autocomplete",
            "opt_sugg_auto": "Automatic",
            "opt_sugg_helper": "Use nHentai Pro suggestions only",
            "opt_sugg_off": "Disable Helper Suggestions",
            "grp_blacklist": "Blacklist Tools",
            "lbl_dev_panel": "Developer Diagnostics",
            "desc_dev_panel": "Show request, prefetch, and infinite scroll metrics",
            "lbl_meta_cache": "Cache gallery info locally",
            "desc_meta_cache": "Keep page counts, tags and other gallery info in this browser for 7 days to cut repeat requests and rate limits. Turning it off clears the cached data",
            "lbl_qt": "Search Bar Quick Tags",
            "lbl_qt_sel": "Visible Quick Tags:",
            "lbl_quick_blacklist": "Quick blacklist actions",
            "desc_quick_blacklist_ready": "When signed in, you can add tags to your blacklist or remove them directly on gallery pages",
            "desc_quick_blacklist_login_required": "Quick blacklist is hidden while signed out. Please sign in to use it",
            "lbl_blacklist_filter_tools": "Blacklist Type Filter",
            "desc_blacklist_filter_tools": "Show a standalone type filter with counts on the account blacklist page",
            "quick_blacklist_add": "Add to blacklist",
            "quick_blacklist_remove": "Remove from blacklist",
            "quick_blacklist_added": "Blocked “{tag}”",
            "quick_blacklist_removed": "Unblocked “{tag}”",
            "quick_blacklist_undo": "Undo",
            "quick_blacklist_error": "Could not change the blacklist. Check your connection and try again.",
            "quick_blacklist_auth": "Cannot change the blacklist. Sign in again or check API Key permissions.",
            "quick_blacklist_limited": "Too many blacklist requests. Please try again later.",
            "unfavorite": "Remove from favorites",
            "unfavorite_auth": "Cannot remove favorite. Sign in again or check API Key permissions.",
            "unfavorite_limited": "Too many favorite requests. Please try again later.",
            "unfavorite_error": "Could not remove favorite. Check your connection and try again.",
            "cache_clear_failed": "Could not clear the gallery cache. Close other tabs and try again.",
            "blacklist_filter_all": "All",
            "blacklist_filter_tag": "Tag",
            "blacklist_filter_artist": "Artist",
            "blacklist_filter_character": "Character",
            "blacklist_filter_parody": "Parody",
            "blacklist_filter_group": "Group",
            "blacklist_filter_language": "Language",
            "blacklist_filter_category": "Category",
            "blacklist_filter_empty": "No blacklisted tags in this filter",
            "grp_data": "Data & Debug",
            "grp_api_key": "API Key",
            "lbl_api_key": "Optional API Key",
            "desc_api_key": "Your saved API Key is never autofilled or shown in plain text. It is used only for /api/v2/* requests on this site",
            "ph_api_key": "Enter API Key",
            "btn_api_key_save": "Save API Key",
            "btn_api_key_clear": "Clear",
            "btn_api_key_test": "Test",
            "storage_write_failed": "Save failed. Check userscript storage and try again.",
            "api_key_saved": "API Key saved",
            "api_key_cleared": "API Key cleared",
            "api_key_empty": "Enter or save an API Key first",
            "api_key_testing": "Testing...",
            "api_key_test_success": "Test succeeded",
            "api_key_test_failure": "Test failed",
            "api_key_configured": "Configured",
            "api_key_not_configured": "Not configured",
            "btn_cancel": "Cancel",
            "btn_save": "Save Settings",
            "btn_save_reload": "Save & Reload",
            "confirm_update": "Redownload translation database from EhTagTranslation?",
            "btn_confirm_again": "Click again to confirm",
            "grp_backup": "Backup & Reset",
            "desc_backup": "Backups include all settings (including Pause history and Hide covers) and exclude the API key. Import replaces only the settings in the file and merges reading progress, gallery summaries, Read Later, blocked galleries, preferred tags and saved searches. Up to 30 searches are kept, with local searches first.",
            "btn_export": "Export Settings",
            "btn_import": "Import Settings",
            "btn_reset": "Restore Defaults",
            "confirm_reset": "Restore defaults and reload. Your interface language, API key, reading history and separately saved lists will be kept.",
            "msg_export_done": "Settings file exported",
            "msg_export_failed": "Export failed. Check your userscript manager’s storage and try again.",
            "msg_import_invalid": "Import failed: not a valid nHentai Pro settings file",
            "msg_import_incomplete": "Import incomplete. Saved changes are kept. Check your userscript manager’s storage and import again.",
            "menu_force_update": "Force update translation database",
            "menu_toggle_settings_button": "Show/hide the on-page settings button",
            "menu_open_settings": "Open settings",
            "qt_parodies": "Parodies",
            "qt_characters": "Characters",
            "qt_tags": "Tags",
            "qt_artists": "Artists",
            "qt_groups": "Groups",
            "qt_languages": "Languages",
            "qt_pages": "Pages",
            "qt_exclude": "⊖ Exclude",
            "qt_exclude_hint": "Exclude the next suggestion or quick tag, except pages",
            "qt_saved": "★ Saved",
            "saved_searches": "Saved searches",
            "saved_search_name": "Name (optional)",
            "saved_search_add": "Save search",
            "saved_search_empty": "No saved searches yet",
            "saved_search_no_query": "Enter a search query first",
            "saved_search_full": "Limit of 30 searches reached. Delete one to save another.",
            "saved_search_delete": "Delete “{name}”",
            "saved_search_read_failed": "Could not load saved searches. Check your userscript manager’s storage.",
            "lang_all": "All",
            "btn_settings": "Settings",
            "library_nav": "Reading",
            "library_title": "Reading library",
            "library_continue": "Continue",
            "library_later": "Read later",
            "library_finished": "Finished",
            "library_search": "Search by title or gallery ID",
            "library_pause": "Pause history",
            "library_resume": "Resume history",
            "library_paused": "Gallery summaries are paused. The reader still saves page numbers.",
            "library_hide": "Hide covers",
            "library_show": "Show covers",
            "library_clear": "Clear history",
            "library_current": "Current tab · {tab} ({count})",
            "library_all": "All records",
            "library_confirm_progress": "Clear all progress in this tab? Read later marks will stay.",
            "library_confirm_later": "Remove all Read later marks? Reading progress will stay.",
            "library_confirm_all": "Permanently delete all progress, summaries and Read later marks?",
            "library_confirm": "Confirm clear",
            "library_remove": "Delete this gallery’s progress and record",
            "library_unmark": "Remove from Read later",
            "library_added": "Added to Read later",
            "library_removed": "Removed from Read later",
            "library_empty": "No records in this tab yet",
            "library_no_match": "No matches in this tab",
            "library_not_started": "Not started",
            "library_no_time": "Time unknown",
            "library_read_failed": "Could not load records. Check userscript storage and try again.",
            "gallery_block_added": "Blocked #{id}",
            "gallery_block": "Block gallery",
            "gallery_block_restore": "Blocked · Restore",
            "gallery_unblock": "Blocked (unblock)",
            "gallery_block_search": "Search by title or ID",
            "gallery_block_sort": "Sort by",
            "gallery_block_time": "Recently blocked",
            "gallery_block_title": "Title",
            "gallery_block_clear": "Clear all",
            "gallery_block_confirm": "Clear all blocked galleries?",
            "gallery_block_export": "Export",
            "gallery_block_import": "Merge import",
            "gallery_block_merged": "Merged {n} galleries",
            "gallery_block_import_error": "Import failed. Check the file and storage.",
            "gallery_block_bulk": "Restore selected ({n})",
            "gallery_block_list": "Blocked galleries",
            "gallery_restore": "Restore",
            "gallery_block_more": "Show more",
            "gallery_block_empty": "No matching galleries",
            "gallery_preferred": "Preferred tags",
            "gallery_later_error": "Could not load Read later",
            "gallery_filter_count": "{total} loaded · {shown} shown ({blocked} blocked)",
            "gallery_filter": "Filters",
            "gallery_block_manage": "Manage blocks",
            "gallery_filter_clear": "Clear",
            "gallery_unread": "Unread",
            "gallery_reading": "Reading",
            "gallery_status": "Reading status",
            "gallery_pages": "Min. pages",
            "gallery_any": "Any",
            "gallery_custom": "Custom",
            "gallery_later": "Read later",
            "gallery_quick_block": "Quick block mode",
            "gallery_keywords": "Comma-separated keywords",
            "gallery_only_preferred": "Matches only",
            "gallery_local_note": "Uses loaded data only. Unknown page counts or tags stay visible.",
            "gallery_hide_again": "Hide again",
            "gallery_reveal": "Reveal blocked",
            "reading_mode_thumbnails": "Thumbnails",
            "reading_mode_jump_back": "Back to page {page}",
            "reading_mode_thumbnail_error": "Page {page} failed to load",
            "favorite_auth": "Session expired. Sign in again or check your API key.",
            "favorite_forbidden": "Favorites access denied. Check your account or API key permissions.",
            "favorite_limited": "Too many favorite requests. Try again later.",
            "favorite_timeout": "Favorite request timed out. Check the status again.",
            "favorite_error": "Could not confirm favorite status. Check your connection and try again.",
            "favorite_remove": "Unfavorite",
            "favorite_add": "Favorite",
            "favorite_login": "Sign in to use favorites",
            "favorite_pending": "Updating favorite status",
            "favorite_unknown": "Favorite status unknown. Click to check.",
            "explore_search": "Multi-Tag Search",
            "explore_clear": "Clear",
            "explore_exit": "Exit",
            "explore_count": "{include} included · {exclude} excluded",
            "explore_hide_read": "Hide finished",
            "explore_highlight_artist": "Highlight same artist",
            "explore_same_artist": "Same artist",
            "preview_later_remove": "Remove from Read Later",
            "preview_later_add": "Read Later",
            "preview_later_error": "Could not update Read Later. Try again.",
            "preview_block": "Block this gallery",
            "preview_block_error": "Could not block this gallery. Try again.",
            "lbl_all_lang": "All Languages",
            "lang_cn": "Chinese",
            "lang_en": "English",
            "lang_jp": "Japanese",
            "loading_index": "Preparing index in background...",
            "preview_tags": "TAGS",
            "preview_loading": "Loading...",
            "preview_no_tags": "No tags",
            "preview_page_prefix": "Pg ",
            "preview_group_artists": "Artists",
            "preview_group_parodies": "Parodies",
            "preview_group_characters": "Characters",
            "preview_group_tags": "Tags",
            "reading_mode_enter": "Scroll Reader",
            "reading_mode_continue": "Continue",
            "reading_mode_retry": "Failed to load. Click to retry",
            "reading_mode_page_number": "Page {page}",
            "reading_mode_failed_count": "{count} failed",
            "reading_mode_locate": "Go to",
            "reading_mode_retry_page": "Retry",
            "reading_mode_retry_all": "Retry all",
            "reading_mode_cancel_retry": "Cancel retries",
            "reading_mode_dismiss": "Close",
            "reading_mode_finished": "End of gallery",
            "reading_mode_back_list": "Back to list",
            "reading_mode_detail": "Gallery details",
            "reading_mode_restart": "Read again",
            "reading_mode_close": "Exit Reader",
            "reading_mode_short_close": "Exit",
            "reading_mode_short_width": "Width",
            "reading_mode_short_height": "Height",
            "reading_mode_short_fullscreen": "Full",
            "reading_mode_prev": "Previous page",
            "reading_mode_next": "Next page",
            "reading_mode_adjust": "Adjust",
            "reading_mode_open_failed": "Failed to open reading mode. Please try again later",
            "reading_mode_tool_scale_label": "Scale",
            "reading_mode_tool_gap_label": "Gap",
            "reading_mode_tool_scale_tip": "Type a percent, or hold Ctrl and use the wheel to scale live",
            "reading_mode_tool_gap_tip": "Type the image gap in pixels",
            "reading_mode_tool_page_label": "Page",
            "reading_mode_tool_page_tip": "Type a page number and press Enter to jump",
            "reading_mode_tool_speed_label": "Speed",
            "reading_mode_tool_speed_tip": "Auto-scroll speed (pixels per second)",
            "reading_mode_fit_width": "Fit width",
            "reading_mode_fit_height": "Fit height",
            "reading_mode_fit_tip": "Switch between fit width and fit height",
            "reading_mode_autoscroll": "Auto scroll",
            "reading_mode_autoscroll_tip": "Auto scroll (A). Click the page or press again to stop",
            "reading_mode_fullscreen": "Fullscreen",
            "reading_mode_fullscreen_tip": "Fullscreen (F)",
            "reading_mode_fullscreen_failed": "The browser refused the fullscreen request",
            "reading_progress_finished": "Read",
            "infinite_ready": "Click or scroll down to load the next page",
            "infinite_limited": "Rate limited (429). Please wait {seconds} seconds.",
            "infinite_auth": "Sign in again or check API Key permissions, then click to retry.",
            "infinite_sync": "Syncing pagination state...",
            "infinite_loading": "Loading the next page...",
            "infinite_done": "All pages loaded",
            "infinite_error": "Network or server error. Retrying shortly.",
            "infinite_error_manual": "Loading failed repeatedly. Click here to retry",
            "infinite_paused_empty": "{count} pages in a row had nothing matching your filters. Click here to keep loading",
            "infinite_page_marker": "Page {page}",
            "db_status_downloading": "Downloading translation database...",
            "db_status_checking": "Checking for database updates...",
            "db_status_latest": "Database is up to date",
            "db_status_fallback": "Primary source failed, trying mirror...",
            "db_status_done": "Update complete!",
            "db_status_done_fallback": "Update complete (mirror)",
            "db_status_failed_local": "Update failed, using local database",
            "db_status_failed": "Update failed"
        }
    };

    function getSettingsLanguage() {
        return Config.get('settingsLanguage') === 'en' ? 'en' : 'zh';
    }

    function getUIText(key, lang = getSettingsLanguage()) {
        const dict = SettingsUIDict[lang] || SettingsUIDict.zh;
        return dict[key] || SettingsUIDict.en[key] || key;
    }

    function setupSettingsUI() {
        GMCompat.registerMenuCommand(getUIText('menu_toggle_settings_button'), () => {
            const current = Config.get('showPageSettingsButton');
            Config.set('showPageSettingsButton', !current);
            updatePageSettingsButton();
        });
        // 菜单回调会收到事件参数，不能直接当作 showSettingsModal 的选项传入。
        GMCompat.registerMenuCommand(getUIText('menu_open_settings'), () => showSettingsModal());
    }

    const NAVBAR_TOGGLE_SELECTOR = 'button[aria-expanded], .collapse-button, .hamburger, .menu-toggle';

    function detectNavbarLayout(menuLeft) {
        const visibleRect = node => {
            const rect = node.getBoundingClientRect();
            return rect.width && rect.height && getComputedStyle(node).visibility === 'visible' ? rect : null;
        };
        const visible = visibleRect(menuLeft);
        if (visible) {
            // 只测量原站项，避免自己的宽度和排列反过来决定布局。
            let first;
            for (const item of menuLeft.children) {
                if (!item.matches('li:not(.nh-nav-item)')) continue;
                const second = visibleRect(item);
                if (!second) continue;
                if (!first) {
                    first = second;
                    continue;
                }
                const dy = second.top - first.top;
                const halfHeight = Math.min(first.height, second.height) / 2;
                if (dy >= halfHeight && Math.abs(second.left - first.left) <= 2) return 'drawer';
                if (Math.abs(dy) < halfHeight && Math.abs(second.left - first.left) > 2) return 'inline';
                break;
            }
        }

        const nav = menuLeft.closest('nav');
        const hasToggle = Array.from(nav?.querySelectorAll(NAVBAR_TOGGLE_SELECTOR) || []).some(button => {
            if (button.closest('.nh-nav-item, form') || !visibleRect(button)) return false;
            const controls = button.getAttribute('aria-controls');
            return !controls || controls.split(/\s+/).some(id => document.getElementById(id)?.contains(menuLeft));
        });
        if (hasToggle) return 'drawer';
        if (!visible) return menuLeft.dataset.nhNavLayout || 'inline';
        return getComputedStyle(menuLeft).flexDirection === 'column' ? 'drawer' : 'inline';
    }

    function syncNavbarLayout(nav = document.querySelector('nav')) {
        const menuLeft = nav?.querySelector('ul.menu.left');
        if (!menuLeft) return;
        const layout = detectNavbarLayout(menuLeft);
        if (menuLeft.dataset.nhNavLayout === layout) return;
        menuLeft.dataset.nhNavLayout = layout;
        updateLanguageFilterLabel(menuLeft);
    }

    function updatePageSettingsButton() {
        const navLeft = document.querySelector('ul.menu.left');
        const existingBtn = document.getElementById('nh-web-settings-btn');
        const show = !GMCompat.capabilities.menuCommand || Config.get('showPageSettingsButton');

        if (show) {
            if (navLeft && !existingBtn) {
                const li = document.createElement('li');
                li.id = 'nh-web-settings-btn';
                li.className = 'nh-nav-item';
                li.innerHTML = `<a href="javascript:void(0)" class="link"><i class="fa fa-cog"></i>${getUIText('btn_settings')}</a>`;
                li.onclick = (e) => {
                    e.preventDefault();
                    showSettingsModal();
                };
                navLeft.insertBefore(li, navLeft.firstChild);
            }
        } else {
            if (existingBtn) {
                existingBtn.remove();
            }
        }
        if (navLeft && typeof ReadingLibraryUI !== 'undefined' && !document.getElementById('nh-library-nav-btn')) {
            ensureReadingLibraryStyles();
            const li = document.createElement('li');
            li.className = 'nh-nav-item nh-library-nav';
            const button = document.createElement('button');
            button.id = 'nh-library-nav-btn';
            button.type = 'button';
            button.title = getUIText('library_nav');
            button.setAttribute('aria-label', button.title);
            button.setAttribute('aria-haspopup', 'dialog');
            button.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" width="17" height="17" fill="none"
                stroke="currentColor" stroke-width="1.8" stroke-linejoin="round">
                <path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14"/></svg><span>${button.title}</span>`;
            button.onclick = () => ReadingLibraryUI.open('continue', button);
            li.appendChild(button);
            const settings = navLeft.querySelector('#nh-web-settings-btn');
            navLeft.insertBefore(li, settings ? settings.nextSibling : navLeft.firstChild);
        }
        syncNavbarLayout();
    }

    let langFilterOutsideClickBound = false;

    const NAVBAR_MENU_SELECTOR = 'nav, #site-menu';
    const HIDDEN_PROMO_SELECTOR = 'li[data-nh-promo-hidden="1"]';

    function isNavbarPromotion(link) {
        // HTMLAnchorElement.hostname 已经解析过 URL，不匹配查询串、路径或相似域名。
        if (/(^|\.)tsyndicate\.com\.?$/i.test(link.hostname || '')) return true;
        const text = link.textContent.replace(/[\p{P}\p{S}\u200d\ufe0f]+/gu, '').trim().replace(/\s+/g, ' ');
        if (/^ai\s*(?:sluts|jerk\s*off|porn)$/i.test(text)) return true;
        return /(^|\.)(twitter|x)\.com\.?$/i.test(link.hostname || '') && link.matches('ul.menu.left > li > a')
            && (/^(twitter|x)$/i.test(text) || (!text && !!link.querySelector('.fa-twitter')));
    }

    function hideNavbarPromotions(context) {
        const scope = context.closest?.(NAVBAR_MENU_SELECTOR) || context;
        const hidden = GALLERY_STATE_CLASSES.hidden;
        const previous = new Set(scope.querySelectorAll(HIDDEN_PROMO_SELECTOR));
        if (scope.matches?.(HIDDEN_PROMO_SELECTOR)) previous.add(scope);
        // 按最近的菜单行处理。一个条目可能有多个链接，不能由最后一个链接决定是否恢复。
        for (const link of scope.querySelectorAll(':is(' + NAVBAR_MENU_SELECTOR + ') :is(a, button)')) {
            // 正文也可能包含局部导航。跳过新匹配，仍让下方恢复被移入正文的旧菜单行。
            if (link.closest('main, #content, article')) continue;
            const item = link.closest('li');
            if (!item?.closest(NAVBAR_MENU_SELECTOR) || !isNavbarPromotion(link)) continue;
            previous.delete(item);
            if (item.classList.contains(hidden)) continue;
            item.dataset.nhPromoHidden = '1';
            item.classList.add(hidden);
        }
        for (const item of previous) {
            item.classList.remove(hidden);
            delete item.dataset.nhPromoHidden;
        }
    }

    const navbarLanguages = [
        { val: LANG_IDS.CHINESE, key: 'lang_cn' },
        { val: LANG_IDS.ENGLISH, key: 'lang_en' },
        { val: LANG_IDS.JAPANESE, key: 'lang_jp' }
    ];

    function updateLanguageFilterLabel(menuLeft) {
        const label = menuLeft.querySelector('#nh-lang-label');
        if (!label) return;
        const selection = Config.get('langFilter');
        const count = selection.length;
        const drawer = menuLeft.dataset.nhNavLayout === 'drawer';
        label.textContent = !count || count === navbarLanguages.length ? getUIText('lbl_all_lang')
            : selection.map(id => {
                const option = navbarLanguages.find(item => item.val === id);
                return drawer && option ? getUIText(option.key) : LANG_LABELS[id];
            }).join(', ');
        menuLeft.querySelector('.nh-lang-short').textContent = count === 1
            ? LANG_LABELS[selection[0]] : count === 2 ? '2' : 'ALL';
    }

    function setupLanguageFilterUI() {
        const navLeft = document.querySelector('ul.menu.left');
        if (!navLeft) return;

        hideNavbarPromotions(navLeft);

        if (!Config.get('showLangDropDown') || document.getElementById('nh-lang-filter')) {
            syncNavbarLayout();
            return;
        }

        const li = document.createElement('li');
        li.id = 'nh-lang-filter';
        li.className = 'nh-nav-item';

        const wrapper = document.createElement('div');
        wrapper.className = 'nh-lang-container';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('aria-haspopup', 'menu');
        btn.setAttribute('aria-controls', 'nh-lang-menu');
        btn.setAttribute('aria-expanded', 'false');
        btn.className = 'nh-lang-btn';
        btn.innerHTML = `<span id="nh-lang-label">${getUIText('lbl_all_lang')}</span><span class="nh-lang-short"></span><span class="nh-lang-arrow" aria-hidden="true">▾</span>`;

        const menu = document.createElement('div');
        menu.className = 'nh-lang-menu';
        menu.id = 'nh-lang-menu';
        menu.setAttribute('role', 'menu');
        menu.setAttribute('aria-label', getUIText('lbl_all_lang'));

        const options = [...navbarLanguages, { val: LANG_IDS.ALL, key: 'lang_all' }];
        const syncMenu = () => {
            const current = Config.get('langFilter');
            navbarLanguages.forEach((opt, index) => {
                menu.children[index].setAttribute('aria-checked', String(current.includes(opt.val)));
            });
            updateLanguageFilterLabel(navLeft);
        };
        const handleSelection = async val => {
            const current = Config.get('langFilter');
            const next = val === LANG_IDS.ALL ? [] : current.includes(val)
                ? current.filter(id => id !== val) : [...current, val];
            if (!current.length && !next.length) return;
            const draft = new Map();
            let saved = false;
            try {
                const write = Config.setMany({ langFilter: next }, draft);
                syncMenu();
                runLanguageFilter(document, next);
                saved = await write;
            } catch (error) {
                console.warn('[nHentai Pro] 语言筛选保存失败', error);
            }
            if (!saved) {
                // 仅回滚本次仍未提交的值，保留之后的选择。
                Config.rollbackDraft(draft);
                syncMenu();
                runLanguageFilter(document, Config.get('langFilter'));
                showToast(getUIText('storage_write_failed'), { type: 'error' });
            }
        };
        options.forEach(opt => {
            const item = document.createElement('button');
            const reset = opt.val === LANG_IDS.ALL;
            item.type = 'button';
            item.setAttribute('role', reset ? 'menuitem' : 'menuitemcheckbox');
            item.className = reset ? 'nh-lang-all' : 'nh-lang-item';
            item.textContent = getUIText(opt.key);
            item.onclick = e => {
                e.stopPropagation();
                item.focus();
                return handleSelection(opt.val);
            };
            menu.appendChild(item);
        });

        btn.onclick = (e) => {
            e.stopPropagation();
            setOpen(!menu.classList.contains('show'));
        };
        function setOpen(open) {
            menu.classList.toggle('show', open);
            btn.classList.toggle('active', open);
            btn.setAttribute('aria-expanded', String(open));
        }
        wrapper.onkeydown = event => {
            if (event.key === 'Escape') {
                setOpen(false);
                btn.focus();
            } else if (['ArrowDown','ArrowUp'].includes(event.key)) {
                event.preventDefault();
                setOpen(true);
                const index = [...menu.children].indexOf(event.target);
                const step = event.key === 'ArrowDown' ? 1 : -1;
                const count = menu.children.length;
                menu.children[((index < 0 && step < 0 ? 0 : index) + step + count) % count].focus();
            }
        };
        wrapper.onfocusout = event => {
            if (event.relatedTarget && !wrapper.contains(event.relatedTarget)) setOpen(false);
        };

        // 导航栏重建时筛选器会被重新创建，外部点击关闭只绑定一次，避免监听与旧节点累积。
        if (!langFilterOutsideClickBound) {
            langFilterOutsideClickBound = true;
            document.addEventListener('click', (e) => {
                const container = document.querySelector('#nh-lang-filter .nh-lang-container');
                if (!container || container.contains(e.target)) return;
                container.querySelector('.nh-lang-menu')?.classList.remove('show');
                container.querySelector('.nh-lang-btn')?.classList.remove('active');
                container.querySelector('.nh-lang-btn')?.setAttribute('aria-expanded','false');
            });
        }

        wrapper.appendChild(btn);
        wrapper.appendChild(menu);
        li.appendChild(wrapper);

        navLeft.appendChild(li);
        syncNavbarLayout();
        syncMenu();
    }

    // 数组按集合比较（语言筛选的顺序可能不同），对象按键比较，其余按值比较。
    function isSettingValueEqual(a, b) {
        if (Array.isArray(a) || Array.isArray(b)) {
            const normalize = (value) => (Array.isArray(value) ? value.map(String).sort().join('|') : '');
            return normalize(a) === normalize(b);
        }
        if (a && b && typeof a === 'object' && typeof b === 'object') {
            const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
            return Array.from(keys).every(key => a[key] === b[key]);
        }
        return a === b;
    }

    function setupSettingsSelects(overlay, modal) {
        const body = modal.querySelector('.nh-modal-body');
        let active = null;

        function close(restore = false) {
            if (!active) return;
            const { trigger, menu, events } = active;
            active = null;
            events.abort();
            menu.remove();
            modal.removeAttribute('aria-owns');
            trigger.setAttribute('aria-expanded', 'false');
            trigger.removeAttribute('aria-controls');
            trigger.removeAttribute('aria-activedescendant');
            if (restore) trigger.focus({ preventScroll: true });
        }

        function place(trigger, menu) {
            const rect = trigger.getBoundingClientRect();
            const edge = 8, gap = 6;
            const width = document.documentElement.clientWidth || window.innerWidth;
            const height = document.documentElement.clientHeight || window.innerHeight;
            const available = Math.max(0, width - edge * 2);
            menu.style.maxWidth = available + 'px';
            menu.style.minWidth = Math.min(rect.width, available) + 'px';
            const size = menu.getBoundingClientRect();
            const below = height - edge - rect.bottom - gap;
            const above = rect.top - edge - gap;
            const up = size.height > below && above > below;
            const room = Math.max(0, up ? above : below);
            menu.style.maxHeight = room + 'px';
            menu.style.left = Math.max(edge, Math.min(rect.left, width - edge - size.width)) + 'px';
            const shown = Math.min(room, size.height);
            const top = up ? rect.top - gap - shown : rect.bottom + gap;
            menu.style.top = Math.max(edge, Math.min(top, height - edge - shown)) + 'px';
        }

        // 焦点留在触发器，方向键只移动高亮，确认后才改原生值。
        function highlight(index) {
            const { trigger, menu } = active;
            const item = menu.children[index];
            if (!item || item.disabled) return;
            menu.querySelector('.is-active')?.classList.remove('is-active');
            item.classList.add('is-active');
            trigger.setAttribute('aria-activedescendant', item.id);
            active.index = index;
            if (item.offsetTop < menu.scrollTop) menu.scrollTop = item.offsetTop;
            if (item.offsetTop + item.offsetHeight > menu.scrollTop + menu.clientHeight) {
                menu.scrollTop = item.offsetTop + item.offsetHeight - menu.clientHeight;
            }
        }

        function commit(index) {
            const { select } = active;
            const option = select.options[index];
            if (!option || option.disabled || select.disabled) return;
            close(true);
            if (select.value === option.value) return;
            select.value = option.value;
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }

        function open(select, trigger) {
            close();
            if (select.disabled) return;
            trigger.focus({ preventScroll: true });
            const menu = document.createElement('div');
            menu.id = select.id + '-list';
            menu.className = 'nh-select-menu';
            menu.setAttribute('role', 'listbox');
            menu.setAttribute('aria-label', select.getAttribute('aria-label'));
            for (const option of select.options) {
                const item = document.createElement('button');
                const index = menu.children.length;
                item.id = menu.id + '-' + index;
                item.type = 'button';
                item.className = 'nh-select-option';
                item.tabIndex = -1;
                item.disabled = option.disabled;
                item.setAttribute('role', 'option');
                item.setAttribute('aria-selected', String(option.selected));
                item.textContent = option.textContent;
                item.onmousedown = event => event.preventDefault();
                item.onclick = () => commit(index);
                menu.appendChild(item);
            }
            const events = new AbortController();
            const { signal } = events;
            active = { select, trigger, menu, events, index: -1 };
            overlay.appendChild(menu);
            modal.setAttribute('aria-owns', menu.id);
            trigger.setAttribute('aria-controls', menu.id);
            trigger.setAttribute('aria-expanded', 'true');
            place(trigger, menu);
            highlight(select.selectedIndex);
            if (active.index < 0) highlight([...menu.children].findIndex(item => !item.disabled));
            const dismiss = () => close();
            const outside = event => {
                if (!trigger.contains(event.target) && !menu.contains(event.target)) close();
            };
            document.addEventListener('pointerdown', outside, { capture: true, signal });
            document.addEventListener('click', outside, { capture: true, signal });
            document.addEventListener('focusin', outside, { signal });
            body.addEventListener('scroll', dismiss, { signal });
            window.addEventListener('resize', dismiss, { signal });
        }

        function keydown(event) {
            if (!active || event.isComposing) return false;
            const { key } = event;
            if (key === 'Tab') {
                close();
                return false;
            }
            const { menu, index } = active;
            if (key === 'Escape') close(true);
            else if (key === 'Enter' || key === ' ') commit(index);
            else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) {
                const step = key === 'ArrowUp' || key === 'End' ? -1 : 1;
                let next = key === 'Home' ? 0 : key === 'End' ? menu.children.length - 1 : index + step;
                while (menu.children[next]?.disabled) next += step;
                highlight(next);
            } else return false;
            event.preventDefault();
            event.stopPropagation();
            return true;
        }

        const observers = [];
        modal.querySelectorAll('.nh-setting-control-select select').forEach(select => {
            const trigger = document.createElement('button');
            trigger.type = 'button';
            trigger.className = 'nh-select-trigger';
            trigger.setAttribute('role', 'combobox');
            trigger.setAttribute('aria-haspopup', 'listbox');
            trigger.setAttribute('aria-expanded', 'false');
            trigger.setAttribute('aria-label', select.getAttribute('aria-label'));
            trigger.innerHTML = '<span></span><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
            select.hidden = true;
            select.tabIndex = -1;
            select.after(trigger);
            function sync() {
                if (active?.select === select) close();
                const text = select.options[select.selectedIndex]?.textContent || '';
                trigger.firstElementChild.textContent = text;
                trigger.title = text;
                if (trigger.disabled !== select.disabled) trigger.disabled = select.disabled;
            }
            // 直接给 value 赋值不会产生 change，只代理本弹窗内的实例。
            const value = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(select), 'value');
            Object.defineProperty(select, 'value', {
                configurable: true, get: value.get,
                set(next) { value.set.call(this, next); sync(); }
            });
            select.addEventListener('change', sync);
            const observer = new MutationObserver(records => {
                if (records.at(-1).target === trigger && trigger.disabled !== select.disabled) {
                    select.disabled = trigger.disabled;
                }
                sync();
            });
            observer.observe(select, { attributeFilter: ['disabled'] });
            observer.observe(trigger, { attributeFilter: ['disabled'] });
            observers.push(observer);
            trigger.onclick = () => active?.trigger === trigger ? close() : open(select, trigger);
            trigger.onkeydown = event => {
                if (active || event.isComposing || !['ArrowDown','ArrowUp','Home','End','Enter',' '].includes(event.key)) return;
                event.preventDefault();
                event.stopPropagation();
                open(select, trigger);
                if (event.key === 'Home' || event.key === 'End') keydown(event);
            };
            sync();
        });
        return { close, keydown, destroy() { close(); observers.forEach(observer => observer.disconnect()); } };
    }

    // 凭据不进入备份，恢复默认时也保留。
    function exportableSettings(settings = Config.snapshot()) {
        return pickImportedSettings(settings);
    }

    // 只接受 DEFAULT_CONFIG 里存在且类型一致的键；取值范围由刷新后的 Config.load 统一规整。
    const pickImportedSettings = (imported) => {
        const patch = {};
        Object.keys(DEFAULT_CONFIG).forEach(key => {
            if (CREDENTIAL_FIELDS.includes(key) || !(key in imported)) return;
            const value = imported[key];
            const fallback = DEFAULT_CONFIG[key];
            if (key === 'readingModePreloadAhead') {
                if (value === null || Number.isFinite(value)) patch[key] = value;
                return;
            }
            if (Array.isArray(fallback) !== Array.isArray(value)) return;
            if (typeof fallback !== typeof value || value === null) return;
            patch[key] = value;
        });
        if (!('previewMode' in patch) && ('enableHoverPreview' in patch || 'enablePopupHoverPreview' in patch)) {
            patch.previewMode = normalizePreviewMode(patch);
        }
        if (!('popupHoverPreviewImageScalePercent' in patch) && Number(imported.popupHoverPreviewWidth) > 0) {
            patch.popupHoverPreviewImageScalePercent = Config.normalize(imported).popupHoverPreviewImageScalePercent;
        }
        return patch;
    };

    const SettingsBackup = (() => {
        const app = 'nhentai-pro';
        const tagsKey = 'nh_preferred_tags_v1';
        const coversKey = 'nh_library_hide_covers_v1';
        const blocksKey = 'nh_blocked_galleries_v1';
        const isObject = value => value !== null && typeof value === 'object';

        function tags(raw) {
            const list = typeof raw === 'string' ? JSON.parse(raw) : raw ?? [];
            if (!Array.isArray(list)) throw new Error('Invalid preferred tags');
            return list.filter(tag => typeof tag === 'string').map(tag => tag.trim().toLowerCase()).filter(Boolean);
        }

        function searches(raw) {
            // 只携带搜索面板使用的字段，不透传备份或存储中的额外属性。
            return SavedSearches.parse(raw).map(({ name, raw, query }) => ({ name, raw, query }));
        }

        async function snapshot() {
            if (!await GMCompat.flush()) throw new Error('Pending writes failed');
            const keys = ['user_settings', blocksKey, tagsKey, coversKey, SavedSearches.key, READING_MODE_PROGRESS_KEY];
            await GMCompat.refreshValues(keys);
            // 仅规整本次导出的持久化副本，不能用 Config.load() 重置当前窗口的草稿和保存基线。
            const settings = Config.normalizeSettings(GMCompat.getValue('user_settings', '{}'));
            const [entries, paused, blockedGalleries] = await Promise.all([
                ReadingLibrary.getAll(), ReadingLibrary.isPaused(), GalleryBlocklist.exportData()
            ]);
            const backup = {
                app, version: '3.1.0', exportedAt: new Date().toISOString(),
                settings: exportableSettings(settings),
                readingProgress: ReadingModeStorage.parse(GMCompat.getValue(READING_MODE_PROGRESS_KEY)),
                readingLibrary: { entries, paused },
                blockedGalleries,
                preferredTags: [...new Set(tags(GMCompat.getValue(tagsKey)))],
                savedSearches: searches(GMCompat.getValue(SavedSearches.key)),
                libraryHideCovers: GMCompat.getValue(coversKey) === true
            };
            if (keys.some(key => GMCompat.hasReadError(key))) {
                throw new Error('Backup read failed');
            }
            return backup;
        }

        function parse(text) {
            const data = JSON.parse(text);
            if (data?.app !== app || !isObject(data.settings) || Array.isArray(data.settings)) {
                throw new Error('Invalid settings backup');
            }
            // 旧文件没有这些字段。先检查新增字段，再开始任何写入。
            for (const key of ['readingLibrary', 'blockedGalleries']) {
                if (key in data && !isObject(data[key])) throw new Error('Invalid ' + key);
            }
            for (const key of ['preferredTags', 'savedSearches']) {
                if (key in data && !Array.isArray(data[key])) throw new Error('Invalid ' + key);
            }
            const library = data.readingLibrary;
            if (library && !Array.isArray(library) && 'entries' in library && !isObject(library.entries)) {
                throw new Error('Invalid reading library entries');
            }
            if ((library && 'paused' in library && typeof library.paused !== 'boolean')
                || ('libraryHideCovers' in data && typeof data.libraryHideCovers !== 'boolean')) {
                throw new Error('Invalid library options');
            }
            if (data.savedSearches) data.savedSearches = searches(data.savedSearches);
            return data;
        }

        async function merge(data) {
            // 各模块在写入队列内重新读取并按时间合并，不能用导入开始时的快照覆盖其他标签页。
            const library = data.readingLibrary;
            if (library) {
                await ReadingLibrary.merge(Array.isArray(library) ? library : library.entries ?? library);
                if (typeof library.paused === 'boolean') await ReadingLibrary.setPaused(library.paused);
            }
            if (data.blockedGalleries) await GalleryBlocklist.merge(data.blockedGalleries);
            if (data.preferredTags?.length) {
                const incoming = tags(data.preferredTags);
                if (!await GMCompat.updateValue(tagsKey, raw =>
                    JSON.stringify([...new Set([...tags(raw), ...incoming])]))) return false;
            }
            if (data.savedSearches?.length) {
                const error = await SavedSearches.change(local => {
                    const seen = new Set();
                    return [...local, ...data.savedSearches].filter(({ query }) => {
                        if (seen.has(query)) return false;
                        seen.add(query);
                        return true;
                    }).slice(0, SavedSearches.limit);
                });
                if (error) return false;
            }
            if (typeof data.libraryHideCovers === 'boolean'
                && !await GMCompat.updateValue(coversKey, () => data.libraryHideCovers)) return false;
            return true;
        }
        return { snapshot, parse, merge };
    })();

    function closeTransientDialogs() {
        // 原生模态框位于浏览器顶层。先走各模块的关闭流程，取消待打开的阅读请求并归还焦点。
        if (typeof PreviewModal !== 'undefined') PreviewModal.close?.();
        if (typeof ReadingLibraryUI !== 'undefined') ReadingLibraryUI.close?.();
        if (typeof GalleryBlocklist !== 'undefined') GalleryBlocklist.closeManager?.();
        // 仅兜底关闭脚本自己的残留窗口，保留阅读器及站点对话框。
        for (const dialog of document.querySelectorAll?.(
            'dialog[open]:is(#nh-preview-modal, #nh-library-overlay, #nh-block-manager)'
        ) || []) dialog.close?.();
    }

    function endSettingsSession(session) {
        try {
            document.documentElement.classList.remove('nh-settings-open');
            Config.rollbackDraft(session.draftValues);
            if (session.trigger?.isConnected) session.trigger.focus({ preventScroll: true });
        } finally {
            OverlayScrollLock.release('settings');
        }
    }

    function showSettingsModal({ session, ...options } = {}) {
        if (!session && document.getElementById('nh-settings-overlay')) return;
        try {
            if (session) {
                session.closeModal({ rebuilding: true });
            } else {
                // 滚动锁和返回焦点属于整个设置会话，切换语言只替换面板。
                session = { draftValues: new Map(), pendingCacheClear: false, pendingKeys: new Set() };
                OverlayScrollLock.acquire('settings');
                closeTransientDialogs();
                session.trigger = document.activeElement;
                document.documentElement.classList.add('nh-settings-open');
            }
            mountSettingsModal(session, options);
        } catch (error) {
            // 模板创建失败时还没有面板，挂载后失败则同时清理面板和监听器。
            if (session.closeModal) session.closeModal();
            else endSettingsSession(session);
            throw error;
        }
    }

    // draft：切换界面语言时带上尚未保存的表单值；activeTab：重建后停留的标签页。
    function mountSettingsModal(session, { draft = null, activeTab = 'browse', apiKeyDraft = '' }) {
        const overlay = document.createElement('div');
        overlay.id = 'nh-settings-overlay';
        const pick = (key) => (draft && key in draft ? draft[key] : Config.get(key));

        const forcedButton = !GMCompat.capabilities.menuCommand;
        const config = {
            mode: pick('translationMode'),
            timeMode: pick('uploadTimeDisplayMode'),
            qt: pick('quickTagsSettings'),
            langFilter: pick('langFilter'),
            trans: pick('enableTranslation'),
            sugg: pick('enableSuggestions'),
            searchSuggestionMode: pick('searchSuggestionMode'),
            qtEnabled: pick('enableQuickTags'),
            pageBtn: pick('showPageSettingsButton'),
            langDrop: pick('showLangDropDown'),
            pageNum: pick('showPageNumbers'),
            previewMode: pick('previewMode'),
            popupHoverScale: pick('popupHoverPreviewImageScalePercent'),
            popupHoverPosition: pick('popupHoverPreviewPosition'),
            readingMode: pick('enableReadingMode'),
            readingModeWidth: pick('readingModeImageScalePercent'),
            readingModeGap: pick('readingModeImageGap'),
            readingModeFit: pick('readingModeFitMode'),
            readingModeAutoScrollSpeed: pick('readingModeAutoScrollSpeed'),
            infinite: pick('enableInfiniteScroll'),
            blacklistHide: pick('enableFullBlacklistHide'),
            quickBlacklist: pick('enableDetailQuickBlacklist'),
            blacklistFilterTools: pick('enableUserSettingsBlacklistFilter'),
            devPanel: pick('showDevPanel'),
            autoDbUpdate: !pick('disableAutoDbUpdate'),
            metaCache: pick('enableMetaPersistentCache'),
            apiKeyConfigured: Boolean(String(Config.get('apiKey') || '').trim()),
            apiKeyTestStatus: Config.get('apiKeyTestStatus')
        };

        const lang = draft?.settingsLanguage ?? getSettingsLanguage();
        const t = k => getUIText(k, lang);
        const confirmPersistence = async (...saves) => {
            if ((await Promise.all(saves)).every(Boolean)) return true;
            showToast(t('storage_write_failed'), { type: 'error' });
            return false;
        };
        const clearGalleryCache = async () => {
            session.pendingCacheClear = !await GalleryMetaStore.clear().catch(() => false);
            if (!session.pendingCacheClear) return true;
            showToast(t('cache_clear_failed'), { type: 'error' });
            return false;
        };
        const formatApiKeyTestStatus = (status) => {
            if (status === 'success') return t('api_key_test_success');
            if (status === 'failure') return t('api_key_test_failure');
            return '—';
        };

        const qtKeys = [
            { k: 'parodies', l: t('qt_parodies') }, { k: 'characters', l: t('qt_characters') }, { k: 'tags', l: t('qt_tags') },
            { k: 'artists', l: t('qt_artists') }, { k: 'groups', l: t('qt_groups') }, { k: 'languages', l: t('qt_languages') }, { k: 'pages', l: t('qt_pages') }
        ];

        let qtHtml = '<div class="nh-setting-sub-group nh-setting-sub-group-3">';
        qtKeys.forEach(item => {
            qtHtml += `<label class="nh-setting-sub-item"><input type="checkbox" data-qt-key="${item.k}" ${config.qt[item.k] !== false ? 'checked' : ''}> ${item.l}</label>`;
        });
        qtHtml += '</div>';

        const autoLabel = name => {
            if (typeof ImageLoader === 'undefined') return t('reading_mode_auto');
            const count = name === 'preload' ? readingPreloadCount(ImageLoader.mobile(), null) : ImageLoader.snapshot().limit;
            return t('reading_auto_' + name).replace('{count}', count);
        };
        const readingRow = (name, control) => `
            <div class="nh-setting-item">
                <div class="nh-setting-content">
                    <span class="nh-setting-label">${t('reading_mode_' + name)}</span>
                    <div class="nh-info-text">${t('reading_mode_desc_' + name)}</div>
                </div>
                ${control}
            </div>`;
        const readingSelect = (name, key, values) => readingRow(name, `
            <div class="nh-setting-control nh-setting-control-select">
                <select class="nh-select" id="cfg-reading-mode-${name}">
                    ${values.map(value => `<option value="${value}" ${pick(key) === value ? 'selected' : ''}>${
                        typeof value === 'number' ? value || autoLabel(name) : t('reading_mode_' + value)}</option>`).join('')}
                </select>
            </div>`);
        const readingNumber = (name, key, unit) => {
            const { min, max, step = 1 } = ReaderSettings[name];
            return readingRow(name, `<div class="nh-setting-control">
                <input type="number" id="cfg-reading-mode-${name}" class="nh-number-input" min="${min}" max="${max}" step="${step}"
                    value="${pick(key) ?? ''}" placeholder="${name === 'preload' ? autoLabel(name) : ''}">
                <span class="nh-setting-unit">${unit}</span>
            </div>`);
        };

        overlay.innerHTML = `
        <div id="nh-settings-modal" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="nh-settings-title">
            <div class="nh-modal-header">
                <div class="nh-modal-header-main">
                    <h3 id="nh-settings-title">${t('title')}</h3>
                </div>
                <div class="nh-modal-tools">
                    <button type="button" id="nh-lang-switch" class="nh-btn nh-btn-secondary nh-lang-switch-btn">${lang === 'zh' ? 'English' : '中文'}</button>
                    <span class="version">v3.1.0</span>
                </div>
            </div>

            <div class="nh-tabs" role="tablist">
                <button type="button" class="nh-tab-btn active" data-tab="browse" role="tab" aria-selected="true">${t('tab_browse')}</button>
                <button type="button" class="nh-tab-btn" data-tab="reading" role="tab" aria-selected="false">${t('tab_reading')}</button>
                <button type="button" class="nh-tab-btn" data-tab="translate" role="tab" aria-selected="false">${t('tab_translate')}</button>
                <button type="button" class="nh-tab-btn" data-tab="search" role="tab" aria-selected="false">${t('tab_search')}</button>
                <button type="button" class="nh-tab-btn" data-tab="blacklist" role="tab" aria-selected="false">${t('tab_blacklist')}</button>
                <button type="button" class="nh-tab-btn" data-tab="data" role="tab" aria-selected="false">${t('tab_data')}</button>
            </div>

            <div class="nh-modal-body">
                <!-- Tab: Browse -->
                <div id="tab-browse" class="nh-tab-content active" role="tabpanel">
                    <div class="nh-setting-group-title">${t('grp_browse')}</div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_btn')}</span>
                            <div class="nh-info-text">${t(forcedButton ? 'desc_btn_forced_no_menu' : 'desc_btn')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-page-btn" ${forcedButton ? 'checked disabled' : config.pageBtn ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_pg')}</span>
                            <div class="nh-info-text">${t('desc_pg')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-page-numbers" ${config.pageNum ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div class="nh-mode-group" role="radiogroup" aria-label="${t('preview_mode')}">
                        <span class="nh-setting-label">${t('preview_mode')}</span>
                        <div class="nh-mode-options">
                            ${['off','inline','hover','click'].map(mode => `
                                <label><input type="radio" name="nh-preview-mode" value="${mode}" ${config.previewMode === mode ? 'checked' : ''}>
                                    <span>${t('preview_' + mode)}</span></label>`).join('')}
                        </div>
                        <div class="nh-info-text" aria-live="polite">${t('hint_' + config.previewMode)}</div>
                    </div>
                    <div id="cfg-hover-popup-settings" class="nh-preview-popup-settings${config.previewMode === 'hover' ? '' : ' is-hidden'}">
                        <div class="nh-quicktags-label">${t('grp_hover_popup')}</div>
                        <div class="nh-setting-item nh-setting-item-compact">
                            <div class="nh-setting-content">
                                <span class="nh-setting-label">${t('lbl_hover_popup_scale')}</span>
                                <div class="nh-info-text">${t('desc_hover_popup_scale')}</div>
                            </div>
                            <div class="nh-setting-control">
                                <input type="number" id="cfg-hover-popup-scale" class="nh-number-input" min="60" max="160" step="5" value="${config.popupHoverScale}">
                                <span class="nh-setting-unit">%</span>
                            </div>
                        </div>
                        <div class="nh-setting-item nh-setting-item-compact">
                            <div class="nh-setting-content">
                                <span class="nh-setting-label">${t('lbl_hover_popup_position')}</span>
                                <div class="nh-info-text">${t('desc_hover_popup_position')}</div>
                            </div>
                            <div class="nh-setting-control nh-setting-control-select">
                                <select id="cfg-hover-popup-position" class="nh-select">
                                    <option value="auto" ${config.popupHoverPosition === 'auto' ? 'selected' : ''}>${t('opt_hover_popup_auto')}</option>
                                    <option value="top" ${config.popupHoverPosition === 'top' ? 'selected' : ''}>${t('opt_hover_popup_top')}</option>
                                    <option value="right" ${config.popupHoverPosition === 'right' ? 'selected' : ''}>${t('opt_hover_popup_right')}</option>
                                    <option value="left" ${config.popupHoverPosition === 'left' ? 'selected' : ''}>${t('opt_hover_popup_left')}</option>
                                </select>
                            </div>
                        </div>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_infinite')}</span>
                            <div class="nh-info-text">${t('desc_infinite')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-infinite-scroll" ${config.infinite ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                </div>

                <!-- Tab: Reading -->
                <div id="tab-reading" class="nh-tab-content">
                    <div class="nh-setting-group-title">${t('grp_reading')}</div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_reading_mode')}</span>
                            <div class="nh-info-text">${t('desc_reading_mode')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-reading-mode" ${config.readingMode ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    ${readingSelect('background', 'readingModeBackground', Object.keys(ReaderSettings.backgrounds))}
                    ${readingRow('corner', `<label class="nh-switch"><input type="checkbox" id="cfg-reading-mode-corner" ${pick('readingModeShowCornerPage') ? 'checked' : ''}><span class="nh-slider"></span></label>`)}
                    ${readingNumber('preload', 'readingModePreloadAhead', t('reading_mode_pages'))}
                    ${readingSelect('concurrency', 'readingModeImageConcurrency', [0, 1, 2, 3, 4, 5, 6])}
                    ${readingNumber('step', 'readingModeScrollStepPercent', '%')}
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_reading_mode_width')}</span>
                            <div class="nh-info-text">${t('desc_reading_mode_width')}</div>
                        </div>
                        <div class="nh-setting-control">
                            <input type="number" id="cfg-reading-mode-width" class="nh-number-input" min="${ReaderSettings.scale.min}" max="${ReaderSettings.scale.max}" step="1" value="${config.readingModeWidth}">
                            <span class="nh-setting-unit">%</span>
                        </div>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_reading_mode_gap')}</span>
                            <div class="nh-info-text">${t('desc_reading_mode_gap')}</div>
                        </div>
                        <div class="nh-setting-control">
                            <input type="number" id="cfg-reading-mode-gap" class="nh-number-input" min="${ReaderSettings.gap.min}" max="${ReaderSettings.gap.max}" step="1" value="${config.readingModeGap}">
                            <span class="nh-setting-unit">px</span>
                        </div>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_reading_mode_fit')}</span>
                            <div class="nh-info-text">${t('desc_reading_mode_fit')}</div>
                        </div>
                        <div class="nh-setting-control nh-setting-control-select">
                            <select id="cfg-reading-mode-fit" class="nh-select">
                                <option value="width" ${config.readingModeFit === 'width' ? 'selected' : ''}>${t('opt_reading_fit_width')}</option>
                                <option value="height" ${config.readingModeFit === 'height' ? 'selected' : ''}>${t('opt_reading_fit_height')}</option>
                            </select>
                        </div>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_reading_mode_autoscroll_speed')}</span>
                            <div class="nh-info-text">${t('desc_reading_mode_autoscroll_speed')}</div>
                        </div>
                        <div class="nh-setting-control">
                            <input type="number" id="cfg-reading-mode-autoscroll-speed" class="nh-number-input" min="${ReaderSettings.speed.min}" max="${ReaderSettings.speed.max}" step="1" value="${config.readingModeAutoScrollSpeed}">
                            <span class="nh-setting-unit">px/s</span>
                        </div>
                    </div>
                </div>

                <!-- Tab: Translate -->
                <div id="tab-translate" class="nh-tab-content">
                    <div class="nh-setting-group-title">${t('grp_translate')}</div>
                    <div class="nh-setting-item">
                        <span class="nh-setting-label">${t('lbl_trans')}</span>
                        <label class="nh-switch"><input type="checkbox" id="cfg-trans" ${config.trans ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_mode')}</span>
                        </div>
                        <div class="nh-setting-control nh-setting-control-select">
                            <select id="cfg-trans-mode" class="nh-select">
                                <option value="append" ${config.mode === 'append' ? 'selected' : ''}>${t('opt_append')}</option>
                                <option value="replace" ${config.mode === 'replace' ? 'selected' : ''}>${t('opt_replace')}</option>
                                <option value="clean" ${config.mode === 'clean' ? 'selected' : ''}>${t('opt_clean')}</option>
                                <option value="original" ${config.mode === 'original' ? 'selected' : ''}>${t('opt_original')}</option>
                            </select>
                        </div>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_time_mode')}</span>
                        </div>
                        <div class="nh-setting-control nh-setting-control-select">
                            <select id="cfg-upload-time-mode" class="nh-select">
                                <option value="relative" ${config.timeMode === 'relative' ? 'selected' : ''}>${t('opt_time_relative')}</option>
                                <option value="absolute" ${config.timeMode === 'absolute' ? 'selected' : ''}>${t('opt_time_absolute')}</option>
                                <option value="combined" ${config.timeMode === 'combined' ? 'selected' : ''}>${t('opt_time_combined')}</option>
                            </select>
                        </div>
                    </div>
                </div>

                <!-- Tab: Search -->
                <div id="tab-search" class="nh-tab-content">
                    <div class="nh-setting-group-title">${t('grp_search')}</div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_sugg')}</span>
                            <div class="nh-info-text">${t('desc_sugg')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-suggestions" ${config.sugg ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_sugg_mode')}</span>
                            <div class="nh-info-text">${t('desc_sugg_mode')}</div>
                        </div>
                        <div class="nh-setting-control nh-setting-control-select">
                            <select id="cfg-suggestion-mode" class="nh-select">
                                <option value="auto" ${config.searchSuggestionMode === 'auto' ? 'selected' : ''}>${t('opt_sugg_auto')}</option>
                                <option value="helper" ${config.searchSuggestionMode === 'helper' ? 'selected' : ''}>${t('opt_sugg_helper')}</option>
                                <option value="off" ${config.searchSuggestionMode === 'off' ? 'selected' : ''}>${t('opt_sugg_off')}</option>
                            </select>
                        </div>
                    </div>
                    <div class="nh-setting-item">
                        <span class="nh-setting-label">${t('lbl_qt')}</span>
                        <label class="nh-switch"><input type="checkbox" id="cfg-quicktags" ${config.qtEnabled ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div id="cfg-quicktags-list" class="nh-quicktags-list${config.qtEnabled ? '' : ' is-hidden'}">
                        <div class="nh-quicktags-label">${t('lbl_qt_sel')}</div>
                        ${qtHtml}
                    </div>

                    <div class="nh-setting-group-title">${t('grp_filter')}</div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_drop')}</span>
                            <div class="nh-info-text">${t('desc_drop')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-show-lang-dropdown" ${config.langDrop ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div class="nh-setting-item"><span class="nh-setting-label">${t('lbl_def_lang')}</span></div>
                    <div class="nh-setting-sub-group">
                        <label class="nh-setting-sub-item"><input type="checkbox" id="lf-cn" ${config.langFilter.includes('29963') ? 'checked' : ''}> CN</label>
                        <label class="nh-setting-sub-item"><input type="checkbox" id="lf-en" ${config.langFilter.includes('12227') ? 'checked' : ''}> EN</label>
                        <label class="nh-setting-sub-item"><input type="checkbox" id="lf-jp" ${config.langFilter.includes('6346') ? 'checked' : ''}> JP</label>
                    </div>
                </div>

                <!-- Tab: Blacklist -->
                <div id="tab-blacklist" class="nh-tab-content">
                    <div class="nh-setting-group-title">${t('grp_blacklist')}</div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_blacklist_hide')}</span>
                            <div class="nh-info-text">${t('desc_blacklist_hide')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-blacklist-hide" ${config.blacklistHide ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_quick_blacklist')}</span>
                            <div class="nh-info-text">${isUserLoggedIn() ? t('desc_quick_blacklist_ready') : t('desc_quick_blacklist_login_required')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-detail-quick-blacklist" ${config.quickBlacklist ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_blacklist_filter_tools')}</span>
                            <div class="nh-info-text">${t('desc_blacklist_filter_tools')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-blacklist-filter-tools" ${config.blacklistFilterTools ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                </div>

                <!-- Tab: Data -->
                <div id="tab-data" class="nh-tab-content">
                    <div class="nh-setting-group-title">${t('grp_data')}</div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_dev_panel')}</span>
                            <div class="nh-info-text">${t('desc_dev_panel')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-dev-panel" ${config.devPanel ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                    <div class="nh-setting-item">
                        <div class="nh-setting-content">
                            <span class="nh-setting-label">${t('lbl_meta_cache')}</span>
                            <div class="nh-info-text">${t('desc_meta_cache')}</div>
                        </div>
                        <label class="nh-switch"><input type="checkbox" id="cfg-meta-cache" ${config.metaCache ? 'checked' : ''}><span class="nh-slider"></span></label>
                    </div>
                        <div class="nh-setting-item">
                            <div class="nh-setting-content">
                                <span class="nh-setting-label">${t('lbl_auto_db_update')}</span>
                                <div class="nh-info-text">${t('desc_auto_db_update')}</div>
                            </div>
                            <label class="nh-switch"><input type="checkbox" id="cfg-auto-db-update" ${config.autoDbUpdate ? 'checked' : ''}><span class="nh-slider"></span></label>
                        </div>
                    <div class="nh-info-text">${t('desc_mirror')}</div>
                    <div class="nh-force-update-wrap">
                        <button type="button" class="nh-btn nh-btn-secondary nh-btn-block" id="nh-force-update"><i class="fa fa-refresh"></i> ${t('btn_update')}</button>
                    </div>
                    <div class="nh-setting-group-title">${t('grp_backup')}</div>
                    <div class="nh-api-key-card">
                        <div class="nh-info-text">${t('desc_backup')}</div>
                        <div class="nh-api-key-actions">
                            <button type="button" class="nh-btn nh-btn-secondary" id="nh-settings-export">${t('btn_export')}</button>
                            <button type="button" class="nh-btn nh-btn-secondary" id="nh-settings-import">${t('btn_import')}</button>
                            <button type="button" class="nh-btn nh-btn-secondary" id="nh-settings-reset">${t('btn_reset')}</button>
                        </div>
                        <input type="file" id="nh-settings-import-file" accept="application/json,.json" hidden>
                    </div>
                    <div id="nh-data-message" class="nh-api-key-message" aria-live="polite"></div>
                    <div class="nh-setting-group-title">${t('grp_api_key')}</div>
                    <div class="nh-api-key-card">
                        <div class="nh-setting-content nh-api-key-content">
                            <span class="nh-setting-label">${t('lbl_api_key')}</span>
                            <div class="nh-info-text">${t('desc_api_key')}</div>
                        </div>
                        <input type="password" id="cfg-api-key" class="nh-password-input" autocomplete="off" spellcheck="false" placeholder="${t('ph_api_key')}">
                        <div class="nh-api-key-status">
                            <span>${t('lbl_api_key')}: <strong id="cfg-api-key-state">${config.apiKeyConfigured ? t('api_key_configured') : t('api_key_not_configured')}</strong></span>
                            <span>${t('btn_api_key_test')}: <strong id="cfg-api-key-test-state">${formatApiKeyTestStatus(config.apiKeyTestStatus)}</strong></span>
                        </div>
                        <div class="nh-api-key-actions">
                            <button class="nh-btn nh-btn-primary" id="nh-api-key-save" type="button">${t('btn_api_key_save')}</button>
                            <button class="nh-btn nh-btn-secondary" id="nh-api-key-test" type="button">${t('btn_api_key_test')}</button>
                            <button class="nh-btn nh-btn-secondary" id="nh-api-key-clear" type="button">${t('btn_api_key_clear')}</button>
                        </div>
                        <div id="nh-api-key-message" class="nh-api-key-message" aria-live="polite"></div>
                    </div>
                </div>
            </div>

            <div class="nh-settings-actions">
                <button class="nh-btn nh-btn-secondary" id="nh-settings-cancel">${t('btn_cancel')}</button>
                <button class="nh-btn nh-btn-primary" id="nh-settings-save">${t('btn_save')}</button>
            </div>
        </div>`;

        // 全屏阅读器也在顶层，其同级元素无法覆盖它。
        const fullscreen = document.fullscreenElement;
        const host = fullscreen?.id === 'nh-reading-overlay' ? fullscreen : document.body;
        const confirmTimers = new Set();
        const leaveFullscreen = () => {
            if (document.fullscreenElement !== host) document.body.appendChild(overlay);
        };
        let selects, isSaving = false;
        session.closeModal = closeModal;
        host.appendChild(overlay);
        if (host !== document.body) document.addEventListener('fullscreenchange', leaveFullscreen, { once: true });
        overlay.querySelectorAll('.nh-switch input, .nh-setting-control input, .nh-setting-control select').forEach(input => {
            const label = input.closest('.nh-setting-item')?.querySelector('.nh-setting-label');
            if (label) input.setAttribute('aria-label', label.textContent);
        });

        const modal = overlay.querySelector('#nh-settings-modal');
        selects = setupSettingsSelects(overlay, modal);
        function bindDependentControls(id, selector) {
            const master = document.getElementById(id);
            const sync = () => {
                overlay.querySelectorAll(selector).forEach(control => {
                    control.disabled = !master.checked;
                    control.closest('.nh-setting-item').classList.toggle('nh-disabled', control.disabled);
                    if (control.nextElementSibling?.matches('.nh-select-trigger')) {
                        control.nextElementSibling.disabled = control.disabled;
                    }
                });
            };
            master.addEventListener('change', sync);
            sync();
        }
        bindDependentControls('cfg-reading-mode', '[id^="cfg-reading-mode-"]');
        bindDependentControls('cfg-suggestions', '#cfg-suggestion-mode');
        bindDependentControls('cfg-trans', '#cfg-trans-mode');
        function syncDeviceDefaults() {
            const preload = document.getElementById('cfg-reading-mode-preload');
            const concurrency = document.getElementById('cfg-reading-mode-concurrency');
            preload.placeholder = autoLabel('preload');
            concurrency.options[0].textContent = autoLabel('concurrency');
            // 通过现有实例的 value setter 同步自定义按钮，不触发设置变更。
            if (concurrency.value === '0') concurrency.value = '0';
        }
        window.addEventListener('resize', syncDeviceDefaults);
        function handleModalKeydown(event) {
            if (event.key === 'Escape' && !event.isComposing) {
                event.preventDefault();
                event.stopImmediatePropagation?.();
                if (isSaving || event.repeat) return;
            }
            if (selects.keydown(event)) return;
            trapModalTab(event, overlay);
            const currentTab = event.target === modal ? modal.querySelector('.nh-tab-btn.active') : event.target;
            if (currentTab.matches?.('.nh-tab-btn') && ['ArrowRight','ArrowLeft','ArrowUp','ArrowDown'].includes(event.key)) {
                event.preventDefault();
                const delta = ['ArrowRight','ArrowDown'].includes(event.key) ? 1 : -1;
                const next = tabs[([...tabs].indexOf(currentTab) + delta + tabs.length) % tabs.length];
                activateTab(next.dataset.tab);
                next.focus();
                return;
            }
            if (event.key !== 'Escape' || event.isComposing) return;
            closeModal();
        }
        function closeModal({ rebuilding = false } = {}) {
            if (isSaving || session.closeModal !== closeModal) return;
            session.closeModal = null;
            try {
                selects?.destroy();
                window.removeEventListener?.('resize', syncDeviceDefaults);
                document.removeEventListener('fullscreenchange', leaveFullscreen);
                document.removeEventListener('keydown', handleModalKeydown);
                confirmTimers.forEach(clearTimeout);
                overlay.remove();
            } finally {
                if (!rebuilding) endSettingsSession(session);
            }
        }
        document.addEventListener('keydown', handleModalKeydown);

        // Tab Switching Logic
        const tabs = overlay.querySelectorAll('.nh-tab-btn');
        const contents = overlay.querySelectorAll('.nh-tab-content');
        const body = overlay.querySelector('.nh-modal-body');
        session.scrollPositions ??= new Map();
        let currentTabName;
        const rememberScroll = () => {
            if (currentTabName) session.scrollPositions.set(currentTabName, body.scrollTop);
        };
        const activateTab = (name) => {
            selects.close();
            const target = Array.from(tabs).find(tab => tab.dataset.tab === name);
            if (!target) return;
            rememberScroll();
            currentTabName = name;
            tabs.forEach(btn => {
                btn.tabIndex = -1;
                btn.classList.remove('active');
                btn.setAttribute('aria-selected', 'false');
            });
            contents.forEach(c => c.classList.remove('active'));

            target.tabIndex = 0;
            target.classList.add('active');
            target.setAttribute('aria-selected', 'true');
            document.getElementById(`tab-${name}`).classList.add('active');
            body.scrollTop = session.scrollPositions.get(name) ?? 0;
            target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        };

        tabs.forEach(tab => {
            const panel = overlay.querySelector('#tab-' + tab.dataset.tab);
            tab.id = 'nh-tab-' + tab.dataset.tab;
            tab.setAttribute('aria-controls', panel.id);
            panel.setAttribute('role', 'tabpanel');
            panel.setAttribute('aria-labelledby', tab.id);
            tab.onclick = () => activateTab(tab.dataset.tab);
        });
        activateTab(activeTab);
        modal.focus({ preventScroll: true });
        OverlayScrollLock.ensurePosition();

        // Quick Tags Toggle Logic
        const qtSwitch = document.getElementById('cfg-quicktags');
        const qtList = document.getElementById('cfg-quicktags-list');
        const modeGroup = overlay.querySelector('.nh-mode-group');
        const selectedMode = () => modeGroup.querySelector(':checked').value;
        const popupPreviewSettings = document.getElementById('cfg-hover-popup-settings');
        qtSwitch.addEventListener('change', () => {
            qtList.classList.toggle('is-hidden', !qtSwitch.checked);
        });
        modeGroup.addEventListener('change', () => {
            popupPreviewSettings.classList.toggle('is-hidden', selectedMode() !== 'hover');
            modeGroup.querySelector('.nh-info-text').textContent = t('hint_' + selectedMode());
        });

        // 读取表单当前值并按设置项规则规整；保存与切换语言共用。
        const readSettingsForm = () => {
            const newQt = {};
            overlay.querySelectorAll('input[data-qt-key]').forEach(inp => newQt[inp.dataset.qtKey] = inp.checked);

            const newFilters = [];
            if(document.getElementById('lf-cn').checked) newFilters.push('29963');
            if(document.getElementById('lf-en').checked) newFilters.push('12227');
            if(document.getElementById('lf-jp').checked) newFilters.push('6346');

            return {
                settingsLanguage: lang,
                disableAutoDbUpdate: !document.getElementById('cfg-auto-db-update').checked,
                enableTranslation: document.getElementById('cfg-trans').checked,
                translationMode: document.getElementById('cfg-trans-mode').value,
                uploadTimeDisplayMode: document.getElementById('cfg-upload-time-mode').value,
                enableSuggestions: document.getElementById('cfg-suggestions').checked,
                searchSuggestionMode: document.getElementById('cfg-suggestion-mode').value,
                enableQuickTags: qtSwitch.checked,
                showPageSettingsButton: forcedButton ? Config.get('showPageSettingsButton')
                    : document.getElementById('cfg-page-btn').checked,
                showLangDropDown: document.getElementById('cfg-show-lang-dropdown').checked,
                showPageNumbers: document.getElementById('cfg-page-numbers').checked,
                previewMode: selectedMode(),
                popupHoverPreviewImageScalePercent: Math.max(60, Math.min(160, Number(document.getElementById('cfg-hover-popup-scale').value) || 100)),
                popupHoverPreviewPosition: document.getElementById('cfg-hover-popup-position').value,
                enableReadingMode: document.getElementById('cfg-reading-mode').checked,
                ...ReaderSettings.normalize({
                    readingModeBackground: document.getElementById('cfg-reading-mode-background').value,
                    readingModeShowCornerPage: document.getElementById('cfg-reading-mode-corner').checked,
                    readingModePreloadAhead: document.getElementById('cfg-reading-mode-preload').value,
                    readingModeImageConcurrency: document.getElementById('cfg-reading-mode-concurrency').value,
                    readingModeScrollStepPercent: document.getElementById('cfg-reading-mode-step').value,
                    readingModeImageScalePercent: document.getElementById('cfg-reading-mode-width').value,
                    readingModeImageGap: document.getElementById('cfg-reading-mode-gap').value,
                    readingModeFitMode: document.getElementById('cfg-reading-mode-fit').value,
                    readingModeAutoScrollSpeed: document.getElementById('cfg-reading-mode-autoscroll-speed').value
                }),
                enableInfiniteScroll: document.getElementById('cfg-infinite-scroll').checked,
                enableFullBlacklistHide: document.getElementById('cfg-blacklist-hide').checked,
                enableDetailQuickBlacklist: document.getElementById('cfg-detail-quick-blacklist').checked,
                enableUserSettingsBlacklistFilter: document.getElementById('cfg-blacklist-filter-tools').checked,
                showDevPanel: document.getElementById('cfg-dev-panel').checked,
                enableMetaPersistentCache: document.getElementById('cfg-meta-cache').checked,
                quickTagsSettings: newQt,
                langFilter: newFilters
            };
        };

        // Actions
        const dataMessage = document.getElementById('nh-data-message');
        const setDataMessage = (message, state = '') => {
            dataMessage.textContent = message || '';
            dataMessage.dataset.state = state;
        };

        // 危险操作不弹原生 confirm()：第一次点击显示说明并进入待确认状态，几秒内再点一次才执行。
        const armConfirm = (button, message, onConfirm) => {
            const idleHtml = button.innerHTML;
            let timer = null;
            button.onclick = () => {
                if (button.dataset.armed === '1') {
                    clearTimeout(timer);
                    delete button.dataset.armed;
                    button.innerHTML = idleHtml;
                    setDataMessage('');
                    return onConfirm();
                }
                button.dataset.armed = '1';
                button.textContent = t('btn_confirm_again');
                setDataMessage(message);
                timer = setTimeout(() => {
                    delete button.dataset.armed;
                    button.innerHTML = idleHtml;
                    setDataMessage('');
                }, 5000);
                confirmTimers.add(timer);
            };
        };

        armConfirm(document.getElementById('nh-force-update'), t('confirm_update'), () => {
            closeModal();
            DB.update(true);
        });

        document.getElementById('nh-settings-export').onclick = async () => {
            let payload;
            try {
                payload = await SettingsBackup.snapshot();
            } catch {
                setDataMessage(t('msg_export_failed'), 'failure');
                return;
            }
            const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = `nhentai-pro-settings-${new Date().toISOString().slice(0, 10)}.json`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            setDataMessage(t('msg_export_done'), 'success');
        };

        const importFileInput = document.getElementById('nh-settings-import-file');
        document.getElementById('nh-settings-import').onclick = () => importFileInput.click();
        importFileInput.onchange = async () => {
            const file = importFileInput.files?.[0];
            importFileInput.value = '';
            if (!file || isSaving) return;
            isSaving = true;
            setDataMessage('');
            try {
                let payload;
                try {
                    payload = SettingsBackup.parse(await file.text());
                } catch {
                    setDataMessage(t('msg_import_invalid'), 'failure');
                    return;
                }
                const patch = pickImportedSettings(payload.settings);
                if (!await confirmPersistence(Config.setMany(patch, session.draftValues))) return;
                ReadingModeStorage.merge(payload.readingProgress);
                const merged = await GMCompat.flush() && await SettingsBackup.merge(payload).catch(() => false);
                if (!await confirmPersistence(merged, GMCompat.flush())) {
                    setDataMessage(t('msg_import_incomplete'), 'failure');
                    return;
                }
                if (patch.enableMetaPersistentCache === false && !await clearGalleryCache()) return;
                location.reload();
            } finally {
                isSaving = false;
            }
        };

        armConfirm(document.getElementById('nh-settings-reset'), t('confirm_reset'), async () => {
            const defaults = pickImportedSettings(DEFAULT_CONFIG);
            delete defaults.settingsLanguage;
            if (!await confirmPersistence(Config.setMany(defaults, session.draftValues))) return;
            location.reload();
        });

        const apiKeyInput = document.getElementById('cfg-api-key');
        const apiKeyState = document.getElementById('cfg-api-key-state');
        const apiKeyTestState = document.getElementById('cfg-api-key-test-state');
        const apiKeyMessage = document.getElementById('nh-api-key-message');
        const apiKeyTestButton = document.getElementById('nh-api-key-test');
        // 未保存的 API Key 输入通过 .value 回填，不拼进 HTML。
        apiKeyInput.value = apiKeyDraft;
        const setApiKeyMessage = (message, state = '') => {
            apiKeyMessage.textContent = message || '';
            apiKeyMessage.dataset.state = state;
        };

        const saveButton = document.getElementById('nh-api-key-save');
        const clearButton = document.getElementById('nh-api-key-clear');
        const setKeyBusy = busy => {
            saveButton.disabled = clearButton.disabled = apiKeyTestButton.disabled = apiKeyInput.disabled = busy;
        };
        const saveKey = async nextApiKey => {
            setKeyBusy(true);
            try {
                const saved = Config.setMany({ apiKey: nextApiKey, apiKeyTestStatus: '', apiKeyTestedAt: 0 });
                if (!await confirmPersistence(saved)) return setApiKeyMessage(t('storage_write_failed'), 'failure');
                apiKeyInput.value = '';
                apiKeyState.textContent = t(nextApiKey ? 'api_key_configured' : 'api_key_not_configured');
                apiKeyTestState.textContent = '—';
                setApiKeyMessage(t(nextApiKey ? 'api_key_saved' : 'api_key_cleared'), 'success');
            } finally {
                setKeyBusy(false);
            }
        };
        clearButton.onclick = () => saveKey('');
        saveButton.onclick = () => {
            const key = apiKeyInput.value.trim();
            if (!key) return setApiKeyMessage(t('api_key_empty'), 'failure');
            return saveKey(key);
        };

        apiKeyTestButton.onclick = async () => {
            setKeyBusy(true);
            await Config.refreshCredentials();
            const testKey = apiKeyInput.value.trim() || String(Config.get('apiKey') || '').trim();
            if (!testKey) {
                setKeyBusy(false);
                setApiKeyMessage(t('api_key_empty'), 'failure');
                return;
            }
            const testingSaved = testKey === Config.get('apiKey');
            apiKeyTestButton.textContent = t('api_key_testing');
            setApiKeyMessage(t('api_key_testing'));
            try {
                const result = await testConfiguredApiKey(testKey).catch(() => null);
                const nextStatus = result?.ok ? 'success' : 'failure';
                if (testingSaved && testKey === Config.get('apiKey')) {
                    const saved = Config.setMany({ apiKeyTestStatus: nextStatus, apiKeyTestedAt: Date.now() });
                    if (!await confirmPersistence(saved)) return setApiKeyMessage(t('storage_write_failed'), 'failure');
                }
                apiKeyTestState.textContent = formatApiKeyTestStatus(nextStatus);
                setApiKeyMessage(formatApiKeyTestStatus(nextStatus), nextStatus);
            } finally {
                setKeyBusy(false);
                apiKeyTestButton.textContent = t('btn_api_key_test');
            }
        };

        // 切换界面语言时带上未保存的表单值和当前标签页，重建后不丢改动。
        const langSwitch = document.getElementById('nh-lang-switch');
        langSwitch.onclick = () => {
            if (isSaving || session.closeModal !== closeModal) return;
            rememberScroll();
            const nextOptions = {
                session,
                draft: { ...readSettingsForm(), settingsLanguage: lang === 'zh' ? 'en' : 'zh' },
                activeTab: overlay.querySelector('.nh-tab-btn.active')?.dataset.tab || 'browse',
                apiKeyDraft: apiKeyInput.value
            };
            showSettingsModal(nextOptions);
        };

        const settingsCancel = document.getElementById('nh-settings-cancel');
        settingsCancel.onclick = () => closeModal();
        overlay.onclick = (e) => { if (e.target === overlay) closeModal(); };

        // 保留弹窗首次打开时的生效值，保存失败或清缓存重试时也使用同一判断。
        session.reloadBaseline ??= {
            settingsLanguage: Config.get('settingsLanguage'),
            enableTranslation: Config.get('enableTranslation'),
            enableInfiniteScroll: Config.get('enableInfiniteScroll')
        };
        const requiresReload = patch => Object.entries(session.reloadBaseline).some(([key, value]) => patch[key] !== value);
        const settingsSave = document.getElementById('nh-settings-save');
        const syncSaveLabel = () => {
            settingsSave.textContent = t(requiresReload(readSettingsForm()) ? 'btn_save_reload' : 'btn_save');
        };
        overlay.addEventListener('change', syncSaveLabel);
        syncSaveLabel();
        settingsSave.onclick = async () => {
            if (isSaving) return;
            const patch = readSettingsForm();
            // 没有改动时不刷新页面，保留无限滚动已加载的内容和滚动位置。
            const edits = Object.keys(patch).filter(key =>
                (session.draftValues.has(key) && Config.dirty.has(key)) || !isSettingValueEqual(Config.get(key), patch[key]));
            if (!edits.length && !session.pendingCacheClear) return closeModal();
            const shouldClear = !patch.enableMetaPersistentCache
                && (session.pendingCacheClear || Config.committedSettings.enableMetaPersistentCache !== false);
            isSaving = true;
            settingsSave.disabled = settingsCancel.disabled = langSwitch.disabled = true;
            try {
                if (edits.length) {
                    const changes = Object.fromEntries(edits.map(key => [key, patch[key]]));
                    if (!await confirmPersistence(Config.setMany(changes, session.draftValues))) return;
                    edits.forEach(key => session.pendingKeys.add(key));
                }
                if (shouldClear && !await clearGalleryCache()) return;
            } finally {
                isSaving = false;
                settingsSave.disabled = settingsCancel.disabled = langSwitch.disabled = false;
            }
            const changedKeys = [...session.pendingKeys];
            closeModal();
            if (requiresReload(patch)) {
                location.reload();
                return;
            }

            // 非结构性开关/参数热更新：保留当前页面、无限滚动已追加内容与滚动位置。
            if (changedKeys.includes('previewMode')) remountPreviews();
            if (changedKeys.includes('showPageSettingsButton')) updatePageSettingsButton();
            if (changedKeys.includes('showLangDropDown') || changedKeys.includes('langFilter')) {
                document.getElementById('nh-lang-filter')?.remove();
                setupLanguageFilterUI();
                runLanguageFilter(document, Config.get('langFilter'));
            }
            if (changedKeys.includes('enableFullBlacklistHide')) {
                SiteBlacklist.apply(document);
            }
            if (changedKeys.includes('translationMode')) {
                previewStates.forEach(state => { state.tagsHtml = ''; });
                resetTagTranslationState(document);
                runContentTranslation(document);
            }
            if (changedKeys.includes('uploadTimeDisplayMode')) {
                queryAll(document, 'time').forEach(t => {
                    delete t.dataset.nhTranslatedTime;
                    delete t.dataset.nhTranslatedAt;
                });
                runUITranslation(document);
            }
            if (changedKeys.includes('showPageNumbers')) {
                if (!Config.get('showPageNumbers')) {
                    queryAll(document, '.nh-page-number').forEach(el => el.remove());
                    queryAll(document, GALLERY_SELECTORS.coverLink).forEach(cover => { delete cover.dataset.pageProcessed; });
                } else {
                    GalleryMeta.refresh(document);
                }
            }
            if (changedKeys.some(key => ['enableSuggestions', 'searchSuggestionMode', 'enableQuickTags', 'quickTagsSettings'].includes(key))) {
                setupSearchUI();
            }
            if (changedKeys.includes('popupHoverPreviewImageScalePercent') || changedKeys.includes('popupHoverPreviewPosition')) {
                syncPreviewPopupSettings();
            }
            if (changedKeys.some(k => k.startsWith('readingMode') || k === 'enableReadingMode')) {
                ReadingMode.refresh();
                applyReadingProgressBadges(getGalleryNodes(document));
            }
            if (changedKeys.includes('enableDetailQuickBlacklist')) {
                void refreshDetailQuickBlacklistButtons(document);
            }
            if (changedKeys.includes('enableUserSettingsBlacklistFilter')) {
                void UserSettingsBlacklistFilter.init(document);
            }
            if (changedKeys.includes('showDevPanel')) {
                Diagnostics.sync();
            }
        };
    }

    const DetailQuickBlacklistState = {
        galleryId: '',
        metaPromise: null,
        pendingTagIds: new Set()
    };

    function isGalleryDetailRoute(pathname = window.location.pathname) {
        return /^\/g\/\d+\/?$/.test(pathname);
    }

    function getCurrentGalleryIdFromLocation(pathname = window.location.pathname) {
        const match = String(pathname || '').match(/^\/g\/(\d+)\/?$/);
        return match ? match[1] : '';
    }

    function normalizeTagUrlPath(url = '') {
        if (!url) return '';
        try {
            const parsed = new URL(url, window.location.origin);
            return parsed.pathname.replace(/\/+$/, '') || parsed.pathname;
        } catch (error) {
            return String(url || '').replace(window.location.origin, '').replace(/\/+$/, '');
        }
    }

    function getQuickBlacklistHintText() {
        return isUserLoggedIn()
            ? getUIText('desc_quick_blacklist_ready')
            : getUIText('desc_quick_blacklist_login_required');
    }

    function getDetailBlacklistMeta(galleryId = getCurrentGalleryIdFromLocation()) {
        if (!galleryId) return Promise.resolve(null);
        if (DetailQuickBlacklistState.galleryId !== galleryId || !DetailQuickBlacklistState.metaPromise) {
            DetailQuickBlacklistState.galleryId = galleryId;
            const request = GalleryMeta.get(galleryId).catch(() => null).then(meta => {
                if (!meta?.tags?.length && DetailQuickBlacklistState.metaPromise === request) {
                    DetailQuickBlacklistState.metaPromise = null;
                }
                return meta;
            });
            DetailQuickBlacklistState.metaPromise = request;
        }
        return DetailQuickBlacklistState.metaPromise;
    }

    function getTagContainerHeader(container) {
        const headerNode = Array.from(container?.childNodes || []).find(node => {
            return node.nodeType === Node.TEXT_NODE && node.textContent.trim();
        });
        return headerNode ? headerNode.textContent.trim().replace(/:$/, '') : '';
    }

    function shouldSkipQuickBlacklistContainer(container) {
        const header = getTagContainerHeader(container);
        return mapTagHeaders[header] === 'pages';
    }

    function createDetailBlacklistTagMap(meta) {
        const map = new Map();
        (meta?.tags || []).forEach(tag => {
            const key = normalizeTagUrlPath(tag?.url || '');
            if (key) map.set(key, tag);
        });
        return map;
    }

    function syncBlacklistAppOptions(nextSet) {
        const app = SiteBlacklist.getApp();
        if (!app?.options) return;
        app.options.blacklisted_tags = Array.from(nextSet);
    }

    function readAccessTokenCookie() {
        const match = document.cookie?.match(/(?:^|;\s*)access_token=([^;]*)/);
        return match ? decodeURIComponent(match[1]) : '';
    }

    function isNhentaiApiV2Endpoint(endpoint = '') {
        try {
            const parsed = new URL(endpoint, window.location.origin);
            return parsed.hostname === 'nhentai.net' && parsed.pathname.startsWith('/api/v2/');
        } catch (error) {
            return false;
        }
    }

    function buildNhentaiApiHeaders(endpoint, options = {}, token = readAccessTokenCookie()) {
        const isApiV2 = isNhentaiApiV2Endpoint(endpoint);
        const headers = {
            Accept: 'application/json',
            ...(options.body ? { 'Content-Type': 'application/json' } : {}),
            ...(isApiV2 && token ? { Authorization: `User ${token}` } : {})
        };
        const apiKey = String(Config.get('apiKey') || '').trim();
        if (apiKey && isApiV2) {
            headers.Authorization = `Key ${apiKey}`;
        }
        Object.assign(headers, options.headers || {});
        return headers;
    }

    // 请求地址只以当前站点为基准，不能把相对路径交给可能带有跨源 <base> 的文档。
    function resolveNhentaiApiUrl(endpoint) {
        const parsed = new URL(endpoint, window.location.origin);
        if (parsed.origin !== window.location.origin || !/^https?:$/.test(parsed.protocol)
            || parsed.username || parsed.password) throw new Error('Invalid same-origin API URL');
        return parsed.href;
    }

    // 超时覆盖响应体解析。即使 fetch 实现忽略 abort，也要让调用方结束等待。
    async function fetchNhentaiJson(endpoint, options = {}) {
        const url = resolveNhentaiApiUrl(endpoint);
        const { timeoutMs = 15000, signal, beforeFetch, ...init } = options;
        const controller = new AbortController();
        const abort = () => controller.abort();
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
        let timer;
        try {
            const request = async () => {
                if (isNhentaiApiV2Endpoint(url)) await Config.refreshCredentials?.();
                controller.signal.throwIfAborted();
                const headers = buildNhentaiApiHeaders(url, init);
                beforeFetch?.();
                const response = await fetch(url, {
                    ...init, credentials: 'same-origin', mode: 'same-origin', headers,
                    signal: controller.signal
                });
                // 429 的响应头已足够决定退避。停止读取响应体，避免超时覆盖状态或二次计数。
                if (response.status === 429) {
                    const rateLimitNoted = typeof GalleryMeta !== 'undefined' && !!GalleryMeta.noteRateLimit;
                    if (rateLimitNoted) GalleryMeta.noteRateLimit(response.headers, 429);
                    abort();
                    throw Object.assign(new Error('HTTP 429'), { status: 429, headers: response.headers, rateLimitNoted });
                }
                let payload = null, parsed = false;
                try {
                    if (response.status !== 204) {
                        payload = await response.json();
                        parsed = true;
                    }
                } catch (error) {
                    if (controller.signal.aborted) throw error;
                }
                return { response, payload, parsed };
            };
            return await Promise.race([
                request(),
                new Promise((_, reject) => {
                    timer = setTimeout(() => {
                        reject(new Error('API request timeout'));
                        abort();
                    }, timeoutMs);
                })
            ]);
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
        }
    }

    async function testConfiguredApiKey(apiKey, { timeoutMs } = {}) {
        const normalizedKey = String(apiKey || '').trim();
        if (!normalizedKey) return { ok: false, status: 0 };
        const { response, payload } = await fetchNhentaiJson('/api/v2/user', {
            timeoutMs, headers: { Authorization: `Key ${normalizedKey}` }
        });
        return {
            ok: response.ok && !!payload && typeof payload === 'object' && !Array.isArray(payload),
            status: response.status,
            payload
        };
    }

    async function requestNhentaiApiJson(endpoint, options = {}) {
        const { withResponse, ...init } = options;
        const result = await fetchNhentaiJson(endpoint, init);
        const { response, payload } = result;
        // 登录失效时可能被重定向到 200 HTML，不能当作已完成的收藏或黑名单操作。
        const html = response.headers?.get('Content-Type')?.includes('text/html');
        if (!response.ok || html) {
            const message = payload?.detail || payload?.error || `${response.status} ${response.statusText}`.trim();
            const error = new Error(message || 'Request failed');
            error.status = response.ok && html && response.redirected ? 401 : response.status;
            error.headers = response.headers;
            throw error;
        }
        return withResponse ? result : payload;
    }

    // 账号私有数据共用同一代次。凭据仅在闭包内比较，不放入 DOM、日志或公共元数据。
    let pageSession = null;
    const sessionListeners = new Set();
    Config.onCredentialsChange = () => {
        if (pageSession) currentPageSession();
    };
    sessionListeners.add(() => DetailQuickBlacklistState.pendingTagIds.clear());

    const accountNavSelector = 'nav, #site-menu';
    function accountNavigationChanged(record) {
        return record.target.closest?.(accountNavSelector)
            || [...record.addedNodes, ...record.removedNodes].some(node =>
                node.matches?.(accountNavSelector) || node.querySelector?.(accountNavSelector));
    }

    function currentPageSession() {
        const users = [window.nhentai_userscript_v1?.get?.()?.user, window.nhentai_data_v1?.user,
            (window._n_app ?? window.n)?.user];
        const ids = users.map(user => String(user?.id || '')).filter(id => /^[1-9]\d*$/.test(id));
        // 桌面导航和移动抽屉可能同时存在，不能让目录链接或第一个账号掩盖其余身份。
        let profile = false;
        for (const root of queryAll(document, accountNavSelector)) {
            if (root.closest?.('main, #content, article')) continue;
            for (const link of queryAll(root, 'a[href]')) {
                if (link.closest?.('main, #content, article')) continue;
                const rawHref = link.getAttribute('href');
                let parsed;
                try {
                    parsed = new URL(rawHref, window.location.origin);
                } catch {
                    continue;
                }
                if (parsed.origin !== window.location.origin) continue;
                const navId = parsed.pathname.match(/^\/users\/([1-9]\d*)(?:\/|$)/)?.[1];
                if (navId) ids.push(navId);
                if (/^\/(?:users\/[^/]+|logout(?:\/|$))/.test(parsed.pathname)) profile = true;
            }
        }
        const uniqueIds = [...new Set(ids)].sort();
        const guest = hasGuestNavigation();
        const loggedIn = !guest && (profile || isUserLoggedIn());
        const signature = JSON.stringify([uniqueIds, profile, guest, loggedIn]);
        let token = '', auth = '';
        try {
            token = readAccessTokenCookie();
            auth = buildNhentaiApiHeaders('/api/v2/user', {}, token).Authorization || '';
        } catch (error) {
            if (!(error instanceof URIError)) throw error;
        }
        if (pageSession?.signature === signature && pageSession.auth === auth && pageSession.token === token
            && !pageSession.invalidated) {
            return pageSession;
        }
        const previous = pageSession;
        const siteId = uniqueIds[0] || '';
        const conflict = uniqueIds.length > 1;
        // 请求代次隔离迟到的响应。401 或同一页面的令牌轮换必须重新验主，
        // 但原卡片仍可在确认是同一账号后重试。换 Key、登出或身份变更则永久作废。
        const sameIdentity = previous?.signature === signature || (previous?.loggedIn && loggedIn
            && !previous.conflict && !conflict && siteId && siteId === (previous.ownerId || previous.siteId));
        const sameAccount = sameIdentity && previous.invalidated !== 'changed'
            && (previous.auth === auth || (previous.auth.startsWith('User ') && auth.startsWith('User ')));
        pageSession = {
            signature, token, auth, loggedIn, guest, siteId, conflict,
            // 启动预读期间 Cookie 可能已被换掉。只有登录迹象时，不能用请求身份反推页面账号。
            accountMismatch: loggedIn && !siteId && (profile || !!auth),
            expired: !!sameAccount && previous.invalidated === 'expired',
            accountEpoch: sameAccount ? previous.accountEpoch : (previous?.accountEpoch || 0) + 1,
            // 仅用作下次核实的约束，绝不能作为已验证凭据。
            ownerId: sameAccount ? previous.ownerId : '',
            verifiedUserId: '',
            generation: (previous?.generation || 0) + 1
        };
        if (previous) for (const notify of sessionListeners) notify(pageSession, previous);
        return pageSession;
    }

    function assertPageSession(session) {
        if (session !== currentPageSession()) throw Object.assign(new Error('Account changed'), { accountChanged: true });
    }

    function accountMismatchError() {
        return Object.assign(new Error('Account mismatch'), { accountMismatch: true });
    }

    function assertAccountOwner(session, userId, ownerId = '') {
        assertPageSession(session);
        if (!userId || session.conflict || session.accountMismatch
            || (session.siteId && session.siteId !== userId)
            || (ownerId && ownerId !== userId)
            || (session.verifiedUserId && session.verifiedUserId !== userId)) {
            throw accountMismatchError();
        }
    }

    function expirePageSession(session) {
        if (session !== currentPageSession()) return;
        session.invalidated = 'expired';
        session.expired = true;
        session.verifiedUserId = '';
        currentPageSession();
    }

    function accountErrorText(error) {
        const en = getSettingsLanguage() === 'en';
        if (error.accountMismatch) return en
            ? 'Account mismatch. Check your signed-in account and API key. No changes made.'
            : '页面账号与请求账号不一致或无法核实，已阻止操作，请检查登录账号与 API Key。';
        return en ? 'Account changed. This action has expired.' : '账号已切换或登出，本次操作已失效。';
    }

    async function requestFavoriteState(id, method, session, beforeFetch, signal) {
        const { response, payload, parsed } = await requestNhentaiApiJson('/api/v2/galleries/' + id + '/favorite', {
            method, signal, withResponse: true, beforeFetch,
            headers: session.auth ? { Authorization: session.auth } : {}
        });
        if (response.status === 204 && method !== 'GET') return method === 'POST' ? 'favorited' : 'unfavorited';
        if (!parsed || typeof payload?.favorited !== 'boolean' || Object.hasOwn(payload, 'error')) {
            throw new Error('Invalid favorite response');
        }
        return payload.favorited ? 'favorited' : 'unfavorited';
    }

    function getApiFailureText(action, status) {
        if (status === 401 || status === 403) return getUIText(action + '_auth');
        if (status === 429) return getUIText(action + '_limited');
        return getUIText(action + '_error');
    }

    const blacklistUndos = new Map();

    function getApiCooldownMs() {
        return typeof GalleryMeta !== 'undefined' && GalleryMeta.getRateLimitRemainingMs?.() || 0;
    }

    function assertApiAvailable() {
        if (getApiCooldownMs() > 0) {
            throw Object.assign(new Error('API cooldown'), { status: 429, cooldown: true, rateLimitNoted: true });
        }
    }

    // 只对可读、未变化的凭据共享身份。HttpOnly 会话可以在其他标签页无声切换，
    // 必须为本次操作单独取身份，不能复用并发读请求或之前写入时的结果。
    async function verifyRequestOwner(session, {
        ownerId = session.ownerId || session.siteId, signal, beforeFetch
    } = {}) {
        assertPageSession(session);
        signal?.throwIfAborted();
        if (session.conflict || session.accountMismatch) {
            session.privateFavoritesBlocked = true;
            throw accountMismatchError();
        }
        if (session.auth && session.verifiedUserId) {
            assertAccountOwner(session, session.verifiedUserId, ownerId);
            return session.verifiedUserId;
        }
        const identify = async () => {
            assertApiAvailable();
            const user = await requestNhentaiApiJson('/api/v2/user', {
                method: 'GET', cache: 'no-store', signal,
                beforeFetch: () => {
                    assertPageSession(session);
                    assertApiAvailable();
                    beforeFetch?.();
                }
            });
            assertPageSession(session);
            const id = String(user?.id || '');
            if (!['string', 'number'].includes(typeof user?.id) || user.error
                || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) {
                throw Object.assign(new Error('Invalid user'), { status: 401 });
            }
            return id;
        };
        const flight = session.auth ? (session.identifying ??= identify()) : identify();
        try {
            const id = await flight;
            assertPageSession(session);
            signal?.throwIfAborted();
            if (session.ownerId && session.ownerId !== id) {
                session.invalidated = 'changed';
                currentPageSession();
                if (session.siteId && session.siteId !== id) throw accountMismatchError();
                throw Object.assign(new Error('Account changed'), { accountChanged: true });
            }
            assertAccountOwner(session, id, ownerId);
            session.ownerId = id;
            session.verifiedUserId = id;
            session.expired = false;
            session.privateFavoritesBlocked = false;
            return id;
        } catch (error) {
            session.privateFavoritesBlocked = true;
            if (error.status === 401) expirePageSession(session);
            else if (error.accountMismatch && session.auth) session.accountMismatch = true;
            throw error;
        } finally {
            if (session.identifying === flight) session.identifying = null;
        }
    }

    async function verifyPageSessionOwner(session, options) {
        assertPageSession(session);
        if (!session.loggedIn) {
            session.privateFavoritesBlocked = true;
            throw Object.assign(new Error('Not signed in'), { accountChanged: true });
        }
        return verifyRequestOwner(session, options);
    }

    function verifyPrivateFavoritesAccess(session, options) {
        return verifyPageSessionOwner(session, options);
    }

    // 分页和列表补查共用发送入口，凭据刷新之后及响应返回时都检查同一归属。
    async function requestPrivateFavoritesPage(endpoint, session, { signal, beforeFetch } = {}) {
        const ownerId = await verifyPrivateFavoritesAccess(session, { signal, beforeFetch });
        const check = () => {
            assertAccountOwner(session, ownerId);
            beforeFetch?.();
        };
        check();
        try {
            const data = await requestNhentaiApiJson(endpoint, { method: 'GET', signal, beforeFetch: check });
            assertAccountOwner(session, ownerId);
            if (session.auth) session.privateFavoritesBlocked = false;
            return data;
        } catch (error) {
            if (error.status === 401) expirePageSession(session);
            throw error;
        }
    }

    // 运行时桥在本模块之后定义。绑定后，页面选项、异步同步及快捷操作都受同一代次约束。
    function bindSiteBlacklist() {
        const session = currentPageSession();
        if (typeof SiteBlacklist === 'undefined' || SiteBlacklist.accountGeneration) return session;
        const site = SiteBlacklist;
        const fromPage = site.syncFromPage.bind(site);
        let previousList = null;
        const setOwner = owner => {
            site.accountGeneration = owner.generation;
            site.accountEpoch = owner.accountEpoch;
            site.accountSignature = owner.generation + ':' + owner.signature;
        };
        setOwner(session);
        sessionListeners.add((owner, previous) => {
            setOwner(owner);
            const sameAccount = owner.accountEpoch === previous.accountEpoch;
            if (previous.loggedIn) previousList = site.getApp()?.options?.blacklisted_tags;
            site.hasSyncedOnce = false;
            // 同账号失效时保留按钮最后显示的意图，重新验主并同步后才允许写入。
            if (!sameAccount) site.tagSet.clear();
            site.invalidatedBlacklistIds = new WeakMap();
            site.syncPromise = null;
            // 401 结束本轮自动重试，仍允许原按钮或下一次显式同步重新验主。
            if (owner.expired) {
                clearTimeout(site.syncTimer);
                site.syncTimer = null;
            }
            site.syncAttempts = owner.expired ? site.maxSyncAttempts : 0;
            if (sameAccount) refreshRenderedQuickBlacklistButtons();
            else clearDetailQuickBlacklistButtons();
            if (blacklistUndos.size) {
                for (const toast of blacklistUndos.values()) toast.remove();
                blacklistUndos.clear();
                if (!sameAccount) showToast(accountErrorText({ accountChanged: true }), { type: 'error' });
            }
            site.apply(document);
            if (owner.loggedIn && !owner.conflict && !owner.expired) site.scheduleSync(120);
        });
        site.syncFromPage = function() {
            const owner = currentPageSession();
            if (!owner.verifiedUserId || !owner.loggedIn || owner.conflict || owner.accountMismatch
                || this.getApp()?.options?.blacklisted_tags === previousList) return false;
            return fromPage();
        };
        const syncTags = async (owner, allowPage) => {
            try {
                assertApiAvailable();
                const id = await verifyPageSessionOwner(owner);
                assertAccountOwner(owner, id);
                if (allowPage && site.syncFromPage()) return true;
                const data = await requestNhentaiApiJson(API_ENDPOINTS.blacklistIds, {
                    method: 'GET', cache: 'no-store', beforeFetch: () => {
                        assertAccountOwner(owner, id);
                        assertApiAvailable();
                    }
                });
                assertAccountOwner(owner, id);
                const ids = [data, data?.ids, data?.result].find(Array.isArray);
                if (!ids) throw new Error('Invalid blacklist response');
                const tags = new Set(ids.map(Number).filter(id => Number.isSafeInteger(id) && id > 0));
                const changed = site.replaceTagSet(tags);
                syncBlacklistAppOptions(tags);
                return changed;
            } catch (error) {
                if (error.status === 401) expirePageSession(owner);
                throw error;
            }
        };
        site.syncFromApi = () => syncTags(currentPageSession(), false).catch(() => false);
        // 后台同步允许失败。写操作等待同一个请求，但必须拿到失败原因并停止提交。
        site.ensureSynced = function() {
            const owner = currentPageSession();
            if (this.syncPromise) return this.syncPromise;
            if (!owner.loggedIn || owner.conflict || this.hasSyncedOnce) return Promise.resolve();
            this.hookAppOptions();
            const promise = (async () => {
                await syncTags(owner, true);
                if (owner === currentPageSession()) {
                    this.apply(document);
                    refreshRenderedQuickBlacklistButtons();
                }
            })().finally(() => {
                if (this.syncPromise === promise) this.syncPromise = null;
            });
            this.syncPromise = promise;
            return promise;
        };
        site.sync = () => site.ensureSynced().catch(() => false);
        window.addEventListener?.('focus', currentPageSession);
        window.addEventListener?.('nhentai:update', currentPageSession);
        window.nhentai_userscript_v1?.onUpdate?.(() => { currentPageSession(); });
        window.cookieStore?.addEventListener?.('change', currentPageSession);
        if (document.body && typeof MutationObserver === 'function') {
            new MutationObserver(records => {
                if (records.some(accountNavigationChanged)) currentPageSession();
            }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['href'] });
        }
        return session;
    }

    function getBlacklistButtonState(tagId) {
        const normalizedId = Number(tagId);
        return {
            isLoading: DetailQuickBlacklistState.pendingTagIds.has(normalizedId),
            isBlacklisted: SiteBlacklist.tagSet.has(normalizedId)
        };
    }

    function renderQuickBlacklistButton(button, tagId) {
        const state = getBlacklistButtonState(tagId);
        const title = getUIText(state.isBlacklisted ? 'quick_blacklist_remove' : 'quick_blacklist_add');
        if (button.disabled === state.isLoading && button.dataset.blacklisted === String(state.isBlacklisted)
            && button.title === title) return;
        button.classList.toggle('is-blacklisted', state.isBlacklisted);
        button.classList.toggle('is-loading', state.isLoading);
        button.disabled = state.isLoading;
        button.dataset.blacklisted = state.isBlacklisted ? 'true' : 'false';
        button.title = title;
        button.setAttribute('aria-label', button.title);

        if (state.isLoading) {
            button.innerHTML = '<i class="fa fa-spinner fa-spin"></i>';
        } else if (state.isBlacklisted) {
            button.innerHTML = '<i class="fa fa-undo"></i>';
        } else {
            button.innerHTML = '<i class="fa fa-ban"></i>';
        }
    }

    function refreshRenderedQuickBlacklistButtons(root = document) {
        queryAll(root, '.nh-tag-blacklist-btn').forEach(button => {
            renderQuickBlacklistButton(button, button.dataset.tagId);
        });
    }

    async function updateQuickBlacklist(tagId, shouldBlacklist, session = bindSiteBlacklist(), ownerId) {
        const normalizedId = Number(tagId);
        if (!Number.isFinite(normalizedId) || normalizedId <= 0) {
            throw new Error('Invalid tag id');
        }

        if (!SiteBlacklist.hasSyncedOnce) {
            await SiteBlacklist.ensureSynced();
            assertPageSession(session);
        }
        // HttpOnly 会话在同步完成后、发起写入前仍须独立验主。
        const id = await verifyPageSessionOwner(session, { ownerId });
        if (!SiteBlacklist.hasSyncedOnce) throw new Error('Blacklist unavailable');
        // 请求可能已在服务端生效，不重复提交，也不为别处的修改提供撤销。
        if (SiteBlacklist.tagSet.has(normalizedId) === shouldBlacklist) return false;
        await requestNhentaiApiJson(API_ENDPOINTS.blacklist, {
            method: 'POST',
            beforeFetch: () => assertAccountOwner(session, id, ownerId),
            body: JSON.stringify({
                added: shouldBlacklist ? [normalizedId] : [],
                removed: shouldBlacklist ? [] : [normalizedId]
            })
        });

        assertPageSession(session);
        SiteBlacklist.applyDiff(
            shouldBlacklist ? [normalizedId] : [],
            shouldBlacklist ? [] : [normalizedId]
        );
        SiteBlacklist.apply(document);
        refreshRenderedQuickBlacklistButtons(document);
        return true;
    }

    function showQuickBlacklistUndo(tagId, name, blocked, session = bindSiteBlacklist()) {
        const ownerId = session.verifiedUserId || session.siteId;
        const id = 'nh-blacklist-undo-' + tagId;
        document.getElementById(id)?.remove();
        const message = getUIText(blocked ? 'quick_blacklist_added' : 'quick_blacklist_removed');
        const toast = showToast(message.replace('{tag}', () => name), { duration: 5000 });
        if (!toast) return;
        toast.id = id;
        const expiresAt = Date.now() + 5000;
        blacklistUndos.set(tagId, toast);
        setTimeout(() => {
            if (blacklistUndos.get(tagId) === toast) blacklistUndos.delete(tagId);
        }, 5000);
        const undo = document.createElement('button');
        undo.type = 'button';
        undo.className = 'nh-blacklist-undo';
        undo.textContent = getUIText('quick_blacklist_undo');
        undo.onclick = () => {
            if (session !== currentPageSession() || !toast.isConnected || Date.now() >= expiresAt
                || blacklistUndos.get(tagId) !== toast || DetailQuickBlacklistState.pendingTagIds.has(tagId)) return;
            blacklistUndos.delete(tagId);
            toast.remove();
            // 只反转这一项，不覆盖其余标签，也不反转之后已经被其他操作修改的状态。
            if (SiteBlacklist.tagSet.has(tagId) !== blocked || !session.loggedIn) return;
            return performQuickBlacklistChange(tagId, !blocked, null, session, ownerId);
        };
        toast.appendChild(undo);
    }

    function handleQuickBlacklistToggle(event) {
        event.preventDefault();
        event.stopPropagation();

        const button = event.currentTarget;
        const session = bindSiteBlacklist();
        if (button.dataset.accountEpoch && button.dataset.accountEpoch !== String(session.accountEpoch)) {
            showToast(accountErrorText({ accountChanged: true }), { type: 'error' });
            return;
        }
        const tagId = Number(button?.dataset?.tagId || 0);
        if (!tagId || DetailQuickBlacklistState.pendingTagIds.has(tagId)) return;

        return performQuickBlacklistChange(tagId, button.dataset.blacklisted !== 'true', button.dataset.tagName || String(tagId), session);
    }

    async function performQuickBlacklistChange(tagId, shouldBlacklist, name, session = bindSiteBlacklist(),
        ownerId = session.verifiedUserId || session.siteId) {
        DetailQuickBlacklistState.pendingTagIds.add(tagId);
        refreshRenderedQuickBlacklistButtons(document);

        try {
            const changed = await updateQuickBlacklist(tagId, shouldBlacklist, session, ownerId);
            assertPageSession(session);
            if (changed && name) showQuickBlacklistUndo(tagId, name, shouldBlacklist, session);
        } catch (error) {
            if (error.status === 401) expirePageSession(session);
            const message = error.accountChanged || error.accountMismatch
                ? accountErrorText(error) : getApiFailureText('quick_blacklist', error.status);
            showToast(message, { type: 'error' });
        } finally {
            if (session === currentPageSession()) {
                DetailQuickBlacklistState.pendingTagIds.delete(tagId);
                refreshRenderedQuickBlacklistButtons(document);
            }
        }
    }

    function ensureQuickBlacklistButton(link, tag) {
        if (!link || !tag) return;
        let button = link.nextElementSibling;
        if (!button || !button.classList.contains('nh-tag-blacklist-btn')) {
            button = document.createElement('button');
            button.type = 'button';
            button.className = 'nh-tag-blacklist-btn';
            button.addEventListener('click', handleQuickBlacklistToggle);
            link.insertAdjacentElement('afterend', button);
        }
        button.dataset.tagId = String(tag.id);
        button.dataset.accountEpoch = String(SiteBlacklist.accountEpoch);
        button.dataset.tagType = tag.type || '';
        button.dataset.tagName = tag.name || link.textContent?.trim() || String(tag.id);
        renderQuickBlacklistButton(button, tag.id);
        return button;
    }

    async function refreshDetailQuickBlacklistButtons(context = document) {
        const session = bindSiteBlacklist();
        const galleryId = getCurrentGalleryIdFromLocation();
        if (!galleryId || !Config.get('enableDetailQuickBlacklist') || !session.loggedIn || session.conflict
            || !queryAll(context, '#tags .tag-container').length) return clearDetailQuickBlacklistButtons(context);
        // 首次同步也可能返回 401。标签仍属于当前作品，保留同账号重新点击的入口。
        const stillCurrent = () => session.accountEpoch === currentPageSession().accountEpoch
            && galleryId === getCurrentGalleryIdFromLocation();
        await SiteBlacklist.sync();
        if (!stillCurrent()) return;
        const meta = await getDetailBlacklistMeta(galleryId);
        if (!stillCurrent()) return;
        if (!meta?.tags?.length || !Config.get('enableDetailQuickBlacklist') || !session.loggedIn) {
            return clearDetailQuickBlacklistButtons(context);
        }
        const tagMap = createDetailBlacklistTagMap(meta);
        // 异步等待期间原站可能替换了链接，按当前 DOM 复用匹配项并清除其余按钮。
        const stale = new Set(queryAll(context, '.nh-tag-blacklist-btn'));
        queryAll(context, '#tags .tag-container').forEach(container => {
            if (!container.isConnected || shouldSkipQuickBlacklistContainer(container)) return;
            const links = queryAll(container, 'a.tag, a.tagchip');
            links.forEach(link => {
                const tag = tagMap.get(normalizeTagUrlPath(link.getAttribute('href') || link.href || ''));
                if (!(Number(tag?.id) > 0) || !['tag', 'artist', 'character', 'parody', 'group', 'language', 'category'].includes(tag.type)) return;
                stale.delete(ensureQuickBlacklistButton(link, tag));
            });
        });
        stale.forEach(button => button.remove());
    }

    function clearDetailQuickBlacklistButtons(context = document) {
        queryAll(context, '.nh-tag-blacklist-btn').forEach(button => button.remove());
    }

    const UserSettingsBlacklistFilter = {
        activeType: 'all',
        pendingLoad: null,
        readySection: null,
        pathTypeCache: new Map(),
        nameTypeCache: new Map(),
        idTypeCache: new Map(),

        getSection(context = document) {
            const root = context.matches?.('.acc-page') ? context : queryOne(context, '.acc-page');
            if (!root) return null;
            return queryAll(root, '.acc-body').find(section => {
                return queryOne(section, '.bl-search') && queryOne(section, '.tag-list');
            }) || null;
        },

        getFilterItems() {
            return [
                { key: 'all', label: getUIText('blacklist_filter_all') },
                { key: 'tag', label: getUIText('blacklist_filter_tag') },
                { key: 'artist', label: getUIText('blacklist_filter_artist') },
                { key: 'character', label: getUIText('blacklist_filter_character') },
                { key: 'parody', label: getUIText('blacklist_filter_parody') },
                { key: 'group', label: getUIText('blacklist_filter_group') },
                { key: 'language', label: getUIText('blacklist_filter_language') },
                { key: 'category', label: getUIText('blacklist_filter_category') }
            ];
        },

        normalizeType(type = '') {
            const value = String(type || '').trim().toLowerCase();
            const map = {
                all: 'all',
                tag: 'tag',
                tags: 'tag',
                artist: 'artist',
                artists: 'artist',
                character: 'character',
                characters: 'character',
                parody: 'parody',
                parodies: 'parody',
                group: 'group',
                groups: 'group',
                language: 'language',
                languages: 'language',
                category: 'category',
                categories: 'category',
                全部: 'all',
                标签: 'tag',
                作者: 'artist',
                角色: 'character',
                原作: 'parody',
                社团: 'group',
                语言: 'language',
                分类: 'category'
            };
            return map[value] || '';
        },

        normalizeNameKey(name = '') {
            return String(name || '').replace(/\s+/g, ' ').trim().toLowerCase();
        },

        detectTypeFromHref(href = '') {
            const normalized = normalizeTagUrlPath(href);
            if (normalized.includes('/artist/')) return 'artist';
            if (normalized.includes('/character/')) return 'character';
            if (normalized.includes('/parody/')) return 'parody';
            if (normalized.includes('/group/')) return 'group';
            if (normalized.includes('/language/')) return 'language';
            if (normalized.includes('/category/')) return 'category';
            if (normalized.includes('/tag/')) return 'tag';
            return '';
        },

        cacheEntry(tag) {
            const normalizedType = this.normalizeType(tag?.type);
            if (!normalizedType) return;
            if (tag.id) this.idTypeCache.set(String(tag.id), normalizedType);
            if (tag.url) this.pathTypeCache.set(normalizeTagUrlPath(tag.url), normalizedType);
            for (const key of [tag.name, tag.slug, tag.slug?.replace(/-/g, ' ')]) {
                const name = this.normalizeNameKey(key);
                if (name) this.nameTypeCache.set(name, normalizedType);
            }
        },

        async loadBlacklistMeta() {
            const session = currentPageSession();
            if (!session.loggedIn || session.conflict || session.accountMismatch) return null;
            if (this.pendingLoad) return this.pendingLoad;
            const request = verifyPageSessionOwner(session)
                .then(async ownerId => {
                    // assertAccountOwner 同时检查页面代次和本次验主结果。
                    const check = () => assertAccountOwner(session, ownerId);
                    const data = await requestNhentaiApiJson(API_ENDPOINTS.blacklist, {
                        method: 'GET', cache: 'no-store', beforeFetch: check
                    });
                    check();
                    const entries = [data, data?.result, data?.tags].find(Array.isArray);
                    if (!entries) return null;
                    entries.forEach(tag => this.cacheEntry(tag));
                    return true;
                })
                .catch(error => {
                    if (error.status === 401) expirePageSession(session);
                    return null;
                })
                .finally(() => {
                    if (this.pendingLoad === request) this.pendingLoad = null;
                });
            this.pendingLoad = request;
            return request;
        },

        getRows(section) {
            const rows = queryAll(section, '.tag-list .bl-row');
            return rows.length ? rows : queryAll(section, '.tag-list .tag');
        },

        resolveChipType(row) {
            if (!row) return '';
            const chip = queryOne(row, '.tagchip') || row;
            const name = queryOne(chip, '.name, .tag-name, .tag-name-struck') || chip;
            const link = queryOne(row, 'a[href]');
            const href = link?.getAttribute('href') || '';
            const id = chip.dataset.tagId || row.dataset.tagId || chip.dataset.id || row.dataset.id;
            const slug = chip.dataset.slug || row.dataset.slug;
            const raw = name.dataset.nhBlacklistRaw || (name.dataset.nhTranslated && name.title) || name.textContent;
            return this.idTypeCache.get(id)
                || (href && this.pathTypeCache.get(normalizeTagUrlPath(href)))
                || this.nameTypeCache.get(this.normalizeNameKey(slug))
                || this.nameTypeCache.get(this.normalizeNameKey(raw))
                || (href && this.detectTypeFromHref(href))
                || this.normalizeType(queryOne(row, '.tag-type-badge')?.textContent);
        },

        ensureFilterBar(section) {
            const searchBox = queryOne(section, '.bl-search');
            if (!searchBox) return null;

            let bar = queryOne(section, '.nh-blacklist-filter-bar');
            if (!bar) {
                bar = document.createElement('div');
                bar.className = 'nh-blacklist-filter-bar';
                searchBox.insertAdjacentElement('afterend', bar);
            }

            if (!bar.dataset.bound) {
                bar.addEventListener('click', event => {
                    const button = event.target.closest('.nh-blacklist-filter-btn');
                    if (!button) return;
                    this.activeType = button.dataset.filterType || 'all';
                    this.apply(section);
                });
                bar.dataset.bound = 'true';
            }

            bar.innerHTML = this.getFilterItems().map(item => {
                const activeClass = item.key === this.activeType ? ' is-active' : '';
                return `<button type="button" class="nh-blacklist-filter-btn${activeClass}" data-filter-type="${item.key}">${item.label}<span class="nh-blacklist-filter-count">0</span></button>`;
            }).join('');
            return bar;
        },

        ensureEmptyState(section) {
            let empty = queryOne(section, '.nh-blacklist-filter-empty');
            if (!empty) {
                empty = document.createElement('p');
                empty.className = 'nh-blacklist-filter-empty nh-helper-hidden';
                const tagList = queryOne(section, '.tag-list');
                if (tagList) {
                    tagList.insertAdjacentElement('afterend', empty);
                }
            }
            if (empty) {
                empty.textContent = getUIText('blacklist_filter_empty');
            }
            return empty;
        },

        apply(section = this.getSection(document)) {
            if (!section) return;
            if (!Config.get('enableUserSettingsBlacklistFilter')) {
                this.getRows(section).forEach(chip => chip.classList.remove('nh-helper-hidden'));
                queryAll(section, '.nh-blacklist-filter-bar, .nh-blacklist-filter-empty').forEach(node => node.remove());
                return;
            }

            const bar = this.ensureFilterBar(section);
            const tagList = queryOne(section, '.tag-list');
            const empty = this.ensureEmptyState(section);
            if (!tagList || !empty || !bar) return;

            let visibleCount = 0;
            const typeCounts = {
                all: 0,
                tag: 0,
                artist: 0,
                character: 0,
                parody: 0,
                group: 0,
                language: 0,
                category: 0
            };
            this.getRows(section).forEach(chip => {
                const type = this.resolveChipType(chip);
                typeCounts.all += 1;
                if (type && typeCounts[type] !== undefined) {
                    typeCounts[type] += 1;
                }
                const shouldShow = this.activeType === 'all' || type === this.activeType;
                chip.classList.toggle('nh-helper-hidden', !shouldShow);
                if (shouldShow) visibleCount += 1;
            });

            queryAll(bar, '.nh-blacklist-filter-btn').forEach(button => {
                const type = button.dataset.filterType || 'all';
                const countNode = queryOne(button, '.nh-blacklist-filter-count');
                if (countNode) {
                    countNode.textContent = String(typeCounts[type] || 0);
                }
            });
            empty.classList.toggle('nh-helper-hidden', visibleCount > 0 || this.activeType === 'all');
        },

        async init(context = document) {
            if (!window.location.href.includes('/user/settings')) return;
            const section = this.getSection(context);
            if (!section) return;
            if (!Config.get('enableUserSettingsBlacklistFilter')) return this.apply(section);
            const session = currentPageSession();
            this.ensureFilterBar(section);
            if (section !== this.readySection) delete section.dataset.nhBlacklistReady;
            if (!section.dataset.nhBlacklistReady) {
                const loaded = await this.loadBlacklistMeta();
                if (session !== currentPageSession() || !section.isConnected
                    || !window.location.pathname.startsWith('/user/settings')) return;
                if (loaded && !session.conflict && !session.accountMismatch) {
                    this.readySection = section;
                    section.dataset.nhBlacklistReady = '1';
                }
            }
            this.apply(section);
            runContentTranslation(section);
        },

        teardown(context = document) {
            const section = this.getSection(context);
            if (!section) return;
            if (section === this.readySection) this.readySection = null;
            delete section.dataset.nhBlacklistReady;
            this.getRows(section).forEach(chip => chip.classList.remove('nh-helper-hidden'));
            queryAll(section, '.nh-blacklist-filter-bar, .nh-blacklist-filter-empty').forEach(node => node.remove());
        }
    };

    sessionListeners.add(() => {
        const filter = UserSettingsBlacklistFilter;
        filter.pendingLoad = null;
        filter.idTypeCache.clear();
        filter.pathTypeCache.clear();
        filter.nameTypeCache.clear();
        if (filter.readySection) delete filter.readySection.dataset.nhBlacklistReady;
        filter.readySection = null;
    });

    let searchUiGlobalListenersBound = false;
    let searchUiActiveForm = null;
    let searchUiActiveInput = null;
    let searchUiActiveQuickTags = null;
    let searchUiActiveSuggestionHost = null;

    const SEARCH_SUGGESTION_ITEM_ID_PREFIX = 'nh-helper-suggestion-';

    function normalizeSearchNamespace(rawNs = '') {
        const map = {
            tag: 'tag', tags: 'tag',
            category: 'tag', categories: 'tag',
            artist: 'artist', artists: 'artist',
            group: 'group', groups: 'group',
            parody: 'parody', parodies: 'parody',
            character: 'character', characters: 'character',
            language: 'language', languages: 'language'
        };
        const key = String(rawNs || '').trim().toLowerCase();
        return Object.hasOwn(map, key) ? map[key] : '';
    }

    // 表单与 Worker 共用分词。临时补齐未闭合的引号，原始范围始终指向真实输入。
    function parseSearchTokens(raw) {
        const text = raw.split('"').length % 2 === 0 ? raw + '"' : raw;
        const tokens = [];
        for (const match of text.matchAll(TOKEN_REGEX)) {
            const previous = tokens.at(-1);
            const attach = previous && /^-?\w+:$/.test(previous.value);
            const start = attach ? tokens.pop().start : match.index;
            const end = Math.min(raw.length, match.index + match[0].length);
            const value = (attach ? previous.value : '') + raw.slice(match.index, end);
            const [, prefix, namespace, term] = value.match(/^(-?)(?:(\w+):)?(.*)$/s);
            tokens.push({
                start, end, value, prefix, namespace,
                quoted: term.startsWith('"'),
                term: term.replace(/^"|"$/g, '').trim()
            });
        }
        return tokens;
    }

    // 保存和正常提交走相同的分词及命名空间转换，不依赖 Worker 的启动状态。
    function normalizeSearchQuery(raw) {
        if (!DB.data?.tag) return raw.trim();
        return parseSearchTokens(raw).map(({ value, prefix, namespace, term }) => {
            const ns = normalizeSearchNamespace(namespace);
            if (namespace && !ns) return value;
            const item = DB.lookupCnItem(term, ns, !!ns);
            if (!item) return value;
            return prefix + (NS_PLURAL_MAP[item.namespace] || item.namespace) + ':"' + item.value + '"';
        }).join(' ');
    }

    const SavedSearches = {
        key: 'nh_saved_searches_v1',
        limit: 30,
        watching: false,
        watch() {
            if (this.watching) return;
            this.watching = true;
            GMCompat.watchValues([this.key], () => searchBinding?.renderSaved?.());
        },
        parse(raw) {
            const items = typeof raw === 'string' ? JSON.parse(raw) : raw ?? [];
            if (!Array.isArray(items) || !items.every(item => item &&
                ['name', 'raw', 'query'].every(key => typeof item[key] === 'string' && item[key].trim()))) {
                throw new Error('Invalid saved searches');
            }
            return items;
        },
        read() {
            const raw = GMCompat.getValue(this.key);
            if (GMCompat.hasReadError(this.key)) throw new Error('Saved searches unavailable');
            return this.parse(raw);
        },
        async change(transform) {
            // GMCompat 在实际写入时重读，避免用面板打开时的快照覆盖其他页。
            let error = '';
            const saved = await GMCompat.updateValue(this.key, raw => {
                const items = transform(this.parse(raw));
                if (items.length > this.limit) {
                    error = 'saved_search_full';
                    return undefined;
                }
                return JSON.stringify(items);
            });
            await GMCompat.flush();
            return saved ? error : 'storage_write_failed';
        },
        save(raw, name) {
            const query = normalizeSearchQuery(raw);
            if (!query) return 'saved_search_no_query';
            const entry = { name: name.trim() || raw.trim(), raw, query };
            return this.change(items => [entry, ...items.filter(item => item.query !== query)]);
        },
        remove(entry) {
            return this.change(items => items.filter(item =>
                item.query !== entry.query || item.name !== entry.name || item.raw !== entry.raw));
        }
    };

    function clearSearchSuggestionBox() {
        document.querySelectorAll('.nh-helper-suggestion-box').forEach(box => box.remove());
        // 只清理本脚本设置的 aria-activedescendant，不动官方联想自己的属性。
        if (searchUiActiveInput?.getAttribute('aria-activedescendant')?.startsWith(SEARCH_SUGGESTION_ITEM_ID_PREFIX)) {
            searchUiActiveInput.removeAttribute('aria-activedescendant');
        }
        document.querySelectorAll('.nh-helper-cn-suggestion-active').forEach(el => el.classList.remove('nh-helper-cn-suggestion-active'));
    }

    function getSearchSuggestionMode() {
        const mode = Config.get('searchSuggestionMode');
        return ['auto', 'helper', 'off'].includes(mode) ? mode : 'auto';
    }

    function getOfficialSearchAutocomplete(form) {
        if (!form) return null;
        return Array.from(form.children).find(el =>
            el.getAttribute?.('role') === 'listbox' &&
            !el.classList.contains('nh-helper-suggestion-box')
        ) || null;
    }

    function isOfficialSearchAutocompleteVisible(form) {
        const box = getOfficialSearchAutocomplete(form);
        if (!box) return false;
        const style = window.getComputedStyle(box);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        const rect = box.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    function hasCjkText(text = '') {
        return /[\u3400-\u9fff\uf900-\ufaff]/.test(String(text));
    }

    function resolveHelperSuggestions(form, suggestions, exclude = false) {
        if (!Config.get('enableSuggestions') || getSearchSuggestionMode() === 'off') {
            return { items: [], suppressOfficial: false };
        }
        if (exclude || getSearchSuggestionMode() === 'helper') {
            return { items: suggestions, suppressOfficial: suggestions.length > 0 };
        }
        if (!isOfficialSearchAutocompleteVisible(form)) {
            return { items: suggestions, suppressOfficial: false };
        }
        const cnSuggestions = suggestions.filter(item =>
            item.isCnInput === true &&
            hasCjkText(item.originalMatch)
        );
        return {
            items: cnSuggestions,
            suppressOfficial: cnSuggestions.length > 0
        };
    }

    function shouldShowSuggestionLoading(form) {
        if (!Config.get('enableSuggestions') || getSearchSuggestionMode() === 'off') return false;
        if (getSearchSuggestionMode() === 'helper') return true;
        return !isOfficialSearchAutocompleteVisible(form);
    }

    let searchBinding = null;
    // 搜索框在窄屏导航中未必居中。以宿主实际坐标约束菜单两侧的留白。
    function fitSearchMenu(node) {
        if (!node?.parentElement) return;
        const viewport = window.visualViewport;
        const viewWidth = viewport?.width ?? window.innerWidth;
        const viewLeft = viewport?.offsetLeft ?? 0;
        const host = node.parentElement.getBoundingClientRect();
        const compact = viewWidth <= 520 || host.width < 280;
        const width = Math.max(0, Math.min(viewWidth - 16, Math.max(280, host.width)));
        const left = Math.max(viewLeft + 8, Math.min(host.left, viewLeft + viewWidth - width - 8));
        node.style.width = compact ? width + 'px' : '';
        node.style.left = compact ? (left - host.left) + 'px' : '';
        node.style.right = compact ? 'auto' : '';
        const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight);
        const panel = node.querySelector('.nh-saved-panel');
        if (panel?.hidden) return;
        const top = (panel || node).getBoundingClientRect().top;
        (panel || node).style.maxHeight = Math.max(0, Math.min(panel ? 380 : 300, bottom - top - 8)) + 'px';
    }

    function setupSearchUI() {
        const form = document.querySelector('form[action="/search/"]');
        const input = form?.querySelector('input[name="q"]');
        const signature = JSON.stringify([Config.get('enableQuickTags'), Config.get('quickTagsSettings'),
            Config.get('enableSuggestions'), getSearchSuggestionMode(), getSettingsLanguage()]);
        if (input && searchBinding?.input === input && searchBinding.form === form
            && searchBinding.signature === signature && (!searchUiActiveQuickTags || searchUiActiveQuickTags.isConnected)) return;
        searchBinding?.dispose();
        searchBinding = null;
        if (!input) return;
        const controller = new AbortController();
        const { signal } = controller;
        form.style.position = 'relative';
        searchUiActiveForm = form;
        searchUiActiveInput = input;
        const internalInput = Symbol('nh-helper-input');
        let lastSuggestions = [];
        let suggestionSnapshot = null;
        let activeSearchToken = 0;
        let composing = false;
        let excludeNext = false;
        let excludeButton, savedButton, savedPanel, renderSaved;
        let submittingSaved = false;
        let loadingBox = null;

        if (!searchUiGlobalListenersBound) {
            searchUiGlobalListenersBound = true;
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Shift') document.body.classList.add('nh-shift-pressed');
            });
            document.addEventListener('keyup', (e) => {
                if (e.key === 'Shift') document.body.classList.remove('nh-shift-pressed');
            });
            window.addEventListener('blur', () => document.body.classList.remove('nh-shift-pressed'));
            document.addEventListener('click', (e) => {
                const activeForm = searchUiActiveForm;
                const activeQuickTags = searchUiActiveQuickTags;
                const activeSuggestionHost = searchUiActiveSuggestionHost;
                if (activeForm?.contains?.(e.target)) {
                    return;
                }
                if (activeQuickTags?.contains?.(e.target)) {
                    return;
                }
                if (activeSuggestionHost?.contains?.(e.target)) {
                    return;
                }
                if (!activeForm || !activeForm.contains(e.target)) {
                    clearSearchSuggestionBox();
                    searchBinding?.hideQuickTags();
                }
            });
        }

        function fillSearchInput(value, caret) {
            input.value = value;
            input.focus();
            input.setSelectionRange(caret, caret);
            const event = new Event('input', { bubbles: true });
            event[internalInput] = true;
            input.dispatchEvent(event);
        }

        function setExclude(active) {
            excludeNext = active;
            excludeButton?.setAttribute('aria-pressed', String(active));
            form.classList.toggle('nh-exclude-next', active);
        }

        function consumeExclude(value, shiftKey) {
            const exclude = excludeNext || shiftKey;
            if (excludeNext) setExclude(false);
            return exclude && !/^(?:-|pages:)/i.test(value) ? '-' + value : value;
        }

        function toggleSaved(open) {
            if (!savedPanel || savedPanel.hidden === !open) return;
            savedPanel.hidden = !open;
            savedButton.setAttribute('aria-expanded', String(open));
            form.classList.toggle('nh-saved-open', open);
            if (!open) return;
            invalidateSuggestions();
            fitSearchMenu(qtContainer);
            renderSaved();
            void GMCompat.refreshValues([SavedSearches.key]);
        }

        function hideQuickTags() {
            toggleSaved(false);
            setExclude(false);
            form.classList.remove('nh-quick-open');
        }

        function createSavedPanel(container) {
            SavedSearches.watch();
            const panel = document.createElement('section');
            panel.id = 'nh-helper-saved-panel';
            panel.className = 'nh-saved-panel';
            panel.hidden = true;
            panel.setAttribute('aria-label', getUIText('saved_searches'));
            const editor = document.createElement('div');
            editor.className = 'nh-saved-editor';
            const name = document.createElement('input');
            name.type = 'text';
            // 避免原站只有一个搜索框且没有提交按钮时，新增文本框阻止 Enter 隐式提交。
            name.setAttribute('form', '');
            name.maxLength = 80;
            name.autocomplete = 'off';
            name.placeholder = getUIText('saved_search_name');
            name.setAttribute('aria-label', name.placeholder);
            const add = document.createElement('button');
            add.type = 'button';
            add.textContent = getUIText('saved_search_add');
            const list = document.createElement('div');
            list.className = 'nh-saved-list';
            list.setAttribute('aria-live', 'polite');
            editor.append(name, add);
            panel.append(editor, list);
            container.appendChild(panel);

            async function change(button, operation) {
                button.disabled = true;
                try {
                    const error = await operation();
                    if (error) showToast(getUIText(error), { type: 'error' });
                    else if (button === add) name.value = '';
                } finally {
                    button.disabled = false;
                }
            }
            add.onclick = () => change(add, () => SavedSearches.save(input.value, name.value));
            panel.addEventListener('keydown', e => {
                e.stopPropagation();
                if (e.isComposing || e.keyCode === 229) return;
                if (e.key === 'Escape') {
                    e.preventDefault();
                    toggleSaved(false);
                    savedButton.focus();
                } else if (e.target === name && e.key === 'Enter') {
                    e.preventDefault();
                    add.click();
                }
            });
            name.addEventListener('input', e => e.stopPropagation());
            renderSaved = () => {
                if (panel.hidden || signal.aborted) return;
                let items;
                try {
                    items = SavedSearches.read();
                } catch {
                    list.textContent = getUIText('saved_search_read_failed');
                    add.disabled = true;
                    return;
                }
                add.disabled = false;
                list.textContent = items.length ? '' : getUIText('saved_search_empty');
                for (const entry of items) {
                    const row = document.createElement('div');
                    row.className = 'nh-saved-row';
                    const run = document.createElement('button');
                    run.type = 'button';
                    run.textContent = entry.name;
                    run.title = entry.query;
                    if (entry.name !== entry.raw) {
                        const raw = document.createElement('small');
                        raw.textContent = entry.raw;
                        run.appendChild(raw);
                    }
                    run.onclick = () => {
                        toggleSaved(false);
                        fillSearchInput(entry.query, entry.query.length);
                        hideQuickTags();
                        submittingSaved = true;
                        try { form.requestSubmit(); } finally { submittingSaved = false; }
                    };
                    const remove = document.createElement('button');
                    remove.type = 'button';
                    remove.textContent = '×';
                    remove.title = getUIText('saved_search_delete').replace('{name}', () => entry.name);
                    remove.setAttribute('aria-label', remove.title);
                    remove.onclick = () => change(remove, () => SavedSearches.remove(entry));
                    row.append(run, remove);
                    list.appendChild(row);
                }
            };
            return panel;
        }

        const createQuickTags = () => {
            if (!Config.get('enableQuickTags')) return null;
            document.getElementById('nh-helper-quick-tags')?.remove();
            const container = document.createElement('div');
            container.id = 'nh-helper-quick-tags';
            // 同步 GM 删除时点击目标会在冒泡前离开 DOM，不能让外部点击处理器误关面板。
            container.addEventListener('click', e => e.stopPropagation());
            const action = key => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'nh-helper-tag-btn';
                button.dataset.noExclude = '1';
                button.textContent = getUIText(key);
                button.addEventListener('pointerdown', e => e.preventDefault());
                container.appendChild(button);
                return button;
            };
            excludeButton = action('qt_exclude');
            excludeButton.title = getUIText('qt_exclude_hint');
            excludeButton.setAttribute('aria-pressed', 'false');
            excludeButton.onclick = () => {
                toggleSaved(false);
                setExclude(!excludeNext);
                if (document.activeElement !== input) input.focus();
                else if (!lastSuggestions.length || !excludeNext) handleInput();
            };
            savedButton = action('qt_saved');
            savedPanel = createSavedPanel(container);
            savedButton.setAttribute('aria-controls', savedPanel.id);
            savedButton.setAttribute('aria-expanded', 'false');
            savedButton.onclick = () => toggleSaved(savedPanel.hidden);
            const scroll = document.createElement('div');
            scroll.className = 'nh-quick-scroll';
            container.appendChild(scroll);
            const qtSettings = Config.get('quickTagsSettings');
            const uiLang = getSettingsLanguage();
            const tags = [{
                ns: 'parodies',
                label: getUIText('qt_parodies', uiLang)
            }, {
                ns: 'characters',
                label: getUIText('qt_characters', uiLang)
            }, {
                ns: 'tags',
                label: getUIText('qt_tags', uiLang)
            }, {
                ns: 'artists',
                label: getUIText('qt_artists', uiLang)
            }, {
                ns: 'groups',
                label: getUIText('qt_groups', uiLang)
            }, {
                ns: 'languages',
                label: getUIText('qt_languages', uiLang),
                suffix: ':"chinese"'
            }, {
                ns: 'pages',
                label: getUIText('qt_pages', uiLang),
                suffix: ':'
            }];
            tags.filter(t => qtSettings[t.ns] !== false).forEach(t => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'nh-helper-tag-btn';
                btn.textContent = t.label;
                if (t.ns === 'pages') btn.dataset.noExclude = '1';
                btn.onclick = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    toggleSaved(false);
                    const val = input.value.trim();
                    const suffix = t.suffix || ':""';
                    const trailingMinus = /(?:^|\s)-$/.test(val);
                    const head = trailingMinus ? val.slice(0, -1).trimEnd() : val;
                    const append = consumeExclude(t.ns + suffix, e.shiftKey || trailingMinus);
                    const value = head ? head + ' ' + append : append;
                    const pad = suffix.endsWith('""') ? 1 : 0;
                    fillSearchInput(value, value.length - pad);
                };
                scroll.appendChild(btn);
            });
            form.appendChild(container);
            return container;
        };
        const qtContainer = createQuickTags();
        searchUiActiveQuickTags = qtContainer;
        searchUiActiveSuggestionHost = input.parentNode;
        input.dataset.nhSearchEnhanced = '1';
        form.addEventListener('submit', () => {
            if (!submittingSaved) input.value = normalizeSearchQuery(input.value);
        }, { signal });
        function invalidateSuggestions() {
            activeSearchToken++;
            lastSuggestions = [];
            suggestionSnapshot = null;
            clearSearchSuggestionBox();
        }
        function matchesSnapshot(snapshot) {
            return snapshot && snapshot.value === input.value && snapshot.caret === getInputCaret()
                && snapshot.start === input.selectionStart && snapshot.revision === DB.revision;
        }
        const handleInput = (event) => {
            invalidateSuggestions();
            if (composing || event?.isComposing || event?.[internalInput] || document.activeElement !== input) return;
            toggleSaved(false);
            if (qtContainer) form.classList.add('nh-quick-open');
            if (!Config.get('enableSuggestions') || getSearchSuggestionMode() === 'off') return;
            DB.workerListeners.add(onWorkerState);
            scheduleSearch(activeSearchToken);
        };
        const scheduleSearch = debounce(async searchToken => {
            if (signal.aborted || composing || searchToken !== activeSearchToken || document.activeElement !== input) return;
            if (!DB.indexReady || !Config.get('enableSuggestions') || getSearchSuggestionMode() === 'off') {
                clearSearchSuggestionBox();
                lastSuggestions = [];
                return;
            }
            form.classList.remove('nh-helper-cn-suggestion-active');
            const snapshot = {
                value: input.value, caret: getInputCaret(), start: input.selectionStart, revision: DB.revision
            };
            // 只对光标之前的内容做联想，在已有查询中间编辑时也能命中正在输入的词。
            const query = snapshot.value.slice(0, snapshot.caret);
            const suggestions = await DB.search(query);
            if (signal.aborted || searchToken !== activeSearchToken || !matchesSnapshot(snapshot)
                || !input.isConnected || document.activeElement !== input) return;
            const helperState = resolveHelperSuggestions(form, suggestions, excludeNext);
            lastSuggestions = helperState.items;
            clearSearchSuggestionBox();
            if (!lastSuggestions.length) return;
            suggestionSnapshot = snapshot;
            form.classList.toggle('nh-helper-cn-suggestion-active', helperState.suppressOfficial);
            const box = document.createElement('div');
            box.className = 'nh-helper-suggestion-box';
            box.setAttribute('role', 'listbox');
            const excludeHint = getSettingsLanguage() === 'en' ? ' (Exclude)' : ' (排除)';
            // 默认不预选：Enter 直接搜索，方向键选中后 Enter 才填入。
            lastSuggestions.forEach((item, index) => {
                const div = document.createElement('div');
                div.className = 'nh-helper-suggestion-item';
                div.id = `${SEARCH_SUGGESTION_ITEM_ID_PREFIX}${index}`;
                div.setAttribute('role', 'option');
                div.setAttribute('aria-selected', 'false');
                div.innerHTML = item.display;
                div.dataset.excludeHint = excludeHint;
                div.addEventListener('pointerdown', e => e.preventDefault());
                div.onclick = (e) => {
                    if (suggestionSnapshot === snapshot && matchesSnapshot(snapshot)) applySuggestion(item, e);
                };
                box.appendChild(div);
            });
            input.parentNode.style.position = 'relative';
            input.parentNode.appendChild(box);
            fitSearchMenu(box);
            searchUiActiveSuggestionHost = input.parentNode;
        }, 200);

        // 光标位置；有选区时取选区末尾。部分输入类型不支持 selection，退回到末尾。
        function getInputCaret() {
            const length = input.value.length;
            const caret = Number(input.selectionEnd);
            return Number.isFinite(caret) ? Math.max(0, Math.min(length, caret)) : length;
        }

        // 只替换光标之前、离光标最近的那一处匹配，光标之后的内容原样保留。
        function applySuggestion(suggestionItem, event) {
            const raw = input.value;
            const { start, end, originalMatch: matchStr } = suggestionItem;
            if (end !== getInputCaret() || raw.slice(start, end) !== matchStr) return;
            let tail = raw.slice(end);
            const hasOpenQuote = ((String(matchStr || '').match(/"/g) || []).length % 2) === 1;
            if (hasOpenQuote && tail.startsWith('"')) {
                tail = tail.slice(1);
            }
            tail = tail.replace(/^\s+/, '');
            const finalValue = consumeExclude(suggestionItem.finalValue, event?.shiftKey);
            const nextHead = raw.slice(0, start) + finalValue + ' ';
            fillSearchInput(nextHead + tail, nextHead.length);
        }
        input.addEventListener('input', handleInput, { signal });
        input.addEventListener('compositionstart', () => {
            composing = true;
            invalidateSuggestions();
        }, { signal });
        input.addEventListener('compositionend', () => {
            composing = false;
            if (document.activeElement === input) handleInput();
        }, { signal });

        const refit = () => {
            if (qtContainer && form.classList.contains('nh-quick-open')) fitSearchMenu(qtContainer);
            fitSearchMenu(input.parentNode.querySelector('.nh-helper-suggestion-box'));
        };
        window.addEventListener('resize', refit, { signal });
        window.visualViewport?.addEventListener('resize', refit, { signal });
        window.visualViewport?.addEventListener('scroll', refit, { signal });
        // 同步 GM 管理器没有变更监听时，在标签页重新激活后按需读取当前值。
        window.addEventListener('focus', () => {
            if (GMCompat.capabilities.storage === 'sync') renderSaved?.();
        }, { signal });

        const onWorkerState = ready => {
            if (!input.isConnected) return searchBinding?.dispose();
            loadingBox?.remove();
            loadingBox = null;
            if (ready && document.activeElement === input && (!savedPanel || savedPanel.hidden)) handleInput();
            else invalidateSuggestions();
        };
        const clearLoadingWatcher = () => {
            DB.workerListeners.delete(onWorkerState);
            loadingBox?.remove();
            loadingBox = null;
        };
        searchBinding = {
            form, input, signature, renderSaved, hideQuickTags,
            dispose() {
                controller.abort();
                clearLoadingWatcher();
                hideQuickTags();
                invalidateSuggestions();
                qtContainer?.remove();
                delete input.dataset.nhSearchEnhanced;
                searchUiActiveForm = searchUiActiveInput = searchUiActiveQuickTags = searchUiActiveSuggestionHost = null;
            }
        };
        const onFocus = () => {
            searchUiActiveForm = form;
            searchUiActiveInput = input;
            searchUiActiveQuickTags = qtContainer;
            searchUiActiveSuggestionHost = input.parentNode;
            toggleSaved(false);
            if (qtContainer) {
                form.classList.add('nh-quick-open');
                fitSearchMenu(qtContainer);
            }
            if (!Config.get('enableSuggestions') || getSearchSuggestionMode() === 'off') {
                invalidateSuggestions();
                return;
            }
            // 已就绪（包括同步完成）直接搜索，未就绪由 Worker 消息唤醒。
            DB.ensureWorker();
            DB.workerListeners.add(onWorkerState);
            if (DB.indexReady) return handleInput();
            if (DB.workerFailed || DB.initialized && !DB.data?.tag) return;
            if (shouldShowSuggestionLoading(form) && !loadingBox?.isConnected) {
                loadingBox = document.createElement('div');
                loadingBox.className = 'nh-helper-suggestion-box';
                loadingBox.innerHTML = `<div class="nh-helper-loading">${getUIText('loading_index')}</div>`;
                input.parentNode.appendChild(loadingBox);
                fitSearchMenu(loadingBox);
            }
        };
        input.addEventListener('focus', onFocus, { signal });
        if (document.activeElement === input) onFocus();
        input.addEventListener('blur', () => {
            composing = false;
            clearLoadingWatcher();
            invalidateSuggestions();
        }, { signal });
        input.addEventListener('keydown', (e) => {
            // 输入法组字中的 Enter/方向键属于输入法，不能当作选择联想项。
            if (composing || e.isComposing || e.keyCode === 229) return;
            const box = document.querySelector('.nh-helper-suggestion-box');
            if (e.key === 'Escape') {
                clearLoadingWatcher();
                invalidateSuggestions();
                hideQuickTags();
                return;
            }
            if (!box) return;
            const items = box.querySelectorAll('.nh-helper-suggestion-item');
            if (!items.length) return;
            if (!matchesSnapshot(suggestionSnapshot)) {
                invalidateSuggestions();
                return;
            }
            let activeIdx = Array.from(items).findIndex(el => el.classList.contains('active'));
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                if (activeIdx > -1) {
                    items[activeIdx].classList.remove('active');
                    items[activeIdx].setAttribute('aria-selected', 'false');
                }
                if (e.key === 'ArrowDown') {
                    activeIdx = (activeIdx + 1) % items.length;
                } else {
                    activeIdx = activeIdx <= 0 ? items.length - 1 : activeIdx - 1;
                }
                items[activeIdx].classList.add('active');
                items[activeIdx].setAttribute('aria-selected', 'true');
                input.setAttribute('aria-activedescendant', items[activeIdx].id);
                items[activeIdx].scrollIntoView({
                    block: 'nearest'
                });
            } else if (e.key === 'Enter') {
                // 未用方向键选中时交给表单直接提交搜索。
                if (activeIdx > -1 && lastSuggestions[activeIdx]) {
                    e.preventDefault();
                    applySuggestion(lastSuggestions[activeIdx], {
                        shiftKey: e.shiftKey
                    });
                } else {
                    invalidateSuggestions();
                }
            } else if (e.key === 'Tab') {
                // Tab 填入选中项；未选中时填入第一项。
                const targetIdx = activeIdx > -1 ? activeIdx : 0;
                if (lastSuggestions[targetIdx]) {
                    e.preventDefault();
                    applySuggestion(lastSuggestions[targetIdx], {
                        shiftKey: e.shiftKey
                    });
                }
            }
        }, { signal });
    }

    function replaceDirectTextNodes(el, mapper) {
        if (!el) return false;
        let changed = false;
        el.childNodes.forEach(node => {
            if (node.nodeType !== Node.TEXT_NODE) return;
            const next = mapper(node.nodeValue);
            if (typeof next === 'string' && next !== node.nodeValue) {
                node.nodeValue = next;
                changed = true;
            }
        });
        return changed;
    }

    function translateTextNode(rootNode) {
        const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, null, false);
        let node;
        while(node = walker.nextNode()) {
            if (node.nodeType === Node.TEXT_NODE) {
                if (node.parentElement?.closest('.bl-row')) continue;
                let text = node.nodeValue.trim();
                if (!text) continue;
                const translated = getUITranslation(text, node.parentElement);
                if (translated) {
                    node.nodeValue = node.nodeValue.replace(text, translated);
                    continue;
                }
                const resultMatch = text.match(/^([\d,]+)\s+results?$/i);
                if (resultMatch) { node.nodeValue = `${resultMatch[1]} 个结果`; continue; }

            } else if (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') {
                const ph = node.getAttribute('placeholder');
                if (ph && uiTranslations[ph]) {
                    node.setAttribute('placeholder', uiTranslations[ph]);
                }
            }
        }
    }

    const USER_SETTINGS_SECTION_ORDER = ['profile', 'blacklist', 'apikeys', 'sessions', 'danger'];
    let userSettingsRefreshTimer = null;
    let userSettingsAccordionBound = false;

    function getUserSettingsHashTokens(hash = window.location.hash) {
        return hash
            .replace(/^#/, '')
            .split(',')
            .map(token => token.trim().toLowerCase())
            .filter(Boolean);
    }

    function scheduleUserSettingsTranslationRefresh(delay = 120) {
        clearTimeout(userSettingsRefreshTimer);
        userSettingsRefreshTimer = setTimeout(() => {
            if (!window.location.pathname.startsWith('/user/settings')) return;
            runUITranslation(document);
            runContentTranslation(document);
        }, delay);
    }

    function bindUserSettingsAccordionWatcher() {
        if (userSettingsAccordionBound) return;
        userSettingsAccordionBound = true;

        document.addEventListener('click', (event) => {
            const header = event.target.closest?.('.acc-header');
            if (!header || !window.location.pathname.startsWith('/user/settings')) return;
            scheduleUserSettingsTranslationRefresh(180);
        }, true);

        window.addEventListener('hashchange', () => {
            if (!window.location.pathname.startsWith('/user/settings')) return;
            scheduleUserSettingsTranslationRefresh(60);
        });
    }

    function syncUserSettingsAccordionFromHash(settingsRoot) {
        const hashTokens = new Set(getUserSettingsHashTokens());
        if (!hashTokens.size) return false;

        let opened = false;
        queryAll(settingsRoot, '.acc-section').forEach((section, index) => {
            const token = USER_SETTINGS_SECTION_ORDER[index];
            if (!token || token === 'danger') return;
            if (!hashTokens.has(token)) return;
            if (section.classList.contains('open')) return;

            const header = queryOne(section, '.acc-header');
            if (!header) return;
            header.click();
            opened = true;
        });

        return opened;
    }

    function translateInfoPage() {
        const infoContainer = document.querySelector('#info-container');
        if (!infoContainer) return;
        const normalizeInfoText = (text = '') => text.replace(/\s+/g, ' ').trim();
        const buildAttrString = (el, names) => names
            .map(name => {
                const value = el?.getAttribute?.(name);
                return value ? ` ${name}="${escapeHtml(value)}"` : '';
            })
            .join('');
        const renderAnchor = (anchor, text = anchor?.textContent?.trim() || '') =>
            anchor ? `<a${buildAttrString(anchor, ['href', 'target', 'rel', 'style', 'class'])}>${escapeHtml(text)}</a>` : escapeHtml(text);
        const renderBreak = (node) => `<br${buildAttrString(node, ['class'])}>`;
        const renderInline = (tagName, node, innerHTML) =>
            `<${tagName}${buildAttrString(node, ['style', 'class'])}>${innerHTML}</${tagName}>`;
        const replaceText = (el, map) => {
            if (!el) return;
            el.childNodes.forEach(node => {
                if (node.nodeType === 3) {
                    const txt = node.textContent.trim();
                    if (map[txt]) node.textContent = map[txt];
                    else {
                        const normalized = txt.replace(/\.$/, '');
                        if (map[normalized]) node.textContent = map[normalized];
                    }
                } else {
                    replaceText(node, map);
                }
            });
        };

        const headingMap = {
            "Accessing nhentai": "访问 nhentai",
            "Accounts": "账号",
            "Search": "搜索",
            "API": "接口 API",
            "Anti-Spam Challenges": "反垃圾挑战",
            "Want to get in touch?": "想联系我们？"
        };

        const inlineTextMap = {
            "Official domain:": "官方域名：",
            "Official domain: ": "官方域名：",
            "Tor Onion:": "Tor 洋葱地址：",
            "You must be inside the tor network.": "您必须在 Tor 网络中。",
            "Learn more": "了解更多",
            "Learn more.": "了解更多。",
            "More to come.": "更多内容即将推出。",
            "Features": "功能",
            "We will never add forums.": "我们永远不会添加论坛。",
            "You will be able to upload and edit galleries soon.": "您很快就可以上传和编辑图库了。",
            "Unlimited favorites": "无限收藏",
            "Unlimited favorites.": "无限收藏。",
            "Tag blacklist": "标签黑名单",
            "Tag blacklisting.": "标签黑名单。",
            "API key access for developers.": "为开发者提供 API 密钥访问。",
            "Three gorgeous themes: Light, Blue, and Dark.": "三个华丽的主题：浅色、蓝色和黑色。",
            "Three gorgeous themes: light, blue, and black.": "三个华丽的主题：浅色、蓝色和黑色。",
            "You can search for multiple terms at the same time, and this will return only galleries that contain both terms. For example,": "您可以同时搜索多个词条，结果只会返回同时包含这些词条的画廊。例如：",
            "matches all galleries matching": "会匹配所有同时包含",
            " and ": " 和 ",
            "and": "和",
            "You can exclude terms by prefixing them with": "您可以通过添加前缀来排除词条",
            ". For example,": "。例如：",
            "finds all galleries that contain both": "会找到同时包含",
            " but not ": " 但不包含 ",
            "but not": "但不包含",
            "Exact searches can be performed by wrapping terms in double quotes. For example,": "可以使用双引号进行精确搜索。例如：",
            "only matches galleries with \"big breasts\" somewhere in the title or in tags.": "只会匹配标题或标签中出现“big breasts”的画廊。",
            "These can be combined with tag namespaces for finer control over the query:": "这些也可以与标签命名空间组合使用，以更精细地控制查询：",
            "You can search for galleries with a specific number of pages with": "你可以用以下方式搜索特定页数的画廊：",
            ", or with a page range:": "，或者用页数范围：",
            "or with a page range:": "或者用页数范围：",
            "You can search for galleries uploaded within some timeframe with": "你可以用以下方式搜索某个时间范围内上传的画廊：",
            "Valid units are": "有效单位有",
            ". Valid units are": "。有效单位有",
            "You can also specify a range:": "你也可以指定一个范围：",
            "You can use ranges as well:": "你也可以使用范围：",
            ". You can use ranges as well:": "。你也可以使用范围：",
            "Get in touch": "联系我们",
            "General Inquiries:": "一般咨询：",
            "Support:": "支持邮箱：",
            "Abuse:": "滥用举报：",
            "Twitter:": "推特：",
            "Email:": "邮箱：",
            "(if you are having technical issues please include your OS and Browser information plus version numbers)": "（如果你遇到技术问题，请附上操作系统、浏览器及其版本信息）",
            "Thanks for supporting the site!": "感谢你对本站的支持！",
            "Love,": "爱你，",
            "–Team nhentai": "——nhentai 团队",
            "Some areas of the site are protected by a short cryptographic puzzle your browser solves automatically.": "网站的部分区域会受到一种简短的加密谜题保护，该谜题会由你的浏览器自动完成。",
            "This helps deter some automated spam without requiring invasive tracking or third-party services.": "这有助于阻止部分自动化垃圾信息，同时不需要侵入式跟踪或第三方服务。",
            "It typically takes a few seconds on modern devices but may take longer on older hardware.": "在现代设备上通常只需几秒钟，但在较旧的硬件上可能需要更长时间。"
        };

        const liRenderers = {
            'Official domain: nhentai.net': (item, links) => links[0]
                ? `官方域名：${renderAnchor(links[0])}`
                : null,
            'API documentation is available at /api/v2/docs.': (item, links) => links[0]
                ? `API 文档可在 ${renderAnchor(links[0])} 查看。`
                : null,
            'Generate API keys in your account settings to access the API programmatically.': (item, links) => links[0]
                ? `你可以在 ${renderAnchor(links[0], '账户设置')} 中生成 API 密钥，以编程方式访问接口。`
                : null,
            'Have a cool project that needs higher rate limits? Tell us about it at support@nhentai.net.': (item, links) => links[0]
                ? `如果你有很酷的项目需要更高的速率限制，可以发邮件到 ${renderAnchor(links[0])} 告诉我们。`
                : null,
            'General Inquiries: hey@nhentai.net': (item, links) => links[0]
                ? `一般咨询：${renderAnchor(links[0])}`
                : null,
            'Support: support@nhentai.net': (item, links) => links[0]
                ? `支持邮箱：${renderAnchor(links[0])}`
                : null,
            'Abuse: abuse@nhentai.net': (item, links) => links[0]
                ? `滥用举报：${renderAnchor(links[0])}`
                : null,
            'Twitter: @nhentaiOfficial': (item, links) => links[0]
                ? `推特：${renderAnchor(links[0])}`
                : null
        };

        const renderTorOnionItem = (item, links) => {
            if (!item || links.length < 2) return null;
            const lineBreak = item.querySelector('br');
            const hint = item.querySelector('span');
            const emphasize = item.querySelector('u');
            const emphasizedMust = emphasize
                ? renderInline('u', emphasize, '必须')
                : '必须';
            const hintHtml = `${renderInline('span', hint, `你${emphasizedMust}在 Tor 网络中。 ${renderAnchor(links[1], '了解更多')}.`)}`;
            return `Tor 洋葱地址：${renderAnchor(links[0])}。${lineBreak ? renderBreak(lineBreak) : '<br>'} ${hintHtml}`;
        };

        queryAll(infoContainer, 'h2').forEach(header => {
            const text = normalizeInfoText(header.textContent);
            if (headingMap[text]) {
                header.textContent = headingMap[text];
            }
        });

        queryAll(infoContainer, 'li').forEach(item => {
            const text = normalizeInfoText(item.textContent);
            const links = queryAll(item, 'a');
            const renderer = liRenderers[text];

            if (renderer) {
                const html = renderer(item, links);
                if (html) item.innerHTML = html;
                return;
            }

            if (text.includes('You must be inside the tor network.') && links.length >= 2) {
                const html = renderTorOnionItem(item, links);
                if (html) item.innerHTML = html;
                return;
            }

            if (inlineTextMap[text]) {
                item.textContent = inlineTextMap[text];
                return;
            }

            replaceText(item, inlineTextMap);
        });

        const thanksSection = queryOne(infoContainer, '#thanks');
        if (thanksSection) {
            const breaks = queryAll(thanksSection, 'br');
            const heartIcon = queryOne(thanksSection, 'i');
            const firstBreak = breaks[0] ? renderBreak(breaks[0]) : '<br>';
            const secondBreak = breaks[1] ? renderBreak(breaks[1]) : '<br>';
            const heartHtml = heartIcon
                ? `<i${buildAttrString(heartIcon, ['class'])}></i>`
                : '';
            thanksSection.innerHTML = `感谢你对本站的支持！ ${firstBreak} ${heartHtml} 爱你， ${secondBreak} ——nhentai 团队`;
        }
    }

    function translateGalleryDetailMeta(context = document) {
        queryAll(context, '#tags .tag-container').forEach(container => {
            Array.from(container.childNodes).forEach(node => {
                if (node.nodeType !== Node.TEXT_NODE) return;
                const text = node.textContent.trim();
                if (!text) return;
                const translated = Dict.Meta[text.replace(/:$/, '')];
                if (translated) {
                    node.textContent = `${translated}: `;
                }
            });
        });
    }

    function translateUserSettingsPage(context = document) {
        if (!window.location.href.includes('/user/settings')) return;

        const settingsRoot = context.matches?.('.acc-page') ? context : queryOne(context, '.acc-page');
        if (!settingsRoot) return;

        bindUserSettingsAccordionWatcher();
        if (syncUserSettingsAccordionFromHash(settingsRoot)) {
            scheduleUserSettingsTranslationRefresh(180);
        }

        translateTextNode(settingsRoot);

        queryAll(settingsRoot, 'input, textarea').forEach(field => {
            const placeholder = field.getAttribute('placeholder');
            if (placeholder && uiTranslations[placeholder]) {
                field.setAttribute('placeholder', uiTranslations[placeholder]);
            }
        });

        queryAll(settingsRoot, 'select option').forEach(option => {
            const text = option.textContent.trim();
            if (uiTranslations[text]) {
                option.textContent = uiTranslations[text];
            }
        });

        queryAll(settingsRoot, 'label, button, .btn, a.btn, [role="button"], .acc-page h2, .acc-page h3, .acc-page h4').forEach(el => {
            if (el.closest('.bl-row')) return;
            const text = el.textContent.replace(/\s+/g, ' ').trim();
            if (!text) return;
            if (/^Blacklist Tags\b/i.test(text)) {
                el.textContent = text.replace(/^Blacklist Tags/i, '黑名单标签');
                return;
            }
            if (/^API Keys\b/i.test(text)) {
                el.textContent = text.replace(/^API Keys/i, 'API 密钥');
                return;
            }
            if (/^Sessions\b/i.test(text)) {
                el.textContent = text.replace(/^Sessions/i, '会话');
                return;
            }
            if (/^Signed in\b/i.test(text)) {
                el.textContent = text.replace(/^Signed in/i, '登录于');
                return;
            }
            if (/^Expires\b/i.test(text)) {
                el.textContent = text.replace(/^Expires/i, '过期于');
                return;
            }
            const translated = getUITranslation(text, el);
            if (translated) {
                el.textContent = translated;
            }
        });

        queryAll(settingsRoot, '[role="option"], [role="listbox"] *, .choices__item, .choices__list *, .select2-results__option, .select2-selection__rendered, .ts-dropdown *, .ts-control *').forEach(el => {
            if (el.children.length > 0) return;
            const text = el.textContent.replace(/\s+/g, ' ').trim();
            if (!text) return;
            if (uiTranslations[text]) {
                el.textContent = uiTranslations[text];
            }
        });

        queryAll(settingsRoot, '.acc-danger p').forEach(el => {
            const text = el.textContent.replace(/\s+/g, ' ').trim();
            if (text === 'Permanently delete your account and all associated data. This action is completely irreversible — your account, favorites, comments, and settings will be permanently erased and cannot be recovered.') {
                el.innerHTML = '将永久删除你的账户及所有关联数据。此操作<b>完全不可逆</b>，你的账户、收藏、评论和设置都将被永久清除，且无法恢复。';
            }
        });

        queryAll(settingsRoot, '.key-card-dates > div').forEach(el => {
            const text = el.textContent.replace(/\s+/g, ' ').trim();
            if (/^Signed in\b/i.test(text)) {
                el.textContent = text.replace(/^Signed in/i, '登录于');
                return;
            }
            if (/^Expires\b/i.test(text)) {
                el.textContent = text.replace(/^Expires/i, '过期于');
            }
        });

        if (DB.data?.tag) {
            queryAll(settingsRoot, 'a.tag-name').forEach(el => {
                const href = el.getAttribute('href') || '';
                const ns = detectTagNamespaceFromHref(href);
                if (ns) {
                    translateTagElement(el, ns);
                }
            });
        }

        runContentTranslation(settingsRoot);
        UserSettingsBlacklistFilter.init(settingsRoot);
    }

    const ZH_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    });

    function formatAbsoluteDateTime(date) {
        return ZH_DATE_TIME_FORMATTER.format(date);
    }

    function formatRelativeDateTime(date) {
        const diffMs = Date.now() - date.getTime();
        const diffSeconds = Math.max(0, Math.floor(diffMs / 1000));
        const units = [
            { seconds: 365 * 24 * 60 * 60, label: '年' },
            { seconds: 30 * 24 * 60 * 60, label: '个月' },
            { seconds: 7 * 24 * 60 * 60, label: '周' },
            { seconds: 24 * 60 * 60, label: '天' },
            { seconds: 60 * 60, label: '小时' },
            { seconds: 60, label: '分钟' },
            { seconds: 1, label: '秒' }
        ];

        const parts = [];
        let remaining = diffSeconds;

        for (const unit of units) {
            if (parts.length >= 2) break;
            if (remaining < unit.seconds) continue;
            const value = Math.floor(remaining / unit.seconds);
            remaining -= value * unit.seconds;
            parts.push(`${value}${unit.label}`);
        }

        if (!parts.length) return '刚刚';
        return `${parts.join('')}前`;
    }

    function translateGalleryUploadTime(context) {
        if (!isGalleryDetailRoute()) return;
        const mode = Config.get('uploadTimeDisplayMode') || 'combined';
        const now = Date.now();
        queryAll(context, '#tags time, #info time, .tag-container time').forEach(t => {
            if (!t.dateTime || t.closest('#comments, .comment')) return;
            const lastAt = Number(t.dataset.nhTranslatedAt || 0);
            if (t.dataset.nhTranslatedTime === mode && now - lastAt < 60000) return;
            const date = new Date(t.dateTime);
            if (Number.isNaN(date.getTime())) return;

            if (mode === 'relative') {
                t.textContent = formatRelativeDateTime(date);
            } else if (mode === 'absolute') {
                t.textContent = formatAbsoluteDateTime(date);
            } else {
                const day = `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
                t.innerHTML = `${escapeHtml(formatRelativeDateTime(date))} <span style="opacity: 0.6">(${day})</span>`;
            }
            t.dataset.nhTranslatedTime = mode;
            t.dataset.nhTranslatedAt = String(now);
        });
    }

    function runUITranslation(context = document) {
        // 菜单净化独立于汉化，增量更新同样需要恢复被复用的推广行。
        hideNavbarPromotions(context);
        if (!Config.get('enableTranslation')) return;
        const loc = window.location.href;
        const indexNamespace = getIndexPageNamespace();

        if (indexNamespace) {
            restoreIndexPageState(context, indexNamespace);
        }

        queryAll(context, "li.desktop > a, ul.dropdown-menu > li > a, .menu-sign-in a, .menu-register a, .menu.right a, .community-btn, .community-panel a").forEach(item => {
            if (item.firstElementChild) {
                replaceDirectTextNodes(item, raw => {
                    const txt = raw.trim();
                    if (!txt) return raw;
                    const translated = mapMenu[txt] || uiTranslations[txt];
                    return translated ? raw.replace(txt, translated) : raw;
                });
                return;
            }
            const txt = item.textContent.trim();
            if (mapMenu[txt]) item.textContent = mapMenu[txt];
            else if (uiTranslations[txt]) item.textContent = uiTranslations[txt];
        });

        const sortTypes = queryAll(context, '.sort-type');
        sortTypes.forEach(div => {
            if (div.querySelector('a[data-month-added]')) return;
            const weekBtn = Array.from(div.querySelectorAll('a')).find(a => a.href.includes('popular-week'));
            if (weekBtn) {
                const monthBtn = weekBtn.cloneNode(true);
                monthBtn.href = monthBtn.href.replace('popular-week', 'popular-month');
                monthBtn.textContent = Config.get('enableTranslation') ? '本月' : 'month';
                monthBtn.setAttribute('data-month-added', 'true');
                if (window.location.search.includes('sort=popular-month')) {
                    div.querySelectorAll('a').forEach(a => a.classList.remove('current'));
                    monthBtn.classList.add('current');
                } else {
                    monthBtn.classList.remove('current');
                }
                weekBtn.after(monthBtn);
            }
        });

        translateGalleryUploadTime(context);

        queryAll(context, 'h2, .section > h3, #content > h1, .header-row > h1').forEach(header => {
            replaceDirectTextNodes(header, raw => {
                const txt = raw.trim();
                if (!txt) return raw;
                if (/([\d,]+)\s+results?/i.test(txt)) {
                    return raw.replace(/([\d,]+)\s+results?/i, '$1 个结果');
                }
                return uiTranslations[txt] ? raw.replace(txt, uiTranslations[txt]) : raw;
            });
        });

        queryAll(context, '.save-btn, dialog.save-dialog, form[action="/search/"] .ac-search-text, form[action="/search/"] .ac-op-desc').forEach(el => {
            if (el.matches('dialog')) translateTextNode(el);
            else {
                const txt = el.textContent.trim();
                if (uiTranslations[txt]) el.textContent = uiTranslations[txt];
            }
        });

        queryAll(context, '.ad-wrapper, .advertisement').forEach(ad => ad.classList.add(GALLERY_STATE_CLASSES.hidden));

        if (
            window.location.pathname === '/login'
            || loc.includes('/login/')
            || window.location.pathname === '/register'
            || loc.includes('/register/')
            || window.location.pathname === '/reset-password'
            || loc.includes('/reset/')
        ) {
            queryAll(context, 'label, button, .lead').forEach(el => translateTextNode(el));
            queryAll(context, 'input').forEach(inp => {
                const ph = inp.getAttribute('placeholder');
                if (ph && uiTranslations[ph]) inp.setAttribute('placeholder', uiTranslations[ph]);
            });
            queryAll(context, 'form + div a, .login-form a, .register-form a').forEach(a => translateTextNode(a));
            queryAll(context, '#content > div, #content p.lead').forEach(el => translateTextNode(el));
        }

        if (window.location.pathname === '/user/favorites' || loc.includes('/favorites/')) {
            const usernameEl = queryOne(context, '.username');
            const h1 = queryOne(context, '#content h1');
            if (usernameEl && h1 && h1.childNodes.length > 1) {
                h1.childNodes[1].textContent = ` ${usernameEl.textContent.trim()} 的收藏`;
            } else if (h1) {
                h1.textContent = h1.textContent.replace(/^(.+?)'s favorites\b/i, (_, username) => `${username} 的收藏`);
            }
            queryAll(context, '.remove-button, .remove-button > span').forEach(el => {
                 if (el.textContent.trim() === 'Remove') el.textContent = '取消收藏';
             });
        }

        if (loc.includes('/logout/')) {
            queryAll(context, '.container p, #content p').forEach(el => {
                if(el.textContent.includes('Are you sure you want to log out?')) {
                     el.textContent = '真的要注销吗？';
                }
            });

            queryAll(context, 'a').forEach(a => {
                if(a.textContent.toLowerCase().includes('take me back')) {
                     a.textContent = '不，回到之前的页面。';
                }
            });

             queryAll(context, 'button').forEach(btn => {
                if (btn.textContent.toLowerCase().includes('log out')) {
                    btn.childNodes.forEach(child => {
                        if (child.nodeType === Node.TEXT_NODE && child.nodeValue.trim().length > 0) {
                            child.nodeValue = ' 注销';
                        }
                    });
                }
            });
        }

        if ((loc.includes('/users/') && (loc.includes('/edit') || loc.includes('/delete'))) || loc.includes('/user/settings')) {
            queryAll(context, 'label, .btn').forEach(el => translateTextNode(el));
            queryAll(context, 'input').forEach(inp => {
                 const ph = inp.getAttribute('placeholder');
                 if (ph && uiTranslations[ph]) inp.setAttribute('placeholder', uiTranslations[ph]);
             });
            queryAll(context, 'button, .btn, a.btn, [role="button"]').forEach(el => {
                if (el.closest('.bl-row')) return;
                const text = el.textContent.replace(/\s+/g, ' ').trim();
                if (!text) return;
                if (/^Blacklist Tags\b/i.test(text)) {
                    el.textContent = text.replace(/^Blacklist Tags/i, '黑名单标签');
                    return;
                }
                if (/^API Keys\b/i.test(text)) {
                    el.textContent = text.replace(/^API Keys/i, 'API 密钥');
                    return;
                }
                if (/^Sessions\b/i.test(text)) {
                    el.textContent = text.replace(/^Sessions/i, '会话');
                    return;
                }
                if (uiTranslations[text]) {
                    el.textContent = uiTranslations[text];
                }
            });
            const msg = queryOne(context, '.message');
            if (msg && msg.textContent.includes('settings have been updated')) msg.textContent = '您的用户设置已更新';
            const deleteP = queryOne(context, 'p');
            if (deleteP && deleteP.textContent.includes('going to delete')) deleteP.innerHTML = '即将删除账户，<b>此操作无法撤销</b>。';
            translateUserSettingsPage(context);
        }

        if (window.location.pathname === '/user/delete') {
            queryAll(context, '#settings-container h2, #settings-container label, #settings-container a.btn, #settings-container button').forEach(el => {
                const text = el.textContent.replace(/\s+/g, ' ').trim();
                const translated = getUITranslation(text, el);
                if (translated) {
                    el.textContent = translated;
                }
            });
            queryAll(context, '#settings-container p').forEach(el => {
                const text = el.textContent.replace(/\s+/g, ' ').trim();
                if (text === "You're about to delete your account. This cannot be undone.") {
                    el.innerHTML = '你即将删除你的账户。此<b>操作无法撤销</b>。';
                }
            });
        }

        if (loc.includes('/users/') && !loc.includes('/edit')) {
             queryAll(context, '.user-info b').forEach(b => { if(b.textContent.includes('Member since')) b.textContent = '注册日期:'; });
             queryAll(context, '.user-info .fa-heart').forEach(i => { if(i.nextSibling) i.nextSibling.textContent = ' 收藏夹'; });
             queryAll(context, '.user-info .fa-cog').forEach(i => { if(i.nextSibling) i.nextSibling.textContent = ' 设置'; });
             queryAll(context, '.user-info .fa-ban').forEach(i => { if(i.nextSibling) i.nextSibling.textContent = ' 屏蔽的标签'; });

             const recentFav = queryOne(context, '#recent-favorites-container h2');
             if (recentFav && recentFav.childNodes[1]) recentFav.childNodes[1].textContent = ' 最近收藏';

             queryAll(context, '.fa-comments').forEach(i => {
                 if (i.parentNode.tagName === 'H2' || i.parentNode.tagName === 'H3') {
                     if (i.nextSibling && i.nextSibling.textContent.includes('Recent Comments')) {
                         i.nextSibling.textContent = ' 最近评论';
                     }
                 }
             });
        }

        if (loc.includes('/g/')) {
            const favSpan = queryOne(context, '#favorite .text')
                || queryOne(context, '#bigcontainer .buttons button .fa-heart')?.parentElement?.querySelector('span:not(.top):not(.nobold)');
            if (favSpan) {
                replaceDirectTextNodes(favSpan, raw => {
                    const txt = raw.trim();
                    if (txt === 'Favorite' || txt === 'Unfavorite') {
                        return raw.replace(txt, uiTranslations[txt]);
                    }
                    return raw;
                });
            }
            const downloadBtn = queryOne(context, '#download');
            if (downloadBtn) {
                replaceDirectTextNodes(downloadBtn, raw => {
                    const txt = raw.trim();
                    if (txt === 'Download') return raw.replace('Download', '下载 (种子)');
                    return raw;
                });
            }
            queryAll(context, '#bigcontainer .buttons .top').forEach(tip => {
                replaceDirectTextNodes(tip, raw => {
                    const txt = raw.trim();
                    return uiTranslations[txt] ? raw.replace(txt, uiTranslations[txt]) : raw;
                });
            });
            queryAll(context, '.ts-cta-text strong, .ts-cta-sub').forEach(el => {
                const txt = el.textContent.trim();
                if (uiTranslations[txt]) el.textContent = uiTranslations[txt];
            });
            queryAll(context, 'dialog.ext-dialog').forEach(dialog => translateTextNode(dialog));

            queryAll(context, '#show-all-images-button .text').forEach(el => el.textContent = '显示全部');
            queryAll(context, '#show-more-images-button .text').forEach(el => el.textContent = '显示更多');
            queryAll(context, '#related-container h2').forEach(el => el.textContent = '相似推荐');
            translateGalleryDetailMeta(context);

            const commentHeader = queryOne(context, '#comment-post-container h3');
            if (commentHeader && /Post a comment|New Comment/i.test(commentHeader.textContent)) {
                replaceDirectTextNodes(commentHeader, raw => {
                    return /Post a comment|New Comment/i.test(raw) ? ' 发布评论' : raw;
                });
            }
            const postBtn = queryOne(context, '#comment_form .btn');
            if (postBtn && /Comment|Post/i.test(postBtn.textContent)) postBtn.textContent = '评论';
            const commentInput = queryOne(context, '#comment_form textarea');
            if (commentInput && commentInput.getAttribute('placeholder') === 'If you ask for translations, you will die.') {
                commentInput.setAttribute('placeholder', '如果你敢在评论里求翻译，你就死定了。');
            }
            const commentLoginPrompt = queryOne(context, '#comment-post-container .row p');
            if (commentLoginPrompt && /to post a comment\./i.test(commentLoginPrompt.textContent)) {
                const links = queryAll(commentLoginPrompt, 'a');
                links.forEach(a => {
                    const t = a.textContent.trim();
                    if (t === 'Login') a.textContent = '登录';
                    else if (t === 'register') a.textContent = '注册';
                });
                replaceDirectTextNodes(commentLoginPrompt, raw => {
                    if (raw.trim() === 'or') return ' 或 ';
                    if (raw.includes('to post a comment')) return ' 后才能发表评论。';
                    return raw;
                });
            }
            queryAll(context, '#comments, #comments-container, .comment-container, .comments').forEach(container => {
                queryAll(container, 'p, .empty, .empty-comments, .placeholder').forEach(el => {
                    const text = el.textContent.replace(/\s+/g, ' ').trim();
                    if (text === 'No comments yet. Be the first to comment!') {
                        el.textContent = '还没有评论，来成为第一个评论的人吧！';
                    }
                });
            });
        }

        if (window.location.pathname === '/info' || loc.includes('/info/')) {
            translateInfoPage();
        }

        queryAll(context, '.fa-fire').forEach(i => {
            if (i.parentNode?.textContent?.includes('Popular')) {
                replaceDirectTextNodes(i.parentNode, raw => /Popular/i.test(raw) ? ' 当前热门' : raw);
            }
        });
        queryAll(context, '.fa-box-tissue').forEach(i => {
            if (i.parentNode?.textContent?.includes('New Uploads')) {
                replaceDirectTextNodes(i.parentNode, raw => /New Uploads/i.test(raw) ? ' 最新上传' : raw);
            }
        });

        queryAll(context, '.sort-type, .sort-type a, .sort-type span').forEach(el => translateTextNode(el));

        queryAll(context, '.container > h1, .container > h2').forEach(el => translateTextNode(el));
    }

    const TAG_NAME_SELECTOR = '.tag .name, a.tagchip .name';

    function getTagElementHref(element) {
        const link = element?.closest?.('a');
        return link ? (link.getAttribute('href') || link.href || '') : '';
    }

    function getTagElementRawName(element) {
        if (!element) return '';
        return deriveTagNameFromHref(getTagElementHref(element)) || element.textContent.trim();
    }

    // 先按名称精确匹配；href 推导的名称会把连字符变成空格（x-ray → "x ray"），再按 slug 反查词库原名。
    function lookupTagTranslation(rawName, dbNs, href = '') {
        const enName = rawName.toLowerCase();
        if (DB.data[dbNs]?.[enName]) return { cnName: DB.data[dbNs][enName], rawName };
        if (DB.data.tag?.[enName]) return { cnName: DB.data.tag[enName], rawName };
        if (specialTagValueTranslations[enName]) return { cnName: specialTagValueTranslations[enName], rawName };

        const slug = getTagSlugFromHref(href);
        for (const ns of [dbNs, 'tag']) {
            const key = DB.findKeyBySlug(ns, slug);
            if (key) return { cnName: DB.data[ns][key], rawName: key };
        }
        return null;
    }

    function translateTagElement(element, dbNs, rawNameOverride = '') {
        if (!element || element.dataset.nhTranslated) return;
        const href = getTagElementHref(element);
        const rawNameInput = String(rawNameOverride || getTagElementRawName(element)).trim();
        if (!rawNameInput) return;
        const match = lookupTagTranslation(rawNameInput, dbNs, href);
        if (!match) return;

        const { cnName, rawName } = match;
        element.dataset.nhTranslated = "true";
        element.dataset.nhRawHref = href;
        const mode = Config.get('translationMode');

        if (mode === 'original') {
            // No title attribute set, no hover translation
        } else {
            element.title = rawName;
            if (mode === 'clean') element.textContent = cnName;
            else if (mode === 'replace') element.innerHTML = `${escapeHtml(cnName)} <span class="nh-original-tag">${escapeHtml(rawName)}</span>`;
            else element.innerHTML = `${escapeHtml(rawName)} <span class="nh-translated-tag">${escapeHtml(cnName)}</span>`;
        }
        // 记录渲染结果，用于判断节点之后是否被站点改写。
        element.dataset.nhRendered = element.textContent;
    }

    // 链接未变且文本仍是本脚本写入的内容：翻译依然有效，无需还原重译。
    function isTagTranslationCurrent(element) {
        return element.dataset.nhRawHref === getTagElementHref(element)
            && element.dataset.nhRendered === element.textContent;
    }

    function getIndexPageNamespace(pathname = window.location.pathname) {
        if (pathname.startsWith('/tags')) return 'tag';
        if (pathname.startsWith('/artists')) return 'artist';
        if (pathname.startsWith('/characters')) return 'character';
        if (pathname.startsWith('/parodies')) return 'parody';
        if (pathname.startsWith('/groups')) return 'group';
        if (pathname.startsWith('/languages')) return 'language';
        return null;
    }

    function getIndexPageHeading(namespace) {
        const headingKeyMap = {
            tag: 'Tags',
            artist: 'Artists',
            character: 'Characters',
            parody: 'Parodies',
            group: 'Groups',
            language: 'Languages'
        };
        const key = headingKeyMap[namespace];
        if (!key) return null;
        return Config.get('enableTranslation') ? (uiTranslations[key] || key) : key;
    }

    function decodeTagSlug(rawValue) {
        if (!rawValue) return '';
        return decodeURIComponent(rawValue)
            .replace(/\+/g, ' ')
            .replace(/-/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    // 与站点标签 URL 的 slug 规则对齐（同 Django slugify）：去掉非 ASCII 单词字符，空白与连字符合并为 "-"。
    function slugifyTagName(name) {
        return String(name || '')
            .normalize('NFKD')
            .toLowerCase()
            .replace(/[^\w\s-]/g, '')
            .replace(/[-\s]+/g, '-')
            .replace(/^[-_]+|[-_]+$/g, '');
    }

    function getTagSlugFromHref(href) {
        if (!href) return '';
        try {
            const parts = new URL(href, window.location.origin).pathname.split('/').filter(Boolean);
            return parts.length >= 2 ? decodeURIComponent(parts[1]).toLowerCase() : '';
        } catch (error) {
            return '';
        }
    }

    function deriveTagNameFromHref(href, fallbackNs = null) {
        if (!href) return '';
        try {
            const url = new URL(href, window.location.origin);
            const parts = url.pathname.split('/').filter(Boolean);
            if (parts.length < 2) return '';
            const namespace = detectTagNamespaceFromHref(url.pathname, fallbackNs);
            if (!namespace) return '';
            return decodeTagSlug(parts[1]);
        } catch (error) {
            return '';
        }
    }

    function restoreIndexPageState(context = document, namespace = getIndexPageNamespace()) {
        if (!namespace) return;

        const heading = getIndexPageHeading(namespace);
        queryAll(context, '#content > h1').forEach(header => {
            if (heading) {
                header.textContent = heading;
            }
        });

        queryAll(context, TAG_NAME_SELECTOR).forEach(element => {
            // 未改写过的节点由站点维护文本，原样保留（slug 无法还原连字符等字符）。
            if (!element.dataset.nhTranslated) return;
            // 每次 DOM 变化都会走到这里；仍然有效的翻译不再“还原再重译”。
            if (isTagTranslationCurrent(element)) return;
            if (element.title) {
                // href 未变时 title 即原文；节点被复用到其它标签时才退回按 href 推导。
                const href = getTagElementHref(element);
                const original = element.dataset.nhRawHref === href
                    ? element.title
                    : deriveTagNameFromHref(href, namespace);
                if (!original) return;
                element.textContent = original;
            }
            element.removeAttribute('data-nh-translated');
            element.removeAttribute('data-nh-raw-href');
            element.removeAttribute('data-nh-rendered');
            element.removeAttribute('title');
        });
    }

    // 只改原生文本节点，保留图标、计数及相邻按钮的事件绑定。
    function translateBlacklistChip(chip, reset = false) {
        const name = queryOne(chip, '.name') || chip;
        const node = Array.from(name.childNodes).find(child => child.nodeType === Node.TEXT_NODE && child.data.trim());
        if (!node) return;
        const saved = name.dataset;
        const raw = node.data === saved.nhBlacklistRendered ? saved.nhBlacklistRaw : node.data;
        saved.nhBlacklistRaw = raw;
        const ns = UserSettingsBlacklistFilter.resolveChipType(chip.closest('.bl-row')) || 'tag';
        const cn = !reset && lookupTagTranslation(raw.trim(), ns)?.cnName;
        const mode = Config.get('translationMode');
        let label = raw;
        if (cn && mode !== 'original') {
            label = mode === 'clean' ? cn : mode === 'replace' ? `${cn} ${raw.trim()}` : `${raw.trim()} ${cn}`;
        }
        if (node.data !== label) node.data = label;
        saved.nhBlacklistRendered = label;
    }

    function resetTagTranslationState(context = document) {
        queryAll(context, '.bl-row .tagchip').forEach(chip => translateBlacklistChip(chip, true));
        queryAll(context, `:is(${TAG_NAME_SELECTOR}, a.tag-name)[data-nh-translated]`).forEach(element => {
            const original = element.getAttribute('title');
            if (original) {
                element.textContent = original;
            }
            element.removeAttribute('data-nh-translated');
            element.removeAttribute('data-nh-raw-href');
            element.removeAttribute('data-nh-rendered');
            element.removeAttribute('title');
        });
    }

    function runContentTranslation(context = document) {
        if (!Config.get('enableTranslation') || !DB.data.tag) return;

        const globalNs = getIndexPageNamespace();
        if (globalNs) {
            restoreIndexPageState(context, globalNs);
        }

        const processContainer = (container) => {
            const headerText = typeof getTagContainerHeader === 'function' ? getTagContainerHeader(container) : '';
            const mappedNs = mapTagHeaders[headerText];
            const ns = (mappedNs && mappedNs !== 'pages') ? mappedNs : detectTagNamespaceFromText(headerText || container.textContent);
            container.querySelectorAll(`.tags ${TAG_NAME_SELECTOR}`).forEach(el => translateTagElement(el, ns));
        };
        if (context.classList && context.classList.contains('tag-container')) processContainer(context);
        else queryAll(context, '.tag-container').forEach(processContainer);

        const processTag = (el) => {
            if (el.closest('.bl-row')) return;
            const link = el.closest('a');
            const href = link ? (link.getAttribute('href') || '') : '';
            const ns = detectTagNamespaceFromHref(href, globalNs);
            translateTagElement(el, ns, deriveTagNameFromHref(href, ns));
        };
        queryAll(context, TAG_NAME_SELECTOR).forEach(processTag);

        if (window.location.pathname.startsWith('/user/settings')) {
            queryAll(context, '.bl-row .tagchip').forEach(chip => translateBlacklistChip(chip));
            queryAll(context, 'a.tag-name').forEach(el => {
                const href = el.getAttribute('href') || '';
                const ns = detectTagNamespaceFromHref(href);
                if (ns) {
                    translateTagElement(el, ns, deriveTagNameFromHref(href, ns));
                }
            });
        }

        const titleSpan = queryOne(context, 'span.name');
        if (titleSpan && !titleSpan.closest('.bl-row') && !titleSpan.dataset.nhTranslated && DB.data.tag[titleSpan.textContent.toLowerCase()]) {
            translateTagElement(titleSpan, 'tag');
        }
    }

    function getGalleryNodes(context = document) {
        const unique = new Set();
        const collect = (node) => {
            if (!node) return;
            if (node.classList && node.classList.contains('gallery')) {
                unique.add(node);
            }
            if (node.querySelectorAll) {
                node.querySelectorAll(GALLERY_SELECTORS.gallery).forEach(gallery => unique.add(gallery));
            }
        };

        if (Array.isArray(context) || context instanceof Set) {
            Array.from(context).forEach(collect);
        } else {
            collect(context);
        }

        return Array.from(unique);
    }

    function setGalleryClass(gallery, name, enabled) {
        if (gallery.classList.contains(name) !== enabled) gallery.classList.toggle(name, enabled);
    }

    function galleryUIText(key, zh, en) {
        const translated = getUIText(key);
        return translated && translated !== key ? translated : getSettingsLanguage() === 'en' ? en : zh;
    }

    function galleryButton(className, label, action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = className;
        button.textContent = label;
        button.onclick = event => {
            event.preventDefault();
            event.stopPropagation();
            action();
        };
        return button;
    }

    // 这两个独立键不在启动预读列表内。GM4 首次读取也走带版本保护的 refreshValues，
    // 点击时先更新本页，再由 GMCompat 在写入队列内基于最新数据重复执行纯更新。
    function createGalleryStore(key, parse, onChange) {
        let value = parse(undefined);
        let lastRaw, ready, pending;
        const decode = raw => parse(typeof raw === 'string' ? JSON.parse(raw) : raw);
        function applyRaw(raw, notify = true) {
            if (raw === lastRaw) return;
            const previous = value;
            try {
                value = decode(raw);
            } catch {
                console.warn('[nHentai Pro] Invalid gallery data', key);
                return;
            }
            lastRaw = raw;
            if (notify) onChange(previous);
        }
        function read(notify = true) {
            const raw = GMCompat.getValue(key);
            if (!GMCompat.hasReadError(key)) applyRaw(raw, notify);
        }
        function init() {
            if (ready) return ready;
            GMCompat.watchValues([key], read);
            read(false);
            // watchValues 的 focus 兜底仅刷新 GM4，同步管理器需主动读。
            window.addEventListener('focus', () => {
                if (GMCompat.capabilities.storage === 'sync') read();
            });
            ready = GMCompat.refreshValues([key]);
            return ready;
        }
        async function snapshot() {
            await init();
            // 等待本键已排队的提交。没有监听器的管理器也必须导出实际存储值。
            let latest;
            do {
                latest = pending;
                await latest;
                await GMCompat.refreshValues([key]);
            } while (latest !== pending);
            const raw = GMCompat.getValue(key);
            if (GMCompat.hasReadError(key)) throw new Error('Gallery store read failed');
            applyRaw(raw);
            return decode(raw);
        }
        async function update(edit) {
            init();
            pending = GMCompat.updateValue(key, raw => {
                const next = edit(decode(raw));
                return next === undefined ? undefined : JSON.stringify(next);
            }, { optimistic: true });
            const ok = await pending;
            if (!ok) {
                await GMCompat.refreshValues([key]);
                showToast(getUIText('storage_write_failed'), { type: 'error' });
            }
            // GMCompat 已撤回本次预演。即使回读失败，仍可用已提交的值或失败前的快照。
            applyRaw(GMCompat.getValue(key));
            return ok;
        }
        return { init, update, snapshot, get: () => value };
    }

    const SiteBlacklist = {
        tagSet: new Set(),
        invalidatedBlacklistIds: new WeakMap(),
        syncTimer: null,
        syncAttempts: 0,
        maxSyncAttempts: 12,
        hasSyncedOnce: false,
        syncPromise: null,
        hookedOptions: null,
        patchedArray: null,

        getApp() {
            return window._n_app ?? window.n ?? null;
        },

        applyCurrentBlacklistState() {
            this.apply(document);
            refreshDetailQuickBlacklistButtons(document);
        },

        replaceTagSet(nextSet) {
            let changed = nextSet.size !== this.tagSet.size;
            if (!changed) {
                for (const tagId of nextSet) {
                    if (!this.tagSet.has(tagId)) {
                        changed = true;
                        break;
                    }
                }
            }

            const firstSync = !this.hasSyncedOnce;
            this.hasSyncedOnce = true;
            this.tagSet = nextSet;
            // 不在这里回写页面：来源是页面时回写会触发 blacklisted_tags setter → syncFromPage → 无限递归。
            return changed || firstSync;
        },

        syncFromPage() {
            const app = this.getApp();
            const rawList = app?.options?.blacklisted_tags;
            if (!Array.isArray(rawList) || (!rawList.length && !isUserLoggedIn() && !hasGuestNavigation())) {
                return false;
            }

            const nextSet = new Set(
                rawList
                    .map(tagId => Number(tagId))
                    .filter(tagId => Number.isFinite(tagId) && tagId > 0)
            );
            return this.replaceTagSet(nextSet);
        },

        async syncFromApi() {
            try {
                const data = await requestNhentaiApiJson(API_ENDPOINTS.blacklistIds, {
                    method: 'GET'
                });
                const rawList = Array.isArray(data)
                    ? data
                    : (Array.isArray(data?.ids)
                        ? data.ids
                        : (Array.isArray(data?.result) ? data.result : null));
                if (!Array.isArray(rawList)) {
                    return false;
                }
                const nextSet = new Set(
                    rawList
                        .map(tagId => Number(tagId))
                        .filter(tagId => Number.isFinite(tagId) && tagId > 0)
                );
                const changed = this.replaceTagSet(nextSet);
                // API 是页面之外的来源，需要同步回页面；随后的 setter → syncFromPage 读到同一集合，不会再回写。
                syncBlacklistAppOptions(nextSet);
                return changed;
            } catch (error) {
                return false;
            }
        },

        applyDiff(added = [], removed = []) {
            const nextSet = new Set(this.tagSet);
            added.forEach(tagId => {
                const normalized = Number(tagId);
                if (Number.isFinite(normalized) && normalized > 0) {
                    nextSet.add(normalized);
                }
            });
            removed.forEach(tagId => {
                const normalized = Number(tagId);
                if (Number.isFinite(normalized) && normalized > 0) {
                    nextSet.delete(normalized);
                }
            });
            this.hasSyncedOnce = true;
            this.tagSet = nextSet;
            syncBlacklistAppOptions(nextSet);
            if (added.length || removed.length) this.apply(document, removed.length > 0);
        },

        patchBlacklistArray(arrayRef) {
            if (!Array.isArray(arrayRef) || this.patchedArray === arrayRef) return;
            const methods = ['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse'];
            methods.forEach(methodName => {
                const original = arrayRef[methodName];
                if (typeof original !== 'function' || original.__nhPatched) return;
                const wrapped = (...args) => {
                    const result = original.apply(arrayRef, args);
                    const changed = this.syncFromPage();
                    if (changed) this.applyCurrentBlacklistState();
                    return result;
                };
                wrapped.__nhPatched = true;
                arrayRef[methodName] = wrapped;
            });
            this.patchedArray = arrayRef;
        },

        hookAppOptions() {
            const app = this.getApp();
            const options = app?.options;
            if (!options || this.hookedOptions === options) {
                this.patchBlacklistArray(options?.blacklisted_tags);
                return;
            }

            const descriptor = Object.getOwnPropertyDescriptor(options, 'blacklisted_tags');
            if (descriptor && descriptor.configurable === false) {
                this.hookedOptions = options;
                this.patchBlacklistArray(options.blacklisted_tags);
                return;
            }

            let currentValue = options.blacklisted_tags;
            Object.defineProperty(options, 'blacklisted_tags', {
                configurable: true,
                enumerable: true,
                get: () => currentValue,
                set: (nextValue) => {
                    currentValue = nextValue;
                    this.patchBlacklistArray(currentValue);
                    const changed = this.syncFromPage();
                    if (changed) this.applyCurrentBlacklistState();
                }
            });
            this.hookedOptions = options;
            this.patchBlacklistArray(currentValue);
        },

        parseGalleryTags(gallery) {
            const rawTags = gallery?.dataset?.tags || gallery?.getAttribute?.('data-tags') || '';
            const rawMetaTags = gallery?.dataset?.nhTagIds || '';
            const source = `${rawTags} ${rawMetaTags}`.trim();
            if (!source) return [];
            return source
                .split(/\s+/)
                .map(tagId => Number(tagId))
                .filter(tagId => Number.isFinite(tagId) && tagId > 0);
        },

        isBlacklistedGallery(gallery, tags) {
            if (!Config.get('enableFullBlacklistHide')) return false;
            if (gallery?.dataset?.nhBlacklisted === 'true') return true;
            if (!this.tagSet.size) return false;
            return (tags ?? this.parseGalleryTags(gallery)).some(tagId => this.tagSet.has(tagId));
        },

        applyToGallery(gallery, invalidateBlacklist = false, session = currentPageSession()) {
            if (!gallery) return;
            const meta = syncGalleryNodeMetaState(gallery, session);
            let tags;
            // 列表缓存刷新时也可能写回旧标记。同一卡片以最新标签集合为准，节点复用后重新采信元数据。
            if (invalidateBlacklist || this.invalidatedBlacklistIds.has(gallery)) {
                const id = getGalleryNodeId(gallery);
                if (invalidateBlacklist) this.invalidatedBlacklistIds.set(gallery, id);
                if (this.invalidatedBlacklistIds.get(gallery) === id) {
                    tags = this.parseGalleryTags(gallery);
                    // 空标签表示尚未取得元数据，不能据此解除原站的屏蔽。
                    if (tags.length) delete gallery.dataset.nhBlacklisted;
                } else this.invalidatedBlacklistIds.delete(gallery);
            }
            const blocked = this.isBlacklistedGallery(gallery, tags);
            if (tags?.length && !tags.some(tagId => this.tagSet.has(tagId))) {
                if (gallery.dataset.nhUnblacklisted !== '1') gallery.dataset.nhUnblacklisted = '1';
            } else if (gallery.dataset.nhUnblacklisted !== undefined) {
                delete gallery.dataset.nhUnblacklisted;
            }
            setGalleryClass(gallery, GALLERY_STATE_CLASSES.blacklisted, blocked);
            if (blocked || gallery.dataset.nhBlacklisted !== undefined || gallery.dataset.nhUnblacklisted !== undefined) {
                const generation = String(session.generation);
                if (gallery.dataset.nhBlacklistGen !== generation) gallery.dataset.nhBlacklistGen = generation;
            } else if (gallery.dataset.nhBlacklistGen !== undefined) {
                delete gallery.dataset.nhBlacklistGen;
            }
            return meta;
        },

        syncHideClass() {
            const enabled = Boolean(Config.get('enableFullBlacklistHide'));
            document.documentElement.classList.toggle('nh-full-blacklist-hide', enabled);
        },

        apply(context = document, invalidateBlacklist = false) {
            this.syncHideClass();
            applyGalleryVisibility(getGalleryNodes(context), Config.get('langFilter'), invalidateBlacklist);
        },

        sync() {
            if (this.syncPromise) return this.syncPromise;
            if (this.hasSyncedOnce || !isUserLoggedIn()) return Promise.resolve();
            this.hookAppOptions();
            this.syncPromise = (async () => {
                if (!this.syncFromPage()) await this.syncFromApi();
                this.apply(document);
            })().finally(() => { this.syncPromise = null; });
            return this.syncPromise;
        },

        scheduleSync(delay = 300) {
            if (this.syncTimer) return;
            this.syncTimer = setTimeout(async () => {
                const session = currentPageSession();
                this.syncTimer = null;
                const remaining = getApiCooldownMs();
                if (remaining > 0 && !this.hasSyncedOnce && !session.guest) {
                    this.scheduleSync(remaining);
                    return;
                }
                this.syncAttempts += 1;
                this.hookAppOptions();
                if (!this.hasSyncedOnce && session.loggedIn && !session.conflict && !session.accountMismatch) {
                    await this.sync();
                    if (this.hasSyncedOnce) void refreshDetailQuickBlacklistButtons(document);
                }

                if (!this.hasSyncedOnce && !hasGuestNavigation() && this.syncAttempts < this.maxSyncAttempts) {
                    this.scheduleSync(Math.min(1800, delay + 200));
                }
            }, delay);
        },

        init() {
            this.syncHideClass();
            this.syncAttempts = 0;
            this.hasSyncedOnce = false;
            this.hookedOptions = null;
            this.patchedArray = null;
            this.hookAppOptions();
            this.scheduleSync(120);
        }
    };

    // 关闭页数角标后，已有的列表预取可能只更新本地缓存，不产生 DOM 变更。
    // 在列表归一化入口旁听这一批结果，保留原返回值，不触发请求或预取。
    function observeGalleryListEntries(onEntries) {
        const remember = rememberGalleryListEntries;
        rememberGalleryListEntries = entries => {
            const normalized = remember(entries);
            onEntries(normalized);
            return normalized;
        };
    }

    const GalleryRuntimeBridge = {
        isPassiveNetworkPaused() {
            return typeof GalleryFilters !== 'undefined' && GalleryFilters.isPassiveNetworkPaused();
        }
    };

    // 观察器、延时检查、resize 和滚动兜底共用这一入口。只在筛选条首次挂载时接入，
    // 点击哨兵仍由 InfiniteScroll 自己处理，包括 429 退避和手动重试。
    function guardGalleryAutoRefill(isSuppressed) {
        if (typeof InfiniteScroll === 'undefined') return;
        const activated = InfiniteScroll.hasUserScrollActivation;
        InfiniteScroll.hasUserScrollActivation = function () {
            return !isSuppressed() && activated.call(this);
        };
    }

    function mountGalleryControls() {
        // 启动、路由和增量刷新共用此入口，离开详情页时也要解绑旧节点。
        if (typeof DetailExplore !== 'undefined') DetailExplore.refresh?.(document);
        if (typeof GalleryBlocklist === 'undefined' && typeof GalleryFilters === 'undefined') return;
        const active = document.querySelector(GALLERY_SELECTORS.listContainer)
            || document.querySelector(GALLERY_SELECTORS.gallery) || isGalleryDetailRoute();
        if (active && typeof filtersCss !== 'undefined' && !document.getElementById('nh-filters-style')) {
            const style = document.createElement('style');
            style.id = 'nh-filters-style';
            style.textContent = filtersCss;
            document.head.appendChild(style);
        }
        if (typeof GalleryBlocklist !== 'undefined') GalleryBlocklist.mountDetail?.();
        if (typeof GalleryFilters !== 'undefined') GalleryFilters.mount();
    }

    function applyGalleryVisibility(galleries, langIds = Config.get('langFilter'), invalidateBlacklist = false) {
        const showAllLangs = !langIds?.length || langIds.length === 3;
        const blocks = typeof GalleryBlocklist !== 'undefined' && GalleryBlocklist;
        const filters = typeof GalleryFilters !== 'undefined' && GalleryFilters;
        const progress = filters && filters.progress();
        // 一次同步遍历共用会话，避免逐卡重扫整份导航。
        const session = galleries.length ? currentPageSession() : null;
        galleries.forEach(gallery => {
            const meta = SiteBlacklist.applyToGallery(gallery, invalidateBlacklist, session);
            const id = getGalleryNodeId(gallery);
            const blocked = blocks && blocks.apply(gallery, id, meta);
            const filtered = filters && filters.apply(gallery, id, meta, progress);
            if ((blocked || filtered) && !gallery.classList.contains(GALLERY_STATE_CLASSES.hidden)) {
                filters?.suppressAutoRefill?.(gallery);
            }
            const language = !showAllLangs && !resolveGalleryLanguageMatch(gallery, langIds);
            // 账号屏蔽独立保留。其余原因只写一次，预取和空页判断共享最终结果。
            setGalleryClass(gallery, GALLERY_STATE_CLASSES.hidden, blocked || filtered || language);
        });
        if (filters) filters.updateCounts(galleries);
    }

    function runLanguageFilter(context = document, langIds = Config.get('langFilter')) {
        mountGalleryControls();
        applyGalleryVisibility(getGalleryNodes(context), langIds);
    }

    function refreshGalleryEnhancements(
        context = document,
        { translate = false, metaData = NhentaiUserscriptBridge.getData() } = {}
    ) {
        GalleryMeta.refresh(context, metaData);
        mountGalleryControls();
        const galleries = getGalleryNodes(context);
        if (!galleries.length) {
            if (translate) runContentTranslation(context);
            return;
        }
        applyGalleryVisibility(galleries);
        galleries.forEach(initPreviewUI);
        applyReadingProgressBadges(galleries);
        if (translate) runContentTranslation(context);
    }

    function resetSingleGalleryEnhancementState(gallery) {
        if (!gallery) return;

        disposeGalleryPreview(gallery);
        // 重用节点时保留已有隐藏状态，避免观察器下一批刷新前闪现被屏蔽作品。
        delete gallery.dataset.nhUnblacklisted;
        gallery.classList.remove(GALLERY_STATE_CLASSES.previewing);
        delete gallery.dataset.init;
        delete gallery.dataset.gid;
        delete gallery.dataset.tagsLoaded;
        delete gallery.dataset.nhTagIds;
        delete gallery.dataset.nhBlacklisted;
        delete gallery.dataset.nhThumbOrigin;

        const cover = gallery.querySelector(GALLERY_SELECTORS.coverLink);
        if (cover) {
            delete cover.dataset.pageProcessed;
            queryAll(cover, '.nh-page-number, .nh-read-progress, .inline-preview-ui').forEach(node => node.remove());
        }
        queryAll(gallery, '.nh-page-number').forEach(node => {
            if (node.parentElement !== cover) node.remove();
        });
    }

    function resetGalleryEnhancementState(context = document) {
        const galleries = getGalleryNodes(context);
        resetPreviewSessions();
        galleries.forEach(gallery => {
            resetSingleGalleryEnhancementState(gallery);
        });
    }

    const OBSERVED_GALLERY_CLASS_IGNORES = new Set([
        'downloaded',
        'uncensored'
    ]);

    function normalizeObservedGalleryClassName(className = '') {
        return String(className)
            .split(/\s+/)
            .filter(token => (
                token
                && token !== GALLERY_STATE_CLASSES.previewing
                && !token.startsWith('nh-')
                && !token.startsWith('nhentai-helper-')
                && !OBSERVED_GALLERY_CLASS_IGNORES.has(token)
            ))
            .sort()
            .join(' ');
    }

    let routeRefreshGeneration = 0;
    let routeRefreshTimers = [];
    let userscriptRouteUnsubscribe = null;
    let routeWatcherIntervalId = 0;

    function clearScheduledRouteRefresh() {
        routeRefreshTimers.forEach(timer => clearTimeout(timer));
        routeRefreshTimers = [];
    }

    function runRouteRefreshPass(generation, { resetGalleryState = false } = {}) {
        if (generation !== routeRefreshGeneration) return;
        if (resetGalleryState) {
            resetGalleryEnhancementState(document);
            resetTagTranslationState(document);
        }
        refreshNavbarUI();
        runUITranslation(document);
        void refreshDetailQuickBlacklistButtons(document);
        refreshGalleryEnhancements(document, { translate: true });
        InfiniteScroll.init();
        ReadingMode.refresh();
    }

    function scheduleRouteRefresh({ source = 'fallback' } = {}) {
        routeRefreshGeneration += 1;
        const generation = routeRefreshGeneration;
        clearScheduledRouteRefresh();

        const passes = source === 'userscript'
            ? [
                { delay: 0, resetGalleryState: true },
                { delay: 220, resetGalleryState: false }
            ]
            : [
                { delay: 0, resetGalleryState: true },
                { delay: 300, resetGalleryState: false },
                { delay: 1200, resetGalleryState: false }
            ];

        routeRefreshTimers = passes.map(pass => setTimeout(() => {
            runRouteRefreshPass(generation, pass);
        }, pass.delay));
    }

    function syncRouteRefreshFromUserscript(data = NhentaiUserscriptBridge.getData()) {
        const pageName = NhentaiUserscriptBridge.getCurrentPageName(data);
        if (!pageName) return;
        if (isRouteRefreshSuppressed()) return;
        const nextUrl = location.href;
        if (nextUrl === lastObservedUrl) return;
        syncObservedUrl(nextUrl);
        scheduleRouteRefresh({ source: 'userscript' });
    }

    function handlePotentialRouteChange() {
        if (location.href === lastObservedUrl) return;
        if (isRouteRefreshSuppressed()) {
            syncObservedUrl(location.href);
            return;
        }
        syncObservedUrl(location.href);
        scheduleRouteRefresh();
    }

    function initRouteWatcher() {
        const wrapHistoryMethod = (methodName) => {
            const original = history[methodName];
            if (typeof original !== 'function' || original.__nhWrapped) return;

            const wrapped = function(...args) {
                const result = original.apply(this, args);
                handlePotentialRouteChange();
                return result;
            };
            wrapped.__nhWrapped = true;
            history[methodName] = wrapped;
        };

        wrapHistoryMethod('pushState');
        wrapHistoryMethod('replaceState');
        window.addEventListener('popstate', handlePotentialRouteChange);
        if (!routeWatcherIntervalId) {
            const hasUserscriptUpdate = Boolean(NhentaiUserscriptBridge.getApi()?.onUpdate);
            routeWatcherIntervalId = setInterval(handlePotentialRouteChange, hasUserscriptUpdate ? 1200 : 400);
        }
        if (!userscriptRouteUnsubscribe) {
            userscriptRouteUnsubscribe = NhentaiUserscriptBridge.onUpdate((data) => {
                syncRouteRefreshFromUserscript(data);
            });
        }
    }

    // ===== 6. 无限滚动与路由同步 =====
    let lastObservedUrl = location.href;
    let suppressRouteRefreshUntil = 0;
    let suppressedRouteUrl = '';

    function normalizeRouteUrl(url = location.href) {
        try {
            const parsed = new URL(url, location.origin);
            return `${parsed.pathname}${parsed.search}`;
        } catch (error) {
            return String(url || '');
        }
    }

    function suppressRouteRefresh(duration = 1500, routeUrl = location.href) {
        suppressRouteRefreshUntil = Date.now() + duration;
        suppressedRouteUrl = normalizeRouteUrl(routeUrl);
    }

    function isRouteRefreshSuppressed(url = location.href) {
        if (Date.now() >= suppressRouteRefreshUntil) return false;
        return normalizeRouteUrl(url) === suppressedRouteUrl;
    }

    function syncObservedUrl(url = location.href) {
        // 路由刷新会合并多次导航，离开时立即作废旧标记，避免快速往返漏判。
        const route = normalizeRouteUrl(url);
        if (route !== InfiniteScroll.deferredRouteSyncFromUrl) InfiniteScroll.deferredRouteSyncFromUrl = '';
        if (route !== suppressedRouteUrl) suppressRouteRefreshUntil = 0;
        lastObservedUrl = url;
    }

    function recordInfiniteScrollDebug(key, value) {
        if (typeof Diagnostics === 'undefined') return;
        Diagnostics.recordInfiniteScrollDebug?.(key, value);
    }

    function getInfiniteScrollDebug() {
        if (typeof Diagnostics === 'undefined') return {};
        return Diagnostics.getInfiniteScrollDebug?.() || {};
    }

    function resetInfiniteScrollDebug() {
        if (typeof Diagnostics === 'undefined') return;
        Diagnostics.resetInfiniteScrollDebug?.();
    }

    const InfiniteScroll = {
        observer: null,
        sentinel: null,
        scrollHandler: null,
        userscriptPaginationUnsubscribe: null,
        nextUrl: '',
        status: 'idle',
        loading: false,
        pendingRequestUrl: '',
        pendingRequestToken: '',
        lastLoadedPageUrl: '',
        lastSyncedRouteUrl: '',
        deferredRouteSyncFromUrl: '',
        userScrolledSinceInit: false,
        inputIntentSinceInit: false,
        visibilityCheckTimers: [],
        nextUrlRecoveryTimers: [],
        paginationRecoveryAttempts: 0,
        lastAttemptAt: 0,
        currentListKey: '',
        basePageNumber: 0,
        originRouteUrl: '',
        loadedUrls: new Set(),
        wheelHandler: null,
        touchHandler: null,
        retryTimer: null,
        failureStatus: 0,
        accountError: '',
        middleClickHandler: null,
        generation: 0,
        requestSerial: 0,
        // 连续失败达到上限后停止自动重试，改为点击哨兵手动重试。
        maxAutoRetries: 3,
        retryBaseDelayMs: 1200,
        consecutiveErrors: 0,
        retryNotBefore: 0,
        manualRetryRequired: false,
        // 语言筛选/黑名单把整页都隐藏时哨兵一直可见，连续空页达到上限后暂停自动加载。
        maxConsecutiveEmptyPages: 5,
        consecutiveEmptyPages: 0,
        pausedForEmptyPages: false,
        offscreenObserver: null,
        tagIdBySlugCache: new Map(),

        isListPage() {
            if (!Config.get('enableInfiniteScroll')) return false;
            if (/^\/g\/\d+/.test(location.pathname)) return false;
            return Boolean(document.querySelector(GALLERY_SELECTORS.gallery));
        },

        getContentRoot() {
            const root = document.getElementById('content');
            return root?.querySelector(':scope > div.container > .gallery-grid')?.parentElement || root;
        },

        getListKey() {
            const url = new URL(location.href);
            url.searchParams.delete('page');
            return `${url.pathname}?${url.searchParams.toString()}`;
        },

        getCurrentRouteUrl() {
            return `${location.pathname}${location.search}`;
        },

        markActivationSource(source = '') {
            if (!source) return;
            recordInfiniteScrollDebug('lastActivationSource', source);
        },

        recordResetReason(reason = '') {
            if (!reason) return;
            recordInfiniteScrollDebug('lastResetReason', reason);
        },

        getTailPagination(root = document) {
            if (!root) return null;

            const directChildren = Array.from(root.children || []);
            for (let index = directChildren.length - 1; index >= 0; index--) {
                const node = directChildren[index];
                if (node?.matches?.(GALLERY_SELECTORS.pagination)) {
                    return node;
                }
            }

            const paginations = queryAll(root, GALLERY_SELECTORS.pagination);
            return paginations.length ? paginations[paginations.length - 1] : null;
        },

        getNextUrl(root = document) {
            const pagination = this.getTailPagination(root);
            const nextLink = pagination?.querySelector?.('a.next') || null;
            const href = nextLink?.getAttribute?.('href') ?? nextLink?.href;
            return getSameOriginUrl(href, location.href)?.href || '';
        },

        deriveImplicitNextUrl() {
            const isHome = location.pathname === '/' && !new URL(location.href).searchParams.has('page');
            if (!isHome) return '';
            return `${location.origin}/?page=2`;
        },

        deriveUserscriptNextUrl(pagination = null) {
            const pageInfo = pagination || NhentaiUserscriptBridge.getData()?.pagination || null;
            const currentPage = Number(pageInfo?.page || 0);
            const totalPages = Number(pageInfo?.numPages || 0);
            if (!Number.isFinite(currentPage) || !Number.isFinite(totalPages) || currentPage <= 0 || totalPages <= 0) {
                return '';
            }
            if (currentPage >= totalPages) return '';
            return NhentaiUserscriptBridge.buildPageUrl(currentPage + 1);
        },

        syncNextUrlFromDom(root = this.getContentRoot(), { preserveWhenMissing = false, source = 'dom' } = {}) {
            const domNextUrl = this.getNextUrl(root);
            const hasApiAppendedPages = this.hasAppendedPageNodes(root) && Boolean(this.lastLoadedPageUrl);
            const nextUrl = domNextUrl
                || (hasApiAppendedPages ? '' : (this.deriveUserscriptNextUrl() || this.deriveImplicitNextUrl()));
            recordInfiniteScrollDebug('lastNextUrlSyncSource', `${source}:${nextUrl ? 'hit' : 'miss'}${!nextUrl && preserveWhenMissing ? ':preserved' : ''}`);
            if (nextUrl || !preserveWhenMissing) {
                this.nextUrl = nextUrl;
            }
            return this.nextUrl;
        },

        syncNextUrlFromUserscriptPagination(pagination = null) {
            if (!this.isListPage()) return;
            if (this.hasAppendedPageNodes() && this.lastLoadedPageUrl) {
                const loadedPage = this.getPageNumberFromUrl(this.lastLoadedPageUrl);
                const bridgePage = Number(pagination?.page || 0);
                if (loadedPage > bridgePage) return;
            }
            const nextUrl = this.deriveUserscriptNextUrl(pagination);
            if (!nextUrl && this.hasNextPage()) return;
            this.nextUrl = nextUrl;
            if (!this.isLoadingState()) {
                this.syncStatusByNextUrl();
            } else {
                this.updateSentinelState();
            }
        },

        hasUserScrollActivation() {
            if (this.hasReadingOverlay()) return false;
            if (this.userScrolledSinceInit || this.inputIntentSinceInit || window.scrollY > 8) return true;
            // 过滤后首屏可能没有滚动条。无操作时最多补五页，出现滚动条后等待用户继续。
            const root = document.scrollingElement || document.documentElement;
            return root?.scrollHeight > 0 && root.scrollHeight <= window.innerHeight + 1
                && this.loadedUrls.size < this.maxConsecutiveEmptyPages;
        },

        clearScheduledVisibilityChecks() {
            this.visibilityCheckTimers.forEach(timer => clearTimeout(timer));
            this.visibilityCheckTimers = [];
        },

        clearScheduledNextUrlRecovery() {
            this.nextUrlRecoveryTimers.forEach(timer => clearTimeout(timer));
            this.nextUrlRecoveryTimers = [];
        },

        resetPaginationRecovery() {
            this.paginationRecoveryAttempts = 0;
        },

        scheduleVisibilityChecks() {
            this.clearScheduledVisibilityChecks();
            const delays = [120, 360, 900];
            this.visibilityCheckTimers = delays.map(delay => setTimeout(() => {
                this.checkSentinelVisibility(`visibility-${delay}`);
            }, delay));
        },

        recoverNextUrlFromDom() {
            if (this.isLoadingState() || !this.isListPage()) return false;
            const contentRoot = this.getContentRoot();
            if (!contentRoot) return false;
            const nextUrl = this.syncNextUrlFromDom(contentRoot, { preserveWhenMissing: false, source: 'recovery-window' });
            if (!nextUrl) return false;
            this.ensureSentinel(contentRoot);
            this.syncStatusByNextUrl();
            this.ensureFallbackListener();
            this.observe();
            return true;
        },

        scheduleNextUrlRecoveryChecks() {
            this.clearScheduledNextUrlRecovery();
            const delays = [120, 360, 900, 1600];
            const generation = this.generation;
            this.nextUrlRecoveryTimers = delays.map(delay => setTimeout(() => {
                if (generation !== this.generation) return;
                const recovered = this.recoverNextUrlFromDom();
                if (recovered) {
                    this.clearScheduledNextUrlRecovery();
                }
            }, delay));
        },

        hasNextPage() {
            return Boolean(this.nextUrl);
        },

        isLoadingState() {
            return this.status === 'loading';
        },

        nextGeneration() {
            this.generation += 1;
            this.requestSerial = 0;
            this.pendingRequestToken = '';
            return this.generation;
        },

        createRequestToken() {
            const token = `${this.generation}:${++this.requestSerial}`;
            this.pendingRequestToken = token;
            return token;
        },

        isRequestTokenActive(token) {
            return Boolean(token) && token === this.pendingRequestToken;
        },

        setStatus(status, { sentinelState = '' } = {}) {
            this.status = status;
            this.loading = status === 'loading';
            if (status !== 'loading') {
                this.pendingRequestUrl = '';
                this.pendingRequestToken = '';
            }
            this.updateSentinelState(sentinelState);
        },

        syncStatusByNextUrl({ sentinelState = '' } = {}) {
            if (this.hasNextPage() && (this.manualRetryRequired || Date.now() < this.retryNotBefore)) {
                this.setStatus('error');
                return;
            }
            this.setStatus(this.hasNextPage() ? 'idle' : 'done', { sentinelState });
        },

        getStats() {
            const isListPage = this.isListPage();
            const contentRoot = this.getContentRoot();
            const sentinelText = this.sentinel?.textContent?.replace(/\s+/g, ' ').trim() || '';
            return {
                isListPage,
                currentRouteUrl: this.getCurrentRouteUrl(),
                currentListKey: this.currentListKey || (isListPage ? this.getListKey() : ''),
                nextUrl: this.nextUrl || '',
                pendingRequestUrl: this.pendingRequestUrl || '',
                pendingRequestToken: this.pendingRequestToken || '',
                lastLoadedPageUrl: this.lastLoadedPageUrl || '',
                lastSyncedRouteUrl: this.lastSyncedRouteUrl,
                deferredRouteSyncFromUrl: this.deferredRouteSyncFromUrl,
                status: this.status,
                loading: this.loading,
                userScrolledSinceInit: this.userScrolledSinceInit,
                inputIntentSinceInit: this.inputIntentSinceInit,
                loadedUrlCount: this.loadedUrls.size,
                sentinelPresent: Boolean(this.sentinel && this.sentinel.isConnected),
                sentinelText,
                basePageNumber: this.basePageNumber,
                originRouteUrl: this.originRouteUrl || '',
                paginationRecoveryAttempts: this.paginationRecoveryAttempts,
                hasPaginationContext: Boolean(this.getTailPagination(contentRoot)),
                hasAppendedPageNodes: this.hasAppendedPageNodes(contentRoot),
                ...getInfiniteScrollDebug(),
                generation: this.generation
            };
        },

        getPageNumberFromUrl(url = location.href) {
            try {
                const parsedUrl = new URL(url, location.origin);
                const page = Number(parsedUrl.searchParams.get('page') || '1');
                return Number.isFinite(page) && page > 0 ? page : 1;
            } catch (error) {
                return 1;
            }
        },

        getPageMarkerText(pageNumber) {
            return getUIText('infinite_page_marker').replace('{page}', String(Number(pageNumber) || 1));
        },

        createPageMarker(pageNumber) {
            const marker = document.createElement('div');
            marker.className = 'nh-scroll-page-marker';
            marker.dataset.pageNumber = String(pageNumber);
            marker.textContent = this.getPageMarkerText(pageNumber);
            return marker;
        },

        markInfiniteAppended(node) {
            if (!node) return node;
            node.dataset.nhInfiniteAppended = '1';
            return node;
        },

        hasAppendedPageNodes(contentRoot = this.getContentRoot()) {
            return Boolean(queryOne(contentRoot, '[data-nh-infinite-appended="1"]'));
        },

        removeAppendedPageNodes(contentRoot = this.getContentRoot()) {
            if (!contentRoot) return;
            queryAll(contentRoot, '[data-nh-infinite-appended="1"]').forEach(node => node.remove());
        },

        removeExistingPagination(contentRoot) {
            queryAll(contentRoot, GALLERY_SELECTORS.pagination).forEach(pagination => pagination.remove());
            const sentinel = contentRoot.querySelector('#nh-infinite-sentinel');
            sentinel?.remove();
        },

        clearPageMarkers(contentRoot = this.getContentRoot()) {
            if (!contentRoot) return;
            queryAll(contentRoot, '.nh-scroll-page-marker').forEach(marker => marker.remove());
        },

        ensureInitialPageMarker(contentRoot) {
            const firstContainer = queryOne(contentRoot, GALLERY_SELECTORS.listContainer);
            if (!firstContainer) return;
            const pageNumber = this.getPageNumberFromUrl(location.href);
            const isImplicitHomePageOne = location.pathname === '/' && !new URL(location.href).searchParams.has('page') && pageNumber === 1;
            if (isImplicitHomePageOne) return;
            const existingMarker = firstContainer.previousElementSibling;
            if (existingMarker?.classList?.contains('nh-scroll-page-marker')) {
                existingMarker.dataset.pageNumber = String(pageNumber);
                existingMarker.textContent = this.getPageMarkerText(pageNumber);
                return;
            }
            firstContainer.before(this.createPageMarker(pageNumber));
        },

        ensureSentinel(contentRoot) {
            if (!this.sentinel || !this.sentinel.isConnected) {
                this.sentinel = document.createElement('button');
                this.sentinel.type = 'button';
                this.sentinel.id = 'nh-infinite-sentinel';
                this.sentinel.addEventListener('click', () => this.handleSentinelClick());
            }
            contentRoot.appendChild(this.sentinel);
            this.updateSentinelState();
        },

        resetRetryState() {
            clearTimeout(this.retryTimer);
            this.retryTimer = null;
            this.failureStatus = 0;
            this.accountError = '';
            this.consecutiveErrors = 0;
            this.retryNotBefore = 0;
            this.manualRetryRequired = false;
        },

        resetEmptyPageState() {
            this.consecutiveEmptyPages = 0;
            this.pausedForEmptyPages = false;
        },

        scheduleRetry() {
            clearTimeout(this.retryTimer);
            if (!this.sentinel) return;
            const generation = this.generation;
            const delay = Math.max(0, this.retryNotBefore - Date.now());
            this.retryTimer = setTimeout(() => {
                if (generation !== this.generation || !this.sentinel?.isConnected || this.isLoadingState()) return;
                if (this.pauseForRateLimit()) return;
                this.syncStatusByNextUrl();
                if (!this.manualRetryRequired && this.hasNextPage()) this.observe();
            }, this.failureStatus === 429 ? Math.min(1000, delay + 20) : delay + 20);
        },

        pauseForRateLimit() {
            const shared = GalleryMeta.getRateLimitRemainingMs?.() || 0;
            const now = Date.now();
            if (!shared && !(this.failureStatus === 429 && this.retryNotBefore > now)) return false;
            this.failureStatus = 429;
            this.retryNotBefore = Math.max(this.retryNotBefore, now + shared);
            this.setStatus('error');
            this.disconnectObserver();
            this.scheduleRetry();
            return true;
        },

        isAutoLoadPaused(manual) {
            return !manual && typeof GalleryRuntimeBridge !== 'undefined' && GalleryRuntimeBridge.isPassiveNetworkPaused?.();
        },

        assertCanFetch(session, manual) {
            assertPageSession(session);
            if (this.isAutoLoadPaused(manual)) {
                throw Object.assign(new Error('Automatic pagination paused'), { paused: true });
            }
            if (GalleryMeta.getRateLimitRemainingMs?.() > 0) {
                throw Object.assign(new Error('Pagination cooldown'), { cooldown: true });
            }
        },

        // 就绪时也可直接点击。手动重试同样遵守服务端退避。
        handleSentinelClick() {
            if (this.isLoadingState() || !this.hasNextPage() || this.hasReadingOverlay()) return;
            if (this.pauseForRateLimit()) return;
            this.resetRetryState();
            this.resetEmptyPageState();
            this.lastAttemptAt = 0;
            this.markActivationSource('sentinel-click');
            this.inputIntentSinceInit = true;
            this.syncStatusByNextUrl();
            return this.loadNextPage({ manual: true });
        },

        updateSentinelState(state = '') {
            if (!this.sentinel) return;
            this.sentinel.classList.remove('is-loading', 'is-error', 'is-done', 'is-actionable');

            const seconds = Math.ceil((this.retryNotBefore - Date.now()) / 1000);
            const limited = this.failureStatus === 429 && seconds > 0;
            let key = 'infinite_ready';
            if (state === 'syncing') {
                key = 'infinite_sync';
            } else if (state === 'error' || this.status === 'error') {
                if (limited) key = 'infinite_limited';
                else if ([401, 403].includes(this.failureStatus)) key = 'infinite_auth';
                else key = this.manualRetryRequired ? 'infinite_error_manual' : 'infinite_error';
                this.sentinel.classList.add('is-error');
            } else if (state === 'loading' || this.isLoadingState()) {
                key = 'infinite_loading';
                this.sentinel.classList.add('is-loading');
            } else if (state === 'done' || this.status === 'done' || !this.hasNextPage()) {
                key = 'infinite_done';
                this.sentinel.classList.add('is-done');
            } else if (this.pausedForEmptyPages) {
                key = 'infinite_paused_empty';
            }
            this.sentinel.disabled = limited || this.isLoadingState() || !this.hasNextPage() || state === 'syncing';
            if (!this.sentinel.disabled) this.sentinel.classList.add('is-actionable');
            this.sentinel.textContent = (!limited && this.accountError) || getUIText(key)
                .replace('{count}', String(this.consecutiveEmptyPages))
                .replace('{seconds}', String(seconds));
        },

        // 离视口很远的已加载分页跳过渲染；进入视口附近前恢复，避免 paint containment 裁掉悬停浮层。
        observeOffscreenPage(container) {
            if (!container || typeof IntersectionObserver !== 'function') return;
            if (!window.CSS?.supports?.('content-visibility', 'auto')) return;
            if (!this.offscreenObserver) {
                this.offscreenObserver = new IntersectionObserver(entries => {
                    entries.forEach(entry => {
                        entry.target.classList.toggle('nh-offscreen-page', !entry.isIntersecting);
                    });
                }, { rootMargin: '1500px 0px' });
            }
            this.offscreenObserver.observe(container);
        },

        disconnectObserver() {
            if (this.observer) {
                this.observer.disconnect();
            }
        },

        setLoading(loading, state = '') {
            this.setStatus(loading ? 'loading' : 'idle', { sentinelState: state });
        },

        observe() {
            if (!this.sentinel || !this.hasNextPage()) return;
            if (!this.observer) {
                this.observer = new IntersectionObserver(entries => {
                    if (entries.some(entry => entry.isIntersecting) && this.hasUserScrollActivation()) {
                        this.markActivationSource('observer');
                        this.loadNextPage();
                    }
                }, { rootMargin: '300px 0px' });
            }
            this.disconnectObserver();
            this.observer.observe(this.sentinel);
            this.checkSentinelVisibility('observe-initial');
            this.scheduleVisibilityChecks();
        },

        ensureFallbackListener() {
            if (!this.scrollHandler) {
                this.scrollHandler = debounce(() => {
                    if (window.scrollY > 8) {
                        this.userScrolledSinceInit = true;
                        this.markActivationSource('scroll');
                    }
                    this.checkSentinelVisibility('scroll');
                }, 80);
                window.addEventListener('scroll', this.scrollHandler, { passive: true });
                window.addEventListener('resize', this.scrollHandler, { passive: true });
            }
            if (!this.wheelHandler) {
                this.wheelHandler = (event) => {
                    if (event.deltaY <= 0 || this.hasReadingOverlay()) return;
                    this.inputIntentSinceInit = true;
                    this.markActivationSource('wheel');
                    this.checkSentinelVisibility('wheel');
                };
                window.addEventListener('wheel', this.wheelHandler, { passive: true });
            }
            if (!this.touchHandler) {
                let startY = null;
                this.touchHandler = event => {
                    if (this.hasReadingOverlay() || event.touches.length !== 1) {
                        startY = null;
                        return;
                    }
                    const y = event.touches[0].clientY;
                    if (event.type === 'touchstart') startY = y;
                    else if (startY !== null && startY - y >= 16) {
                        startY = null;
                        this.inputIntentSinceInit = true;
                        this.checkSentinelVisibility('touch');
                    }
                };
                window.addEventListener('touchstart', this.touchHandler, { passive: true });
                window.addEventListener('touchmove', this.touchHandler, { passive: true });
            }
            if (!this.middleClickHandler) {
                this.middleClickHandler = (event) => {
                    if (event.button !== 1) return;
                    this.inputIntentSinceInit = true;
                    this.markActivationSource('middle-click');
                    this.scheduleVisibilityChecks();
                    this.checkSentinelVisibility('middle-click');
                };
                window.addEventListener('mousedown', this.middleClickHandler, { passive: true });
            }
        },

        checkSentinelVisibility(source = 'manual-check') {
            if (!this.sentinel || !this.hasNextPage() || this.isLoadingState() || !this.hasUserScrollActivation()) return;
            if (this.pauseForRateLimit() || Date.now() < this.retryNotBefore) return;
            const rect = this.sentinel.getBoundingClientRect();
            if (rect.top <= window.innerHeight + 520) {
                this.markActivationSource(source);
                this.loadNextPage();
            }
        },

        cleanup(options) {
            this.userscriptPaginationUnsubscribe?.();
            this.userscriptPaginationUnsubscribe = null;
            this.cleanupList(options);
        },

        // 分页订阅跨列表复用，切页只释放本次列表的资源。
        cleanupList({ keepLoadedUrls = false } = {}) {
            const contentRoot = this.getContentRoot();
            this.nextGeneration();
            this.disconnectObserver();
            if (this.observer) {
                this.observer = null;
            }
            if (this.scrollHandler) {
                window.removeEventListener('scroll', this.scrollHandler);
                window.removeEventListener('resize', this.scrollHandler);
                this.scrollHandler = null;
            }
            if (this.wheelHandler) {
                window.removeEventListener('wheel', this.wheelHandler);
                this.wheelHandler = null;
            }
            if (this.touchHandler) {
                window.removeEventListener('touchstart', this.touchHandler);
                window.removeEventListener('touchmove', this.touchHandler);
                this.touchHandler = null;
            }
            if (this.middleClickHandler) {
                window.removeEventListener('mousedown', this.middleClickHandler);
                this.middleClickHandler = null;
            }
            if (this.sentinel?.isConnected) {
                this.sentinel.remove();
            }
            this.sentinel = null;
            if (this.offscreenObserver) {
                this.offscreenObserver.disconnect();
                this.offscreenObserver = null;
            }
            this.resetRetryState();
            this.resetEmptyPageState();
            if (contentRoot) {
                this.removeAppendedPageNodes(contentRoot);
                this.clearPageMarkers(contentRoot);
            }
            this.clearScheduledVisibilityChecks();
            this.clearScheduledNextUrlRecovery();
            this.status = 'idle';
            this.loading = false;
            this.pendingRequestUrl = '';
            this.pendingRequestToken = '';
            this.lastLoadedPageUrl = '';
            this.lastSyncedRouteUrl = '';
            this.deferredRouteSyncFromUrl = '';
            this.userScrolledSinceInit = false;
            this.inputIntentSinceInit = false;
            this.nextUrl = '';
            this.lastAttemptAt = 0;
            this.currentListKey = '';
            this.basePageNumber = 0;
            this.originRouteUrl = '';
            this.resetPaginationRecovery();
            resetInfiniteScrollDebug();
            if (!keepLoadedUrls) {
                this.loadedUrls.clear();
            }
        },

        safeThumbnail(src, base = location.href) {
            if (typeof src !== 'string' || !src.trim()) return '';
            try {
                const url = new URL(src, base);
                if (url.username || url.password || !/^https?:$/.test(url.protocol)) return '';
                return url.origin === location.origin || /^https:\/\/t[1-4]?\.nhentai\.net$/.test(url.origin)
                    ? url.href : '';
            } catch {
                return '';
            }
        },

        rebuildPagination(source, base) {
            const pagination = document.createElement('section');
            pagination.className = 'pagination';
            const current = this.getPageNumberFromUrl(base.href);
            for (const link of queryAll(source, 'a[href]')) {
                const url = getSameOriginUrl(link.getAttribute('href'), base.href);
                if (!url || url.pathname !== base.pathname) continue;
                const value = url.searchParams.get('page') ?? '1';
                const page = Number(value);
                if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(page) || page === current) continue;
                // 仅复用页码；列表路径和其它查询参数全部来自已校验的请求。
                const anchor = document.createElement('a');
                anchor.href = NhentaiUserscriptBridge.buildPageUrl(page, base.href);
                anchor.textContent = String(page);
                if (link.classList.contains('next') && page > current) anchor.className = 'next';
                else if (link.classList.contains('previous') && page < current) anchor.className = 'previous';
                else anchor.className = 'page';
                pagination.appendChild(anchor);
            }
            return pagination.childElementCount ? pagination : null;
        },

        parseNextPageDocument(htmlText, base) {
            // template 的内容保持惰性。只读取原始属性，不采用返回文档的 base，也不移植任何节点。
            const template = document.createElement('template');
            template.innerHTML = htmlText;
            const source = queryOne(template.content, GALLERY_SELECTORS.listContainer);
            const entries = [];
            for (const card of queryAll(source, GALLERY_SELECTORS.gallery)) {
                const id = getGalleryNodeId(card);
                if (!id) continue;
                const img = queryOne(card.querySelector(GALLERY_SELECTORS.coverLink), 'img');
                const entry = {
                    id,
                    english_title: queryOne(card, '.caption')?.textContent?.trim() || img?.getAttribute('alt') || '',
                    thumbnail: this.safeThumbnail(img?.getAttribute('data-src'), base.href)
                        || this.safeThumbnail(img?.getAttribute('src'), base.href),
                    languages: Object.values(LANG_CLASS_MAP).flat().filter(name => card.classList.contains(name))
                };
                const tags = card.getAttribute('data-tags');
                if (tags && /^\s*\d+(?:\s+\d+)*\s*$/.test(tags)) {
                    entry.tag_ids = normalizeGalleryTagIds({ tag_ids: tags.trim().split(/\s+/) });
                }
                if (card.classList.contains('blacklisted')) entry.blacklisted = true;
                entries.push(entry);
            }
            const pagination = this.rebuildPagination(queryOne(template.content, GALLERY_SELECTORS.pagination), base);
            return { entries, pagination };
        },

        async resolveApiTagId(namespace, slug, requestToken, beforeFetch) {
            const key = `${namespace}:${slug}`;
            if (this.tagIdBySlugCache.has(key)) return this.tagIdBySlugCache.get(key);
            const currentTag = NhentaiUserscriptBridge.getCurrentTag();
            if (
                currentTag
                && String(currentTag.type || '') === String(namespace)
                && String(currentTag.slug || '') === String(slug)
                && Number(currentTag.id) > 0
            ) {
                const tagId = Number(currentTag.id);
                this.tagIdBySlugCache.set(key, tagId);
                return tagId;
            }
            const payload = await requestNhentaiApiJson(`/api/v2/tags/${encodeURIComponent(namespace)}/${encodeURIComponent(slug)}`, {
                method: 'GET', beforeFetch
            });
            if (!this.isRequestTokenActive(requestToken)) return 0;
            const tagId = Number(payload?.id || payload?.result?.id || payload?.data?.id || 0);
            if (tagId > 0) {
                this.tagIdBySlugCache.set(key, tagId);
                return tagId;
            }
            return 0;
        },

        createRemoveFavoriteButton(gallery, id) {
            const session = currentPageSession();
            const { accountEpoch } = session;
            const ownerId = session.ownerId || session.siteId;
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'remove-button nh-unfavorite';
            button.title = getUIText('unfavorite');
            button.setAttribute('aria-label', button.title);
            button.textContent = '×';
            button.onclick = async event => {
                event.preventDefault();
                event.stopPropagation();
                if (button.disabled) return;
                button.disabled = true;
                const owner = currentPageSession();
                try {
                    let state;
                    if (typeof FavoriteService !== 'undefined') {
                        state = await FavoriteService.remove(id, accountEpoch, ownerId);
                    } else {
                        if (owner.accountEpoch !== accountEpoch) throw Object.assign(new Error('Account changed'), { accountChanged: true });
                        const userId = await verifyPageSessionOwner(owner, { ownerId });
                        state = await requestFavoriteState(id, 'DELETE', owner, () => assertAccountOwner(owner, userId, ownerId));
                    }
                    if (state === 'unfavorited' && currentPageSession() === owner) gallery.remove();
                } catch (error) {
                    if (error.status === 401) expirePageSession(owner);
                    const message = error.accountChanged || error.accountMismatch
                        ? accountErrorText(error) : getApiFailureText('unfavorite', error.status);
                    showToast(message, { type: 'error' });
                } finally {
                    button.disabled = false;
                }
            };
            return button;
        },

        buildGalleryListContainerFromEntries(entries, pathname = location.pathname) {
            const isSearchGrid = /^\/search\/?$/.test(pathname) || Boolean(queryOne(this.getContentRoot(), '.gallery-grid'));
            const container = document.createElement('div');
            container.className = isSearchGrid ? 'gallery-grid' : 'container index-container';

            entries.forEach(entry => {
                const id = String(entry?.id || '');
                if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) return;
                const tagIds = Array.isArray(entry.tag_ids)
                    ? entry.tag_ids.map(tid => Number(tid)).filter(tid => Number.isFinite(tid) && tid > 0)
                    : [];

                const gallery = document.createElement('div');
                gallery.className = 'gallery';
                if (Array.isArray(entry.languages)) {
                    for (const name of Object.values(LANG_CLASS_MAP).flat()) {
                        if (entry.languages.includes(name)) gallery.classList.add(name);
                    }
                }
                if (tagIds.includes(Number(LANG_IDS.CHINESE))) gallery.classList.add('lang-cn');
                if (tagIds.includes(Number(LANG_IDS.ENGLISH))) gallery.classList.add('lang-gb');
                if (tagIds.includes(Number(LANG_IDS.JAPANESE))) gallery.classList.add('lang-jp');
                if (tagIds.length) gallery.dataset.nhTagIds = tagIds.join(' ');
                if (entry.blacklisted === true) gallery.dataset.nhBlacklisted = 'true';

                const cover = document.createElement('a');
                cover.className = 'cover';
                cover.href = new URL('/g/' + id + '/', window.location.origin).href;
                const tw = Number(entry.thumbnail_width) || 0;
                const th = Number(entry.thumbnail_height) || 0;
                const paddingRatio = (tw > 0 && th > 0) ? ((th / tw) * 100).toFixed(2).replace(/\.00$/, '') : '140';
                cover.style.padding = `0 0 ${paddingRatio}%`;

                const title = String(entry.english_title || entry.japanese_title || '');
                const img = document.createElement('img');
                img.loading = 'lazy';
                img.className = 'lazyload';
                img.alt = title;
                const thumbPath = typeof entry.thumbnail === 'string' ? entry.thumbnail : (entry.thumbnail?.path || '');
                const thumbSrc = this.safeThumbnail(buildThumbCandidateUrls(thumbPath)[0]);
                if (thumbSrc) img.src = thumbSrc;

                const caption = document.createElement('div');
                caption.className = 'caption';
                caption.textContent = title;

                cover.appendChild(img);
                cover.appendChild(caption);
                gallery.appendChild(cover);
                if (/^\/user\/favorites\/?$/.test(pathname)) {
                    gallery.appendChild(this.createRemoveFavoriteButton(gallery, id));
                }
                container.appendChild(gallery);
            });

            return container;
        },

        async fetchNextPageViaApi(requestUrl, requestToken, session = currentPageSession(), manual = false) {
            const parsed = new URL(requestUrl, location.origin);
            const pathname = parsed.pathname;
            const page = this.getPageNumberFromUrl(requestUrl);
            const sort = parsed.searchParams.get('sort') || 'date';
            let endpoint = '';
            const beforeFetch = () => {
                this.assertCanFetch(session, manual);
                if (requestToken && !this.isRequestTokenActive(requestToken)) throw new Error('Stale pagination request');
            };
            beforeFetch();
            const privateFavorites = /^\/user\/favorites\/?$/.test(pathname);

            if (pathname === '/') {
                endpoint = `/api/v2/galleries?page=${page}`;
            } else if (/^\/search\/?$/.test(pathname)) {
                const query = parsed.searchParams.get('q') || '';
                endpoint = `/api/v2/search?query=${encodeURIComponent(query)}&sort=${encodeURIComponent(sort)}&page=${page}`;
            } else if (privateFavorites) {
                const query = parsed.searchParams.get('q') || '';
                endpoint = `/api/v2/favorites?q=${encodeURIComponent(query)}&sort=${encodeURIComponent(sort)}&page=${page}`;
            } else {
                const nsMatch = pathname.match(/^\/(tag|artist|group|parody|character|language|category)\/([^/]+)\/?$/);
                if (!nsMatch) return null;
                const tagId = await this.resolveApiTagId(nsMatch[1], decodeURIComponent(nsMatch[2]), requestToken, beforeFetch);
                if (!tagId || !this.isRequestTokenActive(requestToken)) return null;
                endpoint = `/api/v2/galleries/tagged?tag_id=${tagId}&sort=${encodeURIComponent(sort)}&page=${page}`;
            }

            const payload = privateFavorites
                ? await requestPrivateFavoritesPage(endpoint, session, { beforeFetch })
                : await requestNhentaiApiJson(endpoint, { method: 'GET', beforeFetch });
            assertPageSession(session);
            const entries = Array.isArray(payload?.result)
                ? payload.result
                : (Array.isArray(payload?.galleries) ? payload.galleries : []);
            if (!entries.length) return null;

            const numPages = Number(payload?.num_pages || 0);
            const nextPageUrl = (Number.isFinite(numPages) && numPages > page)
                ? NhentaiUserscriptBridge.buildPageUrl(page + 1, requestUrl)
                : '';

            return {
                nextPageUrl,
                entries
            };
        },

        appendLoadedPage(contentRoot, entries, pagination, pageNumber, pathname, session = currentPageSession()) {
            assertPageSession(session);
            const container = this.buildGalleryListContainerFromEntries(entries, pathname);
            if (!container.childElementCount) throw new Error('No valid galleries in pagination response');
            assertPageSession(session);
            rememberGalleryListEntries(entries);
            assertPageSession(session);
            this.removeExistingPagination(contentRoot);
            const shouldWrapSearchGrid = container.matches?.('.gallery-grid') && !contentRoot.matches('.container');
            const pageMarker = this.markInfiniteAppended(this.createPageMarker(pageNumber));

            if (shouldWrapSearchGrid) {
                const wrapper = this.markInfiniteAppended(document.createElement('div'));
                wrapper.className = 'container';
                wrapper.appendChild(pageMarker);
                this.markInfiniteAppended(container);
                wrapper.appendChild(container);
                contentRoot.appendChild(wrapper);
            } else {
                contentRoot.appendChild(pageMarker);
                this.markInfiniteAppended(container);
                contentRoot.appendChild(container);
            }
            if (pagination) {
                this.markInfiniteAppended(pagination);
                contentRoot.appendChild(pagination);
                runUITranslation(pagination);
            }
            this.ensureSentinel(contentRoot);
            refreshGalleryEnhancements(container, {
                translate: true,
                metaData: { galleries: entries }
            });
            this.observeOffscreenPage(container);
            this.trackEmptyPage(container);
        },

        trackEmptyPage(container) {
            const galleries = queryAll(container, GALLERY_SELECTORS.gallery);
            // offsetParent 为 null 表示被语言筛选或黑名单隐藏（display: none）。
            const hasVisibleGallery = galleries.some(gallery => gallery.offsetParent !== null);
            if (hasVisibleGallery) {
                this.resetEmptyPageState();
                return;
            }
            this.consecutiveEmptyPages += 1;
            if (this.consecutiveEmptyPages >= this.maxConsecutiveEmptyPages) {
                this.pausedForEmptyPages = true;
            }
        },

        hasReadingOverlay() {
            return OverlayScrollLock.isLocked()
                || !!document.getElementById('nh-preview-modal')
                || !!document.getElementById('nh-settings-overlay') || ReadingMode.isOpen();
        },

        syncRouteAfterAppend(requestUrl, initialUrl) {
            if (location.href !== initialUrl) {
                this.deferredRouteSyncFromUrl = '';
                return;
            }
            if (this.hasReadingOverlay()) {
                this.deferredRouteSyncFromUrl = normalizeRouteUrl(initialUrl);
                return;
            }
            suppressRouteRefresh(2200, requestUrl);
            // 保留站点原有 history state，避免后退时 URL 已变化但路由状态丢失。
            history.replaceState(history.state, '', requestUrl);
            if (typeof GalleryBlocklist !== 'undefined') GalleryBlocklist.syncRoute?.();
            this.deferredRouteSyncFromUrl = '';
            this.lastSyncedRouteUrl = normalizeRouteUrl(requestUrl);
            syncObservedUrl(requestUrl);
        },

        finishLoadWithObserver() {
            this.syncStatusByNextUrl();
            this.clearScheduledNextUrlRecovery();
            if (this.hasNextPage()) {
                this.observe();
            } else {
                this.disconnectObserver();
            }
        },

        handleLoadError(error) {
            this.clearScheduledVisibilityChecks();
            this.clearScheduledNextUrlRecovery();
            if (error.cooldown && this.pauseForRateLimit()) return;
            this.consecutiveErrors += 1;
            this.failureStatus = error?.status || 0;
            this.accountError = error.accountMismatch || error.accountChanged ? accountErrorText(error) : '';
            if (this.accountError) showToast(this.accountError, { type: 'error' });
            if (this.failureStatus === 429 && !error.rateLimitNoted) GalleryMeta.noteRateLimit(error.headers, 429);
            const backoff = this.failureStatus === 429 ? GalleryMeta.getRateLimitRemainingMs() : 0;
            const now = Date.now();
            const auth = !!this.accountError || [401, 403].includes(this.failureStatus);
            this.manualRetryRequired = auth || this.consecutiveErrors >= this.maxAutoRetries;
            const retryDelay = auth ? 0 : backoff || this.retryBaseDelayMs * (2 ** (this.consecutiveErrors - 1));
            this.retryNotBefore = now + retryDelay;
            this.setStatus('error');
            this.disconnectObserver();
            clearTimeout(this.retryTimer);
            if (!auth) this.scheduleRetry();
        },

        handleDuplicateNextUrl(contentRoot, requestUrl) {
            const syncedNextUrl = this.syncNextUrlFromDom(contentRoot, {
                preserveWhenMissing: false,
                source: 'duplicate-next-url'
            });

            if (syncedNextUrl && syncedNextUrl !== requestUrl && !this.loadedUrls.has(syncedNextUrl)) {
                this.syncStatusByNextUrl();
                this.observe();
                return;
            }

            if (syncedNextUrl === requestUrl) {
                this.nextUrl = '';
                this.setStatus('idle', { sentinelState: 'syncing' });
                this.disconnectObserver();
                this.scheduleNextUrlRecoveryChecks();
                return;
            }

            this.nextUrl = '';
            this.setStatus('done');
            this.disconnectObserver();
        },

        resetForList(contentRoot, listKey, nextUrl) {
            this.cleanupList();
            this.currentListKey = listKey;
            this.basePageNumber = this.getPageNumberFromUrl(location.href);
            this.originRouteUrl = this.getCurrentRouteUrl();
            this.lastSyncedRouteUrl = this.originRouteUrl;
            this.removeAppendedPageNodes(contentRoot);
            this.clearPageMarkers(contentRoot);
            this.nextUrl = nextUrl || '';
            this.syncNextUrlFromDom(contentRoot, { preserveWhenMissing: false, source: 'reset-for-list' });
            this.ensureInitialPageMarker(contentRoot);
        },

        buildInitContext(contentRoot = this.getContentRoot()) {
            const listKey = this.getListKey();
            const tailPagination = this.getTailPagination(contentRoot);
            const nextUrl = this.getNextUrl(contentRoot) || this.deriveUserscriptNextUrl() || this.deriveImplicitNextUrl();
            const currentRouteUrl = this.getCurrentRouteUrl();
            const hasAppendedNodes = this.hasAppendedPageNodes(contentRoot);
            // API 追加后可能已移除分页控件，末页也要保留已有分页上下文。
            const hasPaginationContext = Boolean(tailPagination || nextUrl
                || (hasAppendedNodes && this.lastLoadedPageUrl && this.currentListKey === listKey));
            const normalizedLastLoadedPageUrl = this.lastLoadedPageUrl ? normalizeRouteUrl(this.lastLoadedPageUrl) : '';
            return {
                contentRoot,
                listKey,
                tailPagination,
                nextUrl,
                currentRouteUrl,
                hasAppendedNodes,
                hasPaginationContext,
                normalizedLastLoadedPageUrl
            };
        },

        sameContextSync(context) {
            this.recordResetReason('same_context_sync');
            this.syncNextUrlFromDom(context.contentRoot, { preserveWhenMissing: true, source: 'same-context-sync' });
            this.ensureFallbackListener();
            this.ensureSentinel(context.contentRoot);
            if (!this.isLoadingState()) {
                this.syncStatusByNextUrl();
            } else {
                this.updateSentinelState();
            }
            if (this.isLoadingState()) return;
            if (this.hasNextPage()) this.observe();
            else this.disconnectObserver();
        },

        sameContextReset(context, reason = 'same_context_reset') {
            this.recordResetReason(reason);
            this.resetForList(context.contentRoot, context.listKey, context.nextUrl);
            this.ensureFallbackListener();
            this.ensureSentinel(context.contentRoot);
            if (!this.hasNextPage()) {
                this.setStatus('idle', { sentinelState: 'syncing' });
                this.scheduleNextUrlRecoveryChecks();
                return;
            }
            this.syncStatusByNextUrl();
            this.observe();
        },

        newContextReset(context) {
            this.recordResetReason('new_context_reset');
            this.resetForList(context.contentRoot, context.listKey, context.nextUrl);
            this.ensureFallbackListener();
            this.ensureSentinel(context.contentRoot);
            if (!this.hasNextPage()) {
                this.setStatus('idle', { sentinelState: 'syncing' });
                this.scheduleNextUrlRecoveryChecks();
                return;
            }
            this.syncStatusByNextUrl();
            this.observe();
        },

        async loadNextPage({ manual = false } = {}) {
            if (this.isLoadingState() || !this.hasNextPage() || this.hasReadingOverlay()) return;
            if (this.pauseForRateLimit()) return;
            if (this.isAutoLoadPaused(manual)) return;
            const initialUrl = location.href;
            if (!manual && (this.manualRetryRequired || this.pausedForEmptyPages)) return;

            const now = Date.now();
            // 失败后的退避窗口内，滚动/可见性检查都不再触发请求。
            if (now < this.retryNotBefore && (!manual || this.failureStatus === 429)) return;
            if (now - this.lastAttemptAt < 600) return;
            this.lastAttemptAt = now;

            const contentRoot = this.getContentRoot();
            if (!contentRoot) {
                this.cleanup();
                return;
            }

            const requestUrl = this.nextUrl;
            if (this.loadedUrls.has(requestUrl)) {
                this.handleDuplicateNextUrl(contentRoot, requestUrl);
                return;
            }

            const requestToken = this.createRequestToken();
            this.pendingRequestUrl = requestUrl;
            this.setStatus('loading');

            try {
                const target = new URL(requestUrl, location.origin);
                if (target.origin !== location.origin || !/^https?:$/.test(target.protocol) || target.username || target.password) {
                    throw new Error('Invalid pagination URL');
                }
                const session = currentPageSession();
                const privateFavorites = /^\/user\/favorites\/?$/.test(target.pathname);
                // 优先走 /api/v2/* 列表 JSON：规避 Cloudflare 对 fetch(HTML) 的 403 拦截，且自带页数与标签元数据。
                let apiResult = null;
                try {
                    apiResult = await this.fetchNextPageViaApi(requestUrl, requestToken, session, manual);
                } catch (apiError) {
                    if (privateFavorites || apiError.paused || apiError.accountMismatch || apiError.accountChanged || apiError.cooldown
                        || [401, 403, 429].includes(apiError?.status)) throw apiError;
                    apiResult = null;
                }
                if (!this.isRequestTokenActive(requestToken)) return;
                assertPageSession(session);

                let pagination = null;
                let entries = apiResult?.entries;
                if (!apiResult) {
                    // 私人 API 的授权可能来自 Key，HTML 则始终使用浏览器 Cookie，不能切换凭据回退。
                    if (privateFavorites) throw new Error('No valid private favorites in pagination response');
                    this.assertCanFetch(session, manual);
                    const res = await fetch(target.href, { mode: 'same-origin', credentials: 'same-origin' });
                    if (!res.ok) {
                        const error = new Error(res.statusText || `HTTP ${res.status}`);
                        error.status = res.status;
                        error.headers = res.headers;
                        throw error;
                    }
                    if (!this.isRequestTokenActive(requestToken)) return;
                    const finalUrl = getSameOriginUrl(res.url);
                    if (!finalUrl) throw new Error('Invalid pagination response URL');

                    const htmlText = await res.text();
                    if (!this.isRequestTokenActive(requestToken)) return;
                    assertPageSession(session);
                    ({ entries, pagination } = this.parseNextPageDocument(htmlText, finalUrl));
                    if (!entries.length) throw new Error('No valid galleries in pagination response');
                }

                const latestContentRoot = this.getContentRoot();
                if (!this.isRequestTokenActive(requestToken)) return;
                if (!latestContentRoot || latestContentRoot !== contentRoot || normalizeRouteUrl() !== normalizeRouteUrl(initialUrl)) {
                    this.setStatus('idle');
                    return;
                }
                const pageNumber = this.getPageNumberFromUrl(requestUrl);
                assertPageSession(session);
                this.appendLoadedPage(latestContentRoot, entries, pagination, pageNumber, target.pathname, session);
                if (!this.isRequestTokenActive(requestToken)) return;
                this.loadedUrls.add(requestUrl);
                this.lastLoadedPageUrl = requestUrl;
                this.resetPaginationRecovery();
                this.resetRetryState();
                if (apiResult) {
                    this.nextUrl = apiResult.nextPageUrl || '';
                } else {
                    this.nextUrl = pagination?.querySelector('a.next')?.href || '';
                }

                if (!apiResult) {
                    this.syncNextUrlFromDom(latestContentRoot, { preserveWhenMissing: true });
                }
                this.syncRouteAfterAppend(requestUrl, initialUrl);
                this.finishLoadWithObserver();
            } catch (error) {
                if (!this.isRequestTokenActive(requestToken)) {
                    if (error.status === 429 && !error.rateLimitNoted) GalleryMeta.noteRateLimit(error.headers, 429);
                    return;
                }
                if (error.paused) {
                    this.lastAttemptAt = 0;
                    this.syncStatusByNextUrl();
                    return;
                }
                this.handleLoadError(error);
            }
        },

        init(force = false) {
            if (!this.isListPage()) {
                this.cleanup();
                return;
            }

            if (!this.userscriptPaginationUnsubscribe) {
                this.userscriptPaginationUnsubscribe = NhentaiUserscriptBridge.onPagination((pagination) => {
                    this.syncNextUrlFromUserscriptPagination(pagination);
                });
            }

            const contentRoot = this.getContentRoot();
            if (!contentRoot) {
                this.cleanup();
                return;
            }

            const context = this.buildInitContext(contentRoot);
            const sameList = !force && this.currentListKey === context.listKey;
            if (context.currentRouteUrl !== this.deferredRouteSyncFromUrl) this.deferredRouteSyncFromUrl = '';
            // SPA 可能先替换列表，再挂载分页控件。切页时先清理旧请求和去重记录。
            const changedPage = context.hasAppendedNodes
                ? context.currentRouteUrl !== context.normalizedLastLoadedPageUrl && !this.deferredRouteSyncFromUrl
                : context.currentRouteUrl !== this.originRouteUrl;
            if (sameList && changedPage) {
                this.sameContextReset(context);
                return;
            }

            if (!context.hasPaginationContext && !context.nextUrl) {
                this.paginationRecoveryAttempts += 1;
                if (this.paginationRecoveryAttempts <= 4) {
                    this.ensureFallbackListener();
                    this.ensureSentinel(context.contentRoot);
                    this.setStatus('idle', { sentinelState: 'syncing' });
                    this.scheduleNextUrlRecoveryChecks();
                    this.recordResetReason('pagination_recovery_wait');
                    return;
                }
                this.cleanup();
                this.removeAppendedPageNodes(context.contentRoot);
                this.clearPageMarkers(context.contentRoot);
                this.recordResetReason('non_paginated_list');
                return;
            }

            this.resetPaginationRecovery();

            if (sameList) this.sameContextSync(context);
            else this.newContextReset(context);
        }
    };

    const RuntimeMetrics = {
        cacheHit: 0,
        cacheMiss: 0,
        storeHit: 0,
        fetchOk: 0,
        fetch429: 0,
        fetchAbort: 0,
        fetchError: 0,
        prefetchScheduled: 0,
        prefetchSkipped: 0,
        pageListFetch: 0,
        failureTimestamps: [],
        recordFailure(now = Date.now()) {
            this.failureTimestamps.push(now);
            this.pruneFailures(now);
        },
        pruneFailures(now = Date.now()) {
            const threshold = now - 60 * 1000;
            while (this.failureTimestamps.length && this.failureTimestamps[0] < threshold) {
                this.failureTimestamps.shift();
            }
        },
        getRecentFailureCount() {
            this.pruneFailures();
            return this.failureTimestamps.length;
        },
        getCacheHitRate() {
            const total = this.cacheHit + this.cacheMiss;
            return total > 0 ? (this.cacheHit / total) : 0;
        }
    };

    // 完整画廊元数据缓存与会话级列表/热门/相关部分元数据缓存只由 GalleryMeta implementation 管理。
    const cache = new LRUCache(500);
    const partialCache = new LRUCache(1500);

    function isCompleteMeta(meta, id = meta?.galleryId) {
        return /^[1-9]\d*$/.test(String(id)) && String(meta?.galleryId) === String(id)
            && /^[1-9]\d*$/.test(String(meta.mediaId))
            && Number.isSafeInteger(meta.total) && meta.total > 0
            && Array.isArray(meta.pages) && meta.pages.length === meta.total
            && meta.pages.every(page => typeof page?.path === 'string' && page.path.trim());
    }

    // 完整画廊元数据的持久层：新标签页、整页刷新后复用，减少详情 API 请求与 429。
    // 使用独立数据库：给词库库（nh_helper_db）升版本会被其它标签页的旧连接阻塞。
    const GalleryMetaStore = {
        dbName: 'nh_helper_meta',
        storeName: 'gallery_meta',
        ttlMs: 7 * 24 * 60 * 60 * 1000,
        maxEntries: 1500,
        pruneDelayMs: 8000,
        dbPromise: null,
        unavailable: false,
        pruneTimer: null,
        pruneEvery: 100,
        writesSincePrune: 0,
        hasPruned: false,
        generation: 0,

        isEnabled() {
            return !this.unavailable && Config.get('enableMetaPersistentCache') !== false;
        },

        // 持久缓存是可选加速层：打不开（隐私模式、配额、被禁用）时记录一次并停用，请求照常走网络。
        markUnavailable(error) {
            if (this.unavailable) return;
            this.unavailable = true;
            console.warn('[nHentai Pro] 画廊元数据持久缓存不可用，本次会话改为仅用内存缓存:', error);
        },

        open() {
            if (this.dbPromise) return this.dbPromise;
            this.dbPromise = new Promise(resolve => {
                let request;
                try {
                    request = indexedDB.open(this.dbName, 1);
                } catch (error) {
                    this.markUnavailable(error);
                    resolve(null);
                    return;
                }
                request.onupgradeneeded = () => {
                    const db = request.result;
                    if (!db.objectStoreNames.contains(this.storeName)) {
                        const store = db.createObjectStore(this.storeName, { keyPath: 'id' });
                        store.createIndex('savedAt', 'savedAt');
                    }
                };
                request.onsuccess = () => {
                    const db = request.result;
                    if (this.unavailable) return db.close();
                    // 其它标签页删除/升级数据库时主动让出连接，避免阻塞对方。
                    db.onversionchange = () => {
                        db.close();
                        this.dbPromise = null;
                    };
                    resolve(db);
                };
                request.onerror = () => {
                    this.markUnavailable(request.error);
                    resolve(null);
                };
                request.onblocked = () => {
                    this.markUnavailable(new Error('indexedDB open blocked'));
                    resolve(null);
                };
            });
            return this.dbPromise;
        },

        async get(id) {
            if (!this.isEnabled()) return null;
            const generation = this.generation;
            const db = await this.open();
            if (!db || generation !== this.generation || !this.isEnabled()) return null;
            return new Promise(resolve => {
                try {
                    const request = db.transaction(this.storeName, 'readonly').objectStore(this.storeName).get(String(id));
                    request.onsuccess = () => {
                        const record = request.result;
                        const fresh = record && (Date.now() - Number(record.savedAt || 0)) < this.ttlMs;
                        resolve(generation === this.generation && fresh && isCompleteMeta(record.meta, id) ? record.meta : null);
                    };
                    request.onerror = () => resolve(null);
                } catch (error) {
                    this.markUnavailable(error);
                    resolve(null);
                }
            });
        },

        async put(id, meta, generation = this.generation) {
            if (generation !== this.generation || !this.isEnabled() || !isCompleteMeta(meta, id)) return;
            const db = await this.open();
            if (!db || generation !== this.generation || !this.isEnabled()) return;
            try {
                const transaction = db.transaction(this.storeName, 'readwrite');
                transaction.objectStore(this.storeName).put({
                    id: String(id),
                    savedAt: Date.now(),
                    meta
                });
                transaction.oncomplete = () => {
                    if (generation === this.generation) this.schedulePrune();
                };
            } catch (error) {
                this.markUnavailable(error);
            }
        },

        // 首次写入和之后每 100 次成功写入触发一次，延迟期间的写入由同一轮清理覆盖。
        schedulePrune() {
            if (this.pruneTimer !== null) return;
            if (this.hasPruned && ++this.writesSincePrune < this.pruneEvery) return;
            this.pruneTimer = setTimeout(() => {
                this.pruneTimer = null;
                this.writesSincePrune = 0;
                this.hasPruned = true;
                void this.prune();
            }, this.pruneDelayMs);
        },

        async prune() {
            if (!this.isEnabled()) return;
            const generation = this.generation;
            const db = await this.open();
            if (!db || generation !== this.generation || !this.isEnabled()) return;
            try {
                const store = db.transaction(this.storeName, 'readwrite').objectStore(this.storeName);
                const index = store.index('savedAt');
                const trimOverflow = event => {
                    let overflow = event.target.result - this.maxEntries;
                    if (overflow <= 0) return;
                    index.openCursor().onsuccess = (event) => {
                        const cursor = event.target.result;
                        if (!cursor || overflow <= 0) return;
                        cursor.delete();
                        overflow -= 1;
                        cursor.continue();
                    };
                };
                index.openCursor(IDBKeyRange.upperBound(Date.now() - this.ttlMs)).onsuccess = event => {
                    const cursor = event.target.result;
                    if (cursor) {
                        cursor.delete();
                        cursor.continue();
                    } else {
                        // 必须等过期游标走完再计数，否则会把已删除的记录再次计入溢出量。
                        store.count().onsuccess = trimOverflow;
                    }
                };
            } catch (error) {
                this.markUnavailable(error);
            }
        },

        // 关闭持久缓存时删除整个数据库，不留下浏览记录相关的数据。
        async clear() {
            this.generation++;
            if (this.pruneTimer !== null) clearTimeout(this.pruneTimer);
            this.pruneTimer = null;
            this.hasPruned = false;
            this.writesSincePrune = 0;
            const db = this.dbPromise ? await this.dbPromise : null;
            db?.close();
            this.dbPromise = null;
            return new Promise(resolve => {
                try {
                    const request = indexedDB.deleteDatabase(this.dbName);
                    request.onsuccess = () => resolve(true);
                    request.onerror = () => resolve(false);
                    request.onblocked = () => resolve(false);
                } catch (error) {
                    resolve(false);
                }
            });
        }
    };

    // GalleryMeta 内部 transport：集中浏览器/HTTP 依赖，便于测试时替换。
    const GalleryMetaTransport = {
        now() {
            return Date.now();
        },
        sleep(ms) {
            const delay = Math.max(0, Number(ms) || 0);
            if (delay <= 0) return Promise.resolve();
            return new Promise(resolve => setTimeout(resolve, delay));
        },
        fetch(url, options) {
            return fetch(url, options);
        },
        createAbortController() {
            return new AbortController();
        }
    };

    // 队列纯策略：无 DOM / 无 fetch，可在 Node 中直接特征测试。
    const GalleryMetaQueuePolicy = {
        PRIORITY_BATCH_SIZE: 9,

        parseRetryAfterMs(value, now) {
            if (!value) return 0;
            const normalized = String(value).trim();
            const seconds = Number(normalized);
            if (Number.isFinite(seconds) && seconds >= 0) {
                return seconds * 1000;
            }
            const resetAt = Date.parse(normalized);
            return Number.isFinite(resetAt) ? Math.max(0, resetAt - now) : 0;
        },

        parseRateLimitResetMs(value, now) {
            if (!value) return 0;
            const normalized = String(value).trim();
            const numeric = Number(normalized);
            if (Number.isFinite(numeric) && numeric >= 0) {
                if (numeric > 1e12) return Math.max(0, numeric - now);
                if (numeric > 1e9) return Math.max(0, numeric * 1000 - now);
                return numeric * 1000;
            }
            const resetAt = Date.parse(normalized);
            return Number.isFinite(resetAt) ? Math.max(0, resetAt - now) : 0;
        },

        clampHeaderBackoffMs(delayMs, maxHeaderBackoffMs) {
            if (!Number.isFinite(delayMs) || delayMs <= 0) return 0;
            return Math.min(maxHeaderBackoffMs, Math.ceil(delayMs));
        },

        getHeaderValue(headers, names = []) {
            if (!headers?.get) return '';
            for (const name of names) {
                const value = headers.get(name);
                if (value) return value;
            }
            return '';
        },

        getRateLimitBackoffMs(headers, now, maxHeaderBackoffMs) {
            const retryAfter = this.getHeaderValue(headers, ['Retry-After']);
            const retryAfterMs = this.clampHeaderBackoffMs(
                this.parseRetryAfterMs(retryAfter, now),
                maxHeaderBackoffMs
            );
            if (retryAfterMs > 0) return retryAfterMs;

            const resetValue = this.getHeaderValue(headers, [
                'RateLimit-Reset',
                'X-RateLimit-Reset',
                'X-Rate-Limit-Reset'
            ]);
            return this.clampHeaderBackoffMs(
                this.parseRateLimitResetMs(resetValue, now),
                maxHeaderBackoffMs
            );
        },

        // 返回入队决策；调用方负责真正写入 queue / 触发 process。
        decideEnqueue(id, {
            cached = null,
            pageCached = null,
            inFlight = null,
            queued = null
        } = {}) {
            if (cached) return { action: 'cached', value: cached };
            if (pageCached) return { action: 'page-cached', value: pageCached };
            if (inFlight) return { action: 'share-inflight', promise: inFlight };
            if (queued) return { action: 'share-queued', promise: queued };
            return { action: 'enqueue' };
        },

        // 同级先淘汰旧任务。若全部为交互请求，保住刚刚提到队首的一项。
        trimOverflow(queue, maxQueueSize, visibleIds = new Set()) {
            const overflow = queue.length - maxQueueSize;
            if (overflow <= 0) return [];
            const dropped = [];
            const rank = task => {
                if (task.priority === 'interactive') return 4;
                return (task.priority === 'prefetch' ? 0 : 2) + Number(visibleIds.has(task.id));
            };
            while (queue.length && dropped.length < overflow) {
                let victim = 0;
                for (let i = 1; i < queue.length; i++) {
                    if (rank(queue[i]) < rank(queue[victim])) victim = i;
                }
                if (queue[victim].priority === 'interactive') victim = queue.length - 1;
                dropped.push(queue.splice(victim, 1)[0].id);
            }
            return dropped;
        },

        // 批量前移：命中项及其后 BATCH_SIZE-1 项整体提到队首。
        prioritizeBatch(queue, id, batchSize = this.PRIORITY_BATCH_SIZE) {
            const idx = queue.findIndex(task => task.id === id);
            if (idx < 0) return false;
            queue[idx].priority = 'interactive';
            if (idx === 0) return false;
            const priorityBatch = queue.splice(idx, batchSize);
            queue.unshift(...priorityBatch);
            return true;
        },

        applyRateLimitedBackoff({
            now,
            headers,
            minInterval,
            maxInterval,
            rateLimitedUntil,
            maxHeaderBackoffMs
        }) {
            const backoffMs = this.getRateLimitBackoffMs(headers, now, maxHeaderBackoffMs);
            if (backoffMs > 0) {
                return {
                    minInterval,
                    rateLimitedUntil: Math.max(rateLimitedUntil || 0, now + backoffMs),
                    lastRateLimitDelayMs: backoffMs,
                    usedHeaderBackoff: true
                };
            }
            return {
                minInterval: Math.min(maxInterval, minInterval + 200),
                rateLimitedUntil: rateLimitedUntil || 0,
                lastRateLimitDelayMs: 0,
                usedHeaderBackoff: false
            };
        }
    };

    const PageMetaResolver = {
        activeSignature: '',
        activeEntry: null,
        generation: 0,
        inFlightSignature: '',
        inFlightPromise: null,
        popularInFlightPromise: null,
        popularFetchedAt: 0,
        popularCacheTtlMs: 60 * 1000,
        tagIdCache: new Map(),
        failedSignature: '',
        failedAt: 0,
        cacheTtlMs: 20 * 1000,
        failureCooldownMs: 6 * 1000,

        isFresh(entry) {
            return Boolean(entry && (Date.now() - entry.fetchedAt) < this.cacheTtlMs);
        },

        isPrivateFavorites: isPrivateFavoritesPath,
        isPrivateAccessBlocked: isPrivateFavoritesAccessBlocked,

        // 私人列表未能验主与普通的“列表缺少这本”不同。前者不能派生被动详情请求。
        blocksPassiveDetail(session, privateFavorites = this.isPrivateFavorites()) {
            return session.accountMismatch || (privateFavorites && (this.isPrivateAccessBlocked(session) || !session.verifiedUserId));
        },

        getContext() {
            const pathname = location.pathname;
            const searchParams = new URLSearchParams(location.search);
            const page = Math.max(1, Number(searchParams.get('page') || '1'));
            const sort = searchParams.get('sort') || 'date';

            if (pathname === '/') {
                return {
                    type: 'home',
                    signature: `home:${page}:${sort}`,
                    page,
                    sort
                };
            }

            if (/^\/search\/?$/.test(pathname)) {
                const query = searchParams.get('q') || '';
                return {
                    type: 'search',
                    signature: `search:${query}:${page}:${sort}`,
                    page,
                    sort,
                    query
                };
            }

            const namespaceMatch = pathname.match(/^\/(tag|artist|group|parody|character|language|category)\/([^/]+)\/?$/);
            if (namespaceMatch) {
                return {
                    type: 'namespace',
                    signature: `namespace:${namespaceMatch[1]}:${namespaceMatch[2]}:${page}:${sort}`,
                    namespace: namespaceMatch[1],
                    slug: namespaceMatch[2],
                    page,
                    sort
                };
            }

            if (
                this.isPrivateFavorites(pathname)
                || /^\/favorites\/?$/.test(pathname)
                || /^\/users\/[^/]+\/favorites\/?$/.test(pathname)
            ) {
                return {
                    type: 'favorites',
                    signature: `favorites:${pathname}:${page}:${sort}:${searchParams.get('q') || ''}`,
                    page, sort, query: searchParams.get('q') || '', pathname
                };
            }

            if (/^\/users\/[^/]+\/?$/.test(pathname)) {
                return {
                    type: 'profile',
                    signature: `profile:${pathname}:${page}`,
                    page
                };
            }

            return null;
        },

        unwrapList(payload) {
            if (Array.isArray(payload)) return payload;
            if (Array.isArray(payload?.result)) return payload.result;
            if (Array.isArray(payload?.items)) return payload.items;
            if (Array.isArray(payload?.galleries)) return payload.galleries;
            if (Array.isArray(payload?.data)) return payload.data;
            return [];
        },

        unwrapObject(payload) {
            if (!payload || typeof payload !== 'object') return null;
            if (payload.id) return payload;
            if (payload.result && typeof payload.result === 'object') return payload.result;
            if (payload.data && typeof payload.data === 'object') return payload.data;
            return null;
        },

        hasAllTargets(entry, targetIds = []) {
            if (!entry?.byId || !Array.isArray(targetIds) || targetIds.length === 0) return true;
            return targetIds.every(id => entry.byId.has(String(id)));
        },

        hasPageCount(meta) {
            return Number.isSafeInteger(meta?.total) && meta.total > 0;
        },

        // 无限滚动传入的列表没有站点页签名。按作品复用，不能把它认作地址栏对应的整页。
        getListMeta(id) {
            const key = String(id);
            const cached = partialCache.get(key);
            if (this.hasPageCount(cached)) return cached;
            const meta = galleryListMetaCache.get(key);
            if (!this.hasPageCount(meta) || String(meta.galleryId) !== key) return null;
            return meta.tag_ids?.length || meta.tags?.length || isCompleteMeta(meta, key) ? meta : null;
        },

        getStoredMeta(entry, id, allowPartial = false) {
            if (!id) return null;
            const record = entry?.byId?.get(String(id));
            if (record?.complete && isCompleteMeta(record.meta, id)) return record.meta;
            const listMeta = this.getListMeta(id);
            // 列表 LRU 比完整详情 LRU 大，完整记录可能只剩这一份。
            if (!allowPartial) return isCompleteMeta(listMeta, id) ? listMeta : null;
            return listMeta || (this.hasPageCount(record?.meta) ? record.meta : null);
        },

        hasRecentFailure(signature) {
            if (!signature || this.failedSignature !== signature) return false;
            return this.failedAt > 0 && (Date.now() - this.failedAt) < this.failureCooldownMs;
        },

        rememberFailure(signature) {
            this.failedSignature = signature;
            this.failedAt = Date.now();
        },

        getActiveEntry(signature = this.getContext()?.signature) {
            if (!signature || this.activeSignature !== signature) return null;
            return this.activeEntry;
        },

        getUserscriptMeta(id, { allowPartial = false } = {}) {
            const currentGalleryMeta = NhentaiUserscriptBridge.getCurrentGalleryMeta(id);
            if (this.hasPageCount(currentGalleryMeta) && (allowPartial || isCompleteMeta(currentGalleryMeta, id))) {
                return currentGalleryMeta;
            }
            return null;
        },

        seedFromUserscriptContext(context = this.getContext(), data = NhentaiUserscriptBridge.getData()) {
            if (!context) return null;
            const entries = NhentaiUserscriptBridge.getCurrentListEntries(context, data);
            if (!entries.length) return null;
            return this.storeEntries(context.signature, entries);
        },

        async fetchJson(endpoint, session, { passive = false, privateFavorites = false } = {}) {
            const beforeFetch = () => {
                assertPageSession(session);
                if (passive && isViewportNetworkPaused()) {
                    throw Object.assign(new Error('Passive metadata paused'), { paused: true });
                }
                if (RequestQueue.isRateLimited()) throw Object.assign(new Error('Gallery metadata cooldown'), { paused: true });
            };
            beforeFetch();
            if (privateFavorites) return requestPrivateFavoritesPage(endpoint, session, { beforeFetch });
            const payload = await requestNhentaiApiJson(endpoint, { method: 'GET', beforeFetch });
            assertPageSession(session);
            return payload;
        },

        async resolveNamespaceTagId(context, session, passive) {
            const key = `${context.namespace}:${context.slug}`;
            if (this.tagIdCache.has(key)) return this.tagIdCache.get(key);
            const userscriptTagId = NhentaiUserscriptBridge.getCurrentTagId(context);
            if (userscriptTagId > 0) {
                this.tagIdCache.set(key, userscriptTagId);
                return userscriptTagId;
            }
            const endpoint = `/api/v2/tags/${context.namespace}/${context.slug}`;
            const payload = await this.fetchJson(endpoint, session, { passive });
            const tagInfo = this.unwrapObject(payload);
            const tagId = Number(tagInfo?.id || 0);
            if (tagId > 0) {
                this.tagIdCache.set(key, tagId);
                return tagId;
            }
            return 0;
        },

        async fetchPageEntries(context, session = currentPageSession(), passive = false) {
            if (!context) return [];
            const fetchList = async endpoint => this.unwrapList(await this.fetchJson(endpoint, session, {
                passive, privateFavorites: context.type === 'favorites'
            }));
            if (context.type === 'home') {
                return fetchList(`/api/v2/galleries?page=${context.page}`);
            }
            if (context.type === 'search') {
                const query = encodeURIComponent(context.query || '');
                const sort = encodeURIComponent(context.sort || 'date');
                return fetchList(`/api/v2/search?query=${query}&sort=${sort}&page=${context.page}`);
            }
            if (context.type === 'favorites' && this.isPrivateFavorites(context.pathname)) {
                const query = encodeURIComponent(context.query);
                const sort = encodeURIComponent(context.sort);
                return fetchList(`/api/v2/favorites?q=${query}&sort=${sort}&page=${context.page}`);
            }
            if (context.type === 'namespace') {
                const tagId = await this.resolveNamespaceTagId(context, session, passive);
                if (!tagId) return [];
                const sort = encodeURIComponent(context.sort || 'date');
                return fetchList(`/api/v2/galleries/tagged?tag_id=${tagId}&sort=${sort}&page=${context.page}`);
            }
            return [];
        },

        storeInlineEntries(entries = [], byId = null) {
            if (!Array.isArray(entries) || !entries.length) return;
            const normalized = [];
            for (const entry of entries) {
                if (!entry?.id && !entry?.galleryId) continue;
                const meta = entry.galleryId ? { ...entry, blacklisted: galleryBlacklistFlag(entry) } : normalizeGalleryMeta(entry);
                const id = String(meta.galleryId || '');
                if (!id) continue;
                const complete = isCompleteMeta(meta, id);
                if (complete) cache.set(id, meta);
                if (complete || (this.hasPageCount(meta) && Array.isArray(meta.tag_ids))) {
                    partialCache.set(id, meta);
                }
                byId?.set(id, { meta, complete });
                normalized.push(meta);
            }
            rememberGalleryListEntries(normalized);
        },

        storeEntries(signature, entries, generation = ++this.generation) {
            if (generation !== this.generation || signature !== this.getContext()?.signature) return null;
            const byId = new LRUCache(500);
            this.storeInlineEntries(entries, byId);
            const stored = { signature, fetchedAt: Date.now(), byId };
            this.activeSignature = signature;
            this.activeEntry = stored;
            return stored;
        },

        async ensurePopularEntries({ passive = false } = {}) {
            const session = currentPageSession();
            const sessionGeneration = session.generation;
            if (RequestQueue.isRateLimited() || (passive && isViewportNetworkPaused())) return null;
            if ((Date.now() - this.popularFetchedAt) < this.popularCacheTtlMs) {
                return null;
            }
            if (this.popularInFlightPromise) {
                return this.popularInFlightPromise;
            }
            const request = this.fetchJson(API_ENDPOINTS.popularGalleries, session, { passive })
                .then(payload => {
                    if (currentPageSession().generation !== sessionGeneration) return null;
                    const entries = this.unwrapList(payload);
                    this.storeInlineEntries(entries);
                    this.popularFetchedAt = Date.now();
                    return entries;
                })
                .catch(error => {
                    if (error?.status === 429) RequestQueue.handleRateLimitedResponse(error);
                    return null;
                })
                .finally(() => {
                    if (this.popularInFlightPromise === request) this.popularInFlightPromise = null;
                });
            this.popularInFlightPromise = request;
            return request;
        },

        async ensureContextEntries(targetIds = [], { passive = false } = {}) {
            const session = currentPageSession();
            const sessionGeneration = session.generation;
            const context = this.getContext();
            if (!context) return null;
            if (this.hasRecentFailure(context.signature)) return null;

            const privateFavorites = this.isPrivateFavorites();
            if (privateFavorites && (session.conflict || session.accountMismatch || !session.loggedIn)) {
                session.privateFavoritesBlocked = true;
                return null;
            }
            // 未验主或上次校验失败时，缺项必须走私人列表入口，不能用旧种子跳过核实。
            const needsVerification = privateFavorites && this.blocksPassiveDetail(session, true);
            const cachedEntry = needsVerification ? null : this.getActiveEntry(context.signature);
            if (!needsVerification) {
                if (this.isFresh(cachedEntry) && this.hasAllTargets(cachedEntry, targetIds)) return cachedEntry;
                // 当前页列表已就绪时缺失的 id 不属于这一页，重复请求同一页也拿不到。
                const seededEntry = this.seedFromUserscriptContext(context);
                if (seededEntry) return seededEntry;
                if (this.isFresh(cachedEntry)) return cachedEntry;
            }
            if (RequestQueue.isRateLimited() || (passive && isViewportNetworkPaused())) return cachedEntry;
            if (this.inFlightPromise && this.inFlightSignature === context.signature
                && this.inFlightGeneration === this.generation) return this.inFlightPromise;

            RuntimeMetrics.pageListFetch++;
            const generation = ++this.generation;
            this.inFlightGeneration = generation;
            const requestPromise = this.fetchPageEntries(context, session, passive)
                .then(entries => {
                    if (currentPageSession().generation !== sessionGeneration) return null;
                    if (privateFavorites && this.isPrivateAccessBlocked(session)) return null;
                    return this.storeEntries(context.signature, entries, generation);
                })
                .catch(error => {
                    if (privateFavorites && !error.paused && !error.accountChanged) session.privateFavoritesBlocked = true;
                    if (error?.status === 429) {
                        RequestQueue.handleRateLimitedResponse(error);
                        return null;
                    }
                    if (error.paused || error.accountChanged || error.accountMismatch
                        || currentPageSession().generation !== sessionGeneration) return null;
                    if (generation !== this.generation || context.signature !== this.getContext()?.signature) return null;
                    this.rememberFailure(context.signature);
                    if (Config.get('showDevPanel')) {
                        console.debug('[nHentai Pro] Page meta fetch failed:', context.signature, error);
                    }
                    return null;
                })
                .finally(() => {
                    if (this.inFlightPromise === requestPromise) {
                        this.inFlightSignature = '';
                        this.inFlightPromise = null;
                    }
                });

            this.inFlightSignature = context.signature;
            this.inFlightPromise = requestPromise;
            return requestPromise;
        },

        resolveLocal(id, { allowPartial = false } = {}) {
            const targetId = String(id || '');
            if (!targetId) return null;
            const fullCached = cache.get(targetId);
            if (fullCached) return fullCached;
            if (this.isPrivateFavorites() && this.isPrivateAccessBlocked(currentPageSession())) {
                return this.getStoredMeta(this.getActiveEntry(), targetId, allowPartial);
            }
            const userscriptMeta = this.getUserscriptMeta(targetId, { allowPartial });
            if (userscriptMeta) {
                if (isCompleteMeta(userscriptMeta, targetId)) cache.set(targetId, userscriptMeta);
                return userscriptMeta;
            }
            return this.getStoredMeta(this.getActiveEntry(), targetId, allowPartial);
        },

        async resolve(id, { allowPartial = false, passive = false } = {}) {
            const session = currentPageSession();
            const targetId = String(id || '');
            if (!targetId) return null;
            const local = this.resolveLocal(targetId, { allowPartial });
            if (local) return local;
            if (RequestQueue.isRateLimited()) return null;
            // 已有页数与标签时，缺的是详情页路径，重取同一列表也无法补齐。
            if (this.getListMeta(targetId)) return null;
            const context = this.getContext();
            if (!context) return null;

            const cachedEntry = this.getActiveEntry(context.signature);
            if (this.isFresh(cachedEntry) && cachedEntry.byId.has(targetId) && !this.blocksPassiveDetail(session)) {
                return this.getStoredMeta(cachedEntry, targetId, allowPartial);
            }

            const entry = await this.ensureContextEntries([targetId], { passive });
            if (session !== currentPageSession() || session.accountMismatch) return null;
            const resolved = this.getStoredMeta(entry, targetId, allowPartial);
            if (resolved) return resolved;

            if (allowPartial && context.type === 'home' && !RequestQueue.isRateLimited()) {
                await this.ensurePopularEntries({ passive });
                if (session !== currentPageSession()) return null;
                return this.getListMeta(targetId);
            }
            return null;
        },

        prewarm(galleryIds = []) {
            const session = currentPageSession();
            const missingIds = galleryIds
                .map(id => String(id || ''))
                .filter(id => id && !this.resolveLocal(id, { allowPartial: true }));
            if (!missingIds.length) return;
            if (RequestQueue.isRateLimited() || isViewportNetworkPaused()) {
                if (this.blocksPassiveDetail(session)) return;
                return Promise.all(missingIds.map(id => RequestQueue.readStored(id)));
            }
            return this.ensureContextEntries(missingIds, { passive: true });
        },

        rememberResolvedMeta(id, meta, generation = this.generation) {
            const context = this.getContext();
            if (!context || generation !== this.generation || !isCompleteMeta(meta, id)) return;
            const entry = this.getActiveEntry(context.signature);
            if (!entry?.byId) return;
            entry.byId.set(String(id), {
                meta,
                complete: true
            });
            entry.fetchedAt = Date.now();
        },

        rememberUserscriptCurrentGallery(data = NhentaiUserscriptBridge.getData()) {
            const gallery = data?.gallery;
            if (Array.isArray(gallery?.related) && gallery.related.length) {
                this.storeInlineEntries(gallery.related);
            }
            if (!gallery?.id) return null;
            const normalized = normalizeGalleryMeta(gallery);
            if (!isCompleteMeta(normalized)) return null;
            const id = String(gallery.id);
            cache.set(id, normalized);
            partialCache.set(id, normalized);
            this.rememberResolvedMeta(id, normalized);
            return normalized;
        }
    };

    // 页面签名可以在切号前后完全相同。新会话不能等待旧单飞、沿用失败/热门 TTL，
    // 或把旧账号的 false 当作可解除当前卡片屏蔽的证据。
    sessionListeners.add(() => {
        PageMetaResolver.generation++;
        PageMetaResolver.activeEntry = null;
        PageMetaResolver.activeSignature = '';
        PageMetaResolver.inFlightPromise = null;
        PageMetaResolver.inFlightSignature = '';
        PageMetaResolver.popularInFlightPromise = null;
        PageMetaResolver.popularFetchedAt = 0;
        PageMetaResolver.failedSignature = '';
        for (const store of [galleryListMetaCache, partialCache, cache]) {
            for (const meta of store.cache.values()) delete meta.blacklisted;
        }
        // 列表缓存可能已淘汰，或新账号尚未返回屏蔽字段，不能等待下一轮元数据覆盖。
        for (const gallery of queryAll(document, GALLERY_SELECTORS.gallery)) {
            clearGalleryBlacklistState(gallery);
        }
    });

    // 请求队列统一接管画廊元数据请求，优先走 /api/v2/galleries/{id}，保留旧接口回退。
    const RequestQueue = {
        queue: [],
        queuedMap: new Map(),
        lookups: new Map(),
        storeReads: new Map(),
        inFlight: new Map(),
        processing: false,
        lastRequestTime: 0,
        baseInterval: 300,
        minInterval: 300,
        maxInterval: 1500,
        requestTimeoutMs: 10000,
        requestWindowMs: 60 * 1000,
        maxRequestsPerWindow: 120,
        recentRequests: [],
        maxQueueSize: 240,
        abortCount: 0,
        lastAbortAt: 0,
        last429At: 0,
        lastErrorAt: 0,
        lastErrorType: '',
        last429WarnAt: 0,
        warn429IntervalMs: 15 * 1000,
        rateLimitedUntil: 0,
        lastRateLimitDelayMs: 0,
        maxHeaderBackoffMs: 10 * 60 * 1000,

        pruneRecentRequests(now = GalleryMetaTransport.now()) {
            const threshold = now - this.requestWindowMs;
            while (this.recentRequests.length && this.recentRequests[0] < threshold) {
                this.recentRequests.shift();
            }
        },

        trimQueue() {
            if (this.queue.length <= this.maxQueueSize) return;
            const visibleIds = new Set();
            for (const gallery of PrefetchManager.activeGalleries) {
                visibleIds.add(PrefetchManager.getGalleryId(gallery));
            }
            const droppedIds = GalleryMetaQueuePolicy.trimOverflow(this.queue, this.maxQueueSize, visibleIds);
            for (const id of droppedIds) {
                const pending = this.queuedMap.get(id);
                if (pending) {
                    pending.resolve(null);
                    this.queuedMap.delete(id);
                }
            }
        },

        getRateLimitRemainingMs() {
            return Math.max(0, this.rateLimitedUntil - GalleryMetaTransport.now());
        },

        isRateLimited() {
            return this.getRateLimitRemainingMs() > 0;
        },

        async waitForWindowSlot() {
            // 等待窗口期间列表或热门接口仍可能延长冷却，唤醒后重新判断。
            while (true) {
                const now = GalleryMetaTransport.now();
                this.pruneRecentRequests(now);
                const windowEnd = this.recentRequests.length >= this.maxRequestsPerWindow
                    ? this.recentRequests[0] + this.requestWindowMs + 10 : 0;
                const until = Math.max(windowEnd, this.rateLimitedUntil, this.lastRequestTime + this.minInterval);
                if (until <= now) return;
                await GalleryMetaTransport.sleep(until - now);
            }
        },

        // 冷却期的列表预热只读本地，和角标、详情请求共享 IDB 查询。
        readStored(id) {
            const storeGeneration = GalleryMetaStore.generation;
            const pending = this.storeReads.get(id);
            if (pending?.storeGeneration === storeGeneration) return pending.promise;
            const generation = PageMetaResolver.generation;
            const privateSession = PageMetaResolver.isPrivateFavorites() ? currentPageSession() : null;
            const promise = GalleryMetaStore.get(id).then(stored => {
                const current = cache.get(id);
                if (current) return current;
                if (!stored || storeGeneration !== GalleryMetaStore.generation) return null;
                if (privateSession && (privateSession !== currentPageSession()
                    || PageMetaResolver.isPrivateAccessBlocked(privateSession))) return null;
                // 旧版 IDB 记录可能含有其他账号的屏蔽状态。
                const { blacklisted, ...meta } = stored;
                cache.set(id, meta);
                PageMetaResolver.rememberResolvedMeta(id, meta, generation);
                RuntimeMetrics.storeHit++;
                return meta;
            }).finally(() => {
                if (this.storeReads.get(id)?.promise === promise) this.storeReads.delete(id);
            });
            this.storeReads.set(id, { promise, storeGeneration });
            return promise;
        },

        // 视口预取直接调用 enqueue。公开 get 显式传入 normal 或 interactive。
        enqueue(id, { priority = 'prefetch' } = {}) {
            const session = currentPageSession();
            const privateFavorites = PageMetaResolver.isPrivateFavorites();
            if (priority === 'prefetch' && PageMetaResolver.blocksPassiveDetail(session, privateFavorites)) {
                return Promise.resolve(null);
            }
            const pending = this.lookups.get(id) || this.queuedMap.get(id);
            const active = this.inFlight.get(id);
            const cached = cache.get(id);
            const decision = GalleryMetaQueuePolicy.decideEnqueue(id, {
                cached,
                pageCached: !cached && PageMetaResolver.resolveLocal(id),
                inFlight: active?.promise,
                queued: pending?.promise
            });

            if (decision.action === 'cached' || decision.action === 'page-cached') {
                RuntimeMetrics.cacheHit++;
                if (!cached) cache.set(id, decision.value);
                return Promise.resolve(decision.value);
            }
            if (decision.action === 'share-inflight' || decision.action === 'share-queued') {
                if (priority !== 'prefetch') (active || pending).passive = false;
                if (priority === 'interactive') this.prioritize(id);
                else if (priority === 'normal' && pending?.priority === 'prefetch') pending.priority = priority;
                return decision.promise;
            }

            const task = { id, priority, passive: priority === 'prefetch', session, privateFavorites,
                storeGeneration: GalleryMetaStore.generation };
            this.lookups.set(id, task);
            task.promise = this.resolveOrQueue(task);
            return task.promise;
        },

        // 本地查询按 id 共享，不占用网络队列、窗口额度或 429 休眠时间。
        async resolveOrQueue(task) {
            const { id } = task;
            try {
                const stored = await this.readStored(id);
                if (stored) return stored;
                if (this.shouldSkip(task)) return null;
                // 预取已执行 prewarm。429 期间的详情未命中直接排队，不旁路发起列表请求。
                if (!task.passive && !this.isRateLimited()) {
                    const meta = await PageMetaResolver.resolve(id);
                    if (this.shouldSkip(task)) return null;
                    if (isCompleteMeta(meta, id)) {
                        RuntimeMetrics.cacheHit++;
                        cache.set(id, meta);
                        return meta;
                    }
                }
            } finally {
                this.lookups.delete(id);
            }

            RuntimeMetrics.cacheMiss++;
            return new Promise(resolve => {
                task.resolve = resolve;
                this.queuedMap.set(id, task);
                if (task.priority === 'interactive') this.queue.unshift(task);
                else this.queue.push(task);
                this.trimQueue();
                this.process();
            });
        },

        shouldSkip(task) {
            return task.session !== currentPageSession()
                || (task.passive && (isViewportNetworkPaused()
                    || PageMetaResolver.blocksPassiveDetail(task.session, task.privateFavorites)));
        },

        prioritize(id) {
            const lookup = this.lookups.get(id);
            if (lookup) lookup.priority = 'interactive';
            GalleryMetaQueuePolicy.prioritizeBatch(
                this.queue,
                id,
                GalleryMetaQueuePolicy.PRIORITY_BATCH_SIZE
            );
            this.process();
        },

        logRateLimitWarning(now = GalleryMetaTransport.now()) {
            if (now - this.last429WarnAt < this.warn429IntervalMs) return;
            this.last429WarnAt = now;
            console.warn('[nHentai Pro] Gallery meta requests are being rate-limited (HTTP 429), queue has slowed down.');
        },

        handleRateLimitedResponse(res, now = GalleryMetaTransport.now(), maxHeaderBackoffMs = this.maxHeaderBackoffMs) {
            if (res?.rateLimitNoted) return;
            RuntimeMetrics.fetch429++;
            RuntimeMetrics.recordFailure(now);
            this.last429At = now;
            const next = GalleryMetaQueuePolicy.applyRateLimitedBackoff({
                now,
                headers: res?.headers,
                minInterval: this.minInterval,
                maxInterval: this.maxInterval,
                rateLimitedUntil: this.rateLimitedUntil,
                maxHeaderBackoffMs
            });
            this.minInterval = next.minInterval;
            this.lastRateLimitDelayMs = next.lastRateLimitDelayMs || 5000;
            this.rateLimitedUntil = Math.max(next.rateLimitedUntil, now + this.lastRateLimitDelayMs);
            this.logRateLimitWarning(now);
        },

        async fetchMeta(id, task) {
            const generation = PageMetaResolver.generation;
            const controller = GalleryMetaTransport.createAbortController();
            let timeoutId;
            try {
                const endpoints = [
                    API_ENDPOINTS.galleryV2(id),
                    API_ENDPOINTS.legacyGallery(id)
                ];
                let data = null;

                for (let index = 0; index < endpoints.length; index++) {
                    const endpoint = resolveNhentaiApiUrl(endpoints[index]);
                    if (index === 0) await Config.refreshCredentials();
                    // 每一次 HTTP 都占用窗口额度，等待配额不消耗响应超时。
                    do {
                        await this.waitForWindowSlot();
                    } while (this.isRateLimited());
                    if (this.shouldSkip(task)) return null;
                    this.lastRequestTime = GalleryMetaTransport.now();
                    this.recentRequests.push(this.lastRequestTime);
                    timeoutId = setTimeout(() => controller.abort(), this.requestTimeoutMs);
                    const res = await GalleryMetaTransport.fetch(endpoint, {
                        mode: 'same-origin',
                        signal: controller.signal,
                        headers: buildNhentaiApiHeaders(endpoint)
                    });
                    if (res.status === 404 && index < endpoints.length - 1) {
                        clearTimeout(timeoutId);
                        continue;
                    }
                    if (res.status === 429) {
                        this.handleRateLimitedResponse(res, GalleryMetaTransport.now());
                        controller.abort();
                        return null;
                    }
                    if (!res.ok) throw new Error(res.statusText || `HTTP ${res.status}`);
                    data = await res.json();
                    if (this.shouldSkip(task)) return null;
                    break;
                }

                if (this.minInterval > this.baseInterval) {
                    this.minInterval = Math.max(this.baseInterval, this.minInterval - 40);
                }

                const meta = normalizeGalleryMeta(data || {});
                if (!isCompleteMeta(meta, id)) throw new Error('Incomplete gallery metadata');
                cache.set(id, meta);
                PageMetaResolver.rememberResolvedMeta(id, meta, generation);
                const { blacklisted, ...publicMeta } = meta;
                void GalleryMetaStore.put(id, publicMeta, task.storeGeneration);
                RuntimeMetrics.fetchOk++;
                return meta;
            } catch (e) {
                if (e?.name === 'AbortError') {
                    const now = GalleryMetaTransport.now();
                    RuntimeMetrics.fetchAbort++;
                    this.abortCount++;
                    this.lastAbortAt = now;
                    if (Config.get('showDevPanel')) {
                        console.debug(`[nHentai Pro] Meta fetch aborted for ${id}`);
                    }
                    return null;
                }
                RuntimeMetrics.fetchError++;
                RuntimeMetrics.recordFailure();
                this.lastErrorAt = GalleryMetaTransport.now();
                this.lastErrorType = e?.name || e?.message || 'UnknownError';
                this.minInterval = Math.min(this.maxInterval, this.minInterval + 80);
                console.error(`[nHentai Pro] Failed to fetch meta for ${id}:`, e);
                return null;
            } finally {
                clearTimeout(timeoutId);
            }
        },

        async process() {
            if (this.processing || this.queue.length === 0) return;
            this.processing = true;

            while (this.queue.length > 0) {
                // 休眠时任务继续留在队列里，允许交互请求提升优先级。
                await this.waitForWindowSlot();

                const { id } = this.queue.shift();
                const queued = this.queuedMap.get(id);
                if (!queued) continue;
                this.queuedMap.delete(id);
                const cached = cache.get(id);
                if (cached) {
                    queued.resolve(cached);
                    continue;
                }

                this.inFlight.set(id, queued);

                try {
                    const meta = await this.fetchMeta(id, queued);
                    queued.resolve(meta);
                } finally {
                    this.inFlight.delete(id);
                    this.lastRequestTime = GalleryMetaTransport.now();
                }
            }

            this.processing = false;
        },

        getStats() {
            return {
                queueLength: this.queue.length,
                inFlight: this.inFlight.size,
                minInterval: this.minInterval,
                recentRequestCount: this.recentRequests.length,
                maxRequestsPerWindow: this.maxRequestsPerWindow,
                cacheSize: cache.size,
                cacheHit: RuntimeMetrics.cacheHit,
                cacheMiss: RuntimeMetrics.cacheMiss,
                cacheHitRate: RuntimeMetrics.getCacheHitRate(),
                storeHit: RuntimeMetrics.storeHit,
                fetch429: RuntimeMetrics.fetch429,
                pageListFetch: RuntimeMetrics.pageListFetch,
                recentFailures: RuntimeMetrics.getRecentFailureCount(),
                fetchAbort: RuntimeMetrics.fetchAbort,
                abortCount: this.abortCount,
                lastAbortAt: this.lastAbortAt,
                last429At: this.last429At,
                rateLimitedUntil: this.rateLimitedUntil,
                lastRateLimitDelayMs: this.lastRateLimitDelayMs,
                lastErrorAt: this.lastErrorAt,
                lastErrorType: this.lastErrorType
            };
        }
    };

    function getCompleteMeta(id, { priority = 'normal' } = {}) {
        return RequestQueue.enqueue(id, { priority });
    }

    function isViewportNetworkPaused() {
        return typeof GalleryRuntimeBridge !== 'undefined' && !!GalleryRuntimeBridge.isPassiveNetworkPaused?.();
    }

    // 角标也会观察筛选隐藏的卡片，生命周期独立于可见卡片的预取索引。
    const pageObservedGalleries = new Set();
    class PageCountObserver extends IntersectionObserver {
        observe(gallery) {
            if (pageObservedGalleries.has(gallery)) return;
            super.observe(gallery);
            pageObservedGalleries.add(gallery);
        }

        unobserve(gallery) {
            super.unobserve(gallery);
            pageObservedGalleries.delete(gallery);
        }

        disconnect() {
            super.disconnect();
            pageObservedGalleries.clear();
        }
    }

    const pageObserver = new PageCountObserver((entries, obs) => {
        let detached = false;
        entries.forEach(entry => {
            if (!entry.target.isConnected) {
                obs.unobserve(entry.target);
                detached = true;
            } else if (entry.isIntersecting) {
                const gallery = entry.target;
                obs.unobserve(gallery);
                loadPageCount(gallery);
            }
        });
        if (detached) PrefetchManager.pruneDetached();
    }, { rootMargin: '200px' });

    function cleanupLegacyPageBadges(gallery) {
        if (!gallery) return;
        const cover = gallery.querySelector('.cover');
        if (!cover) return;

        queryAll(gallery, '.nh-page-number').forEach(badge => {
            if (badge.parentElement !== cover) {
                badge.remove();
            }
        });
    }

    // 429 / 超时会让元数据请求返回空；清掉处理标记并延迟重新观察，否则该封面永远没有页数。
    const PAGE_COUNT_MAX_RETRIES = 3;
    const PAGE_COUNT_RETRY_BASE_MS = 5000;
    const pageCountRetries = new WeakMap();

    function schedulePageCountRetry(gallery, cover, href) {
        const attempts = (pageCountRetries.get(gallery) || 0) + 1;
        if (attempts > PAGE_COUNT_MAX_RETRIES) return;
        pageCountRetries.set(gallery, attempts);
        setTimeout(() => {
            // 节点已移除或被站点复用到其它画廊时，不再沿用这次重试。
            if (!gallery.isConnected || cover.getAttribute('href') !== href) return;
            if (cover.querySelector('.nh-page-number')) return;
            delete cover.dataset.pageProcessed;
            if (Config.get('showPageNumbers')) pageObserver.observe(gallery);
        }, Math.max(PAGE_COUNT_RETRY_BASE_MS * attempts, RequestQueue.getRateLimitRemainingMs() + 20));
    }

    async function loadPageCount(gallery) {
        if (!gallery?.isConnected) return;
        const cover = gallery.querySelector('.cover');
        cleanupLegacyPageBadges(gallery);
        if (!Config.get('showPageNumbers') || !cover || cover.querySelector('.nh-page-number') || cover.dataset.pageProcessed) return;

        const href = cover.getAttribute('href');
        const id = getGalleryNodeId(gallery);
        if (!href || !id) return;

        cover.dataset.pageProcessed = 'true';
        const session = currentPageSession();
        const privateFavorites = PageMetaResolver.isPrivateFavorites();
        const stillCurrent = () => gallery.isConnected && gallery.contains(cover)
            && cover.getAttribute('href') === href && Config.get('showPageNumbers');

        // Priority feature: Move to front of queue on hover
        const priorityHandler = () => {
            if (!isViewportNetworkPaused()) RequestQueue.prioritize(id);
        };
        gallery.addEventListener('mouseenter', priorityHandler);

        let meta = null;
        try {
            meta = isViewportNetworkPaused()
                ? PageMetaResolver.resolveLocal(id, { allowPartial: true })
                : await PageMetaResolver.resolve(id, { allowPartial: true, passive: true });
            // 不在当前列表上下文里的画廊（如详情页“相似推荐”）回退到详情请求；与预取共享同一排队请求，不会重复发起。
            if (!PageMetaResolver.hasPageCount(meta) && stillCurrent() && session === currentPageSession()
                && !PageMetaResolver.blocksPassiveDetail(session, privateFavorites)) {
                meta = isViewportNetworkPaused() || RequestQueue.isRateLimited()
                    ? await RequestQueue.readStored(id) : await RequestQueue.enqueue(id);
            }
        } catch (error) {
            console.error(`[nHentai Pro] Failed to resolve page count for ${id}:`, error);
        } finally {
            // Cleanup listener after load (or failure)
            gallery.removeEventListener('mouseenter', priorityHandler);
        }

        if (!stillCurrent()) return;
        if (session !== currentPageSession() || session.accountMismatch
            || (privateFavorites && PageMetaResolver.isPrivateAccessBlocked(session))) {
            delete cover.dataset.pageProcessed;
            return;
        }
        if (!PageMetaResolver.hasPageCount(meta)) {
            if (isViewportNetworkPaused()) {
                // 暂停不消耗重试次数。下一次解除暂停的扫描重新观察，避免可见节点反复触发。
                delete cover.dataset.pageProcessed;
                PrefetchManager.deferredPageCounts.add(gallery);
                return;
            }
            if (PageMetaResolver.blocksPassiveDetail(session, privateFavorites)) {
                delete cover.dataset.pageProcessed;
                return;
            }
            schedulePageCountRetry(gallery, cover, href);
            return;
        }

        if (!cover.querySelector('.nh-page-number')) {
            const badge = document.createElement('div');
            badge.className = 'nh-page-number';
            badge.textContent = meta.total + 'P';
            if (getComputedStyle(cover).position === 'static') {
                cover.style.position = 'relative';
            }
            cover.appendChild(badge);
        }
    }

    function runPageNumberDisplay(context = document) {
        // GalleryMeta.refresh 总会传入本批上下文。记录增量，等本轮筛选完成后再判定可见性。
        const showNumbers = Config.get('showPageNumbers');
        const appended = context?.dataset?.nhInfiniteAppended === '1';
        if (!appended) PrefetchManager.needsFullSync = true;
        if (!showNumbers && !appended) return;
        const galleries = getGalleryNodes(context);
        if (appended) galleries.forEach(gallery => PrefetchManager.pendingAppends.add(gallery));
        if (!showNumbers) return;
        galleries.forEach(gallery => {
            cleanupLegacyPageBadges(gallery);
            const cover = gallery.querySelector('.cover');
            if (cover && !cover.dataset.pageProcessed) {
                pageObserver.observe(gallery);
            }
        });
    }

    // 预取只关注视口附近的画廊，避免无限滚动时把队列灌满。
    const PrefetchManager = {
        before: 2,
        after: 8,
        batchSize: 4,
        maxPending: 12,
        pauseQueueThreshold: 80,
        pending: new Set(),
        activeGalleries: new Set(),
        observedIndexes: new Map(),
        observedGalleries: [],
        pendingAppends: new Set(),
        deferredPageCounts: new Set(),
        deferredScan: false,
        resumeEvents: ['scroll', 'wheel', 'touchmove', 'mousedown', 'keydown', 'click'],
        needsFullSync: true,
        initialized: false,
        scanTimer: null,
        resizeHandler: null,
        scanning: false,
        observer: null,

        init() {
            if (this.initialized) return;
            this.initialized = true;
            this.observer = new IntersectionObserver((entries) => {
                let detached = false;
                entries.forEach(entry => {
                    if (!entry.target.isConnected) {
                        detached = true;
                    } else if (entry.isIntersecting && this.observedIndexes.has(entry.target)) {
                        this.activeGalleries.add(entry.target);
                    } else {
                        this.activeGalleries.delete(entry.target);
                    }
                });
                if (detached) this.pruneDetached();
                this.scheduleScan(40, false);
            }, {
                rootMargin: '320px 0px 900px 0px',
                threshold: 0
            });
            this.resizeHandler = debounce(() => this.scheduleScan(80, false), 120);
            window.addEventListener('resize', this.resizeHandler, { passive: true });
            this.resumeHandler = () => {
                if (this.deferredScan || this.deferredPageCounts.size) this.scheduleScan(60, false);
            };
            this.resumeEvents.forEach(type => window.addEventListener(type, this.resumeHandler, { passive: true }));
            this.scheduleScan(30);
        },

        teardown() {
            if (this.resumeHandler) {
                this.resumeEvents.forEach(type => window.removeEventListener(type, this.resumeHandler));
                this.resumeHandler = null;
            }
            if (this.resizeHandler) {
                window.removeEventListener('resize', this.resizeHandler);
                this.resizeHandler = null;
            }
            if (this.scanTimer) {
                clearTimeout(this.scanTimer);
                this.scanTimer = null;
            }
            if (this.observer) {
                this.observer.disconnect();
                this.observer = null;
            }
            pageObserver.disconnect();
            this.pending.clear();
            this.activeGalleries.clear();
            this.observedIndexes.clear();
            this.observedGalleries = [];
            this.pendingAppends.clear();
            this.deferredPageCounts.clear();
            this.deferredScan = false;
            this.needsFullSync = true;
            this.needsSync = false;
            this.initialized = false;
        },

        scheduleScan(delay = 80, sync = true) {
            this.needsSync ||= sync;
            if (this.scanTimer) return;
            this.scanTimer = setTimeout(() => {
                this.scanTimer = null;
                if (this.needsSync) this.syncObservedGalleries();
                this.needsSync = false;
                void this.dispatchPrefetch();
            }, delay);
        },

        getGalleryId(gallery) {
            return getGalleryNodeId(gallery) || null;
        },

        isVisibleGallery(gallery) {
            return gallery?.isConnected
                && !gallery.classList.contains(GALLERY_STATE_CLASSES.hidden)
                && !gallery.classList.contains(GALLERY_STATE_CLASSES.blacklisted)
                && !(gallery.classList.contains('blacklisted') && gallery.dataset.nhUnblacklisted !== '1'
                    && Config.get('enableFullBlacklistHide'));
        },

        isEligible(gallery) {
            return this.isVisibleGallery(gallery) && gallery.querySelector(GALLERY_SELECTORS.coverLink);
        },

        // 纯删除和增量追加共用一次原地压缩，不重新查询整页或重复观察存活节点。
        pruneDetached() {
            for (const gallery of pageObservedGalleries) {
                if (!gallery.isConnected) pageObserver.unobserve(gallery);
            }
            for (const pending of [this.pendingAppends, this.deferredPageCounts]) {
                for (const gallery of pending) {
                    if (gallery.isConnected) continue;
                    pending.delete(gallery);
                }
            }
            let next = 0;
            for (const gallery of this.observedGalleries) {
                if (!gallery.isConnected) {
                    this.observer?.unobserve(gallery);
                    this.activeGalleries.delete(gallery);
                    this.observedIndexes.delete(gallery);
                    continue;
                }
                if (this.observedGalleries[next] !== gallery) {
                    this.observedGalleries[next] = gallery;
                    this.observedIndexes.set(gallery, next);
                }
                next++;
            }
            this.observedGalleries.length = next;
        },

        syncObservedGalleries() {
            if (!this.observer) return;
            if (!this.needsFullSync && this.pendingAppends.size) {
                this.pruneDetached();
                for (const gallery of this.pendingAppends) {
                    if (this.observedIndexes.has(gallery) || !this.isEligible(gallery)) continue;
                    this.observedIndexes.set(gallery, this.observedGalleries.length);
                    this.observedGalleries.push(gallery);
                    this.observer.observe(gallery);
                }
                this.pendingAppends.clear();
                return;
            }

            // 路由替换、重排或全量刷新时才重建顺序并解除失效节点。
            this.needsFullSync = false;
            this.pendingAppends.clear();
            const galleries = getGalleryNodes(document).filter(gallery => this.isEligible(gallery));
            const indexes = new Map();
            galleries.forEach((gallery, index) => {
                indexes.set(gallery, index);
                if (!this.observedIndexes.has(gallery)) this.observer.observe(gallery);
            });
            this.observedIndexes.forEach((_, gallery) => {
                if (indexes.has(gallery)) return;
                this.observer.unobserve(gallery);
                if (!gallery.isConnected) pageObserver.unobserve(gallery);
                this.activeGalleries.delete(gallery);
            });
            this.observedIndexes = indexes;
            this.observedGalleries = galleries;
        },

        getAnchorIndex() {
            let first = -1;
            for (const gallery of this.activeGalleries) {
                const index = this.observedIndexes.get(gallery);
                if (index !== undefined && (first < 0 || index < first) && this.isVisibleGallery(gallery)) first = index;
            }
            return first;
        },

        async dispatchPrefetch() {
            if (this.scanning) return;
            this.scanning = true;

            try {
                if (document.hidden) return;
                const paused = isViewportNetworkPaused();
                this.deferredScan = paused;
                if (!paused && this.deferredPageCounts.size) {
                    for (const gallery of this.deferredPageCounts) {
                        if (gallery.isConnected && Config.get('showPageNumbers')) pageObserver.observe(gallery);
                    }
                    this.deferredPageCounts.clear();
                }
                const allowDetailPrefetch = ['inline', 'hover'].includes(Config.get('previewMode'));
                if (!allowDetailPrefetch && !Config.get('showPageNumbers')) return;
                if (RequestQueue.queue.length >= this.pauseQueueThreshold) return;

                const galleries = this.observedGalleries;
                if (!galleries.length) return;

                const anchor = this.getAnchorIndex();
                if (anchor < 0) return;

                const start = Math.max(0, anchor - this.before);
                const end = Math.min(galleries.length - 1, anchor + this.after);
                const capacity = Math.min(this.batchSize, Math.max(0, this.maxPending - this.pending.size));
                if (capacity <= 0) return;
                const nearby = galleries.slice(start, end + 1).filter(gallery => this.isVisibleGallery(gallery));
                const session = currentPageSession();
                const privateFavorites = PageMetaResolver.isPrivateFavorites();
                await PageMetaResolver.prewarm(nearby.map(gallery => this.getGalleryId(gallery)));
                if (paused || isViewportNetworkPaused()) {
                    this.deferredScan = true;
                    return;
                }
                if (session !== currentPageSession() || PageMetaResolver.blocksPassiveDetail(session, privateFavorites)
                    || RequestQueue.isRateLimited()) return;
                if (!allowDetailPrefetch || !['inline', 'hover'].includes(Config.get('previewMode'))) return;

                let dispatched = 0;
                for (const gallery of nearby) {
                    if (dispatched >= capacity) break;
                    if (!this.isVisibleGallery(gallery)) continue;
                    const id = this.getGalleryId(gallery);
                    if (!id) continue;

                    const pageMeta = PageMetaResolver.getStoredMeta(PageMetaResolver.getActiveEntry(), id, true);
                    if (pageMeta) {
                        if (isCompleteMeta(pageMeta, id)) {
                            cache.set(id, pageMeta);
                        }
                        RuntimeMetrics.prefetchSkipped++;
                        continue;
                    }

                    if (cache.has(id) || this.pending.has(id) || RequestQueue.inFlight.has(id) || RequestQueue.queuedMap.has(id)) {
                        RuntimeMetrics.prefetchSkipped++;
                        continue;
                    }

                    this.pending.add(id);
                    RuntimeMetrics.prefetchScheduled++;
                    dispatched++;
                    RequestQueue.enqueue(id).finally(() => {
                        this.pending.delete(id);
                    });
                }
            } finally {
                this.scanning = false;
            }
        },

        getStats() {
            return {
                pending: this.pending.size,
                prefetchScheduled: RuntimeMetrics.prefetchScheduled,
                prefetchSkipped: RuntimeMetrics.prefetchSkipped
            };
        }
    };

    // GalleryMeta 是画廊元数据能力的唯一外部 interface。
    // Resolver、RequestQueue、PrefetchManager 与缓存均属于内部 implementation。
    let fallbackRateLimitedUntil = 0;

    const GalleryMeta = {
        get(id, { priority = 'normal' } = {}) {
            const targetId = String(id || '').trim();
            if (!/^\d+$/.test(targetId)) return Promise.resolve(null);

            return getCompleteMeta(targetId, { priority });
        },

        refresh(context = document, data = NhentaiUserscriptBridge.getData()) {
            if (typeof currentPageSession === 'function') {
                const session = currentPageSession();
                if (PageMetaResolver.isPrivateFavorites() && PageMetaResolver.isPrivateAccessBlocked(session)) data = null;
            }
            const pageContext = PageMetaResolver.getContext();
            const seeded = PageMetaResolver.seedFromUserscriptContext(pageContext, data);
            if (!seeded && Array.isArray(data?.galleries) && data.galleries.length) {
                PageMetaResolver.storeInlineEntries(data.galleries);
            }
            PageMetaResolver.rememberUserscriptCurrentGallery(data);
            PrefetchManager.init();
            runPageNumberDisplay(context);
            PrefetchManager.scheduleScan(60);
        },

        pruneDetached() {
            if (typeof PrefetchManager !== 'undefined') PrefetchManager.pruneDetached();
        },

        // 分页、列表和详情共用一个截止时间，调用方不持有队列或时钟。
        getRateLimitRemainingMs() {
            if (typeof RequestQueue !== 'undefined') return RequestQueue.getRateLimitRemainingMs();
            return Math.max(0, fallbackRateLimitedUntil - Date.now());
        },

        noteRateLimit(headers, status = 429) {
            // 保留分页原有的长 Retry-After 上限，让队列也等待完整的分页冷却时间。
            if (status !== 429) return;
            if (typeof RequestQueue !== 'undefined') {
                RequestQueue.handleRateLimitedResponse({ headers }, GalleryMetaTransport.now(), 2147483647 - 20);
                return;
            }
            const now = Date.now();
            const delay = GalleryMetaQueuePolicy.getRateLimitBackoffMs(headers, now, 2147483647 - 20) || 5000;
            fallbackRateLimitedUntil = Math.max(fallbackRateLimitedUntil, now + delay);
        },

        getRateLimitBackoffMs(headers, now, maxDelayMs) {
            return GalleryMetaQueuePolicy.getRateLimitBackoffMs(headers, now, maxDelayMs);
        },

        snapshot() {
            return Object.freeze({
                queue: Object.freeze({ ...RequestQueue.getStats() }),
                prefetch: Object.freeze({ ...PrefetchManager.getStats() })
            });
        }
    };

    // 同一组 CDN 候选共享请求。每个调用方只释放自己的订阅，最后一个离开才停止下载。
    const ImageLoader = (() => {
        const priorities = { current: 4, jump: 3, nearby: 2, preload: 1 };
        const jobs = new Map();
        const stats = { shared: 0, fallbacks: 0, failed: 0 };
        const mobile = () => window.matchMedia('(max-width: 900px), (pointer: coarse)').matches;
        const limit = () => mobile() ? 2 : 4;
        let readerLimit = 0;
        let readerActive = 0;
        let readerPaused = false;
        let active = 0;
        let retryOrder = 0;

        function setReaderLimit(value) {
            const next = ReaderSettings.number('concurrency', value);
            if (next === readerLimit) return;
            readerLimit = next;
            pump();
        }

        function setReaderPaused(paused) {
            if (readerPaused === paused) return;
            readerPaused = paused;
            // 松手后先由阅读器剔除旧窗口的排队订阅，再恢复调度。
            if (!paused) queueMicrotask(pump);
        }

        function releaseSlot(job) {
            if (!job.running) return;
            job.running = false;
            active--;
            if (job.reader) readerActive--;
        }

        function canRun(job, deviceLimit = limit()) {
            if (job.reader && readerPaused) return false;
            // 切换备用源时旧槽位仍计入活跃数。交接或调低上限后，已有请求可结束，但不能超额续用。
            const extra = job.running ? 0 : 1;
            if (!readerLimit) return active + extra <= deviceLimit;
            return job.reader ? readerActive + extra <= readerLimit : active - readerActive + extra <= deviceLimit;
        }

        function finish(job, url) {
            jobs.delete(job.key);
            releaseSlot(job);
            for (const client of job.clients) client.resolve(url);
            job.clients.clear();
            // 批量释放会话时，先让同批排队订阅全部退出，再补位。
            if (url === null) queueMicrotask(pump);
            else pump();
        }

        function attempt(job) {
            const image = new Image();
            const url = job.urls[job.index++];
            image.referrerPolicy = 'no-referrer';
            image.fetchPriority = job.rank >= priorities.jump ? 'high' : 'low';
            const cleanup = abort => {
                clearTimeout(timer);
                image.onload = image.onerror = null;
                if (abort) image.removeAttribute('src');
                job.abort = null;
            };
            const fail = () => {
                cleanup(true);
                if (job.index < job.urls.length) {
                    stats.fallbacks++;
                    if (!canRun(job)) {
                        releaseSlot(job);
                        // jobs 同时保存等待和在途任务，保留下一 URL 索引，插回同优先级队头。
                        job.retryOrder = ++retryOrder;
                        pump();
                    } else attempt(job);
                } else {
                    stats.failed++;
                    finish(job, null);
                }
            };
            const timer = setTimeout(fail, 25000);
            job.abort = () => cleanup(true);
            image.onerror = fail;
            image.onload = () => {
                cleanup(false);
                finish(job, url);
            };
            image.src = url;
        }

        function pump() {
            // 默认共享原总上限。手动指定阅读并发时，预览仍按设备上限调度。
            const deviceLimit = limit();
            while (readerLimit || active < deviceLimit) {
                let next;
                for (const job of jobs.values()) {
                    if (job.running || !canRun(job, deviceLimit)) continue;
                    if (!next || job.rank > next.rank
                        || (job.rank === next.rank && job.retryOrder > next.retryOrder)) next = job;
                }
                if (!next) break;
                next.running = true;
                active++;
                if (next.reader) readerActive++;
                attempt(next);
            }
        }

        function subscribe(pathOrUrls, priority = 'nearby', reader = false) {
            const urls = Array.isArray(pathOrUrls) ? pathOrUrls : buildImageCandidateUrls(pathOrUrls);
            const candidates = [...new Set(urls.filter(Boolean))];
            const key = candidates[0];
            let job = jobs.get(key);
            if (job) stats.shared++;
            else {
                job = { key, urls: candidates, clients: new Set(), index: 0, rank: 0, retryOrder: 0, reader };
                jobs.set(key, job);
            }
            const client = { rank: priorities[priority] || 1, reader };
            const promise = new Promise(resolve => { client.resolve = resolve; });
            job.clients.add(client);
            job.rank = Math.max(job.rank, client.rank);
            if (candidates.length) pump();
            else finish(job, null);
            return {
                promise,
                get queued() { return !job.running && job.clients.has(client); },
                promote(name) {
                    if (!job.clients.has(client)) return;
                    client.rank = Math.max(client.rank, priorities[name] || 1);
                    job.rank = Math.max(job.rank, client.rank);
                },
                cancel() {
                    if (!job.clients.delete(client)) return;
                    client.resolve(null);
                    if (job.clients.size) {
                        const remaining = [...job.clients];
                        job.rank = Math.max(...remaining.map(item => item.rank));
                        // 混合订阅沿用原槽位，最后一个同类订阅退出时才交接。
                        if (!remaining.some(item => item.reader === job.reader)) {
                            job.reader = remaining[0].reader;
                            if (job.running) readerActive += job.reader ? 1 : -1;
                            queueMicrotask(pump);
                        }
                        return;
                    }
                    job.abort?.();
                    finish(job, null);
                }
            };
        }

        function snapshot() {
            let subscribers = 0;
            for (const job of jobs.values()) subscribers += job.clients.size;
            return { ...stats, active, limit: limit(), readerLimit: readerLimit || limit(), readerActive, queued: jobs.size - active, subscribers };
        }

        // 不保留已结束的任务，手动重试会从 attempt 0 重新请求。
        return { subscribe, mobile, snapshot, setReaderLimit, setReaderPaused };
    })();

    const READING_MODE_PROGRESS_KEY = 'nh_reading_mode_progress_v1';
    const READING_LIBRARY_KEY = 'nh_reading_library_v1';
    const READING_RECORD_LIMIT = 200;

    // 兼容旧备份的数字字符串，避免 true、[1] 等经 Number 转成有效页码。
    function readingNumber(value) {
        return typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
    }

    function validReadingTimestamp(value) {
        return Number.isSafeInteger(value) && value >= 0 && value <= Date.now() + 86400000;
    }

    function validReadingId(value) {
        return (typeof value === 'string' || typeof value === 'number')
            && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
    }

    const ReadingModeStorage = {
        lastSave: null,

        getReadingState(progress) {
            const page = readingNumber(progress?.page);
            const total = readingNumber(progress?.total);
            if (total > 0 && page >= total) return 'finished';
            return page > 1 ? 'reading' : 'unread';
        },

        normalize(record) {
            const page = readingNumber(record?.page);
            const total = readingNumber(record?.total ?? 0);
            const updatedAt = readingNumber(record?.updatedAt ?? 0);
            // 旧版允许缺少总页数与时间，此时 0 代表未知。
            if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(total) || total < 0
                || (total && page > total) || !validReadingTimestamp(updatedAt)) return null;
            return { page, total, updatedAt };
        },

        parse(raw, includeDeleted = false) {
            const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
            const all = {};
            if (includeDeleted && validReadingTimestamp(data._meta?.floor)) all._meta = { floor: data._meta.floor };
            for (const [id, record] of Object.entries(data)) {
                if (!validReadingId(id)) continue;
                if (record?.deletedAt != null) {
                    if (includeDeleted && validReadingTimestamp(record.deletedAt)) all[id] = { deletedAt: record.deletedAt };
                    continue;
                }
                const normalized = this.normalize(record);
                if (normalized) all[id] = normalized;
            }
            return all;
        },

        readAll() {
            try {
                return this.parse(GMCompat.getValue(READING_MODE_PROGRESS_KEY));
            } catch (error) {
                return {};
            }
        },

        get(galleryId) {
            return validReadingId(galleryId) ? this.readAll()[galleryId] || null : null;
        },

        set(galleryId, record, preserveExisting = false) {
            if (!validReadingId(galleryId)) return 0;
            const id = String(galleryId);
            // close 会再次提交当前页。hasChangedPage 在首次翻页后一直为真，
            // 因而还要比较本会话上次提交的页码，不能用远端页码的大小判断回读。
            const active = typeof ReadingMode !== 'undefined' && ReadingMode.sessionId
                && String(ReadingMode.currentGalleryId) === id;
            const actionAt = active ? (ReadingMode.hasChangedPage ? ReadingMode.lastPageChangeAt : ReadingMode.openedAt) : null;
            const next = this.normalize({ ...record, updatedAt: record?.updatedAt ?? actionAt ?? Date.now() });
            if (!next) return 0;
            const sessionId = active ? ReadingMode.sessionId : null;
            const save = { sessionId, id, page: next.page, actionAt: record.updatedAt ?? actionAt };
            if (active) preserveExisting ||= !ReadingMode.hasChangedPage;
            else if (record.updatedAt == null) preserveExisting ||= this.get(id)?.page === next.page;
            return this.merge({ [id]: next }, preserveExisting, save);
        },

        // 墓碑只供写事务使用，单独限量，不占用在读作品名额，也不进入导出。
        trim(all) {
            const entries = Object.entries(all);
            const recent = field => entries.filter(([, item]) => item[field] != null)
                .sort((a, b) => b[1][field] - a[1][field]);
            const deleted = recent('deletedAt');
            const kept = Object.fromEntries([...recent('updatedAt').slice(0, READING_RECORD_LIMIT),
                ...deleted.slice(0, READING_RECORD_LIMIT)]);
            // 按时间倒序，首个淘汰项就是本次淘汰的最大删除时间。旧数据没有下界，仍接受时间 0。
            const evicted = deleted[READING_RECORD_LIMIT];
            if (evicted) kept._meta = { floor: Math.max(all._meta?.floor ?? 0, evicted[1].deletedAt) };
            else if (all._meta) kept._meta = all._meta;
            return kept;
        },

        // 单条和全清沿用 ID 接口，分组清空传入确认时的快照，只返回最终事务实际删除的版本。
        async erase(targets = null, tab = null) {
            const expected = tab === 'finished' ? 'finished' : 'reading';
            let removed;
            const ok = await GMCompat.updateValue(READING_MODE_PROGRESS_KEY, (raw, replay) => {
                const all = this.parse(raw, true);
                const deletedAt = Date.now();
                const previous = removed;
                removed = new Map();
                let changed = false;
                for (const target of targets ?? Object.keys(all)) {
                    const id = tab ? target.id : target;
                    if (!validReadingId(id)) continue;
                    const latest = all[id];
                    if (latest?.deletedAt != null) {
                        if (replay && previous.get(id) === latest.deletedAt) removed.set(id, latest.deletedAt);
                        continue;
                    }
                    if (tab && (!latest || latest.updatedAt !== target.updatedAt
                        || latest.page !== target.page || latest.total !== target.total
                        || this.getReadingState(latest) !== expected)) continue;
                    all[id] = { deletedAt };
                    removed.set(id, deletedAt);
                    changed = true;
                }
                if (changed) return JSON.stringify(this.trim(all));
            });
            if (!ok) throw new Error('Reading progress write failed');
            return removed;
        },

        // 只提交本次阅读或导入的记录，避免把旧缓存中已淘汰的作品带回来。
        merge(records, preserveExisting = false, save = null) {
            if (!records || typeof records !== 'object' || Array.isArray(records)) return 0;
            const incoming = this.parse(records);
            if (!Object.keys(incoming).length) return 0;
            let merged = 0;
            const result = GMCompat.updateValue(READING_MODE_PROGRESS_KEY, (raw, replay) => {
                const all = this.parse(raw, true);
                const floor = all._meta?.floor;
                // 上一次保存可能仍在排队。到实际提交时才知道是否需要重试。
                const repeated = save?.sessionId && this.lastSave?.sessionId === save.sessionId
                    && this.lastSave.id === save.id && this.lastSave.page === save.page
                    && this.lastSave.actionAt === save.actionAt;
                merged = 0;
                for (const [galleryId, record] of Object.entries(incoming)) {
                    const existing = all[galleryId];
                    // 未翻页时 updatedAt 是打开时间。下界只拦截此前的会话，之后新开的单页作品也要记为已读。
                    if (repeated || (preserveExisting && existing)) continue;
                    if ((floor != null && record.updatedAt <= floor) || existing?.deletedAt >= record.updatedAt
                        || existing?.updatedAt > record.updatedAt) continue;
                    if (replay && existing?.updatedAt === record.updatedAt && existing.page === record.page
                        && existing.total === record.total) continue;
                    all[galleryId] = record;
                    merged++;
                }
                return merged ? JSON.stringify(this.trim(all)) : undefined;
            }, { optimistic: true, keepInMemory: true });
            if (save) {
                const committed = ok => { if (ok) this.lastSave = save; };
                if (typeof result?.then === 'function') result.then(committed);
                else committed(result);
            }
            return merged;
        }
    };

    // watchValues 统一处理两种 GM 监听器及 focus / visibilitychange 兜底。
    // 阅读中的远端变更只更新缓存，不移动正在看的页面。
    GMCompat.watchValues([READING_MODE_PROGRESS_KEY], () => {
        if (typeof ReadingMode === 'undefined' || typeof getGalleryNodes !== 'function' || ReadingMode.isOpen()) return;
        ReadingMode.updateEntryButtonText();
        applyReadingProgressBadges(document);
    });

    // 独立于页码进度的阅读库。公开方法均可 await，GM4 首次读取不依赖启动预读。
    // 摘要与稍后阅读分别按 lastOpenedAt / readLaterAt 合并，取消标记也保留时间。
    const ReadingLibrary = (() => {
        const key = READING_LIBRARY_KEY;
        let loading;

        function normalize(input) {
            if (!validReadingId(input?.galleryId)) return null;
            const galleryId = String(input.galleryId);
            const total = readingNumber(input.total ?? 0);
            const lastOpenedAt = readingNumber(input.lastOpenedAt ?? 0);
            const readLaterAt = readingNumber(input.readLaterAt ?? 0);
            if (!Number.isSafeInteger(total) || total < 0
                || !validReadingTimestamp(lastOpenedAt) || !validReadingTimestamp(readLaterAt)) return null;
            const languageIds = Array.isArray(input.languageIds) ? input.languageIds : [];
            return {
                galleryId,
                title: typeof input.title === 'string' ? input.title.trim().slice(0, 512) : '',
                thumbnail: typeof input.thumbnail === 'string' ? input.thumbnail.trim().slice(0, 2048) : '',
                total,
                languageIds: [...new Set(languageIds.map(readingNumber)
                    .filter(id => Number.isSafeInteger(id) && id > 0).map(String))].slice(0, 32),
                lastOpenedAt,
                readLater: input.readLater === true,
                readLaterAt
            };
        }

        function combine(entries, input) {
            const next = normalize(input);
            if (!next) return false;
            const current = entries[next.galleryId];
            if (!current) {
                entries[next.galleryId] = next;
                return true;
            }
            const newer = next.lastOpenedAt >= current.lastOpenedAt;
            const marked = next.readLaterAt > current.readLaterAt
                || (!current.readLaterAt && !current.readLater && next.readLater);
            if (!newer && !marked) return false;
            const summary = newer ? next : current;
            const flag = marked ? next : current;
            entries[next.galleryId] = { ...summary, readLater: flag.readLater, readLaterAt: flag.readLaterAt };
            return true;
        }

        function parse(raw) {
            const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
            const entries = {};
            for (const record of Object.values(data?.entries ?? {})) combine(entries, record);
            return { paused: data?.paused === true, entries };
        }

        function recent(state) {
            const activity = item => Math.max(item.lastOpenedAt, item.readLaterAt);
            return Object.values(state.entries).sort((a, b) => activity(b) - activity(a)).slice(0, READING_RECORD_LIMIT);
        }

        async function read() {
            // 一次渲染的多次并发查询共享读取，下一次读取可见无监听器管理器上的跨页更改。
            loading ??= GMCompat.refreshValues([key]).finally(() => { loading = null; });
            await loading;
            const raw = GMCompat.getValue(key);
            if (GMCompat.hasReadError(key)) throw new Error('Reading library read failed');
            return parse(raw);
        }

        async function update(edit, options) {
            let result;
            const ok = await GMCompat.updateValue(key, (raw, replay) => {
                const state = parse(raw);
                result = edit(state, replay);
                if (result === undefined) return;
                state.entries = Object.fromEntries(recent(state).map(item => [item.galleryId, item]));
                return JSON.stringify(state);
            }, options);
            if (!ok) throw new Error('Reading library write failed');
            return result;
        }

        return {
            async getAll() {
                return recent(await read());
            },
            async get(galleryId) {
                if (!validReadingId(galleryId)) return null;
                return (await read()).entries[galleryId] || null;
            },
            async upsert(summary) {
                const lastOpenedAt = summary?.lastOpenedAt ?? Date.now();
                return await update(({ entries, paused }) => {
                    if (paused) return;
                    const current = entries[summary?.galleryId];
                    const item = { ...current, ...summary, lastOpenedAt };
                    if (combine(entries, item)) return entries[item.galleryId];
                }) ?? null;
            },
            async remove(galleryId) {
                if (!validReadingId(galleryId)) return false;
                return await update(({ entries }) => {
                    if (!Object.hasOwn(entries, galleryId)) return;
                    delete entries[galleryId];
                    return true;
                }) ?? false;
            },
            async clearTab(snapshots, tab) {
                if (!['continue', 'finished', 'later'].includes(tab)) return;
                const removed = tab === 'later' ? null : await ReadingModeStorage.erase(snapshots, tab);
                if (removed && !removed.size) return;
                return update(({ entries }) => {
                    // 两个键分开提交。等待阅读库写入期间可能又有翻页，摘要仅随本次墓碑删除。
                    let progress;
                    if (removed) {
                        const raw = GMCompat.getValue(READING_MODE_PROGRESS_KEY);
                        if (GMCompat.hasReadError(READING_MODE_PROGRESS_KEY)) throw new Error('Reading progress read failed');
                        progress = ReadingModeStorage.parse(raw, true);
                    }
                    let changed = false;
                    for (const { id, lastOpenedAt, readLaterAt } of snapshots) {
                        if (!validReadingId(id)) continue;
                        const item = entries[id];
                        if (!item) continue;
                        if (tab === 'later') {
                            if (!item.readLater || item.readLaterAt !== readLaterAt) continue;
                            item.readLater = false;
                            item.readLaterAt = Math.max(Date.now(), item.readLaterAt + 1);
                        } else {
                            if (!removed.has(id) || progress[id]?.deletedAt !== removed.get(id)
                                || item.readLater || item.lastOpenedAt !== lastOpenedAt) continue;
                            delete entries[id];
                        }
                        changed = true;
                    }
                    return changed || undefined;
                }, { refreshBefore: removed ? [READING_MODE_PROGRESS_KEY] : [] });
            },
            clear() {
                return update(state => {
                    state.entries = {};
                    return true;
                });
            },
            async merge(records) {
                if (!records || typeof records !== 'object') return 0;
                return await update(({ entries }) => {
                    let count = 0;
                    for (const record of Object.values(records)) {
                        if (combine(entries, record)) count++;
                    }
                    return count || undefined;
                }) ?? 0;
            },
            async getReadLater() {
                return recent(await read()).filter(item => item.readLater).sort((a, b) => b.readLaterAt - a.readLaterAt);
            },
            async toggleReadLater(galleryId, summary = {}) {
                if (!validReadingId(galleryId)) return null;
                let change, applied;
                return await update(({ entries }, replay) => {
                    const current = entries[galleryId];
                    // 两次写前读取可以重新决定切换方向，写后重放只能补回同一次操作。
                    if (!replay) change = {
                        readLater: !current?.readLater,
                        readLaterAt: Math.max(Date.now(), (current?.readLaterAt ?? 0) + 1)
                    };
                    if (replay && current?.readLaterAt >= change.readLaterAt) {
                        applied = current.readLater;
                        return;
                    }
                    const item = normalize({
                        ...summary, ...current, galleryId, ...change,
                        lastOpenedAt: current?.lastOpenedAt ?? 0
                    });
                    if (!item) return;
                    entries[galleryId] = item;
                    return item.readLater;
                }) ?? applied ?? null;
            },
            async isReadLater(galleryId) {
                return (await this.get(galleryId))?.readLater === true;
            },
            async isPaused() {
                return (await read()).paused;
            },
            setPaused(paused) {
                return update(state => {
                    state.paused = paused === true;
                    return state.paused;
                });
            }
        };
    })();

    // 列表封面上的阅读进度角标，单页作品读到第一页即已读完。
    function applyReadingProgressBadges(context, targetId = '') {
        const galleries = Array.isArray(context) ? context : getGalleryNodes(context);
        if (!galleries.length) return;
        const all = ReadingMode.isEnabled() ? ReadingModeStorage.readAll() : {};
        galleries.forEach(gallery => {
            const cover = gallery.querySelector(GALLERY_SELECTORS.coverLink);
            if (!cover) return;
            const id = (cover.getAttribute('href') || '').match(/\/g\/(\d+)\//)?.[1];
            if (targetId && targetId !== id) return;
            const record = id ? all[id] : null;
            const page = Number(record?.page) || 0;
            let badge = cover.querySelector('.nh-read-progress');
            const state = ReadingModeStorage.getReadingState(record);
            if (state === 'unread') {
                badge?.remove();
                return;
            }
            if (!badge) {
                badge = document.createElement('div');
                badge.className = 'nh-read-progress';
                if (getComputedStyle(cover).position === 'static') {
                    cover.style.position = 'relative';
                }
                cover.appendChild(badge);
            }
            const total = Number(record.total) || 0;
            const finished = state === 'finished';
            badge.classList.toggle('is-finished', finished);
            badge.textContent = finished
                ? getUIText('reading_progress_finished')
                : `${page}${total ? `/${total}` : ''}`;
        });
    }

    // 本地单本屏蔽与账号标签黑名单分别存储，临时显示只影响本页会话。
    const GalleryBlocklist = (() => {
        const key = 'nh_blocked_galleries_v1';
        const t = galleryUIText;
        const store = createGalleryStore(key, normalize, changed);
        let revealBlocked = false;
        let route = location.pathname + location.search;
        let manager, undoToast;
        const has = id => validReadingId(id) && Object.hasOwn(store.get(), id);
        const titleOf = text => typeof text === 'string' ? text.trim().slice(0, 512) : '';

        function normalize(raw) {
            const records = {};
            const latest = Date.now() + 86400000;
            for (const [index, item] of Object.entries(raw ?? {})) {
                if (!item || typeof item !== 'object') continue;
                const inputId = item.id ?? (Array.isArray(raw) ? '' : index);
                if (!validReadingId(inputId)) continue;
                const id = String(inputId);
                if (!Array.isArray(raw) && id !== index) continue;
                const blockedAt = item.blockedAt;
                if (!Number.isSafeInteger(blockedAt) || blockedAt < 0 || blockedAt > latest) continue;
                if (!records[id] || blockedAt > records[id].blockedAt) {
                    records[id] = { id, title: titleOf(item.title), blockedAt };
                }
            }
            return records;
        }

        function changed(previous) {
            if (undoToast && !has(undoToast.dataset.id)) undoToast.remove();
            // 同一本可能在热门、最新和追加页重复出现。只重算拉黑状态变化的卡片。
            const affected = getGalleryNodes().filter(gallery => {
                const id = getGalleryNodeId(gallery);
                return Object.hasOwn(previous, id) !== has(id);
            });
            mountDetail();
            if (affected.length) applyGalleryVisibility(affected);
            manager?.render();
        }

        function restore(ids) {
            const targets = (Array.isArray(ids) ? ids : [ids]).filter(validReadingId);
            if (!targets.length) return Promise.resolve(false);
            return store.update(records => {
                for (const id of targets) delete records[id];
                return records;
            });
        }

        function block(id, title = '') {
            if (!validReadingId(id) || has(id)) return Promise.resolve(false);
            id = String(id);
            const item = { id, title: titleOf(title), blockedAt: Date.now() };
            const save = store.update(records => {
                records[id] = item;
                return records;
            });
            undoToast?.remove();
            const toast = showToast(t('gallery_block_added', '已拉黑 #{id}', 'Blocked #{id}').replace('{id}', id),
                { duration: 6000 });
            if (toast) {
                undoToast = toast;
                toast.dataset.id = id;
                toast.appendChild(galleryButton('nh-blacklist-undo', getUIText('quick_blacklist_undo'), () => {
                    toast.remove();
                    void restore(id);
                }));
                save.then(ok => { if (!ok) toast.remove(); });
            }
            return save;
        }

        async function exportData() {
            return store.snapshot();
        }

        async function merge(input) {
            const incoming = normalize(typeof input === 'string' ? JSON.parse(input) : input);
            if (!Object.keys(incoming).length) return 0;
            let count;
            const ok = await store.update(records => {
                count = 0;
                for (const item of Object.values(incoming)) {
                    if (records[item.id]?.blockedAt >= item.blockedAt) continue;
                    records[item.id] = item;
                    count++;
                }
                return count ? records : undefined;
            });
            if (!ok) throw new Error('Gallery blocklist write failed');
            return count;
        }

        function blockLabel() {
            return t('gallery_block', '拉黑本子', 'Block gallery');
        }

        function apply(gallery, id, meta) {
            if (revealBlocked) syncRoute();
            const blocked = has(id);
            const revealed = blocked && revealBlocked;
            setGalleryClass(gallery, 'nh-gallery-blocked', blocked);
            setGalleryClass(gallery, 'nh-block-revealed', revealed);
            let button = gallery.querySelector('.nh-block-gallery-btn');
            if (!validReadingId(id)) {
                button?.remove();
                return false;
            }
            if (!button) {
                button = galleryButton('nh-block-gallery-btn', '', () => {
                    // Svelte 可复用卡片。点击时再次核对链接，防止操作上一部作品。
                    const currentId = getGalleryNodeId(gallery);
                    if (!currentId || currentId !== button.dataset.id) return;
                    if (has(currentId)) void restore(currentId);
                    else void block(currentId, gallery.querySelector('.caption')?.textContent || button.dataset.title);
                });
                gallery.appendChild(button);
            }
            if (button.dataset.id !== id) {
                button.dataset.id = id;
                button.dataset.title = '';
            }
            if (meta?.title && button.dataset.title !== meta.title) button.dataset.title = meta.title;
            const label = revealed ? t('gallery_block_restore', '已拉黑 · 恢复', 'Blocked · Restore') : blockLabel();
            if (button.title !== label) {
                button.title = label;
                button.setAttribute('aria-label', label);
                button.textContent = revealed ? label : '';
            }
            return blocked && !revealed;
        }

        // 追加页可能只替换 URL，不触发列表挂载。先更新路由，再重算临时显示过的旧卡片。
        function syncRoute() {
            const current = location.pathname + location.search;
            if (route === current) return;
            route = current;
            if (!revealBlocked) return;
            revealBlocked = false;
            const revealed = document.querySelectorAll('.gallery.nh-block-revealed');
            if (revealed.length) applyGalleryVisibility(revealed);
            if (typeof GalleryFilters !== 'undefined') GalleryFilters.syncBar?.();
        }

        window.addEventListener('popstate', syncRoute);
        window.navigation?.addEventListener?.('currententrychange', syncRoute);

        function mountDetail() {
            syncRoute();
            const id = getCurrentGalleryIdFromLocation();
            const group = validReadingId(id) && (document.querySelector('#bigcontainer .buttons.btn-group')
                || document.querySelector('#bigcontainer .buttons') || document.querySelector('#info .buttons'));
            let button = document.getElementById('nh-block-detail');
            if (!group) {
                button?.remove();
                return;
            }
            if (!button) {
                // 不使用 .secondary，避免被阅读器误认为原站主题按钮。
                button = galleryButton('nh-block-detail', '', () => {
                    const currentId = getCurrentGalleryIdFromLocation();
                    if (currentId !== button.dataset.id) return;
                    if (has(currentId)) void restore(currentId);
                    else void block(currentId, document.querySelector('#info h1')?.textContent || document.title);
                });
                button.id = 'nh-block-detail';
            }
            if (button.parentElement !== group) group.appendChild(button);
            const blocked = has(id);
            if (button.dataset.id !== id) button.dataset.id = id;
            const label = blocked ? t('gallery_unblock', '已拉黑（取消）', 'Blocked (unblock)') : blockLabel();
            if (button.textContent !== label) {
                button.textContent = label;
                button.setAttribute('aria-pressed', String(blocked));
            }
        }

        function setReveal(enabled) {
            syncRoute();
            if (revealBlocked === Boolean(enabled)) return;
            revealBlocked = Boolean(enabled);
            runLanguageFilter();
        }

        function openManager() {
            if (manager) return;
            store.init();
            const dialog = document.createElement('dialog');
            dialog.id = 'nh-block-manager';
            dialog.setAttribute('aria-labelledby', 'nh-block-heading');
            const selected = new Set();
            const pageSize = 100;
            let limit = pageSize;

            const header = document.createElement('header');
            const heading = document.createElement('strong');
            heading.id = 'nh-block-heading';
            const close = galleryButton('nh-block-close', '×', () => dialog.close());
            close.setAttribute('aria-label', getUIText('reading_mode_dismiss'));
            header.append(heading, close);

            const tools = document.createElement('div');
            tools.className = 'nh-block-tools';
            const search = document.createElement('input');
            search.type = 'search';
            search.placeholder = t('gallery_block_search', '搜索标题或 ID', 'Search by title or ID');
            search.setAttribute('aria-label', search.placeholder);
            const sort = document.createElement('select');
            sort.setAttribute('aria-label', t('gallery_block_sort', '排序', 'Sort by'));
            sort.add(new Option(t('gallery_block_time', '最近拉黑', 'Recently blocked'), 'time'));
            sort.add(new Option(t('gallery_block_title', '按标题', 'Title'), 'title'));
            tools.append(search, sort);
            const list = document.createElement('div');
            list.className = 'nh-block-list';
            const footer = document.createElement('footer');
            const status = document.createElement('div');
            status.setAttribute('role', 'status');
            const bulk = galleryButton('nh-block-bulk', '', () => void restore([...selected]));
            const clear = galleryButton('nh-block-clear', t('gallery_block_clear', '清空', 'Clear all'), () => {
                if (window.confirm(t('gallery_block_confirm', '确定清空单本黑名单？', 'Clear all blocked galleries?'))) {
                    void restore(Object.keys(store.get()));
                }
            });
            const download = galleryButton('nh-block-export', t('gallery_block_export', '导出', 'Export'), async () => {
                let snapshot;
                try {
                    snapshot = await exportData();
                } catch {
                    status.textContent = getUIText('library_read_failed');
                    return;
                }
                const file = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
                const link = document.createElement('a');
                link.download = 'nh-blocked-galleries.json';
                link.href = URL.createObjectURL(file);
                link.click();
                setTimeout(() => URL.revokeObjectURL(link.href), 1000);
            });
            const file = document.createElement('input');
            file.type = 'file';
            file.accept = '.json,application/json';
            file.hidden = true;
            const upload = galleryButton('nh-block-import', t('gallery_block_import', '合并导入', 'Merge import'), () => file.click());
            file.onchange = async () => {
                if (!file.files[0]) return;
                try {
                    const data = JSON.parse(await file.files[0].text());
                    if (!Object.keys(normalize(data)).length) throw new Error('No records');
                    const count = await merge(data);
                    status.textContent = t('gallery_block_merged', '已合并 {n} 本', 'Merged {n} galleries').replace('{n}', count);
                } catch {
                    status.textContent = t('gallery_block_import_error', '导入失败，请检查文件和存储。', 'Import failed. Check the file and storage.');
                } finally {
                    file.value = '';
                }
            };
            footer.append(download, upload, file, clear, bulk);
            dialog.append(header, tools, list, status, footer);

            function updateSelection() {
                bulk.disabled = !selected.size;
                bulk.textContent = t('gallery_block_bulk', '恢复所选 ({n})', 'Restore selected ({n})').replace('{n}', selected.size);
            }

            function render() {
                for (const id of selected) if (!has(id)) selected.delete(id);
                const entries = Object.values(store.get());
                heading.textContent = t('gallery_block_list', '单本黑名单', 'Blocked galleries') + ' · ' + entries.length;
                clear.disabled = download.disabled = !entries.length;
                const query = search.value.trim().toLowerCase().replace(/^#/, '');
                const matched = entries.filter(item => item.id.includes(query) || item.title.toLowerCase().includes(query));
                matched.sort(sort.value === 'title'
                    ? (a, b) => a.title.localeCompare(b.title)
                    : (a, b) => b.blockedAt - a.blockedAt);
                const rows = document.createDocumentFragment();
                for (const item of matched.slice(0, limit)) {
                    const row = document.createElement('div');
                    row.className = 'nh-block-item';
                    const label = document.createElement('label');
                    const checkbox = document.createElement('input');
                    checkbox.type = 'checkbox';
                    checkbox.checked = selected.has(item.id);
                    checkbox.onchange = () => {
                        if (checkbox.checked) selected.add(item.id);
                        else selected.delete(item.id);
                        updateSelection();
                    };
                    const text = document.createElement('span');
                    text.textContent = '#' + item.id + '  ' + item.title;
                    text.title = text.textContent;
                    label.append(checkbox, text);
                    row.append(label, galleryButton('nh-block-single', t('gallery_restore', '恢复', 'Restore'), () => void restore(item.id)));
                    rows.appendChild(row);
                }
                if (matched.length > limit) {
                    rows.appendChild(galleryButton('nh-block-more', t('gallery_block_more', '显示更多', 'Show more'), () => {
                        limit += pageSize;
                        render();
                    }));
                }
                if (!matched.length) rows.append(t('gallery_block_empty', '没有符合条件的作品', 'No matching galleries'));
                list.replaceChildren(rows);
                updateSelection();
            }

            search.oninput = sort.onchange = () => {
                limit = pageSize;
                selected.clear();
                list.scrollTop = 0;
                render();
            };
            dialog.addEventListener('close', () => {
                manager = null;
                dialog.remove();
                OverlayScrollLock.release('blocklist');
            }, { once: true });
            dialog.onclick = event => {
                if (event.target !== dialog) return;
                const r = dialog.getBoundingClientRect();
                if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
            };
            render();
            document.body.appendChild(dialog);
            OverlayScrollLock.acquire('blocklist');
            try {
                dialog.showModal();
            } catch (error) {
                dialog.remove();
                OverlayScrollLock.release('blocklist');
                throw error;
            }
            manager = { render, close: () => dialog.close() };
            search.focus({ preventScroll: true });
        }

        return {
            init: store.init, has, block, restore, exportData, merge, apply, syncRoute, mountDetail, openManager,
            closeManager: () => manager?.close(),
            get revealBlocked() { return revealBlocked; },
            setReveal
        };
    })();

    const GalleryFilters = (() => {
        const t = galleryUIText;
        const preferred = createGalleryStore('nh_preferred_tags_v1', keywords, () => {
            if (state.onlyPreferred) suppressAutoRefill();
            if (!preferred.get().length) state.onlyPreferred = false;
            runLanguageFilter();
        });
        const defaults = { reading: 'all', minPages: 0, later: false, onlyPreferred: false };
        const state = { ...defaults };
        let bar, observer, laterIds, lastLibrary, libraryRevision = 0;
        let quickBlock = false;
        let refillPaused = false;
        const resumeEvents = ['wheel', 'touchmove', 'pointerdown', 'keydown'];

        function cleanup() {
            if (!refillPaused) return;
            refillPaused = false;
            for (const type of resumeEvents) window.removeEventListener(type, onBrowse);
            window.removeEventListener('pagehide', cleanup);
        }

        function resumeRefill() {
            if (!refillPaused) return;
            cleanup();
            // 也可能从视口扫描的暂停检查进入，等本轮回调结束再唤醒延迟的角标和预取。
            queueMicrotask(() => {
                if (refillPaused || !bar?.root.isConnected) return;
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
            const parts = typeof input === 'string' ? input.split(/[,，、;\n；]/) : Array.isArray(input) ? input : [];
            return [...new Set(parts.filter(word => typeof word === 'string')
                .map(word => word.trim().toLowerCase()).filter(Boolean))];
        }

        function setPreferredTags(input) {
            const words = keywords(input);
            return preferred.update(() => words);
        }

        function matchPreferred(gallery, meta) {
            const words = preferred.get();
            if (!words.length) return null;
            const names = [];
            for (const tag of meta?.tags || []) {
                const name = typeof tag === 'string' ? tag : tag?.name;
                if (typeof name !== 'string' || !name) continue;
                names.push(name);
                if (typeof lookupTagTranslation === 'function') {
                    const translation = lookupTagTranslation(name, tag.type, tag.url);
                    if (translation?.cnName) names.push(translation.cnName);
                }
            }
            for (const item of gallery.querySelectorAll('.tag, .tagchip, .tag-pill, [data-tag-name]')) {
                names.push(item.dataset.tagName || item.textContent, item.title);
            }
            const raw = gallery.dataset.tags || '';
            if (/[^\d,\s]/.test(raw)) names.push(raw);
            const text = [...names, gallery.querySelector('.caption')?.textContent,
                gallery.querySelector('a.cover img')?.alt, meta?.title, meta?.englishTitle, meta?.japaneseTitle]
                .filter(Boolean).join('\n').toLowerCase();
            if (words.some(word => text.includes(word))) return true;
            // 只有数字 ID 或标题，无法断言标签未命中。
            return names.some(Boolean) ? false : null;
        }

        function progress() {
            return (state.reading !== 'all' || state.minPages) ? ReadingModeStorage.readAll() : {};
        }

        function apply(gallery, id, meta, records) {
            const match = matchPreferred(gallery, meta);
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
            if (state.onlyPreferred && match === false) return true;
            if (state.later && laterIds && !laterIds.has(id)) return true;
            if (state.reading === 'all' && !state.minPages) return false;
            const record = records[id];
            const total = Number(meta?.total)
                || parseInt(gallery.querySelector('.nh-page-number')?.textContent, 10)
                || Number(record?.total);
            if (state.minPages && total > 0 && total < state.minPages) return true;
            const reading = ReadingModeStorage.getReadingState(record);
            return state.reading !== 'all' && state.reading !== reading;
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
                    if (target.closest?.('#nh-block-manager, #nh-gallery-filters, #nh-toast-root, #nh-reading-overlay')) continue;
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
        let total = 0, shown = 0, blocked = 0;
        function updateCounts(galleries) {
            if (!bar?.root.isConnected) return;
            const hideSite = Config.get('enableFullBlacklistHide');
            for (const gallery of galleries) {
                const previous = counted.get(gallery);
                const id = gallery.isConnected && getGalleryNodeId(gallery);
                if (previous) {
                    total--;
                    blocked -= previous.blocked;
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
                const visible = !classes.contains(GALLERY_STATE_CLASSES.hidden) && !classes.contains(GALLERY_STATE_CLASSES.blacklisted)
                    && !(hideSite && classes.contains('blacklisted') && gallery.dataset.nhUnblacklisted !== '1');
                if (id && previous?.id !== id) {
                    if (!cardsById.has(id)) cardsById.set(id, new Set());
                    cardsById.get(id).add(gallery);
                }
                counted.set(gallery, { id, blocked: isBlocked, shown: visible });
                total++;
                if (isBlocked) blocked++;
                if (visible) shown++;
            }
            const label = t('gallery_filter_count', '已加载 {total} 本 · 显示 {shown} 本（已拉黑 {blocked} 本）',
                '{total} loaded · {shown} shown ({blocked} blocked)')
                .replace('{total}', total).replace('{shown}', shown).replace('{blocked}', blocked);
            if (bar.count.textContent !== label) bar.count.textContent = label;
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
            const toggle = galleryButton('nh-filter-toggle', t('gallery_filter', '筛选', 'Filters'), () => {
                suppressAutoRefill();
                panel.hidden = !panel.hidden;
                toggle.setAttribute('aria-expanded', String(!panel.hidden));
            });
            toggle.setAttribute('aria-controls', panel.id);
            toggle.setAttribute('aria-expanded', 'false');
            const reveal = galleryButton('nh-filter-reveal', '', () => GalleryBlocklist.setReveal(!GalleryBlocklist.revealBlocked));
            const manage = galleryButton('nh-filter-manage', t('gallery_block_manage', '管理拉黑', 'Manage blocks'), GalleryBlocklist.openManager);
            const clear = galleryButton('nh-filter-clear', t('gallery_filter_clear', '清除', 'Clear'), () => {
                custom.hidden = true;
                change(defaults);
            });
            row.append(toggle, chips, count, reveal, manage, clear);
            root.append(row, panel);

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
            const tags = field(panel, t('gallery_preferred', '偏好标签', 'Preferred tags'), document.createElement('input'));
            tags.parentElement.className = 'nh-preference-field';
            tags.type = 'text';
            tags.placeholder = t('gallery_keywords', '用逗号分隔关键词', 'Comma-separated keywords');
            tags.onchange = () => void setPreferredTags(tags.value);
            tags.onkeydown = event => {
                if (event.key === 'Enter' && !event.isComposing) {
                    event.preventDefault();
                    tags.blur();
                }
            };
            const onlyText = t('gallery_only_preferred', '仅看命中', 'Matches only');
            const only = check(panel, onlyText, onlyPreferred => change({ onlyPreferred }));
            const note = document.createElement('small');
            note.textContent = t('gallery_local_note', '仅筛选已加载的数据，页数或标签未知时保留显示。',
                'Uses loaded data only. Unknown page counts or tags stay visible.');
            panel.appendChild(note);

            let fingerprint;
            function sync() {
                const active = GalleryBlocklist.revealBlocked;
                const next = JSON.stringify([state, preferred.get(), active, quickBlock]);
                if (next === fingerprint) return;
                fingerprint = next;
                reveal.textContent = active ? t('gallery_hide_again', '恢复隐藏', 'Hide again')
                    : t('gallery_reveal', '临时显示', 'Reveal blocked');
                reveal.setAttribute('aria-pressed', String(active));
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
                clear.disabled = !chips.childElementCount;
            }
            return { root, count, sync };
        }

        function mount() {
            const detail = /^\/g\/\d+/.test(location.pathname);
            const first = !detail && document.querySelector(GALLERY_SELECTORS.listContainer);
            if (!first) {
                cleanup();
                bar?.root.remove();
                cardsById.clear();
                GalleryBlocklist.closeManager();
                return;
            }
            preferred.init();
            if (!observer) observe();
            bar ??= createBar();
            if (!bar.root.isConnected || bar.root.parentElement !== first.parentElement) {
                counted = new WeakMap();
                cardsById.clear();
                total = shown = blocked = 0;
                first.before(bar.root);
            }
            bar.sync();
        }

        return { mount, apply, progress, updateCounts, setPreferredTags, change, cleanup,
            syncBar: () => bar?.sync(),
            suppressAutoRefill, isSuppressingAutoRefill, isPassiveNetworkPaused: isSuppressingAutoRefill,
            getState: () => ({ ...state }) };
    })();

    // 私人状态只存于当前账号的内存作用域，绝不合并到 GalleryMeta。
    const FavoriteService = (() => {
        const listeners = new Map();
        const mounted = new Map();
        const maxEntries = 200;
        let retryAt = 0;
        let account = null;
        let observer = null;

        function label(key, zh, en) {
            const value = getUIText(key);
            return value && value !== key ? value : getSettingsLanguage() === 'en' ? en : zh;
        }

        function failureText(error) {
            if (error.accountChanged || error.accountMismatch) return accountErrorText(error);
            if (error.status === 401) return label('favorite_auth', '登录已失效，请重新登录或检查 API Key', 'Session expired. Sign in again or check your API key.');
            if (error.status === 403) return label('favorite_forbidden', '没有收藏权限，请检查账号或 API Key 权限', 'Favorites access denied. Check your account or API key permissions.');
            if (error.status === 429) return label('favorite_limited', '收藏请求过于频繁，请稍后重试', 'Too many favorite requests. Try again later.');
            if (/timeout|timed out/i.test(error.message) || error.name === 'AbortError') {
                return label('favorite_timeout', '收藏请求超时，请重新查询状态', 'Favorite request timed out. Check the status again.');
            }
            return label('favorite_error', '无法确认收藏状态，请检查网络后重新查询', 'Could not confirm favorite status. Check your connection and try again.');
        }

        function report(error) {
            const toast = showToast(failureText(error), { type: 'error' });
            // 原生 dialog 在 top layer，body 中的提示会被遮住。
            const modal = document.querySelector('#nh-preview-modal[open]');
            if (toast && modal) {
                toast.setAttribute('role', 'alert');
                modal.append(toast);
            }
        }

        function syncDetail(id, state) {
            if (state === 'pending' || getCurrentGalleryIdFromLocation() !== id) return;
            const button = document.getElementById('favorite')
                || document.querySelector('#bigcontainer .buttons button .fa-heart')?.closest('button');
            if (!button) return;
            const directText = el => Array.from(el?.childNodes || []).find(child => child.nodeType === 3 && child.data.trim());
            const node = directText(button.querySelector('.text')) || directText(button)
                || directText(button.querySelector('span:not(.top):not(.nobold):not(.count)'));
            if (state === 'unknown') {
                if (button.dataset.nhFavoriteState) {
                    delete button.dataset.nhFavoriteState;
                    button.removeAttribute('aria-pressed');
                    button.classList.remove('favorited');
                    if (node) node.data = node.data.replace(/Unfavorite|Favorite|取消收藏|收藏/i, '?');
                }
                return;
            }
            if (hasGuestNavigation() || (account.siteId && account.userId !== account.siteId)) return;
            const on = state === 'favorited';
            const text = on ? label('favorite_remove', '取消收藏', 'Unfavorite')
                : label('favorite_add', '收藏', 'Favorite');
            button.dataset.nhFavoriteState = state;
            button.setAttribute('aria-pressed', String(on));
            button.classList.toggle('favorited', on);
            // 仅替换操作文本，保留图标、事件以及 num_favorites 为 null 时的原计数。
            if (node) node.data = node.data.replace(/Unfavorite|Favorite|取消收藏|收藏|\?/i, () => text);
        }

        function publish(id, state) {
            syncDetail(id, state);
            for (const callback of listeners.get(id) || []) {
                try { callback(state); } catch (error) {
                    console.warn('[nHentai Pro] Favorite subscriber failed', error);
                }
            }
        }

        function replaceAccount(session) {
            const previous = account;
            const { auth, siteId, guest } = session;
            const key = auth.startsWith('Key ');
            account = {
                session, siteId, eligible: key || (!guest && (!!auth || session.loggedIn)),
                entries: new Map(), controller: new AbortController(),
                userId: session.verifiedUserId
            };
            if (previous) {
                previous.controller.abort();
                const detail = getCurrentGalleryIdFromLocation();
                if (previous.entries.has(detail) && !listeners.has(detail)) syncDetail(detail, 'unknown');
                previous.entries.clear();
                for (const id of listeners.keys()) publish(id, 'unknown');
            }
            return account;
        }

        function currentAccount() {
            const session = currentPageSession();
            return account?.session === session ? account : replaceAccount(session);
        }

        // 由黑名单监听到的 cookie 或站点 bridge 变化也要立即撤销在途收藏。
        sessionListeners.add(session => {
            if (account && account.session !== session) replaceAccount(session);
        });

        function isCoolingDown() {
            return Date.now() < retryAt || getApiCooldownMs() > 0;
        }

        function checkRequest(owner) {
            assertPageSession(owner.session);
            if (isCoolingDown()) throw Object.assign(new Error('Favorite cooldown'), { status: 429, cooldown: true });
        }

        function touch(owner, id) {
            const entry = owner.entries.get(id);
            if (entry) {
                owner.entries.delete(id);
                owner.entries.set(id, entry);
            }
            return entry;
        }

        function getState(id) {
            return touch(currentAccount(), String(id))?.state || 'unknown';
        }

        function subscribe(id, callback) {
            id = String(id);
            const initial = getState(id);
            if (!listeners.has(id)) listeners.set(id, new Set());
            const group = listeners.get(id);
            group.add(callback);
            if (!observer && typeof MutationObserver === 'function') {
                observer = new MutationObserver(records => {
                    for (const button of mounted.keys()) {
                        if (!button.isConnected && records.some(r => [...r.removedNodes].some(node => node.contains(button)))) {
                            button.dispose();
                        }
                    }
                    if (records.some(accountNavigationChanged)) currentAccount();
                });
                observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['href'] });
                window.addEventListener('focus', currentAccount);
                window.addEventListener('nhentai:update', currentAccount);
            }
            callback(initial);
            return () => {
                if (!group.delete(callback)) return;
                if (!group.size) listeners.delete(id);
                if (!listeners.size && observer) {
                    observer.disconnect();
                    observer = null;
                    window.removeEventListener('focus', currentAccount);
                    window.removeEventListener('nhentai:update', currentAccount);
                }
            };
        }

        function run(id, change, remove = false, originalOwnerId = '') {
            id = String(id);
            const owner = currentAccount();
            if (!owner.eligible || !/^[1-9]\d*$/.test(id)) {
                if (remove) report({ status: 401 });
                return Promise.resolve('unknown');
            }
            if (isCoolingDown()) {
                report({ status: 429 });
                return Promise.resolve('unknown');
            }
            let entry = touch(owner, id);
            if (entry?.flight) {
                // 取消收藏是明确的目标状态。只等待正在进行的查询，不反转其他在途写入。
                if (remove && entry.method === 'GET') {
                    return entry.flight.then(state => {
                        if (owner !== currentAccount()) return 'unknown';
                        return state === 'favorited' ? run(id, true, true, originalOwnerId) : state;
                    });
                }
                return entry.flight;
            }
            if (!entry) {
                if (owner.entries.size >= maxEntries) {
                    // 在途写入不可淘汰，否则同一作品可能发出第二次写请求。
                    const victim = [...owner.entries].find(([, item]) => !item.flight);
                    if (!victim) {
                        report({ status: 429 });
                        return Promise.resolve('unknown');
                    }
                    owner.entries.delete(victim[0]);
                    publish(victim[0], 'unknown');
                }
                entry = { state: 'unknown' };
                owner.entries.set(id, entry);
            }
            // 未知时点击只能重新查询。进行中的点击合并，绝不排队反向写入。
            const method = remove ? 'DELETE' : !change || entry.state === 'unknown' ? 'GET'
                : entry.state === 'favorited' ? 'DELETE' : 'POST';
            const ownerId = originalOwnerId || owner.session.ownerId || owner.siteId;
            entry.method = method;
            entry.state = 'pending';
            entry.flight = Promise.resolve().then(async () => {
                let next = 'unknown';
                try {
                    checkRequest(owner);
                    const userId = await verifyRequestOwner(owner.session, {
                        ownerId,
                        signal: owner.controller.signal, beforeFetch: () => checkRequest(owner)
                    });
                    owner.userId = userId;
                    const beforeFetch = () => {
                        checkRequest(owner);
                        assertAccountOwner(owner.session, userId, ownerId);
                    };
                    beforeFetch();
                    next = await requestFavoriteState(id, method, owner.session, beforeFetch, owner.controller.signal);
                } catch (error) {
                    if (owner !== currentAccount()) {
                        if (error.accountMismatch || error.status === 401) report(error);
                        else if (method !== 'GET') report({ accountChanged: true });
                        return 'unknown';
                    }
                    if (error.status === 429 && !error.cooldown) {
                        const now = Date.now();
                        const delay = GalleryMeta.getRateLimitBackoffMs(error.headers, now, 2147483647) || 5000;
                        retryAt = Math.max(retryAt, now + delay);
                    }
                    report(error);
                    if (error.status === 401) {
                        expirePageSession(owner.session);
                        return 'unknown';
                    }
                }
                if (owner !== currentAccount()) return 'unknown';
                entry.flight = null;
                entry.state = next;
                publish(id, next);
                return next;
            });
            publish(id, entry.state);
            return entry.flight;
        }

        function mountButton(id, { compact = true, className = '', signal } = {}) {
            id = String(id);
            const button = document.createElement('button');
            button.type = 'button';
            button.className = ('nh-favorite-btn ' + className).trim();
            const render = state => {
                const on = state === 'favorited', busy = state === 'pending';
                const known = on || state === 'unfavorited';
                const title = !account.eligible ? label('favorite_login', '登录后可收藏', 'Sign in to use favorites')
                    : busy ? label('favorite_pending', '正在更新收藏状态', 'Updating favorite status')
                    : !known ? label('favorite_unknown', '收藏状态未知，点击查询', 'Favorite status unknown. Click to check.')
                    : on ? label('favorite_remove', '取消收藏', 'Unfavorite') : label('favorite_add', '收藏', 'Favorite');
                button.dataset.state = state;
                button.title = title;
                button.hidden = compact && !account.eligible;
                button.disabled = busy || !account.eligible;
                button.setAttribute('aria-label', title);
                button.setAttribute('aria-busy', String(busy));
                if (known) button.setAttribute('aria-pressed', String(on));
                else button.removeAttribute('aria-pressed');
                button.textContent = (busy ? '…' : !known ? '?' : on ? '♥' : '♡') + (compact ? '' : ' ' + title);
            };
            const unsubscribe = subscribe(id, render);
            button.onclick = () => {
                if (button.disabled) return;
                const shownAccount = account;
                const shown = button.dataset.state;
                const current = getState(id);
                if (shownAccount !== account) {
                    report({ accountChanged: true });
                    return 'unknown';
                }
                if (shown !== current) return;
                return run(id, true);
            };
            button.dispose = () => {
                mounted.delete(button);
                unsubscribe();
                button.onclick = null;
            };
            if (signal?.aborted) button.dispose();
            else {
                const alreadyOpen = [...mounted.values()].includes(id);
                mounted.set(button, id);
                signal?.addEventListener('abort', button.dispose, { once: true });
                if (!alreadyOpen && account.eligible && !account.session.expired && !isCoolingDown()) void run(id, false);
            }
            return button;
        }

        function remove(id, accountEpoch, ownerId) {
            const session = currentPageSession();
            if ((accountEpoch !== undefined && accountEpoch !== session.accountEpoch)
                || (ownerId && session.ownerId && ownerId !== session.ownerId)) {
                report({ accountChanged: true });
                return Promise.resolve('unknown');
            }
            return run(id, true, true, ownerId);
        }

        return { getState, subscribe, mountButton, remove, refresh: id => run(id, false), toggle: id => run(id, true) };
    })();

    // 仅增强当前详情页。选择、开关和推荐结果均随页面卸载。
    const DetailExplore = (() => {
        const linkSelector = 'a.tag[href], a.tagchip[href]';
        let galleryId = '', picker = null, related = null;

        function label(key, zh, en) {
            const value = getUIText(key);
            return value && value !== key ? value : getSettingsLanguage() === 'en' ? en : zh;
        }

        function ensureStyle() {
            if (typeof exploreCss !== 'undefined' && !document.getElementById('nh-explore-style')) {
                const style = document.createElement('style');
                style.id = 'nh-explore-style';
                style.textContent = exploreCss;
                document.head.append(style);
            }
        }

        function action(className, text, handler) {
            const button = document.createElement('button');
            button.className = className;
            button.type = 'button';
            button.textContent = text;
            button.onclick = handler;
            return button;
        }

        function tagOf(link) {
            const path = link.pathname.split('/').filter(Boolean);
            const ns = path.length === 2 && normalizeSearchNamespace(path[0]);
            if (!ns || link.origin !== location.origin) return null;
            const element = link.querySelector('.name') || link;
            // title 保存的是汉化前的原名；未翻译时优先保留原生连字符和空格，不读数量。
            const raw = element.dataset.nhTranslated && element.title
                || element.querySelector('.nh-original-tag')?.textContent
                || Array.from(element.childNodes).filter(node => node.nodeType === 3).map(node => node.data).join('');
            const name = raw.trim() || deriveTagNameFromHref(link.href, ns);
            return name ? { ns, name, key: ns + ':' + name } : null;
        }

        function buildQuery(chosen) {
            return Array.from(chosen, ({ ns, name, exclude }) =>
                (exclude ? '-' : '') + ns + ':"' + name.replace(/["\\]/g, '\\$&') + '"'
            ).join(' ');
        }

        function mountPicker(tags) {
            const chosen = new Map();
            let active = false;
            const bar = document.createElement('div');
            bar.className = 'nh-explore-bar';
            const searchLabel = label('explore_search', '组合搜索', 'Multi-Tag Search');
            const start = action('nh-explore-start', searchLabel, () => setMode(true));
            const count = document.createElement('span');
            count.setAttribute('aria-live', 'polite');
            const search = action('nh-explore-search', searchLabel, () => {
                if (active && chosen.size && galleryId === getCurrentGalleryIdFromLocation()) {
                    location.assign('/search/?q=' + encodeURIComponent(buildQuery(chosen.values())));
                }
            });
            const clear = action('nh-explore-clear', label('explore_clear', '清空', 'Clear'), () => {
                chosen.clear();
                render();
            });
            const exit = action('nh-explore-exit', label('explore_exit', '退出', 'Exit'), () => setMode(false));
            bar.append(start, count, search, clear, exit);
            tags.prepend(bar);

            function render() {
                start.hidden = active;
                for (const node of [count, search, clear, exit]) node.hidden = !active;
                if (active) {
                    // Svelte 可能在同一路由内替换标签或复用链接。只保留仍然存在的选择。
                    const present = new Set();
                    for (const link of tags.querySelectorAll(linkSelector)) {
                        const key = tagOf(link)?.key;
                        const item = chosen.get(key);
                        if (item) {
                            present.add(key);
                            const mode = item.exclude ? 'exclude' : 'include';
                            if (link.dataset.nhPick !== mode) link.dataset.nhPick = mode;
                        } else if (link.dataset.nhPick) delete link.dataset.nhPick;
                    }
                    for (const key of chosen.keys()) if (!present.has(key)) chosen.delete(key);
                    const excluded = [...chosen.values()].filter(item => item.exclude).length;
                    const text = label('explore_count', '已选 {include} 项 · 排除 {exclude} 项', '{include} included · {exclude} excluded')
                        .replace('{include}', chosen.size - excluded).replace('{exclude}', excluded);
                    if (count.textContent !== text) count.textContent = text;
                    search.disabled = clear.disabled = !chosen.size;
                }
            }

            function pick(event) {
                const link = event.target.closest(linkSelector);
                if (!link || !tags.contains(link) || galleryId !== getCurrentGalleryIdFromLocation()) return;
                const item = tagOf(link);
                if (!item) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                const previous = chosen.get(item.key);
                if (previous?.exclude) chosen.delete(item.key);
                else chosen.set(item.key, { ...item, exclude: !!previous || event.shiftKey });
                render();
            }

            function setMode(enabled) {
                active = enabled;
                if (enabled) tags.addEventListener('click', pick, true);
                else {
                    tags.removeEventListener('click', pick, true);
                    chosen.clear();
                    for (const link of tags.querySelectorAll('[data-nh-pick]')) delete link.dataset.nhPick;
                }
                render();
            }

            render();
            return { tags, bar, render, dispose() { setMode(false); bar.remove(); } };
        }

        function currentArtists() {
            const names = new Set(), ids = new Set();
            function add(name, id) {
                if (name) names.add(name.trim().toLowerCase());
                if (Number(id) > 0) ids.add(String(id));
            }
            for (const link of picker?.tags.querySelectorAll(linkSelector) || []) {
                const tag = tagOf(link);
                if (tag?.ns === 'artist') add(tag.name, link.dataset.tagId || link.className.match(/\btag-(\d+)\b/)?.[1]);
            }
            const gallery = NhentaiUserscriptBridge.getCurrentGallery();
            if (String(gallery?.id) === galleryId) {
                for (const tag of gallery.tags || []) if (tag.type === 'artist') add(tag.name, tag.id);
            }
            return { names, ids };
        }

        function matchesArtist(card, { names, ids }) {
            // 只查本页 bridge 和列表内存缓存，缺少作者证据的卡片不猜测。
            const meta = getGalleryNodeListMeta(card);
            const tagIds = [card.dataset.tags, card.dataset.nhTagIds].join(' ').split(/\s+/);
            if ([...tagIds, ...(meta?.tag_ids || [])].some(id => ids.has(String(id)))) return true;
            if (meta?.tags?.some(tag => tag.type === 'artist' && names.has(tag.name?.trim().toLowerCase()))) return true;
            return Array.from(card.querySelectorAll(linkSelector)).some(link => {
                const tag = tagOf(link);
                return tag?.ns === 'artist' && names.has(tag.name.toLowerCase());
            });
        }

        function mountRelated(container, heading) {
            let hide = false, highlight = false;
            const bar = document.createElement('div');
            bar.className = 'nh-related-actions';
            const read = action('nh-related-read', label('explore_hide_read', '隐藏已读', 'Hide finished'), () => {
                hide = !hide;
                render();
            });
            const artist = action('nh-related-artist', label('explore_highlight_artist', '高亮同作者', 'Highlight same artist'), () => {
                highlight = !highlight;
                render();
            });
            bar.append(read, artist);
            // 翻译模块会更新 h2.textContent，控件作为相邻节点保留。
            heading.after(bar);

            function render() {
                read.setAttribute('aria-pressed', String(hide));
                artist.setAttribute('aria-pressed', String(highlight));
                const records = hide && ReadingModeStorage.readAll();
                const authors = highlight && currentArtists();
                for (const card of container.querySelectorAll('.gallery')) {
                    const record = hide && records[getGalleryNodeId(card)];
                    card.classList.toggle('nh-explore-read', !!record && record.total > 0 && record.page >= record.total);
                    const badge = card.querySelector('.nh-related-badge');
                    if (!highlight || !matchesArtist(card, authors)) {
                        badge?.remove();
                    } else if (!badge) {
                        const mark = document.createElement('span');
                        mark.className = 'nh-related-badge';
                        mark.textContent = label('explore_same_artist', '同作者', 'Same artist');
                        mark.title = mark.textContent;
                        card.append(mark);
                    }
                }
            }

            render();
            return { container, heading, bar, render, dispose() {
                hide = highlight = false;
                render();
                bar.remove();
            } };
        }

        function refresh(root = document) {
            const id = getCurrentGalleryIdFromLocation();
            const find = selector => root?.matches?.(selector) ? root
                : root?.querySelector?.(selector) || document.querySelector(selector);
            const tags = id && find('#tags');
            const container = id && find('#related-container');
            const heading = container && container.querySelector('h2, h3');
            if (picker && (id !== galleryId || picker.tags !== tags || picker.bar.parentNode !== tags)) {
                picker.dispose();
                picker = null;
            }
            if (related && (id !== galleryId || related.container !== container || related.heading !== heading
                || related.bar.parentNode !== heading?.parentNode)) {
                related.dispose();
                related = null;
            }
            galleryId = id;
            if (tags || heading) ensureStyle();
            if (picker) picker.render();
            else if (tags) picker = mountPicker(tags);
            if (related) related.render();
            else if (heading) related = mountRelated(container, heading);
        }

        return { refresh };
    })();

    // 导航入口和面板共用同一份样式，任一入口都可以先挂载。
    function ensureReadingLibraryStyles() {
        if (typeof libraryCss === 'undefined' || document.getElementById('nh-library-style')) return;
        const style = document.createElement('style');
        style.id = 'nh-library-style';
        style.textContent = libraryCss;
        document.head.appendChild(style);
    }

    const ReadingLibraryUI = (() => {
        const hideKey = 'nh_library_hide_covers_v1';
        const tabs = ['continue', 'later', 'finished'];
        const t = key => getUIText('library_' + key);
        const detailUrl = id => new URL('/g/' + id + '/', window.location.origin).href;
        let active = null;

        function element(tag, name, text) {
            const node = document.createElement(tag);
            if (name) node.className = 'nh-library-' + name;
            if (text != null) node.textContent = text;
            return node;
        }

        function button(name, label, action) {
            const node = element('button', name, label);
            node.type = 'button';
            node.onclick = action;
            return node;
        }

        function iconButton(name, label, path, action) {
            const node = button(name, null, action);
            node.title = label;
            node.setAttribute('aria-label', label);
            node.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" ' +
                'stroke="currentColor" fill="none" stroke-linejoin="round" stroke-linecap="round" ' +
                'stroke-width="1.8"><path d="' + path + '"/></svg>';
            return node;
        }

        function notify(message, error = false) {
            const toast = showToast(message, { type: error ? 'error' : 'info' });
            // 原生 dialog 在顶层，body 中的提示会被遮住。
            const dialog = document.querySelector('dialog[open]#nh-library-overlay, dialog[open]#nh-preview-modal');
            if (dialog && toast) {
                ensureReadingLibraryStyles();
                toast.classList.add('nh-library-toast');
                toast.setAttribute('role', 'status');
                dialog.appendChild(toast);
            }
        }

        // 只取已解码的封面。跨域图仍可绘到 canvas，但浏览器可能不允许导出。
        function loadedCovers() {
            const covers = new Map();
            for (const image of document.querySelectorAll('.gallery:not(.is-previewing) a.cover img, #cover img')) {
                if (!image.complete || !image.naturalWidth) continue;
                const href = image.closest('#cover') ? location.pathname : image.closest('a.cover')?.getAttribute('href') || '';
                const id = href.match(/\/g\/([1-9]\d*)\/?$/)?.[1];
                if (id) covers.set(id, image);
            }
            return covers;
        }

        function drawCover(image, width) {
            const canvas = element('canvas');
            canvas.width = width;
            canvas.height = Math.round(width * 1.4);
            try {
                const context = canvas.getContext('2d');
                if (!context) return null;
                context.drawImage(image, 0, 0, canvas.width, canvas.height);
                return canvas;
            } catch {
                // 禁用 canvas 或页面正在切换图片时，仍显示记录和详情链接。
                return null;
            }
        }

        function summaryOf(meta) {
            const galleryId = String(meta.galleryId ?? meta.id ?? '');
            const summary = { galleryId };
            const title = typeof meta.title === 'string' ? meta.title
                : meta.title?.english || meta.title?.japanese || meta.englishTitle || meta.japaneseTitle;
            if (title) summary.title = title;
            const total = meta.total || meta.pages?.length;
            if (total) summary.total = total;
            const tags = meta.tagIds || meta.tag_ids;
            if (meta.languageIds) summary.languageIds = meta.languageIds;
            else if (Array.isArray(tags)) summary.languageIds = tags.filter(id => Object.hasOwn(LANG_LABELS, id));
            const thumbnail = typeof meta.thumbnail === 'string' ? meta.thumbnail : meta.thumbnail?.path;
            if (thumbnail && thumbnail.length <= 2048) summary.thumbnail = thumbnail;
            const image = loadedCovers().get(galleryId);
            if (image) {
                try {
                    // 适配 W1 的 2048 字符上限，绝不写入截断的 base64。
                    const local = drawCover(image, 48)?.toDataURL('image/jpeg', 0.55);
                    if (local && local.length <= 2048) summary.thumbnail = local;
                } catch {
                    // 不可导出的封面仅在当前页面复用。
                }
            }
            return summary;
        }

        async function recordOpen(meta) {
            if (!meta) return null;
            try {
                const saved = await ReadingLibrary.upsert(summaryOf(meta));
                if (saved && active) await refresh(active);
                return saved;
            } catch {
                notify(getUIText('storage_write_failed'), true);
                return null;
            }
        }

        async function toggleReadLater(galleryId, summary = {}) {
            try {
                const marked = await ReadingLibrary.toggleReadLater(galleryId, summaryOf({ ...summary, galleryId }));
                if (marked == null) return null;
                notify(t(marked ? 'added' : 'removed'));
                if (active) await refresh(active);
                return marked;
            } catch {
                notify(getUIText('storage_write_failed'), true);
                return null;
            }
        }

        function classify(entries, progress) {
            const rows = new Map(entries.map(item => [item.galleryId, { ...item, page: 0 }]));
            for (const [galleryId, saved] of Object.entries(progress)) {
                if (!validReadingId(galleryId)) continue;
                const item = rows.get(galleryId);
                rows.set(galleryId, { ...item, galleryId, ...saved });
            }
            const groups = { continue: [], later: [], finished: [] };
            for (const row of rows.values()) {
                row.time = Math.max(row.updatedAt || 0, row.lastOpenedAt || 0);
                const state = ReadingModeStorage.getReadingState(row);
                if (state === 'finished') groups.finished.push(row);
                if (state === 'reading') groups.continue.push(row);
                if (row.readLater === true) groups.later.push({ ...row, time: row.readLaterAt || row.time });
            }
            for (const group of Object.values(groups)) group.sort((a, b) => b.time - a.time);
            return groups;
        }

        function relativeTime(time, formatter) {
            if (!time) return t('no_time');
            const seconds = Math.max(0, (Date.now() - time) / 1000);
            const [unit, size] = [['year', 31536000], ['month', 2592000], ['day', 86400],
                ['hour', 3600], ['minute', 60], ['second', 1]].find(([, size]) => seconds >= size) || ['second', 1];
            return formatter.format(-Math.floor(seconds / size), unit);
        }

        function coverLink(row, covers) {
            const cover = element('a', 'cover');
            cover.href = detailUrl(row.galleryId);
            cover.tabIndex = -1;
            cover.setAttribute('aria-label', row.title || '#' + row.galleryId);
            // 不能把远程 thumbnail 赋给 src，即使 loading=lazy 也会请求可见行。
            const image = covers.get(row.galleryId);
            const canvas = image && drawCover(image, 112);
            if (canvas) {
                cover.append(canvas);
            } else if (/^data:image\/(?:jpeg|png|webp|gif|avif);base64,[a-z0-9+/]+=*$/i.test(row.thumbnail)) {
                const img = element('img');
                img.alt = '';
                img.onerror = () => img.remove();
                img.src = row.thumbnail;
                cover.append(img);
            }
            return cover;
        }

        function card(s, row, covers) {
            const { galleryId, page, total } = row;
            const item = element('article', 'card');
            item.dataset.galleryId = galleryId;
            if (covers) item.append(coverLink(row, covers));
            const info = element('div', 'info');
            const title = element('a', 'title', row.title || '#' + galleryId);
            title.href = detailUrl(galleryId);
            title.title = title.textContent;
            const meta = element('div', 'meta');
            const percent = total ? Math.min(100, Math.round(page / total * 100)) : 0;
            const progress = total ? page + ' / ' + total + ' · ' + percent + '%'
                : page ? getUIText('reading_mode_page_number').replace('{page}', page) : t('not_started');
            const time = element('time', 'time', relativeTime(row.time, s.formatter));
            if (row.time) {
                time.dateTime = new Date(row.time).toISOString();
                time.title = new Date(row.time).toLocaleString(getSettingsLanguage());
            }
            meta.append(element('span', 'pages', progress), time);
            const bar = element('div', 'track');
            bar.setAttribute('aria-hidden', 'true');
            const fill = element('div', 'fill');
            fill.style.width = percent + '%';
            bar.append(fill);
            info.append(title, meta, bar);
            const actions = element('div', 'actions');
            const read = button('read', getUIText('reading_mode_continue'), () => launch(s, galleryId, read));
            const mark = iconButton('mark', t(row.readLater ? 'unmark' : 'later'), 'M6 3h12v18l-6-4-6 4Z',
                () => change(s, () => toggleReadLater(galleryId, row), false));
            mark.setAttribute('aria-pressed', String(!!row.readLater));
            const remove = iconButton('remove', t('remove'), 'M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7',
                () => change(s, () => erase([row], 'single')));
            actions.append(read, mark, remove);
            item.append(info, actions);
            return item;
        }

        function render(s) {
            const query = s.search.value.trim().toLowerCase();
            const id = query.replace(/^#/, '');
            const matches = row => !query || (id && row.galleryId.includes(id))
                || row.title?.toLowerCase().includes(query);
            const before = document.activeElement;
            const index = Array.from(s.list.children).indexOf(before?.closest?.('.nh-library-card'));
            let visible;
            for (const tab of tabs) {
                const rows = s.groups[tab].filter(matches);
                const selected = tab === s.tab;
                const { control, count } = s.buttons[tab];
                count.textContent = String(rows.length);
                control.setAttribute('aria-selected', String(selected));
                control.tabIndex = selected ? 0 : -1;
                if (selected) visible = rows;
            }
            s.list.setAttribute('aria-labelledby', s.buttons[s.tab].control.id);
            s.pause.textContent = t(s.paused ? 'resume' : 'pause');
            s.note.hidden = !s.paused;
            s.hide.textContent = t(s.hidden ? 'show' : 'hide');
            s.hide.setAttribute('aria-pressed', String(s.hidden));
            s.clear.disabled = !s.hasRecords;
            // 同一份记录上的搜索只重排已有节点，避免逐字重新解码封面、解析图标。
            s.list.replaceChildren(...visible.map(row => {
                if (!s.cards.has(row)) s.cards.set(row, card(s, row, s.covers));
                return s.cards.get(row);
            }));
            if (!visible.length) s.list.append(element('p', 'empty', t(query ? 'no_match' : 'empty')));
            if (index >= 0) {
                const next = s.list.children[Math.min(index, visible.length - 1)];
                (next?.querySelector('.' + before.className) || s.buttons[s.tab].control).focus({ preventScroll: true });
            }
        }

        async function refresh(s) {
            const version = ++s.version;
            try {
                const [items, paused] = await Promise.all([
                    ReadingLibrary.getAll(), ReadingLibrary.isPaused(),
                    GMCompat.refreshValues([hideKey, READING_MODE_PROGRESS_KEY])
                ]);
                if (s !== active || version !== s.version) return;
                const progress = ReadingModeStorage.readAll();
                const hidden = GMCompat.getValue(hideKey, false);
                if (GMCompat.hasReadError(hideKey) || GMCompat.hasReadError(READING_MODE_PROGRESS_KEY)) {
                    throw new Error('Reading history unavailable');
                }
                s.groups = classify(items, progress);
                s.hasRecords = !!(items.length || Object.keys(progress).length);
                s.paused = paused;
                s.hidden = hidden === true;
                s.covers = s.hidden ? null : loadedCovers();
                s.cards = new Map();
                s.pause.disabled = s.hide.disabled = false;
                render(s);
            } catch {
                if (s !== active || version !== s.version) return;
                s.groups = null;
                s.cards = s.covers = null;
                for (const tab of tabs) s.buttons[tab].count.textContent = '–';
                s.pause.disabled = s.hide.disabled = s.clear.disabled = true;
                s.confirm.hidden = true;
                s.list.replaceChildren(element('p', 'empty', t('read_failed')));
            }
        }

        async function erase(rows, scope) {
            if (scope === 'all') {
                await ReadingModeStorage.erase();
                return ReadingLibrary.clear();
            }
            if (scope === 'single') {
                const id = rows[0].galleryId;
                await ReadingModeStorage.erase([id]);
                return ReadingLibrary.remove(id);
            }
            return ReadingLibrary.clearTab(rows, scope);
        }

        async function change(s, operation, reload = true) {
            if (s !== active || s.busy) return;
            s.busy = true;
            s.panel.setAttribute('aria-busy', 'true');
            try {
                await operation();
            } catch {
                notify(getUIText('storage_write_failed'), true);
            } finally {
                if (reload && active === s) await refresh(s);
                s.panel.removeAttribute('aria-busy');
                s.busy = false;
            }
        }

        async function launch(s, galleryId, control) {
            if (s.busy) return;
            const detail = detailUrl(galleryId);
            if (!ReadingMode.isEnabled()) {
                close();
                location.assign(detail);
                return;
            }
            s.busy = true;
            s.launching = true;
            control.textContent = getUIText('preview_loading');
            const route = location.href;
            try {
                // 先交接滚动锁，再移除 dialog。returnFocus 不能指向即将移除的卡片。
                const opened = await ReadingMode.openGallery({ galleryId, source: 'library', returnFocus: s.anchor });
                if (active !== s) return;
                s.launching = false;
                close();
                if (opened) {
                    ReadingMode.overlay?.focus({ preventScroll: true });
                    OverlayScrollLock.ensurePosition();
                } else if (opened === undefined && location.href === route
                    && typeof getCurrentGalleryIdFromLocation === 'function' && getCurrentGalleryIdFromLocation() !== galleryId) {
                    // 兼容尚未放行 library 来源的阅读器。
                    location.assign(detail);
                }
            } catch {
                if (active !== s) return;
                s.busy = s.launching = false;
                control.textContent = getUIText('reading_mode_continue');
                notify(getUIText('reading_mode_open_failed'), true);
            }
        }

        function choose(s, tab) {
            s.tab = tabs.includes(tab) ? tab : 'continue';
            s.confirm.hidden = true;
            s.list.scrollTop = 0;
            if (s.groups) render(s);
            s.buttons[s.tab].control.focus({ preventScroll: true });
        }

        function buildConfirmation(s) {
            let snapshot;
            s.confirm = element('div', 'confirm');
            s.confirm.hidden = true;
            const scope = element('select', 'scope');
            scope.setAttribute('aria-label', t('clear'));
            s.current = element('option');
            s.current.value = 'current';
            const all = element('option', null, t('all'));
            all.value = 'all';
            scope.append(s.current, all);
            const question = element('span', 'question');
            question.id = 'nh-library-question';
            question.setAttribute('role', 'status');
            scope.onchange = () => {
                question.textContent = t(scope.value === 'all' ? 'confirm_all'
                    : snapshot.tab === 'later' ? 'confirm_later' : 'confirm_progress');
            };
            const dismiss = () => {
                s.confirm.hidden = true;
                s.clear.focus();
            };
            const cancel = button('cancel', getUIText('btn_cancel'), dismiss);
            const confirm = button('accept', t('confirm'), () => {
                if (s.busy || !s.groups || s.confirm.hidden) return;
                const { tab, entries } = snapshot;
                dismiss();
                return change(s, () => erase(entries, scope.value === 'all' ? 'all' : tab));
            });
            confirm.setAttribute('aria-describedby', question.id);
            s.confirm.append(scope, question, cancel, confirm);
            s.clear = button('clear', t('clear'), () => {
                if (s.busy || !s.groups) return;
                if (!s.confirm.hidden) return dismiss();
                // 返回窗口时 focus 会刷新分组，不能把新出现的条目加入已经显示的确认范围。
                const tab = s.tab;
                const entries = s.groups[tab].map(({ galleryId: id, updatedAt, page, total, lastOpenedAt, readLaterAt }) =>
                    ({ id, updatedAt, page, total, lastOpenedAt, readLaterAt }));
                snapshot = { tab, entries };
                s.current.disabled = !entries.length;
                s.current.textContent = t('current').replace('{tab}', t(tab)).replace('{count}', entries.length);
                scope.value = s.current.disabled ? 'all' : 'current';
                scope.onchange();
                s.confirm.hidden = false;
                scope.focus();
            });
        }

        function build(s) {
            s.root = element('dialog');
            s.root.id = 'nh-library-overlay';
            s.root.setAttribute('aria-labelledby', 'nh-library-heading');
            s.root.setAttribute('data-sveltekit-preload-data', 'off');
            s.root.setAttribute('data-sveltekit-preload-code', 'off');
            s.panel = element('div', 'panel');
            const header = element('div', 'header');
            const heading = element('h2', 'heading', t('title'));
            heading.id = 'nh-library-heading';
            header.append(heading, iconButton('close', getUIText('reading_mode_dismiss'), 'M5 5l14 14M19 5 5 19', close));
            const tools = element('div', 'tools');
            s.search = element('input', 'search');
            s.search.type = 'search';
            s.search.autocomplete = 'off';
            s.search.placeholder = t('search');
            s.search.setAttribute('aria-label', t('search'));
            s.search.oninput = () => {
                s.confirm.hidden = true;
                s.list.scrollTop = 0;
                if (s.groups) render(s);
            };
            s.pause = button('pause', t('pause'), () => change(s, () => ReadingLibrary.setPaused(!s.paused)));
            s.note = element('div', 'note', t('paused'));
            s.note.hidden = true;
            s.hide = button('hide', t('hide'), () => change(s, async () => {
                const ok = await GMCompat.updateValue(hideKey, () => !s.hidden);
                if (!ok) throw new Error('Cover preference write failed');
            }));
            buildConfirmation(s);
            s.pause.disabled = s.hide.disabled = s.clear.disabled = true;
            tools.append(s.search, s.pause, s.hide, s.clear);
            const strip = element('div', 'tabs');
            strip.setAttribute('role', 'tablist');
            strip.setAttribute('aria-label', t('title'));
            for (const tab of tabs) {
                const control = button('tab', t(tab), () => choose(s, tab));
                control.id = 'nh-library-tab-' + tab;
                control.setAttribute('role', 'tab');
                control.setAttribute('aria-controls', 'nh-library-list');
                const count = element('span', 'count', '–');
                control.append(count);
                strip.append(control);
                s.buttons[tab] = { control, count };
            }
            strip.onkeydown = event => {
                const index = tabs.indexOf(s.tab);
                const next = { ArrowLeft: (index + 2) % 3, ArrowRight: (index + 1) % 3, Home: 0, End: 2 }[event.key];
                if (next == null) return;
                event.preventDefault();
                choose(s, tabs[next]);
            };
            s.list = element('div', 'list');
            s.list.id = 'nh-library-list';
            s.list.setAttribute('role', 'tabpanel');
            s.list.append(element('p', 'empty', getUIText('preview_loading')));
            s.panel.append(header, tools, s.note, s.confirm, strip, s.list);
            s.root.append(s.panel);
            s.root.onclick = event => {
                if (event.target === s.root) return close();
                // 站内路由可能保留 body，新标签页打开时则保留当前阅读中心。
                if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey
                    && event.target.closest('a[href]')) close();
            };
            s.root.oncancel = event => { event.preventDefault(); close(); };
            s.root.addEventListener('close', () => cleanup(s), { once: true });
            s.root.onkeydown = event => {
                if (event.isComposing) return;
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    close();
                } else if (event.key === 'Tab') trapModalTab(event, s.root);
            };
        }

        function close() {
            if (active) cleanup(active);
        }

        function cleanup(s) {
            // close 事件可以晚于下一次 open，旧 dialog 不得释放新实例持有的锁。
            if (active !== s) return;
            active = null;
            window.removeEventListener('focus', s.onFocus);
            try {
                if (s.launching && ReadingMode.pendingOpen?.source === 'library') ReadingMode.cancelOpen();
                if (s.root.open) s.root.close?.();
                s.root.remove();
                const trigger = s.anchor?.isConnected ? s.anchor : document.getElementById('nh-library-nav-btn');
                trigger?.focus({ preventScroll: true });
            } finally {
                OverlayScrollLock.release('library');
            }
        }

        async function open(initialTab = 'continue', trigger = document.activeElement) {
            const tab = initialTab === 'readLater' ? 'later' : initialTab;
            if (active?.root.open === false) cleanup(active);
            if (active) {
                choose(active, tab);
                return refresh(active);
            }
            ensureReadingLibraryStyles();
            const anchor = trigger || document.getElementById('nh-library-nav-btn');
            const s = { anchor, version: 0, buttons: {}, formatter: new Intl.RelativeTimeFormat(getSettingsLanguage()) };
            build(s);
            active = s;
            s.onFocus = () => { if (active === s && !s.busy) void refresh(s); };
            try {
                OverlayScrollLock.acquire('library', { anchor });
                document.body.appendChild(s.root);
                if (s.root.showModal) s.root.showModal();
                else s.root.setAttribute('open', '');
                choose(s, tab);
                OverlayScrollLock.ensurePosition();
                window.addEventListener('focus', s.onFocus);
                await refresh(s);
            } catch (error) {
                cleanup(s);
                throw error;
            }
        }

        return { open, close, isOpen: () => !!active, recordOpen, toggleReadLater };
    })();

    function readerText(key, zh, en) {
        const value = getUIText(key);
        return value && value !== key ? value : Config.get('settingsLanguage') === 'en' ? en : zh;
    }

    function readerPageLabel(page) {
        return readerText('reading_mode_page_number', '第 {page} 页', 'Page {page}').replace('{page}', page);
    }

    class ReaderView {
        constructor(totalPages) {
            const overlay = document.createElement('div');
            overlay.id = 'nh-reading-overlay';
            const icons = {
                close: 'M6 6l12 12M18 6L6 18',
                fit: 'M3 4v16M21 4v16M6 12h12M9 9l-3 3 3 3M15 9l3 3-3 3',
                autoscroll: 'M6 4l12 8-12 8Z',
                fullscreen: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
                thumbnails: 'M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3ZM14 14h7v7h-7Z',
                prev: 'M6 15l6-6 6 6',
                next: 'M6 9l6 6 6-6',
                adjust: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0'
            };
            const action = (name, label, tip = label, shortLabel = null) => `
                <button type="button" class="nh-reading-action nh-reading-${name}" title="${getUIText(tip)}" aria-label="${getUIText(label)}">
                    <svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[name]}"/></svg>
                    ${shortLabel ? `<span class="nh-reading-long">${getUIText(label)}</span>
                        <span class="nh-reading-short">${getUIText(shortLabel)}</span>` : ''}
                </button>`;
            const field = (name, unit) => {
                const { min, max, step = 1 } = ReaderSettings[name];
                const label = getUIText(`reading_mode_tool_${name}_label`);
                return `
                    <div class="nh-reading-tool-field" title="${getUIText(`reading_mode_tool_${name}_tip`)}">
                        <span>${label}</span>
                        <input class="nh-reading-range" type="range" data-tool="${name}" step="${step}" min="${min}" max="${max}" aria-label="${label}">
                        <label class="nh-reading-tool-input-wrap">
                            <input type="number" inputmode="numeric" class="nh-reading-tool-input nh-reading-tool-${name}-input" step="${step}" min="${min}" max="${max}" aria-label="${label}">
                            <span>${unit}</span>
                        </label>
                    </div>`;
            };
            const label = key => getUIText('reading_mode_' + key);
            const thumbnailsLabel = readerText('reading_mode_thumbnails', '缩略图', 'Thumbnails');
            const button = (group, value, content) => `<button type="button" class="nh-reading-choice"
                data-choice="${group}" data-value="${value}" aria-pressed="false">${content}</button>`;
            const choices = (name, buttons) => `<div class="nh-reading-tool-field">
                <span>${label(name)}</span>
                <div class="nh-reading-group" role="group" aria-label="${label(name)}">${buttons}</div>
            </div>`;
            overlay.tabIndex = -1;
            overlay.setAttribute('role', 'dialog');
            overlay.setAttribute('aria-modal', 'true');
            overlay.setAttribute('aria-label', getUIText('reading_mode_enter'));
            overlay.innerHTML = `
                <div class="nh-reading-scroller" tabindex="-1">
                    <div class="nh-reading-pages"></div>
                    <div class="nh-reading-end">
                        <strong>${readerText('reading_mode_finished', '已读完', 'End of gallery')}</strong>
                        <div class="nh-reading-end-failures" hidden>
                            <span></span>
                            <button type="button" class="nh-reading-action" data-reader-action="retry-all"></button>
                        </div>
                        <div class="nh-reading-end-actions">
                            <button type="button" class="nh-reading-action" data-reader-action="list">${readerText('reading_mode_back_list', '返回列表', 'Back to list')}</button>
                            <button type="button" class="nh-reading-action" data-reader-action="detail">${readerText('reading_mode_detail', '作品详情', 'Gallery details')}</button>
                            <button type="button" class="nh-reading-action" data-reader-action="restart">${readerText('reading_mode_restart', '从头再读', 'Read again')}</button>
                            <button type="button" class="nh-reading-action" data-reader-action="exit">${readerText('reading_mode_close', '退出阅读', 'Exit reader')}</button>
                        </div>
                    </div>
                </div>
                <div class="nh-reading-corner" hidden></div>
                <div class="nh-reading-jump-back" inert>
                    <button type="button" class="nh-reading-action nh-reading-return"></button>
                    <button type="button" class="nh-reading-action nh-reading-return-dismiss"
                        aria-label="${readerText('reading_mode_dismiss', '关闭', 'Close')}">×</button>
                </div>
                <div class="nh-reading-scrollbar">
                    <div class="nh-reading-scrollbar-popper"></div>
                    <div class="nh-reading-scrollbar-track">
                        <div class="nh-reading-scrollbar-thumb"></div>
                    </div>
                </div>
                <div class="nh-reading-tools">
                    <button type="button" class="nh-reading-action nh-reading-failure-count" hidden
                        aria-expanded="false" aria-controls="nh-reading-failures" data-reader-action="failures"></button>
                    <div id="nh-reading-failures" class="nh-reading-failures" hidden>
                        <div class="nh-reading-failure-header">
                            <button type="button" class="nh-reading-action" data-reader-action="retry-all"></button>
                            <button type="button" class="nh-reading-action" data-reader-action="dismiss">${readerText('reading_mode_dismiss', '关闭', 'Close')}</button>
                        </div>
                        <div class="nh-reading-failure-list"></div>
                    </div>
                    <div class="nh-reading-topbar">
                        ${action('close', 'reading_mode_close', 'reading_mode_close', 'reading_mode_short_close')}
                        <div class="nh-reading-title">
                            <div class="nh-reading-title-text"></div>
                            <div class="nh-reading-extra-actions"><div class="nh-reading-favorite"></div></div>
                        </div>
                    </div>
                    <div class="nh-reading-dock">
                        <div class="nh-reading-adjustments" id="nh-reading-adjustments" hidden>
                            <div class="nh-reading-group nh-reading-tabs">
                                ${button('panel', 'display', label('display'))}
                                ${button('panel', 'behavior', label('behavior'))}
                            </div>
                            <div data-panel="display">
                                ${field('scale', '%')}
                                ${field('gap', 'px')}
                                ${choices('background', Object.entries(ReaderSettings.backgrounds).map(([key, color]) =>
                                    button('background', key, `<i style="background:${color}"></i>${label(key)}`)).join(''))}
                                ${choices('corner', button('corner', 'toggle', ''))}
                            </div>
                            <div data-panel="behavior" hidden>
                                ${field('speed', 'px/s')}
                                ${field('step', '%')}
                                ${field('preload', label('pages'))}
                                ${choices('concurrency', [0, 1, 2, 3, 4, 5, 6].map(n =>
                                    button('concurrency', n, n || label('auto'))).join(''))}
                            </div>
                        </div>
                        <div class="nh-reading-navigation">
                            ${action('prev', 'reading_mode_prev')}
                            <label class="nh-reading-counter" title="${getUIText('reading_mode_tool_page_tip')}">
                                <input type="number" inputmode="numeric" enterkeyhint="go" class="nh-reading-tool-input nh-reading-tool-page-input" min="1" max="${totalPages}" aria-label="${getUIText('reading_mode_tool_page_label')}">
                                <span>/</span> ${totalPages}
                            </label>
                            ${action('next', 'reading_mode_next')}
                            <input class="nh-reading-range nh-reading-seek" type="range" min="1" max="${totalPages}" value="1" aria-label="${getUIText('reading_mode_tool_page_label')}">
                            <button type="button" class="nh-reading-action nh-reading-thumbnails" hidden
                                title="${thumbnailsLabel}" aria-label="${thumbnailsLabel}" aria-haspopup="dialog"
                                aria-controls="nh-reading-thumbnails" aria-expanded="false">
                                <svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons.thumbnails}"/></svg>
                            </button>
                        </div>
                        <div class="nh-reading-actions">
                            ${action('fit', 'reading_mode_fit_width', 'reading_mode_fit_tip', 'reading_mode_short_width')}
                            ${action('autoscroll', 'reading_mode_autoscroll', 'reading_mode_autoscroll_tip', 'reading_mode_auto')}
                            ${action('fullscreen', 'reading_mode_fullscreen', 'reading_mode_fullscreen_tip', 'reading_mode_short_fullscreen')}
                            ${action('adjust', 'reading_mode_adjust', 'reading_mode_adjust', 'reading_mode_adjust')}
                        </div>
                    </div>
                </div>
            `;

            this.overlay = overlay;
            this.corner = queryOne(overlay, '.nh-reading-corner');
            this.panel = 'display';
            this.scrollContainer = queryOne(overlay, '.nh-reading-scroller');
            this.pagesRoot = queryOne(overlay, '.nh-reading-pages');
            this.endNode = queryOne(overlay, '.nh-reading-end');
            this.endFailures = queryOne(overlay, '.nh-reading-end-failures');
            this.failureButton = queryOne(overlay, '.nh-reading-failure-count');
            this.failurePanel = queryOne(overlay, '.nh-reading-failures');
            this.failureList = queryOne(overlay, '.nh-reading-failure-list');
            this.retryButtons = queryAll(overlay, '[data-reader-action="retry-all"]');
            this.failureRows = new Map();
            this.seekNode = queryOne(overlay, '.nh-reading-seek');
            this.thumbnailsButton = queryOne(overlay, '.nh-reading-thumbnails');
            this.jumpBack = queryOne(overlay, '.nh-reading-jump-back');
            this.returnButton = queryOne(overlay, '.nh-reading-return');
            this.dismissReturnButton = queryOne(overlay, '.nh-reading-return-dismiss');
            this.adjustButtonNode = queryOne(overlay, '.nh-reading-adjust');
            this.adjustmentsNode = queryOne(overlay, '.nh-reading-adjustments');
            this.titleNode = queryOne(overlay, '.nh-reading-title');
            this.titleText = queryOne(overlay, '.nh-reading-title-text');
            this.extraActions = queryOne(overlay, '.nh-reading-extra-actions');
            this.favoriteMount = queryOne(overlay, '.nh-reading-favorite');
            this.scrollbarRoot = queryOne(overlay, '.nh-reading-scrollbar');
            this.scrollbarTrack = queryOne(overlay, '.nh-reading-scrollbar-track');
            this.scrollbarThumb = queryOne(overlay, '.nh-reading-scrollbar-thumb');
            this.scrollbarPopper = queryOne(overlay, '.nh-reading-scrollbar-popper');
            this.toolRoot = queryOne(overlay, '.nh-reading-tools');
            this.toolPageInputNode = queryOne(overlay, '.nh-reading-tool-page-input');
            this.fitButtonNode = queryOne(overlay, '.nh-reading-fit');
            this.autoScrollButtonNode = queryOne(overlay, '.nh-reading-autoscroll');
            this.fullscreenButtonNode = queryOne(overlay, '.nh-reading-fullscreen');
            this.closeButtonNode = queryOne(overlay, '.nh-reading-close');
            this.topbar = queryOne(overlay, '.nh-reading-topbar');
            this.actions = queryOne(overlay, '.nh-reading-actions');
            this.compact = window.matchMedia('(max-width: 720px), (max-height: 460px)');
            this.totalPages = totalPages;
            this.scrollbarItems = new Map();
            this.pageStates = new Map();
            this.syncScrollbarItems();
        }

        showJumpBack(page) {
            if (page) {
                this.returnButton.textContent = readerText('reading_mode_jump_back', '返回第 {page} 页', 'Back to page {page}')
                    .replace('{page}', page);
            } else if (this.jumpBack.contains(document.activeElement)) {
                this.overlay.focus({ preventScroll: true });
            }
            this.jumpBack.inert = !page;
            this.jumpBack.classList.toggle('is-visible', !!page);
        }

        setFailuresVisible(visible) {
            this.failurePanel.hidden = !visible;
            this.failureButton.setAttribute('aria-expanded', String(visible));
            if (visible) queryOne(this.failurePanel, '[data-reader-action="dismiss"]').focus({ preventScroll: true });
            else if (this.failurePanel.contains(document.activeElement)) {
                (this.failureButton.hidden ? this.overlay : this.failureButton).focus({ preventScroll: true });
            }
        }

        updateFailures(failures, retrying, figure) {
            const label = readerText('reading_mode_failed_count', '{count} 页失败', '{count} failed').replace('{count}', failures.size);
            this.failureButton.textContent = queryOne(this.endFailures, 'span').textContent = label;
            this.failureButton.hidden = this.endFailures.hidden = !failures.size;
            if (!failures.size) this.setFailuresVisible(false);
            const action = retrying ? readerText('reading_mode_cancel_retry', '取消重试', 'Cancel retries')
                : readerText('reading_mode_retry_all', '全部重试', 'Retry all');
            for (const button of this.retryButtons) button.textContent = action;
            if (!figure) return;

            // 只更新发生变化的行，保留长列表滚动位置及其他按钮的焦点。
            const page = Number(figure.dataset.pageNumber);
            let row = this.failureRows.get(page);
            if (!failures.has(page)) {
                row?.remove();
                this.failureRows.delete(page);
                return;
            }
            if (!row) {
                row = document.createElement('div');
                row.className = 'nh-reading-failure-row';
                row.dataset.page = String(page);
                row.innerHTML = `<span>${readerPageLabel(page)}</span>
                    <button type="button" class="nh-reading-action" data-reader-action="locate">${readerText('reading_mode_locate', '定位', 'Go to')}</button>
                    <button type="button" class="nh-reading-action" data-reader-action="retry">${readerText('reading_mode_retry_page', '重试', 'Retry')}</button>`;
                this.failureRows.set(page, row);
                let next = this.failureList.lastElementChild;
                while (next && Number(next.dataset.page) > page) next = next.previousElementSibling;
                this.failureList.insertBefore(row, next ? next.nextElementSibling : this.failureList.firstElementChild);
            }
            queryOne(row, '[data-reader-action="retry"]').disabled = figure.dataset.loadState === 'loading';
        }

        // 移动原节点，确保焦点顺序、快捷键与点击监听在横竖屏间保持一致。
        syncToolLayout() {
            const compact = this.compact.matches;
            const host = compact ? this.actions : this.topbar;
            if (this.closeButtonNode.parentElement === host) return;
            const focused = document.activeElement === this.closeButtonNode;
            host.prepend(this.closeButtonNode);
            if (compact) this.adjustmentsNode.prepend(this.titleNode);
            else this.topbar.appendChild(this.titleNode);
            if (focused) this.closeButtonNode.focus({ preventScroll: true });
        }

        syncScrollbarItems() {
            const compact = (this.compact ?? window.matchMedia('(max-width: 720px), (max-height: 460px)')).matches;
            if (compact) {
                this.scrollbarItems.forEach(item => item.remove());
                this.scrollbarItems.clear();
                return;
            }
            if (this.scrollbarItems.size) return;
            const count = Math.min(100, this.totalPages);
            for (let i = 0; i < count; i++) {
                const first = Math.floor(i * this.totalPages / count) + 1;
                const last = Math.floor((i + 1) * this.totalPages / count);
                const item = this.createScrollbarItem(first);
                item.dataset.lastPage = String(last);
                this.scrollbarTrack.appendChild(item);
                this.paintSegment(item);
            }
            this.updateActiveScrollbarItem(this.activePage);
            this.measureScrollbarItems();
        }

        // 轨道建立或页面重新排版时才读高度。没有布局时整条轨道统一按页数计权。
        measureScrollbarItems() {
            if (!this.scrollbarItems.size) return;
            const heights = Array.from(this.pagesRoot?.children || [], figure => figure.offsetHeight);
            const measured = heights.length === this.totalPages && heights.every(height => height > 0);
            for (const [first, item] of this.scrollbarItems) {
                const last = Number(item.dataset.lastPage);
                let weight = 0;
                for (let i = first; i <= last; i++) weight += measured ? heights[i - 1] : 1;
                item.style.flexGrow = String(weight);
            }
        }

        segmentFor(page) {
            if (!this.scrollbarItems.size || !page) return null;
            const count = this.scrollbarItems.size;
            const index = Math.ceil(page * count / this.totalPages) - 1;
            return this.scrollbarItems.get(Math.floor(index * this.totalPages / count) + 1);
        }

        updateScrollbarItem(pageNumber, loadState) {
            this.pageStates.set(Number(pageNumber), loadState);
            this.thumbnails?.updateState(Number(pageNumber));
            const item = this.segmentFor(Number(pageNumber));
            if (item) this.paintSegment(item);
        }

        paintSegment(item) {
            const first = Number(item.dataset.pageNumber);
            const last = Number(item.dataset.lastPage);
            let loaded = 0;
            let evicted = 0;
            let loading = false;
            let error = false;
            for (let i = first; i <= last; i++) {
                const state = this.pageStates.get(i);
                if (state === 'loaded' || state === 'evicted') loaded++;
                if (state === 'evicted') evicted++;
                if (state === 'loading') loading = true;
                if (state === 'error') error = true;
            }
            // 部分加载、没有在途请求时按比例着色，避免一直显示加载中。
            const size = last - first + 1;
            item.dataset.state = error ? 'error' : loading ? 'loading' : evicted === size ? 'evicted' : loaded === size ? 'loaded' : 'wait';
            item.style.backgroundSize = loaded && loaded < size ? '100% ' + (loaded / size * 100) + '%' : '';
        }

        updateActiveScrollbarItem(pageNumber) {
            this.segmentFor(this.activePage)?.classList.remove('is-active');
            this.activePage = pageNumber;
            this.segmentFor(pageNumber)?.classList.add('is-active');
        }

        createScrollbarItem(pageNumber) {
            // 轨道统一处理拖动，键盘跳页由底栏的原生滑块负责。
            const item = document.createElement('div');
            item.className = 'nh-reading-scrollbar-item';
            item.dataset.pageNumber = String(pageNumber);
            item.dataset.state = 'wait';
            this.scrollbarItems.set(pageNumber, item);
            return item;
        }
    }

    // 只遍历仍持有原图的小窗口，保留所有页面的排版和加载记录。
    class ReaderImageRetention {
        constructor(owner) {
            this.owner = owner;
            this.resident = new Set();
        }

        moveTo(index, mobile, preload) {
            const behind = mobile ? 5 : 10;
            this.first = index - behind;
            this.last = index + Math.max(behind - 1, readingPreloadCount(mobile, preload) + 2);
            this.trim();
        }

        outside(img) {
            const index = Number(img.dataset.pageNumber) - 1;
            return index < this.first || index > this.last;
        }

        loaded(img) {
            this.resident.add(img);
            if (this.owner.paused || !this.outside(img)) return;
            // 合并远处迟到的加载事件。连续命中缓存时不等定时器，避免批量重试撑大窗口。
            if (this.resident.size > this.last - this.first + 1) this.trim();
            else if (!this.timer) this.timer = setTimeout(() => this.trim(), 250);
        }

        trim() {
            this.cancelTimer();
            if (this.owner.paused) return;
            const discard = [...this.resident].filter(img => this.outside(img)
                && !this.owner.isVisible(img.closest('.nh-reading-page')));
            for (const img of discard) {
                this.resident.delete(img);
                this.owner.setImageState(img, 'evicted');
                img.removeAttribute('src');
                this.owner.lazyObserver?.observe(img);
            }
        }

        cancelTimer() {
            clearTimeout(this.timer);
            this.timer = null;
        }

        dispose() {
            this.cancelTimer();
            this.resident.clear();
        }
    }

    class ReaderImages {
        constructor(meta, view) {
            this.pagesRoot = view.pagesRoot;
            this.scrollContainer = view.scrollContainer;
            this.view = view;
            this.pending = new Map();
            this.mountTimers = new Map();
            this.retention = new ReaderImageRetention(this);
            this.failures = new Map();
            this.manual = { waiting: new Set(), running: new Set() };
            this.batch = null;
            this.paused = false;
            this.preload = Config.get('readingModePreloadAhead');
            this.events = new AbortController();
            const { signal } = this.events;
            this.pagesRoot.addEventListener('load', event => this.handleImageLoad(event), { capture: true, signal });
            this.pagesRoot.addEventListener('error', event => this.handleImageError(event), { capture: true, signal });
            this.pagesRoot.addEventListener('click', event => {
                this.retryFigure(event.target.closest('.nh-reading-page.is-error'));
            }, { signal });
            meta.pages.forEach((page, index) => {
                this.pagesRoot.appendChild(this.buildPageFigure(page, index, meta));
            });
        }

        dispose() {
            this.events.abort();
            this.lazyObserver?.disconnect();
            this.lazyObserver = null;
            this.retention?.dispose();
            for (const timer of this.mountTimers.values()) clearTimeout(timer);
            this.mountTimers.clear();
            this.manual.waiting.clear();
            this.manual.running.clear();
            this.batch = null;
            this.failures?.clear();
            this.releasePending();
            if (this.paused) ImageLoader.setReaderPaused(false);
            ImageLoader.setReaderLimit(0);
        }

        releasePending() {
            for (const request of this.pending.values()) request.cancel();
            this.pending.clear();
        }

        setPaused(paused) {
            if (this.paused === paused) return;
            this.paused = paused;
            ImageLoader.setReaderPaused(paused);
            if (paused) {
                this.retention?.cancelTimer();
                this.lazyObserver?.disconnect();
                this.lazyObserver = null;
            } else {
                this.setupLazyObserver();
            }
        }

        setImageState(img, loadState) {
            if (loadState !== 'loading' && this.mountTimers.has(img)) {
                clearTimeout(this.mountTimers.get(img));
                this.mountTimers.delete(img);
            }
            img.dataset.loadState = loadState;
            if (loadState === 'wait' || loadState === 'evicted') delete img.dataset.loaded;
            else img.dataset.loaded = loadState === 'loaded' ? 'true' : loadState;
            const figure = img.closest('.nh-reading-page');
            if (!figure) return;
            const page = Number(figure.dataset.pageNumber);
            figure.dataset.loadState = loadState;
            figure.classList.toggle('is-loading', loadState === 'loading');
            figure.classList.toggle('is-loaded', loadState === 'loaded');
            figure.classList.toggle('is-error', loadState === 'error');
            figure.classList.toggle('is-evicted', loadState === 'evicted');
            this.view.updateScrollbarItem(figure.dataset.pageNumber, loadState);
            if (loadState === 'error') {
                this.failures.set(page, figure);
                if (!figure.querySelector('.nh-reading-retry')) {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'nh-reading-action nh-reading-retry';
                    button.textContent = readerPageLabel(page) + ' · ' + readerText('reading_mode_retry', '加载失败，点击重试', 'Failed to load. Click to retry');
                    figure.appendChild(button);
                }
            } else if (!this.failures?.has(page)) return;
            else if (loadState === 'loading') figure.querySelector('.nh-reading-retry')?.remove();
            else if (loadState === 'loaded') this.failures.delete(page);

            // 重试中仍计入未解决页，直到 DOM 图片真正加载完成。
            if (loadState !== 'loading' && (this.manual.running.delete(figure) || this.batch?.running.delete(figure))) {
                this.pumpRetries();
            }
            this.view.updateFailures(this.failures, !!this.batch, figure);
        }

        setPageRatio(img, width, height) {
            if (!(width > 0 && height > 0)) return;
            const figure = img.closest('.nh-reading-page');
            figure.style.aspectRatio = img.style.aspectRatio = `${width}/${height}`;
            figure.classList.add('has-ratio');
        }

        isMountedRequest(img) {
            return this.mountTimers.has(img) && img.dataset.loadState === 'loading' && img.hasAttribute('src');
        }

        handleImageLoad(event) {
            const img = event.target;
            if (!this.isMountedRequest(img)) return;
            if (!img.style.aspectRatio) this.setPageRatio(img, img.naturalWidth, img.naturalHeight);
            this.setImageState(img, 'loaded');
            this.retention.loaded(img);
        }

        handleImageError(event) {
            const img = event.target;
            if (!this.isMountedRequest(img)) return;
            img.removeAttribute('src');
            this.setImageState(img, 'error');
        }

        // 所有图片服务器都失败后，点击该页从第一个服务器重新加载。
        retryFigure(figure) {
            if (this.paused || figure?.dataset.loadState !== 'error') return;
            // 点击批次中的页只调整顺序。其他单页重试独立于批次取消，共享并发上限。
            if (this.batch?.waiting.has(figure)) this.batch.waiting = new Set([figure, ...this.batch.waiting]);
            else this.manual.waiting.add(figure);
            this.pumpRetries();
        }

        isVisible(figure, margin = 80) {
            if (!this.scrollContainer || !figure) return false;
            // 与 IO 使用同一浮点坐标系。回收边界在观察区外，避免亚像素相交反复触发加载。
            const root = this.scrollContainer.getBoundingClientRect();
            const rect = figure.getBoundingClientRect();
            return rect.top < root.bottom + margin && rect.bottom > root.top - margin;
        }

        retryAll() {
            if (this.batch || !this.failures.size) return;
            // 只处理点击瞬间的失败快照。再次失败或后来新增的页不进入本轮。
            const failed = [...this.failures.values()].filter(figure =>
                figure.dataset.loadState === 'error' && !this.manual.waiting.has(figure));
            if (!failed.length) return;
            this.batch = { waiting: new Set(failed), running: new Set() };
            this.prioritizeVisibleRetries();
            this.pumpRetries();
            this.view.updateFailures(this.failures, !!this.batch);
        }

        prioritizeVisibleRetries() {
            if (!this.batch?.waiting.size) return;
            const { waiting } = this.batch;
            const visible = [...waiting].filter(figure => this.isVisible(figure, 0));
            if (visible.length) this.batch.waiting = new Set([...visible, ...waiting]);
        }

        pumpRetries() {
            const batch = this.batch;
            if (batch && !batch.waiting.size && !batch.running.size) this.batch = null;
            if (this.paused || (!this.manual.waiting.size && !batch?.waiting.size)) return;
            const limit = ImageLoader.snapshot().readerLimit;
            for (const queue of [this.manual, this.batch]) {
                if (!queue) continue;
                for (const figure of queue.waiting) {
                    if (this.manual.running.size + (batch?.running.size || 0) >= limit) return;
                    queue.waiting.delete(figure);
                    const img = queryOne(figure, 'img');
                    if (!img || figure.dataset.loadState !== 'error') continue;
                    queue.running.add(figure);
                    img.dataset.loadState = 'wait';
                    this.loadImage(img, queue === this.manual || this.isVisible(figure, 0) ? 'current' : 'preload');
                }
            }
            if (batch && !batch.running.size) this.batch = null;
        }

        cancelRetries() {
            if (!this.batch) return;
            const { running } = this.batch;
            this.batch = null;
            for (const figure of running) {
                const img = queryOne(figure, 'img');
                this.pending.get(img)?.cancel();
                this.pending.delete(img);
                img.removeAttribute('src');
                this.setImageState(img, 'error');
            }
            this.pumpRetries();
            this.view.updateFailures(this.failures, false);
        }

        loadImage(img, priority = 'nearby') {
            if (!img || this.paused || this.events.signal.aborted) return;
            if (this.pending.has(img)) return this.pending.get(img).promote(priority);
            if (!['wait', 'evicted'].includes(img.dataset.loadState)) return;
            const request = ImageLoader.subscribe(img.dataset.path || [img.dataset.src], priority, true);
            request.previousState = img.dataset.loadState;
            this.pending.set(img, request);
            this.setImageState(img, 'loading');
            request.promise.then(url => {
                if (this.pending.get(img) !== request) return;
                if (url && this.paused) {
                    // 在途下载可以结束，正文挂载等松手后按新窗口重新筛选。
                    request.readyUrl = url;
                    return;
                }
                this.pending.delete(img);
                this.lazyObserver?.unobserve?.(img);
                if (!url) return this.setImageState(img, 'error');
                this.mountImage(img, url);
            });
        }

        mountImage(img, url) {
            // 预加载 Image 成功不代表正文 img 已完成。与捕获阶段的 load/error 共用收口。
            const timer = setTimeout(() => {
                if (this.mountTimers.get(img) !== timer) return;
                img.removeAttribute('src');
                this.setImageState(img, 'error');
            }, 25000);
            this.mountTimers.set(img, timer);
            img.src = url;
        }

        updatePreload(pageIndex) {
            const preload = Config.get('readingModePreloadAhead');
            if (preload === this.preload) return;
            this.preload = preload;
            this.primeNearbyImages(pageIndex);
        }

        // 优先级只决定调度顺序。即使曾是跳转目标，离开窗口后也只释放本页的排队订阅。
        releaseOutsideWindow(img, request) {
            if ((!request.queued && !request.readyUrl) || this.nearby?.has(img)) return;
            const figure = img.closest('.nh-reading-page');
            if (this.isVisible(figure) || this.failures?.has(Number(figure.dataset.pageNumber))) return;
            request.cancel();
            this.pending.delete(img);
            this.setImageState(img, request.previousState);
            this.lazyObserver?.observe(img);
        }

        primeNearbyImages(pageIndex, priority = 'current') {
            if (this.paused || this.events?.signal.aborted) return;
            const figures = this.pagesRoot.children;
            const mobile = ImageLoader.mobile();
            const preload = Config.get('readingModePreloadAhead');
            this.retention?.moveTo(pageIndex, mobile, preload);
            const offsets = nearbyReadingOffsets(mobile, preload);
            const targets = offsets.map(offset => figures[pageIndex + offset]?.querySelector('img'));
            this.nearby = new Set(targets);
            for (const [img, request] of this.pending) {
                this.releaseOutsideWindow(img, request);
                if (request.readyUrl && this.pending.delete(img)) this.mountImage(img, request.readyUrl);
            }
            targets.forEach((img, i) => this.loadImage(img, i === 0 ? priority : 'nearby'));
            this.prioritizeVisibleRetries();
            this.pumpRetries();
        }

        setupLazyObserver() {
            this.lazyObserver?.disconnect();
            if (!this.scrollContainer) return;

            this.lazyObserver = new IntersectionObserver((entries, observer) => {
                if (this.paused || observer !== this.lazyObserver) return;
                entries.forEach(entry => {
                    const img = entry.target;
                    // 多页同屏时，边缘页可能在当前页码未变时移出视口。
                    if (entry.isIntersecting && entry.intersectionRatio > 0) this.loadImage(img, 'current');
                    else if (this.pending.has(img)) this.releaseOutsideWindow(img, this.pending.get(img));
                });
            }, {
                root: this.scrollContainer,
                rootMargin: '0px',
                threshold: [0, 0.000001]
            });

            queryAll(this.pagesRoot, 'img').forEach(img => {
                if (['wait', 'evicted'].includes(img.dataset.loadState) || this.pending.get(img)?.queued) this.lazyObserver.observe(img);
            });
        }

        buildPageFigure(pageData, index, meta) {
            const figure = document.createElement('figure');
            figure.className = 'nh-reading-page';
            figure.dataset.pageNumber = String(index + 1);
            figure.dataset.loadState = 'wait';

            const img = document.createElement('img');
            img.alt = `Page ${index + 1}`;
            img.loading = 'eager';
            img.decoding = 'async';
            img.referrerPolicy = 'no-referrer';
            img.dataset.pageNumber = String(index + 1);
            img.dataset.loadState = 'wait';

            const primaryPath = String(pageData?.path || '').trim();
            if (primaryPath) {
                img.dataset.path = primaryPath;
            } else {
                const fallbackSrc = resolvePreviewImageUrl(meta, pageData);
                if (fallbackSrc) img.dataset.src = fallbackSrc;
            }

            figure.appendChild(img);
            this.setPageRatio(img, pageData.width, pageData.height);
            return figure;
        }
    }

    // 独立于正文的滚动窗口和下载队列。只有选中页码才通知阅读器跳转。
    class ReaderThumbnails {
        constructor(meta, view, { select, dismiss }) {
            this.pages = meta.pages;
            this.view = view;
            this.cards = new Map();
            this.running = new Set();
            this.queue = [];
            const panel = this.panel = document.createElement('div');
            panel.id = 'nh-reading-thumbnails';
            panel.hidden = true;
            panel.setAttribute('role', 'dialog');
            panel.setAttribute('aria-modal', 'true');
            panel.setAttribute('aria-labelledby', 'nh-reading-thumb-heading');
            panel.innerHTML = `
                <div class="nh-reading-thumb-sheet">
                    <div class="nh-reading-thumb-header">
                        <strong id="nh-reading-thumb-heading"></strong>
                        <span></span>
                        <button type="button" class="nh-reading-action"></button>
                    </div>
                    <div class="nh-reading-thumb-scroll" tabindex="-1">
                        <div class="nh-reading-thumb-grid"></div>
                    </div>
                </div>`;
            this.scroller = queryOne(panel, '.nh-reading-thumb-scroll');
            this.grid = queryOne(panel, '.nh-reading-thumb-grid');
            this.closeButton = queryOne(panel, 'button');
            this.closeButton.textContent = readerText('reading_mode_dismiss', '关闭', 'Close');
            queryOne(panel, 'strong').textContent = view.thumbnailsButton.title;
            panel.addEventListener('click', event => {
                event.stopPropagation();
                if (event.target === panel || event.target === this.closeButton) return dismiss();
                const card = event.target.closest('.nh-reading-thumb-card');
                if (card) select(Number(card.dataset.page));
            });
            this.scroller.addEventListener('scroll', () => this.render(), { passive: true });
            this.resize = new ResizeObserver(() => this.layout());
            view.overlay.appendChild(panel);
            view.thumbnailsButton.hidden = false;
        }

        get isOpen() { return !this.panel.hidden; }

        open(page) {
            if (this.isOpen) return;
            this.page = page;
            this.panel.hidden = false;
            this.view.thumbnailsButton.setAttribute('aria-expanded', 'true');
            this.view.scrollContainer.inert = this.view.toolRoot.inert = true;
            this.view.jumpBack.inert = true;
            queryOne(this.panel, 'span').textContent = page + ' / ' + this.pages.length;
            this.layout(page);
            this.resize.observe(this.scroller);
            this.cards.get(page)?.button.focus({ preventScroll: true });
        }

        close() {
            if (!this.isOpen) return;
            this.panel.hidden = true;
            this.resize.disconnect();
            this.view.thumbnailsButton.setAttribute('aria-expanded', 'false');
            this.view.scrollContainer.inert = this.view.toolRoot.inert = false;
            this.view.jumpBack.inert = !this.view.jumpBack.classList.contains('is-visible');
            this.queue.length = 0;
            for (const card of this.cards.values()) this.cancel(card);
            this.cards.clear();
            this.first = this.last = null;
            this.grid.replaceChildren();
        }

        layout(center) {
            if (!this.isOpen) return;
            const compact = this.view.compact.matches;
            const columns = compact ? (this.scroller.clientWidth >= 500 ? 4 : 3) : 5;
            const stride = compact ? 142 : 156;
            // 在修改总高度前保存中心行，避免旋转时滚动位置被新高度截断。
            const previousCenter = this.columns && 1 + Math.floor((this.scroller.scrollTop + this.height / 2) / this.stride) * this.columns;
            this.grid.style.height = Math.ceil(this.pages.length / columns) * stride + 'px';
            const height = this.scroller.clientHeight;
            const limit = compact || ImageLoader.mobile() ? 2 : 4;
            if (!center && this.columns === columns && this.height === height && this.limit === limit) return;
            this.columns = columns;
            this.stride = stride;
            this.height = height;
            this.limit = limit;
            while (this.running.size > limit) this.cancel(this.running.values().next().value);
            this.grid.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
            this.grid.style.gridAutoRows = (stride - 10) + 'px';
            this.first = this.last = null;
            this.centerOn(center || previousCenter || this.page);
        }

        centerOn(page) {
            const row = Math.floor((page - 1) / this.columns);
            this.scroller.scrollTop = Math.max(0, (row + 0.5) * this.stride - this.height / 2);
            this.render();
        }

        render() {
            if (!this.isOpen) return;
            const scrollTop = Math.max(0, this.scroller.scrollTop);
            const firstRow = Math.max(0, Math.floor(scrollTop / this.stride) - 1);
            const endRow = Math.ceil((scrollTop + this.height) / this.stride) + 1;
            const first = firstRow * this.columns + 1;
            const last = Math.min(this.pages.length, endRow * this.columns);
            if (first === this.first && last === this.last) return;
            this.first = first;
            this.last = last;
            this.grid.style.paddingTop = firstRow * this.stride + 'px';
            for (const [page, card] of this.cards) {
                if (page >= first && page <= last) continue;
                if (card.button === document.activeElement) this.scroller.focus({ preventScroll: true });
                this.cancel(card);
                card.button.remove();
                this.cards.delete(page);
            }

            // 只插入新行，交集内的焦点、图片和在途请求原样保留。
            let next = null;
            for (let page = last; page >= first; page--) {
                let card = this.cards.get(page);
                if (!card) {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'nh-reading-thumb-card';
                    button.dataset.page = String(page);
                    if (page === this.page) button.setAttribute('aria-current', 'page');
                    const number = document.createElement('span');
                    number.textContent = String(page);
                    button.appendChild(number);
                    this.grid.insertBefore(button, next);
                    card = { page, button };
                    this.cards.set(page, card);
                    this.paint(card);
                }
                next = card.button;
            }
            const middle = ((scrollTop + this.height / 2) / this.stride) * this.columns + 0.5;
            this.queue = [...this.cards.values()].sort((a, b) => Math.abs(a.page - middle) - Math.abs(b.page - middle));
            this.updatePriority();
        }

        paint({ page, button }) {
            const failed = this.view.pageStates.get(page) === 'error';
            button.classList.toggle('is-error', failed);
            button.setAttribute('aria-label', failed
                ? readerText('reading_mode_thumbnail_error', '第 {page} 页原图加载失败', 'Page {page} failed to load').replace('{page}', page)
                : readerPageLabel(page));
        }

        updateState(page) {
            if (!this.isOpen) return;
            const card = this.cards.get(page);
            if (card) this.paint(card);
            this.updatePriority();
        }

        foregroundBusy() {
            const { pageStates, pagesRoot, scrollContainer, activePage } = this.view;
            if (pageStates.get(activePage) === 'loading') return true;
            // 横页可能多页同屏。只检查正文可见范围，后台预读不阻塞目录。
            const top = scrollContainer.scrollTop;
            const bottom = top + scrollContainer.clientHeight;
            for (const step of [-1, 1]) {
                for (let page = activePage + step; ; page += step) {
                    const figure = pagesRoot.children[page - 1];
                    if (!figure || figure.offsetTop >= bottom || figure.offsetTop + figure.offsetHeight <= top) break;
                    if (pageStates.get(page) === 'loading') return true;
                }
            }
            return false;
        }

        updatePriority() {
            if (this.foregroundBusy()) {
                for (const card of this.running) this.cancel(card);
                return;
            }
            this.pump();
        }

        trustedThumbnailUrl(candidate) {
            if (typeof candidate !== 'string') return '';
            const value = candidate.trim();
            if (!value || /[\\\x00-\x1f]/.test(value) || value.startsWith('//')) return '';
            try {
                const url = new URL(value, location.href);
                if (url.username || url.password) return '';
                if (!/^[a-z][a-z\d+.-]*:/i.test(value)) {
                    // 先解析相对路径，避免页面的 <base> 把请求引到站外。
                    return url.origin === location.origin ? url.href : '';
                }
                if (!/^https:\/\//i.test(value) || url.protocol !== 'https:' || url.port) return '';
                if (/^t\d*\.nhentai\.net$/.test(url.hostname)) return url.href;
                // CDN 配置也可能来自页面数据，只允许站方域名下明确配置的缩略图源。
                if (!url.hostname.endsWith('.nhentai.net')) return '';
                return CDN.thumbServers?.some(server => typeof server === 'string'
                    && server.replace(/\/+$/, '') === url.origin) ? url.href : '';
            } catch {
                return '';
            }
        }

        thumbnailUrl(page) {
            const data = this.pages[page - 1];
            const path = typeof data?.thumbnail === 'string' ? data.thumbnail.trim() : '';
            if (!path || path === data.path) return '';
            try {
                for (const candidate of buildThumbCandidateUrls(path)) {
                    if (candidate === data.path) continue;
                    const url = this.trustedThumbnailUrl(candidate);
                    if (url && url !== data.path) return url;
                }
                return '';
            } catch {
                // 页面提供的 CDN 接口可能失效。保留页码，不让它打断正文的状态更新。
                return '';
            }
        }

        pump() {
            for (const card of this.queue) {
                if (this.running.size >= this.limit) break;
                if (card.done || card.image) continue;
                // 缺少缩略图时只留页码，绝不走正文的 URL 解析或下载管线。
                const url = this.thumbnailUrl(card.page);
                if (!url) {
                    card.done = true;
                    continue;
                }
                const image = card.image = document.createElement('img');
                image.alt = '';
                image.hidden = true;
                image.fetchPriority = 'low';
                image.decoding = 'async';
                image.referrerPolicy = 'no-referrer';
                const finish = loaded => {
                    if (card.image !== image || !this.running.delete(card)) return;
                    clearTimeout(card.timer);
                    image.onload = image.onerror = null;
                    card.done = true;
                    if (loaded) {
                        image.hidden = false;
                        card.button.classList.add('has-image');
                    } else this.cancel(card);
                    this.pump();
                };
                this.running.add(card);
                card.button.appendChild(image);
                image.onload = () => finish(true);
                image.onerror = () => finish(false);
                card.timer = setTimeout(image.onerror, 12000);
                image.src = url;
            }
        }

        cancel(card) {
            const image = card.image;
            if (!image) return;
            this.running.delete(card);
            clearTimeout(card.timer);
            card.image = null;
            image.onload = image.onerror = null;
            image.removeAttribute('src');
            image.remove();
        }

        handleKeydown(event) {
            if (event.ctrlKey || event.metaKey || event.altKey) return;
            const target = document.activeElement;
            const center = Math.floor((this.scroller.scrollTop + this.height / 2) / this.stride) * this.columns + 1;
            const page = Number(target?.dataset.page) || Math.min(this.pages.length, center);
            const step = Math.max(1, Math.floor(this.height / this.stride)) * this.columns;
            const moves = {
                ArrowLeft: -1, ArrowRight: 1, ArrowUp: -this.columns, ArrowDown: this.columns,
                PageUp: -step, PageDown: step, Home: 1 - page, End: this.pages.length - page
            };
            if (event.key === 'Tab') {
                event.preventDefault();
                if (target !== this.closeButton) this.closeButton.focus();
                else this.cards.get(page)?.button.focus();
            } else if (Object.hasOwn(moves, event.key)) {
                event.preventDefault();
                const next = Math.min(this.pages.length, Math.max(1, page + moves[event.key]));
                if (!this.cards.has(next)) this.centerOn(next);
                this.cards.get(next)?.button.focus();
            }
        }
    }

    const ReadingMode = {
        view: null,
        images: null,
        get overlay() { return this.view?.overlay; },
        get scrollContainer() { return this.view?.scrollContainer; },
        get pagesRoot() { return this.view?.pagesRoot; },
        toolAutoHideTimer: null,
        autoScrolling: false,
        autoScrollFrame: 0,
        autoScrollCarry: 0,
        pinchState: null,
        fullscreenChangeHandler: null,
        closeWatcher: null,
        sessionId: null,
        openedAt: null,
        lastPageChangeAt: null,
        source: '',
        initialPage: 1,
        progressChanged: false,
        hasChangedPage: false,
        route: '',
        returnFocus: null,
        pointerStart: null,
        pinchEndedAt: 0,
        rangePointer: null,
        resizeAnchor: null,
        popstateHandler: null,
        lastReaderScrollAt: 0,
        resizeObserver: null,
        layoutScrollTop: null,
        keydownHandler: null,
        scrollbarPointerId: null,
        isDraggingScrollbar: false,
        scrollbarOrigin: null,
        jumpStack: [],
        jumpDestination: null,
        currentGalleryId: '',
        currentPage: 1,
        totalPages: 0,
        pendingOpen: null,
        saveTimer: null,
        scrollbarRaf: 0,
        dragPrimeTimer: null,

        isEnabled() {
            return Config.get('enableReadingMode') !== false;
        },

        isOpen() {
            return !!this.overlay && document.body.contains(this.overlay);
        },

        getImageScalePercent() {
            return ReaderSettings.number('scale', Config.get('readingModeImageScalePercent'));
        },

        getImageMaxWidth() {
            return Math.max(480, Math.min(2200, Math.round(READING_MODE_BASE_WIDTH * (this.getImageScalePercent() / 100))));
        },

        getImageGap() {
            return ReaderSettings.number('gap', Config.get('readingModeImageGap'));
        },

        getFitMode() {
            return Config.get('readingModeFitMode') === 'height' ? 'height' : 'width';
        },

        getAutoScrollSpeed() {
            return ReaderSettings.number('speed', Config.get('readingModeAutoScrollSpeed'));
        },

        getDetailTitle() {
            const titleNode = queryOne(document, '#info h1.title');
            if (!titleNode) return document.title.replace(/\s*»\s*nhentai\s*$/i, '').trim();
            return titleNode.textContent.replace(/\s+/g, ' ').trim();
        },

        getEntryButtonText() {
            const saved = ReadingModeStorage.get(getCurrentGalleryIdFromLocation());
            // 与 restoreProgress 一致：读到第 2 页及以后才算有进度。
            if (!saved || saved.page <= 1) return getUIText('reading_mode_enter');
            const total = saved.total ? `/${saved.total}` : '';
            return `${getUIText('reading_mode_continue')} ${saved.page}${total}`;
        },

        updateEntryButtonText() {
            const text = queryOne(document.getElementById('nh-reading-mode-btn'), '.text');
            if (text) text.textContent = this.getEntryButtonText();
        },

        clearSaveTimer() {
            if (this.saveTimer) {
                clearTimeout(this.saveTimer);
                this.saveTimer = null;
            }
        },

        scheduleSaveProgress() {
            this.clearSaveTimer();
            this.saveTimer = setTimeout(() => {
                this.persistProgress();
            }, 120);
        },

        persistProgress() {
            if (!this.currentGalleryId || !this.totalPages) return;
            const preserve = this.isExternalEntry() && !this.hasChangedPage;
            if (preserve && (this.currentPage === 1 || ReadingModeStorage.get(this.currentGalleryId))) return;
            ReadingModeStorage.set(this.currentGalleryId, {
                page: this.currentPage,
                total: this.totalPages,
                // 防抖和退出都可能晚于其他标签页的删除，沿用实际阅读动作的时间。
                updatedAt: this.hasChangedPage ? this.lastPageChangeAt : this.openedAt
            }, preserve);
            this.progressChanged = true;
        },

        paintRange(input) {
            const percent = (input.valueAsNumber - input.min) / Math.max(1, input.max - input.min);
            input.style.setProperty('--nh-reading-fill', `${percent * 100}%`);
        },

        updateStatus() {
            this.view.corner.textContent = this.pageLabel();
            if (document.activeElement !== this.view.toolPageInputNode) {
                this.view.toolPageInputNode.value = this.currentPage;
            }
            this.view.seekNode.value = this.currentPage;
            this.paintRange(this.view.seekNode);
            queryOne(this.view.toolRoot, '.nh-reading-prev').disabled = this.currentPage === 1;
            queryOne(this.view.toolRoot, '.nh-reading-next').disabled = this.currentPage === this.totalPages;
        },

        positionScrollbarPopper(midpoint) {
            if (!this.view.scrollbarPopper || !this.view.scrollbarTrack) return;
            const trackHeight = this.view.scrollbarTrack.clientHeight;
            if (!trackHeight) return;
            const bubbleHeight = this.view.scrollbarPopper.offsetHeight || 28;
            const clampedTop = Math.max(0, Math.min(trackHeight - bubbleHeight, midpoint - (bubbleHeight / 2)));
            this.view.scrollbarPopper.style.setProperty('--nh-reading-scrollbar-popper-y', `${clampedTop}px`);
        },

        pageLabel() {
            return this.currentPage + ' / ' + this.totalPages;
        },

        chooseAdjustment(button) {
            const { choice, value } = button.dataset;
            if (choice === 'panel') this.view.panel = value;
            if (choice === 'corner') Config.set('readingModeShowCornerPage', !Config.get('readingModeShowCornerPage'));
            if (choice === 'background') Config.set('readingModeBackground', value);
            if (choice === 'concurrency') Config.set('readingModeImageConcurrency', Number(value));
            this.updateToolValues();
        },

        updateToolValues() {
            const background = Config.get('readingModeBackground');
            const corner = Config.get('readingModeShowCornerPage');
            const concurrency = Config.get('readingModeImageConcurrency');
            this.overlay.style.setProperty('--nh-cinema', ReaderSettings.backgrounds[background]);
            this.view.corner.hidden = !corner;
            ImageLoader.setReaderLimit(concurrency);
            this.images.pumpRetries();
            const choices = { panel: this.view.panel, background, concurrency };
            queryAll(this.view.adjustmentsNode, '[data-panel]').forEach(node => {
                node.hidden = node.dataset.panel !== this.view.panel;
            });
            queryAll(this.view.adjustmentsNode, '[data-choice]').forEach(node => {
                const { choice, value } = node.dataset;
                const toggle = choice === 'corner';
                if (toggle) node.textContent = getUIText(corner ? 'reading_mode_on' : 'reading_mode_off');
                node.setAttribute('aria-pressed', String(toggle ? corner : value === String(choices[choice])));
            });
            const values = {
                scale: this.getImageScalePercent(), gap: this.getImageGap(), speed: this.getAutoScrollSpeed(),
                step: Config.get('readingModeScrollStepPercent'),
                preload: readingPreloadCount(ImageLoader.mobile(), Config.get('readingModePreloadAhead'))
            };
            queryAll(this.view.toolRoot, '[data-tool]').forEach(range => {
                const name = range.dataset.tool;
                range.value = values[name];
                this.paintRange(range);
                const field = queryOne(this.view.toolRoot, `.nh-reading-tool-${name}-input`);
                if (field !== document.activeElement) field.value = values[name];
            });
        },

        setAdjustmentsVisible(visible) {
            if (visible) {
                this.stopAutoScroll();
                this.view.setFailuresVisible(false);
            }
            this.view.adjustmentsNode.parentElement.classList.toggle('is-adjusting', visible);
            this.view.adjustmentsNode.hidden = !visible;
            this.view.adjustButtonNode.setAttribute('aria-expanded', String(visible));
            this.view.adjustButtonNode.classList.toggle('is-active', visible);
        },

        clearToolAutoHideTimer() {
            if (this.toolAutoHideTimer) {
                clearTimeout(this.toolAutoHideTimer);
                this.toolAutoHideTimer = null;
            }
        },

        setToolsVisible(isVisible) {
            if (!this.view) return;
            this.overlay.classList.toggle('is-tools-visible', isVisible);
            this.view.toolRoot.setAttribute('aria-hidden', isVisible ? 'false' : 'true');
            this.view.toolRoot.inert = !isVisible;
            if (!isVisible) {
                this.setAdjustmentsVisible(false);
                this.view.setFailuresVisible(false);
            }
        },

        scheduleToolsAutoHide(delay = 3500) {
            this.clearToolAutoHideTimer();
            if (!this.isOpen()) return;
            this.toolAutoHideTimer = setTimeout(() => {
                this.hideTools();
            }, delay);
        },

        showTools(delay = 3500) {
            this.setToolsVisible(true);
            this.scheduleToolsAutoHide(delay);
        },

        hideTools(options = {}) {
            if (this.view.thumbnails?.isOpen) return;
            const force = options.force === true;
            if (!force && (!this.view.adjustmentsNode?.hidden || this.view.failurePanel?.hidden === false)) return;
            if (!force && (this.isDraggingScrollbar || this.view.toolRoot?.matches(':active'))) {
                this.scheduleToolsAutoHide();
                return;
            }
            if (this.view.toolRoot?.contains(document.activeElement)) {
                if (!force && document.activeElement.matches('input, :focus-visible')) {
                    this.scheduleToolsAutoHide();
                    return;
                }
                this.overlay.focus({ preventScroll: true });
            }
            this.clearToolAutoHideTimer();
            this.setToolsVisible(false);
        },

        applyOverlayPreferences() {
            if (!this.overlay) return;
            this.overlay.style.setProperty('--nh-reading-max-width', `${this.getImageMaxWidth()}px`);
            this.overlay.style.setProperty('--nh-reading-gap', `${this.getImageGap()}px`);
            this.overlay.style.setProperty('--nh-reading-scale', `${this.getImageScalePercent()}%`);
            this.overlay.dataset.fit = this.getFitMode();
            if (this.view.fitButtonNode) {
                // 按钮显示当前模式。
                const height = this.getFitMode() === 'height';
                const label = getUIText(height ? 'reading_mode_fit_height' : 'reading_mode_fit_width');
                queryOne(this.view.fitButtonNode, '.nh-reading-long').textContent = label;
                queryOne(this.view.fitButtonNode, '.nh-reading-short').textContent =
                    getUIText(height ? 'reading_mode_short_height' : 'reading_mode_short_width');
                this.view.fitButtonNode.setAttribute('aria-label', label);
            }
            this.updateToolValues();
            this.scheduleScrollbarThumbUpdate();
        },

        // 拖动时没有空闲计时器，停在中途也不会启动加载。滚轮缩放则在布局稳定后恢复。
        pauseImages() {
            clearTimeout(this.dragPrimeTimer);
            this.images?.setPaused(true);
        },

        resumeImages(delay = 0) {
            clearTimeout(this.dragPrimeTimer);
            this.dragPrimeTimer = null;
            if (this.isDraggingScrollbar || this.pinchState || this.rangePointer != null) return;
            if (delay) {
                this.dragPrimeTimer = setTimeout(() => this.resumeImages(), delay);
                return;
            }
            if (!this.isOpen()) return;
            this.syncCurrentPage();
            this.images.setPaused(false);
            this.images.primeNearbyImages(this.currentPage - 1, 'jump');
        },

        rememberResizeAnchor() {
            if (this.viewportChanged()) return;
            this.resizeAnchor = this.capturePosition();
        },

        viewportChanged() {
            return this.viewport && (this.scrollContainer.clientWidth !== this.viewport.width
                || this.scrollContainer.clientHeight !== this.viewport.height);
        },
        // 优先锚定指针所在页，避免横页或短页相邻时锚点跳动。
        changeLayout(update, x, y) {
            const scroller = this.scrollContainer;
            const hit = x != null && y != null ? document.elementFromPoint(x, y)?.closest('.nh-reading-page') : null;
            const page = hit && this.pagesRoot.contains(hit) ? hit : this.pagesRoot.children[this.currentPage - 1];
            if (!page) return;
            this.pauseImages();
            const anchorX = x ?? scroller.clientWidth / 2;
            const anchorY = y ?? scroller.clientHeight / 2;
            const before = page.getBoundingClientRect();
            if (before.width <= 0 || before.height <= 0) {
                update();
                this.applyOverlayPreferences();
                this.resumeImages(140);
                return;
            }
            const rx = (anchorX - before.left) / before.width;
            const ry = (anchorY - before.top) / before.height;
            update();
            this.applyOverlayPreferences();
            const rect = page.getBoundingClientRect();
            scroller.scrollLeft += rect.left + rx * rect.width - anchorX;
            scroller.scrollTop += rect.top + ry * rect.height - anchorY;
            this.layoutScrollTop = scroller.scrollTop;
            this.rememberResizeAnchor();
            this.resumeImages(140);
        },

        setImageScalePercent(value, x, y) {
            const scale = ReaderSettings.number('scale', value);
            this.changeLayout(() => {
                Config.setDeferred('readingModeFitMode', 'width');
                Config.setDeferred('readingModeImageScalePercent', scale);
            }, x, y);
        },

        setImageGap(value) {
            const gap = ReaderSettings.number('gap', value);
            this.changeLayout(() => Config.setDeferred('readingModeImageGap', gap));
        },

        toggleFitMode() {
            this.pauseImages();
            Config.set('readingModeFitMode', this.getFitMode() === 'height' ? 'width' : 'height');
            this.applyOverlayPreferences();
            this.scrollToPage(this.currentPage);
            this.scrollContainer.scrollLeft = (this.scrollContainer.scrollWidth - this.scrollContainer.clientWidth) / 2;
            this.resumeImages(140);
        },

        setAutoScrollSpeed(value) {
            Config.setDeferred('readingModeAutoScrollSpeed', ReaderSettings.number('speed', value));
            this.updateToolValues();
        },

        updateAutoScrollButton() {
            this.view.autoScrollButtonNode?.classList.toggle('is-active', this.autoScrolling);
            queryOne(this.view.autoScrollButtonNode, 'path')?.setAttribute('d', this.autoScrolling ? 'M6 5h3v14H6ZM15 5h3v14h-3Z' : 'M6 4l12 8-12 8Z');
            this.view.autoScrollButtonNode?.setAttribute('aria-pressed', this.autoScrolling ? 'true' : 'false');
        },

        readingHeight() {
            return this.pagesRoot.offsetHeight || this.scrollContainer.scrollHeight;
        },

        startAutoScroll() {
            if (this.autoScrolling || !this.scrollContainer) return;
            this.autoScrolling = true;
            this.autoScrollCarry = 0;
            this.hideTools({ force: true });
            this.updateAutoScrollButton();
            let lastTimestamp = 0;
            const step = (timestamp) => {
                const scroller = this.scrollContainer;
                if (!this.autoScrolling || !scroller) return;
                const state = this.pagesRoot.children[this.currentPage - 1]?.dataset.loadState;
                if (state === 'loading' || state === 'wait' || state === 'evicted' || this.images.paused) {
                    // 等待期间不积累位移。失败页仍可手动重试，不把自动滚动永久卡住。
                    lastTimestamp = timestamp;
                    this.autoScrollFrame = requestAnimationFrame(step);
                    return;
                }
                if (lastTimestamp) {
                    // 标签页切到后台再回来时 dt 会很大，限制单帧位移。
                    const elapsed = Math.min(100, timestamp - lastTimestamp);
                    this.autoScrollCarry += (this.getAutoScrollSpeed() * elapsed) / 1000;
                    const distance = Math.trunc(this.autoScrollCarry);
                    const end = this.readingHeight() - scroller.clientHeight;
                    if (distance > 0 && scroller.scrollTop < end) {
                        this.autoScrollCarry -= distance;
                        scroller.scrollTop = Math.min(end, scroller.scrollTop + distance);
                    }
                    if (scroller.scrollTop >= end - 1) {
                        this.stopAutoScroll();
                        return;
                    }
                }
                lastTimestamp = timestamp;
                this.autoScrollFrame = requestAnimationFrame(step);
            };
            this.autoScrollFrame = requestAnimationFrame(step);
        },

        stopAutoScroll() {
            if (!this.autoScrolling) return;
            this.autoScrolling = false;
            cancelAnimationFrame(this.autoScrollFrame);
            this.autoScrollFrame = 0;
            this.updateAutoScrollButton();
        },

        toggleAutoScroll() {
            if (this.autoScrolling) this.stopAutoScroll();
            else this.startAutoScroll();
        },

        updateFullscreenButton() {
            const active = Boolean(this.overlay) && document.fullscreenElement === this.overlay;
            this.view.fullscreenButtonNode?.classList.toggle('is-active', active);
            this.view.fullscreenButtonNode?.setAttribute('aria-pressed', active ? 'true' : 'false');
        },

        async exitFullscreenOnClose(restore) {
            // 保留初始快照直到全屏重排完成，避免异步操作释放下一次阅读的锁。
            const exiting = Symbol('fullscreen');
            OverlayScrollLock.acquire(exiting);
            try {
                await document.exitFullscreen();
            } catch (error) {
                console.error('[nHentai Pro] Failed to exit fullscreen:', error);
            } finally {
                OverlayScrollLock.release(exiting, { restore });
            }
        },

        async toggleFullscreen() {
            if (!this.overlay || this.view.fullscreenButtonNode.hidden) return;
            try {
                if (document.fullscreenElement) {
                    await document.exitFullscreen();
                } else if (typeof this.overlay.requestFullscreen === 'function') {
                    await this.overlay.requestFullscreen();
                } else {
                    showToast(getUIText('reading_mode_fullscreen_failed'), { type: 'error' });
                }
            } catch (error) {
                console.error('[nHentai Pro] Fullscreen request failed:', error);
                showToast(getUIText('reading_mode_fullscreen_failed'), { type: 'error' });
            }
        },

        getTouchDistance(touches) {
            return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
        },

        // 触屏双指缩放：对应桌面的 Ctrl+滚轮。
        handleTouchStart(event) {
            if (event.touches.length !== 2) return;
            this.pauseImages();
            this.pinchState = {
                distance: this.getTouchDistance(event.touches),
                scale: this.getImageScalePercent()
            };
        },

        handleTouchMove(event) {
            if (!this.pinchState || event.touches.length !== 2) return;
            event.preventDefault();
            if (this.pinchState.distance <= 0) return;
            const ratio = this.getTouchDistance(event.touches) / this.pinchState.distance;
            const [first, second] = event.touches;
            this.setImageScalePercent(this.pinchState.scale * ratio,
                (first.clientX + second.clientX) / 2, (first.clientY + second.clientY) / 2);
        },

        handleTouchEnd(event) {
            if (this.pinchState && event.touches.length < 2) {
                this.pinchState = null;
                this.pinchEndedAt = Date.now();
                this.resumeImages(140);
            }
        },

        openThumbnails() {
            const panel = this.view?.thumbnails;
            if (!panel || panel.isOpen || this.isDraggingScrollbar) return;
            this.stopAutoScroll();
            // 终止尚未结束的平滑翻页，面板滚动不会传递给正文。
            this.scrollContainer.scrollTo({ top: this.scrollContainer.scrollTop, behavior: 'instant' });
            this.syncCurrentPage();
            this.clearToolAutoHideTimer();
            panel.open(this.currentPage);
        },

        closeThumbnails() {
            this.view.thumbnails.close();
            this.showTools();
            const view = this.view;
            const target = view.compact.matches && !view.adjustmentsNode.hidden ? view.adjustButtonNode : view.thumbnailsButton;
            target.focus({ preventScroll: true });
        },

        requestClose() {
            if (this.view.thumbnails?.isOpen) {
                this.closeThumbnails();
                return;
            }
            if (this.view.failurePanel?.hidden === false) {
                this.view.setFailuresVisible(false);
                this.scheduleToolsAutoHide();
                return;
            }
            if (this.view.adjustmentsNode.hidden) {
                this.close();
                return;
            }
            this.setAdjustmentsVisible(false);
            this.view.adjustButtonNode.focus({ preventScroll: true });
            this.scheduleToolsAutoHide();
        },

        hasBlockingModalAboveReader(sourceDialog = null) {
            const aboveReader = dialog => dialog !== sourceDialog && !this.overlay?.contains(dialog);
            // 宿主的非模态 dialog 也有 open 属性，只有 :modal 能说明它占用了顶层。
            let modals = [];
            try {
                modals = queryAll(document, 'dialog:modal');
            } catch {
                // 旧浏览器不支持 :modal 时，仍检查脚本自己的弹窗。
            }
            if (modals.some(aboveReader)) return true;
            const settings = document.getElementById('nh-settings-modal');
            if (document.getElementById('nh-settings-overlay')
                || (settings && !settings.hidden && settings.getClientRects?.().length)) return true;
            return queryAll(document, '#nh-settings-modal[open], #nh-preview-modal[open], '
                + '#nh-reading-library[open], #nh-library-overlay[open], #nh-block-manager[open]').some(aboveReader);
        },

        bindCloseWatcher() {
            if (typeof CloseWatcher !== 'function') return;
            try {
                const watcher = this.closeWatcher = new CloseWatcher();
                watcher.onclose = () => {
                    if (this.closeWatcher !== watcher) return;
                    this.closeWatcher = null;
                    try {
                        if (!this.hasBlockingModalAboveReader()) this.requestClose();
                    } finally {
                        // close 事件后 watcher 已失效，抽屉收起异常时也要继续接收系统请求。
                        if (this.isOpen()) this.bindCloseWatcher();
                    }
                };
            } catch (error) {
                console.warn('[nHentai Pro] CloseWatcher unavailable', error);
            }
        },

        bindPopstate() {
            this.popstateHandler = () => {
                if (location.href !== this.route) this.close({ fromNavigation: true });
            };
            window.addEventListener('popstate', this.popstateHandler, true);
        },

        unbindCloseHandlers() {
            if (this.popstateHandler) window.removeEventListener('popstate', this.popstateHandler, true);
            this.popstateHandler = null;
            const watcher = this.closeWatcher;
            this.closeWatcher = null;
            try {
                watcher?.destroy();
            } catch (error) {
                console.warn('[nHentai Pro] Failed to destroy CloseWatcher', error);
            }
        },

        handleToolInput(event) {
            event?.stopPropagation?.();
            const input = event?.target;
            if (!input?.matches) return;
            if (input.value === '') {
                if (input === this.view.toolPageInputNode) input.value = this.currentPage;
                else input.value = queryOne(input.closest('.nh-reading-tool-field'), '[data-tool]').value;
                return;
            }
            if (input === this.view.toolPageInputNode || input === this.view.seekNode) {
                this.jumpToPage(Math.round(input.valueAsNumber));
                this.view.toolPageInputNode.value = this.currentPage;
            } else {
                const range = queryOne(input.closest('.nh-reading-tool-field'), '[data-tool]');
                if (range.dataset.tool === 'speed') this.setAutoScrollSpeed(input.value);
                if (range.dataset.tool === 'scale') this.setImageScalePercent(input.value);
                if (range.dataset.tool === 'gap') this.setImageGap(input.value);
                if (range.dataset.tool === 'step') {
                    Config.setDeferred('readingModeScrollStepPercent', ReaderSettings.number('step', input.value));
                    this.updateToolValues();
                }
                if (range.dataset.tool === 'preload') {
                    Config.setDeferred('readingModePreloadAhead', ReaderSettings.number('preload', input.value));
                    this.updateToolValues();
                    this.images.updatePreload(this.currentPage - 1);
                }
                input.value = range.value;
            }
            this.showTools();
        },

        handleReaderWheel(event) {
            if (!event?.ctrlKey || !this.scrollContainer) return;
            event.preventDefault();
            const delta = Math.abs(Number(event.deltaY) || 0) >= 50 ? 5 : 2;
            const direction = Number(event.deltaY) < 0 ? 1 : -1;
            const nextScale = this.getImageScalePercent() + (direction * delta);
            this.setImageScalePercent(nextScale, event.clientX, event.clientY);
            this.showTools();
        },

        handleReaderPointerDown(event) {
            const downAt = Date.now();
            this.pointerStart = {
                x: event.clientX, y: event.clientY, id: event.pointerId,
                downAt, scrollTop: this.scrollContainer.scrollTop,
                wasScrolling: downAt - this.lastReaderScrollAt < 220
            };
        },

        handleReaderPointerUp(event) {
            const start = this.pointerStart;
            this.pointerStart = null;
            if (!this.scrollContainer || !start || start.id !== event.pointerId || start.moved
                || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8
                || Date.now() - this.pinchEndedAt < 250) return;
            if (event?.pointerType === 'mouse' && event.button !== 0) return;
            // 自动滚动时点击画面即停止。
            if (this.autoScrolling) {
                this.stopAutoScroll();
                return;
            }
            if (this.pinchState || event.target.closest('.nh-reading-page.is-error, .nh-reading-end button')) return;
            if (start.wasScrolling || Date.now() - start.downAt > 320
                || Math.abs(this.scrollContainer.scrollTop - start.scrollTop) > 2
                || Date.now() - this.lastReaderScrollAt < 180) return;
            if (!this.view.adjustmentsNode.hidden || this.view.failurePanel?.hidden === false) {
                this.requestClose();
                return;
            }
            if (this.overlay.classList.contains('is-tools-visible')) this.hideTools({ force: true });
            else this.showTools();
        },

        handleReaderScroll() {
            this.scheduleScrollbarThumbUpdate();
            // 自动滚动每帧都会触发 scroll，工具栏已在开始时收起，不必每帧再处理。
            if (this.scrollContainer.scrollTop === this.layoutScrollTop || this.viewportChanged()) return;
            if (this.autoScrolling || this.isDraggingScrollbar) return;
            this.lastReaderScrollAt = Date.now();
            this.layoutScrollTop = null;
            if (this.overlay.classList.contains('is-tools-visible')) this.hideTools({ force: true });
        },

        scheduleScrollbarThumbUpdate() {
            if (this.scrollbarRaf) return;
            this.scrollbarRaf = requestAnimationFrame(() => {
                this.scrollbarRaf = 0;
                this.syncCurrentPage();
                this.rememberResizeAnchor();
                this.updateScrollbarThumb();
            });
        },

        handleToolPanelActivity(event) {
            event?.stopPropagation?.();
            this.showTools();
        },

        handleToolPanelFocusOut() {
            this.scheduleToolsAutoHide();
        },

        syncEntryButtonTheme(button, buttonGroup) {
            // 分组查找，避免排在 Download 前面的第三方按钮抢先匹配。
            let theme;
            for (const selector of ['.download-wrapper button, .download-wrapper a', '.btn.secondary, button.secondary']) {
                for (const candidate of buttonGroup.querySelectorAll(selector)) {
                    if (candidate === button) continue;
                    const style = getComputedStyle(candidate);
                    const bg = style.backgroundColor;
                    if (!bg || bg === 'transparent' || /^rgb\(239,\s*239,\s*239\)$/.test(bg)
                        || /^rgba\(.*?,\s*0\)$/.test(bg) || /\/\s*0%?\)$/.test(bg)
                        || style.display === 'none' || style.visibility === 'hidden') continue;
                    theme = style;
                    break;
                }
                if (theme) break;
            }
            const properties = {
                bg: 'backgroundColor', color: 'color', radius: 'borderRadius', height: 'height',
                'font-size': 'fontSize', 'font-weight': 'fontWeight', 'pad-x': 'paddingLeft'
            };
            for (const [suffix, property] of Object.entries(properties)) {
                const key = '--nh-entry-btn-' + suffix;
                const value = theme?.[property];
                if (!value || value === 'auto') button.style.removeProperty(key);
                else if (button.style.getPropertyValue(key) !== value) button.style.setProperty(key, value);
            }
        },

        isExternalEntry(source = this.source) {
            return source === 'preview' || source === 'library';
        },

        ensureEntryButton() {
            const existing = document.getElementById('nh-reading-mode-btn');
            if (this.pendingOpen && (this.pendingOpen.route !== location.href || !this.isEnabled())) this.cancelOpen();
            if (!isGalleryDetailRoute() || !this.isEnabled()) {
                existing?.remove();
                if (!this.isEnabled() || (this.view && !this.isExternalEntry())) this.close();
                return;
            }

            Styles.ensureFeatureStyles('readingMode');
            // 新版详情页的 .buttons 只带 Svelte 生成的类名。
            const buttonGroup = queryOne(document, '#bigcontainer .buttons.btn-group')
                || queryOne(document, '#bigcontainer .buttons')
                || queryOne(document, '#info .buttons');
            if (!buttonGroup) return;

            let button = existing;
            if (!button) {
                button = document.createElement('button');
                button.type = 'button';
                button.id = 'nh-reading-mode-btn';
                button.className = 'nh-reading-mode-entry';
                button.innerHTML = `<i class="fa fa-book" aria-hidden="true"></i><span class="text">${this.getEntryButtonText()}</span>`;
                button.addEventListener('click', () => {
                    this.open();
                });
            } else {
                this.updateEntryButtonText();
            }
            if (button.parentElement !== buttonGroup) {
                buttonGroup.appendChild(button);
                this.syncEntryButtonTheme(button, buttonGroup);
            }
            button.classList.toggle('is-loading', !!this.pendingOpen);
        },

        mountGalleryDetail() {
            this.ensureEntryButton();
        },

        unmountGalleryDetail() {
            document.getElementById('nh-reading-mode-btn')?.remove();
            if (!this.isExternalEntry(this.pendingOpen?.source || this.source)) this.close();
        },

        scrollbarGeometry() {
            const track = this.view.scrollbarTrack.clientHeight;
            const { scrollTop, clientHeight } = this.scrollContainer;
            // 轨道只表示正文页。进入收尾区时滑块停在底端，收尾区高度变化不影响拖动比例。
            const scrollHeight = this.readingHeight();
            const max = Math.max(0, scrollHeight - clientHeight);
            const ratio = max ? Math.max(0, Math.min(1, scrollTop / max)) : 0;
            const height = max ? Math.min(track, Math.max(20, track * clientHeight / scrollHeight)) : track;
            const travel = track - height;
            return { height, travel, max, top: travel * ratio };
        },

        updateScrollbarThumb() {
            const view = this.view;
            if (!view?.scrollbarTrack.clientHeight) return;
            const { height, top } = this.scrollbarGeometry();
            view.scrollbarThumb.style.height = height + 'px';
            view.scrollbarThumb.style.transform = 'translateY(' + top + 'px)';
            // 指针静止时也随滚动重新判断命中范围。
            const y = view.pointerY == null ? -1 : view.pointerY - view.scrollbarTrack.getBoundingClientRect().top;
            const hit = y >= top && y <= top + height;
            view.scrollbarRoot.classList.toggle('is-hovering', hit);
            if (hit) {
                const label = this.pageLabel();
                if (view.scrollbarPopper.textContent !== label) view.scrollbarPopper.textContent = label;
                this.positionScrollbarPopper(top + height / 2);
            }
        },

        pointAtScrollbar(clientY, jump = false) {
            const view = this.view;
            const rect = view.scrollbarTrack.getBoundingClientRect();
            if (!rect.height) return;
            view.pointerY = clientY;
            if (jump) {
                const { height, travel, max, top } = this.scrollbarGeometry();
                const y = clientY - rect.top;
                // 抓住滑块时保留按下点，点击空轨道则让滑块中心对准指针。
                view.grabOffset ??= y >= top && y <= top + height ? y - top : height / 2;
                const ratio = travel ? Math.max(0, Math.min(1, (y - view.grabOffset) / travel)) : 0;
                this.layoutScrollTop = null;
                this.scrollContainer.scrollTop = ratio * max;
                this.syncCurrentPage();
            }
            this.updateScrollbarThumb();
        },

        clearScrollbarHover() {
            this.view.scrollbarRoot.classList.remove('is-hovering');
            this.view.pointerY = null;
        },

        setCurrentPage(page) {
            // 翻回起始页也是一次翻页，同页定位则不刷新时间。
            if (page !== this.currentPage) {
                this.currentPage = page;
                this.hasChangedPage = true;
                this.lastPageChangeAt = Date.now();
            }
            if (!this.isDraggingScrollbar && this.jumpDestination != null && Math.abs(page - this.jumpDestination) >= 3) {
                this.jumpDestination = null;
                this.view.showJumpBack(null);
            }
        },

        capturePosition() {
            const page = this.currentPage;
            const figure = this.pagesRoot?.children[page - 1];
            if (!figure?.offsetHeight) return null;
            // 当前页按视口上部判定，页首还在视口内时保留负偏移，返回时才能对齐同一屏。
            return { page, ratioWithinPage: (this.scrollContainer.scrollTop - figure.offsetTop) / figure.offsetHeight };
        },

        rememberJump(origin) {
            if (!origin || Math.abs(this.currentPage - origin.page) < 2) return;
            this.jumpStack.push(origin);
            if (this.jumpStack.length > 10) this.jumpStack.shift();
            this.jumpDestination = this.currentPage;
            this.view.showJumpBack(origin.page);
        },

        jumpToPage(page) {
            this.stopAutoScroll();
            this.syncCurrentPage();
            const origin = this.capturePosition();
            this.scrollToPage(page);
            this.rememberJump(origin);
        },

        returnFromJump() {
            const origin = this.jumpStack.pop();
            if (!origin) return;
            this.stopAutoScroll();
            this.jumpDestination = null;
            this.scrollToPage(origin.page, 'instant', origin.ratioWithinPage);
            if (this.jumpStack.length) this.jumpDestination = this.currentPage;
            this.view.showJumpBack(this.jumpStack.at(-1)?.page);
        },

        restoredScrollTop(index, ratio) {
            const pages = this.pagesRoot.children;
            const page = pages[index];
            const height = this.scrollContainer.clientHeight;
            const end = Math.max(0, this.readingHeight() - height);
            // 与 findReadingPage 的翻页阈值一致。旧视口下短尾页的负偏移可能跨过好几页。
            const boundary = i => Math.ceil(pages[i].offsetTop - Math.min(height / 3, pages[i - 1].offsetHeight / 2));
            const min = index ? Math.min(end, boundary(index)) : 0;
            // 正文底部最后 1px 已判为尾页，其他页要停在该阈值之前。
            const max = index === pages.length - 1 ? end : Math.min(end - 2, boundary(index + 1) - 1);
            return Math.max(0, min, Math.min(max, page.offsetTop + ratio * page.offsetHeight));
        },

        scrollToPage(pageNumber, behavior = 'auto', ratioWithinPage = null) {
            const normalized = Math.max(1, Math.min(this.totalPages, Math.round(Number(pageNumber)) || 1));
            const target = this.pagesRoot.children[normalized - 1];
            if (!target) return;
            this.setCurrentPage(normalized);
            this.updateStatus();
            this.view.updateActiveScrollbarItem(normalized);
            this.scheduleSaveProgress();
            const scroller = this.scrollContainer;
            const top = ratioWithinPage == null ? target.offsetTop : this.restoredScrollTop(normalized - 1, ratioWithinPage);
            scroller.scrollTo({ top, behavior });
            // 跳转后再按实际视口保留可见页，避免保留上一屏的排队请求。
            if (!this.isDraggingScrollbar) this.images.primeNearbyImages(normalized - 1, 'jump');
            this.updateScrollbarThumb();
            this.layoutScrollTop = behavior === 'smooth' ? null : scroller.scrollTop;
            this.rememberResizeAnchor();
        },

        beginScrollbarDrag(pointerId) {
            this.scrollbarOrigin = this.capturePosition();
            this.pauseImages();
            this.scrollbarPointerId = pointerId;
            this.isDraggingScrollbar = true;
            this.view.scrollbarRoot?.classList.add('is-dragging');
        },

        endScrollbarDrag(pointerId = null) {
            if (pointerId != null && this.scrollbarPointerId !== pointerId) return;
            this.scrollbarPointerId = null;
            this.isDraggingScrollbar = false;
            this.view.grabOffset = null;
            this.view.scrollbarRoot?.classList.remove('is-dragging');
            this.resumeImages();
            this.scrollbarOrigin = null;
        },

        handleScrollbarPointerDown(event) {
            if (this.isDraggingScrollbar || event.button !== 0 || !event.isPrimary) return;
            event.preventDefault();
            event.stopPropagation();
            this.stopAutoScroll();
            const root = this.view.scrollbarRoot;
            root.setPointerCapture(event.pointerId);
            this.syncCurrentPage();
            this.beginScrollbarDrag(event.pointerId);
            this.pointAtScrollbar(event.clientY, true);
        },

        handleScrollbarPointerMove(event) {
            if (this.isDraggingScrollbar && this.scrollbarPointerId !== event.pointerId) return;
            if (!event.isPrimary) return;
            event.stopPropagation();
            if (!this.isDraggingScrollbar && event.pointerType !== 'mouse') return;
            this.pointAtScrollbar(event.clientY, this.isDraggingScrollbar);
        },

        finishScrollbarPointer(event) {
            if (this.scrollbarPointerId !== event.pointerId) return;
            event.stopPropagation();
            const origin = this.scrollbarOrigin;
            if (event.type === 'pointerup') this.pointAtScrollbar(event.clientY, true);
            this.endScrollbarDrag(event.pointerId);
            if (event.type === 'pointerup') this.rememberJump(origin);
            if (event.type !== 'pointerup' || event.pointerType !== 'mouse'
                || !this.view.scrollbarRoot.matches(':hover')) this.clearScrollbarHover();
        },

        updateCurrentPageByFigure(figure) {
            const nextPage = Number(figure?.dataset?.pageNumber || 1);
            if (!Number.isFinite(nextPage) || nextPage < 1 || nextPage > this.totalPages) return;
            if (this.currentPage === nextPage) return;
            this.setCurrentPage(nextPage);
            this.updateStatus();
            this.view.updateActiveScrollbarItem(nextPage);
            this.scheduleSaveProgress();
            if (!this.isDraggingScrollbar) this.images.primeNearbyImages(nextPage - 1);
        },

        // IntersectionObserver 只上报跨过阈值的页。按视口上部的实际位置定位，
        // 避免横页、长页混排时将刚露出一点的下一页记为进度。
        syncCurrentPage() {
            const scroller = this.scrollContainer;
            if (!scroller || this.viewportChanged() || scroller.scrollTop === this.layoutScrollTop) return;
            const page = findReadingPage(this.pagesRoot.children, scroller.scrollTop, scroller.clientHeight, this.readingHeight());
            this.updateCurrentPageByFigure(this.pagesRoot.children[page - 1]);
        },

        restoreProgress(startPage) {
            const saved = ReadingModeStorage.get(this.currentGalleryId);
            const page = startPage ?? (saved && saved.page <= this.totalPages ? Math.round(saved.page) : 1);
            this.scrollToPage(page);
            this.initialPage = this.currentPage;
            this.progressChanged = false;
            this.hasChangedPage = false;
            this.lastPageChangeAt = this.openedAt;
            // 仅打开不改写旧进度。
            this.clearSaveTimer();
            this.scrollContainer.scrollLeft = (this.scrollContainer.scrollWidth - this.scrollContainer.clientWidth) / 2;
            this.updateScrollbarThumb();
            this.showTools(3000);
        },

        teardownObservers() {
            this.images?.dispose();
            this.resizeObserver?.disconnect();
            this.resizeObserver = null;
        },

        handleKeydown(event) {
            if (!this.isOpen() || !this.scrollContainer || this.hasBlockingModalAboveReader()) return;

            if (event.isComposing || event.keyCode === 229) return;
            const consume = () => {
                event.preventDefault();
                event.stopImmediatePropagation?.();
            };
            if (event.key === 'Escape') {
                consume();
                if (!event.repeat) this.requestClose();
                return;
            }
            if (this.view.thumbnails?.isOpen) {
                event.stopImmediatePropagation?.();
                this.view.thumbnails.handleKeydown(event);
                return;
            }

            const panel = this.view.failurePanel?.hidden === false ? this.view.failurePanel
                : this.view.adjustmentsNode?.hidden === false ? this.view.adjustmentsNode : null;
            if (event.key === 'Tab') {
                this.showTools();
                const controls = queryAll(panel || this.view.toolRoot, 'button:enabled, input:enabled')
                    .filter(node => node.getClientRects().length);
                // 页内重试和收尾操作仅在当前视口参与 Tab，避免从开头跳到几百页后。
                if (!panel) {
                    if (!this.view.jumpBack.inert) {
                        controls.push(this.view.returnButton, this.view.dismissReturnButton);
                    }
                    const { top, bottom } = this.scrollContainer.getBoundingClientRect();
                    for (const button of queryAll(this.scrollContainer, 'button:enabled')) {
                        const rect = button.getBoundingClientRect();
                        if (rect.height && rect.bottom > top && rect.top < bottom) controls.push(button);
                    }
                }
                const index = controls.indexOf(document.activeElement);
                consume();
                const next = event.shiftKey ? (index <= 0 ? controls.length - 1 : index - 1) : (index + 1) % controls.length;
                controls[next]?.focus();
                return;
            }
            if (panel) {
                const activate = [' ', 'Space', 'Spacebar', 'Enter'].includes(event.key);
                if (panel.contains(event.target) && (isEditableKeyTarget(event.target)
                    || (activate && event.target.closest?.('button')))) return;
                if (activate && panel === this.view.adjustmentsNode && event.target === this.view.adjustButtonNode) return;
                const navigate = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'];
                const shortcut = !event.ctrlKey && !event.metaKey && !event.altKey && /^[af]$/i.test(event.key);
                if (activate || navigate.includes(event.key) || shortcut) consume();
                return;
            }
            if (event.key === ' ' && event.target.closest?.('button')) return;

            // 工具栏输入框里的方向键、Home/End 用于编辑数值，不能拿来滚动阅读器。
            if (isEditableKeyTarget(event.target) || event.target.closest?.('input')) return;
            if (event.ctrlKey || event.metaKey || event.altKey) return;
            if (event.shiftKey && event.key !== ' ' && !/^[af]$/i.test(event.key)) return;
            if (this.getFitMode() === 'height'
                && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
                consume();
                this.scrollToPage(this.currentPage + (event.key === 'ArrowRight' ? 1 : -1));
                return;
            }

            const step = Math.round(this.scrollContainer.clientHeight * Config.get('readingModeScrollStepPercent') / 100);
            const isSpace = event.key === ' ';
            const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
            if ((isSpace && !event.shiftKey) || event.key === 'PageDown' || event.key === 'ArrowDown') {
                consume();
                ReadingMode.hideTools({ force: true });
                if (ReadingMode.getFitMode() === 'height') {
                    ReadingMode.scrollToPage(ReadingMode.currentPage + 1, behavior);
                } else {
                    ReadingMode.scrollContainer.scrollBy({ top: step, behavior });
                }
                return;
            }

            if ((isSpace && event.shiftKey) || event.key === 'PageUp' || event.key === 'ArrowUp') {
                consume();
                ReadingMode.hideTools({ force: true });
                if (ReadingMode.getFitMode() === 'height') {
                    ReadingMode.scrollToPage(ReadingMode.currentPage - 1, behavior);
                } else {
                    ReadingMode.scrollContainer.scrollBy({ top: -step, behavior });
                }
                return;
            }

            if (event.key === 'Home') {
                consume();
                ReadingMode.hideTools({ force: true });
                ReadingMode.scrollContainer.scrollTo({ top: 0, behavior });
                return;
            }

            if (event.key === 'End') {
                consume();
                ReadingMode.hideTools({ force: true });
                ReadingMode.scrollContainer.scrollTo({ top: ReadingMode.scrollContainer.scrollHeight, behavior });
                return;
            }

            const key = String(event.key || '').toLowerCase();
            if (key === 'a') {
                consume();
                if (event.repeat) return;
                ReadingMode.toggleAutoScroll();
            } else if (key === 'f' && !this.view.fullscreenButtonNode.hidden) {
                consume();
                if (event.repeat) return;
                void ReadingMode.toggleFullscreen();
            }
        },

        bindKeydown() {
            this.keydownHandler = this.handleKeydown.bind(this);
            document.addEventListener('keydown', this.keydownHandler, true);
        },

        unbindKeydown() {
            if (!this.keydownHandler) return;
            document.removeEventListener('keydown', this.keydownHandler, true);
            this.keydownHandler = null;
        },

        bindToolLayout() {
            const view = this.view;
            const viewport = window.visualViewport;
            const updateOffset = () => {
                const editing = view.compact.matches && view.toolRoot.contains(document.activeElement)
                    && document.activeElement.matches('input[type=number]');
                const offset = editing && viewport
                    ? Math.max(0, view.overlay.getBoundingClientRect().bottom - viewport.offsetTop - viewport.height)
                    : 0;
                view.overlay.style.setProperty('--nh-reading-kb-offset', offset + 'px');
            };
            const updateLayout = () => {
                view.syncToolLayout();
                updateOffset();
            };
            const clearOffset = () => view.overlay.style.removeProperty('--nh-reading-kb-offset');
            view.compact.addEventListener('change', updateLayout);
            viewport?.addEventListener('resize', updateOffset);
            viewport?.addEventListener('scroll', updateOffset);
            view.toolRoot.addEventListener('focusin', updateOffset);
            view.toolRoot.addEventListener('focusout', clearOffset);
            this.unbindToolLayout = () => {
                view.compact.removeEventListener('change', updateLayout);
                viewport?.removeEventListener('resize', updateOffset);
                viewport?.removeEventListener('scroll', updateOffset);
                view.toolRoot.removeEventListener('focusin', updateOffset);
                view.toolRoot.removeEventListener('focusout', clearOffset);
                this.unbindToolLayout = null;
            };
            updateLayout();
        },

        handleReaderAction(event) {
            const button = event.target.closest('[data-reader-action]');
            if (!button) return;
            const action = button.dataset.readerAction;
            const page = Number(button.closest('[data-page]')?.dataset.page);
            this.stopAutoScroll();
            if (action === 'failures') {
                this.setAdjustmentsVisible(false);
                this.view.setFailuresVisible(this.view.failurePanel.hidden);
            } else if (action === 'dismiss') {
                this.requestClose();
            } else if (action === 'retry-all') {
                if (this.images.batch) this.images.cancelRetries();
                else this.images.retryAll();
            } else if (action === 'retry') {
                this.images.retryFigure(this.images.failures.get(page));
            } else if (action === 'locate' || action === 'restart') {
                this.hideTools({ force: true });
                this.scrollToPage(action === 'restart' ? 1 : page);
                const target = action === 'locate' && this.images.failures.get(page)?.querySelector('.nh-reading-retry');
                (target || this.overlay).focus({ preventScroll: true });
            } else if (action === 'list' || action === 'detail' || action === 'exit') {
                let url;
                if (action === 'detail' && getCurrentGalleryIdFromLocation() !== this.currentGalleryId) {
                    url = `/g/${this.currentGalleryId}/`;
                } else if (action === 'list' && isGalleryDetailRoute()) {
                    // 直达详情时没有可靠的站内列表历史，不盲目 history.back()。
                    const previous = document.referrer ? new URL(document.referrer) : null;
                    const list = /^\/(?:search|user\/favorites|(?:tag|artist|group|parody|character|language|category)\/[^/]+)?\/?$/;
                    url = previous?.origin === location.origin && list.test(previous.pathname) ? previous.href : '/';
                }
                this.close({ fromNavigation: !!url });
                if (url) location.assign(url);
            }
        },

        buildOverlay(meta) {
            this.view = new ReaderView(this.totalPages);
            const overlay = this.overlay;
            this.images = new ReaderImages(meta, this.view);
            this.setToolsVisible(false);
            this.applyOverlayPreferences();
            this.view.titleText.textContent = meta.title || (this.source === 'library'
                ? '#' + this.currentGalleryId : this.getDetailTitle() || document.title);
            this.view.titleNode.title = this.view.titleText.textContent;
            if (typeof ReaderThumbnails === 'function') {
                this.view.thumbnails = new ReaderThumbnails(meta, this.view, {
                    select: page => {
                        this.view.thumbnails.close();
                        this.hideTools({ force: true });
                        this.overlay.focus({ preventScroll: true });
                        this.jumpToPage(page);
                    },
                    dismiss: () => this.closeThumbnails()
                });
                this.view.thumbnailsButton.addEventListener('click', () => this.openThumbnails());
            }
            this.view.returnButton.addEventListener('click', () => this.returnFromJump());
            this.view.dismissReturnButton.addEventListener('click', () => {
                this.jumpStack.length = 0;
                this.jumpDestination = null;
                this.view.showJumpBack(null);
            });
            this.bindToolLayout();
            this.view.seekNode.disabled = this.totalPages <= 1;
            this.view.adjustButtonNode.setAttribute('aria-controls', this.view.adjustmentsNode.id);
            this.view.adjustButtonNode.addEventListener('click', () => this.setAdjustmentsVisible(this.view.adjustmentsNode.hidden));
            this.view.adjustmentsNode.addEventListener('click', event => {
                const button = event.target.closest('[data-choice]');
                if (button) this.chooseAdjustment(button);
            });
            queryOne(overlay, '.nh-reading-prev').addEventListener('click', () => this.scrollToPage(this.currentPage - 1));
            queryOne(overlay, '.nh-reading-next').addEventListener('click', () => this.scrollToPage(this.currentPage + 1));
            this.view.fullscreenButtonNode.hidden = !document.fullscreenEnabled || typeof overlay.requestFullscreen !== 'function';
            this.updateFullscreenButton();
            this.updateAutoScrollButton();

            this.view.toolRoot?.addEventListener('pointerdown', (event) => this.handleToolPanelActivity(event));
            this.view.toolRoot.addEventListener('click', event => {
                event.stopPropagation();
                this.handleReaderAction(event);
            });
            this.view.endNode.addEventListener('click', event => this.handleReaderAction(event));
            this.view.toolRoot.addEventListener('focusin', event => {
                this.handleToolPanelActivity(event);
                if (event.target.matches('input[type=number]')) event.target.select();
            });
            this.view.toolRoot.addEventListener('focusout', () => this.handleToolPanelFocusOut());
            this.view.toolRoot.addEventListener('pointerdown', event => {
                if (!event.target.matches('.nh-reading-seek, [data-tool="scale"], [data-tool="gap"]')) return;
                this.rangePointer = event.pointerId;
                this.pauseImages();
                event.target.setPointerCapture(event.pointerId);
            });
            const releaseRange = event => {
                if (this.rangePointer !== event.pointerId) return;
                this.rangePointer = null;
                if (event.type === 'pointercancel') this.updateStatus();
                this.resumeImages(60);
            };
            for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
                this.view.toolRoot.addEventListener(type, releaseRange);
            }
            this.view.toolRoot.addEventListener('input', event => {
                const input = event.target;
                if (input === this.view.seekNode) {
                    // 拖动只预览页码，松开时再跳页和加载图片。
                    this.view.toolPageInputNode.value = input.value;
                    this.paintRange(input);
                } else if (input.dataset.tool) {
                    this.handleToolInput(event);
                }
            });
            this.view.toolRoot.addEventListener('change', event => {
                if (!event.target.dataset.tool) this.handleToolInput(event);
            });
            this.view.toolRoot.addEventListener('keydown', event => {
                this.handleToolPanelActivity(event);
                if (event.key === 'Enter' && event.target.matches('input')) event.target.blur();
            });
            const bar = this.view.scrollbarRoot;
            bar.addEventListener('pointerdown', event => this.handleScrollbarPointerDown(event));
            for (const type of ['pointerenter', 'pointermove']) {
                bar.addEventListener(type, event => this.handleScrollbarPointerMove(event));
            }
            bar.addEventListener('pointerleave', () => {
                if (!this.isDraggingScrollbar) this.clearScrollbarHover();
            });
            for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
                bar.addEventListener(type, event => this.finishScrollbarPointer(event));
            }
            bar.addEventListener('click', event => event.stopPropagation());
            this.scrollContainer.addEventListener('pointerdown', event => this.handleReaderPointerDown(event));
            this.scrollContainer.addEventListener('pointermove', event => {
                const start = this.pointerStart;
                if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) start.moved = true;
            });
            this.scrollContainer.addEventListener('pointercancel', () => { this.pointerStart = null; });
            this.scrollContainer.addEventListener('scroll', () => this.handleReaderScroll(), { passive: true });
            this.scrollContainer?.addEventListener('pointerup', (event) => this.handleReaderPointerUp(event));
            this.scrollContainer?.addEventListener('wheel', (event) => this.handleReaderWheel(event), { passive: false });
            this.scrollContainer?.addEventListener('touchstart', (event) => this.handleTouchStart(event), { passive: true });
            this.scrollContainer?.addEventListener('touchmove', (event) => this.handleTouchMove(event), { passive: false });
            this.scrollContainer?.addEventListener('touchend', (event) => this.handleTouchEnd(event), { passive: true });
            this.scrollContainer?.addEventListener('touchcancel', (event) => this.handleTouchEnd(event), { passive: true });
            this.view.fitButtonNode?.addEventListener('click', () => this.toggleFitMode());
            this.view.autoScrollButtonNode?.addEventListener('click', () => this.toggleAutoScroll());
            this.view.fullscreenButtonNode?.addEventListener('click', () => void this.toggleFullscreen());
            this.fullscreenChangeHandler = () => this.updateFullscreenButton();
            document.addEventListener('fullscreenchange', this.fullscreenChangeHandler);

            this.view.closeButtonNode.addEventListener('click', () => {
                this.close();
            });

            document.body.appendChild(overlay);
            if (this.view.favoriteMount && typeof FavoriteService !== 'undefined' && typeof FavoriteService?.mountButton === 'function') {
                this.view.favoriteButton = FavoriteService.mountButton(this.currentGalleryId, {
                    compact: true, className: 'nh-reading-action'
                });
                this.view.favoriteMount.appendChild(this.view.favoriteButton);
            }
            document.documentElement.classList.add('nh-reading-open');
            document.body.classList.add('nh-reading-open');
            overlay.focus({ preventScroll: true });
            this.updateScrollbarThumb();
        },

        cancelOpen() {
            this.pendingOpen = null;
            document.getElementById('nh-reading-mode-btn')?.classList.remove('is-loading');
        },

        open() {
            return this.openGallery({ galleryId: getCurrentGalleryIdFromLocation(), source: 'detail' });
        },

        async openGallery({ galleryId, startPage, source = 'detail', returnFocus, previewSessionId }) {
            galleryId = String(galleryId || '');
            if (!/^\d+$/.test(galleryId) || this.isOpen() || !this.isEnabled()) return;
            if (!this.isExternalEntry(source) && galleryId !== getCurrentGalleryIdFromLocation()) return;
            if (this.pendingOpen?.galleryId === galleryId && this.pendingOpen.source === source
                && this.pendingOpen.route === location.href) return;
            Styles.ensureFeatureStyles('readingMode');

            // 对象身份区分 A → B → A 的不同请求，旧请求也不能清掉新按钮的加载态。
            const request = { galleryId, source, route: location.href };
            // 灯箱和阅读中心要等阅读器接管滚动锁才会关闭。仅放行发起交接时已打开的同一节点。
            const sourceId = source === 'preview' ? 'nh-preview-modal' : source === 'library' ? 'nh-library-overlay' : null;
            const sourceNode = sourceId && document.getElementById(sourceId);
            const sourceDialog = sourceNode?.open ? sourceNode : null;
            this.pendingOpen = request;
            const isCurrent = () => this.pendingOpen === request && this.isEnabled()
                && request.route === location.href
                && (source !== 'preview' || PreviewModal.isSessionCurrent(previewSessionId));
            const entryButton = document.getElementById('nh-reading-mode-btn');
            entryButton?.classList.add('is-loading');

            try {
                await CDN.ensure();
                if (!isCurrent()) return;
                const meta = await GalleryMeta.get(galleryId, { priority: 'interactive' });
                if (!isCurrent()) return;
                if (this.hasBlockingModalAboveReader(sourceDialog)) return false;
                if (!meta?.pages?.length) {
                    showToast(getUIText('reading_mode_open_failed'), { type: 'error' });
                    return;
                }

                this.source = source;
                this.route = request.route;
                this.returnFocus = returnFocus || (this.isExternalEntry(source) ? document.activeElement : entryButton);
                this.currentGalleryId = galleryId;
                this.totalPages = meta.pages.length;
                this.currentPage = 1;

                this.sessionId = crypto.randomUUID();
                this.openedAt = Date.now();
                OverlayScrollLock.acquire('reader', { anchor: this.returnFocus?.closest?.('.gallery') || this.returnFocus });
                this.buildOverlay(meta);
                OverlayScrollLock.ensurePosition();
                this.images.setupLazyObserver();
                // 横竖屏或全屏切换后，适应高度以滚动区的实际高度为准。
                this.viewport = { width: this.scrollContainer.clientWidth, height: this.scrollContainer.clientHeight };
                const view = this.view;
                this.resizeObserver = new ResizeObserver(entries => {
                    if (this.view !== view) return;
                    if (entries.some(entry => entry.target === this.pagesRoot)) {
                        view.measureScrollbarItems();
                        this.updateScrollbarThumb();
                    }
                    // 轨道独立于工具栏，仅在视口变化或切换紧凑布局时重新测量。
                    if (entries.some(entry => entry.target === this.view.scrollbarTrack)) {
                        if (!this.view.scrollbarTrack.clientHeight) {
                            if (this.isDraggingScrollbar) this.endScrollbarDrag();
                            this.clearScrollbarHover();
                        }
                        this.updateScrollbarThumb();
                    }
                    if (!entries.some(entry => entry.target === this.scrollContainer)) return;
                    const { clientWidth, clientHeight } = this.scrollContainer;
                    this.view.syncScrollbarItems();
                    if (this.viewportChanged()) {
                        this.pauseImages();
                        const anchor = this.resizeAnchor;
                        if (anchor?.page === this.currentPage) {
                            this.scrollContainer.scrollTop = this.restoredScrollTop(anchor.page - 1, anchor.ratioWithinPage);
                            this.layoutScrollTop = this.scrollContainer.scrollTop;
                        }
                        this.resumeImages(140);
                    }
                    this.viewport = { width: clientWidth, height: clientHeight };
                    this.updateScrollbarThumb();
                });
                this.resizeObserver.observe(this.scrollContainer);
                this.resizeObserver.observe(this.pagesRoot);
                this.resizeObserver.observe(this.view.scrollbarTrack);
                this.bindKeydown();
                this.bindPopstate();
                this.restoreProgress(startPage);
                this.bindCloseWatcher();
                // 阅读中心可独立装载。记录失败不应让已挂载的阅读器退出。
                void Promise.resolve().then(() => {
                    if (typeof ReadingLibraryUI !== 'undefined' && typeof ReadingLibraryUI?.recordOpen === 'function') {
                        return ReadingLibraryUI.recordOpen(meta);
                    }
                }).catch(error => console.warn('[nHentai Pro] Failed to record reader open', error));
                return true;
            } catch (error) {
                if (!isCurrent()) return;
                if (this.view) this.close({ failed: true });
                else if (this.sessionId) {
                    this.sessionId = null;
                    OverlayScrollLock.release('reader');
                }
                console.error('[nHentai Pro] Failed to open reading mode:', error);
                showToast(getUIText('reading_mode_open_failed'), { type: 'error' });
            } finally {
                if (this.pendingOpen === request) this.cancelOpen();
            }
        },

        close({ fromNavigation = false, failed = false } = {}) {
            this.cancelOpen();
            if (!this.view) return;
            this.view.favoriteButton?.dispose();
            this.view.thumbnails?.close();
            this.jumpStack.length = 0;
            this.jumpDestination = null;
            this.scrollbarOrigin = null;
            if (!failed) {
                this.syncCurrentPage();
                this.persistProgress();
            }
            Config.flush();
            this.clearSaveTimer();
            if (this.scrollbarRaf) {
                cancelAnimationFrame(this.scrollbarRaf);
                this.scrollbarRaf = 0;
            }
            if (this.dragPrimeTimer) {
                clearTimeout(this.dragPrimeTimer);
                this.dragPrimeTimer = null;
            }
            this.stopAutoScroll();
            this.teardownObservers();
            this.unbindKeydown();
            this.unbindToolLayout?.();
            if (this.fullscreenChangeHandler) {
                document.removeEventListener('fullscreenchange', this.fullscreenChangeHandler);
                this.fullscreenChangeHandler = null;
            }
            this.unbindCloseHandlers();
            if (document.fullscreenElement === this.overlay) {
                void this.exitFullscreenOnClose(!fromNavigation);
            }
            this.overlay?.remove();
            if (!fromNavigation && this.returnFocus?.isConnected) this.returnFocus.focus?.({ preventScroll: true });
            this.returnFocus = null;
            if (this.isExternalEntry() && !failed && this.progressChanged) {
                applyReadingProgressBadges(getGalleryNodes(document), this.currentGalleryId);
            }
            this.sessionId = null;

            this.clearToolAutoHideTimer();
            this.view = null;
            this.images = null;
            this.layoutScrollTop = null;
            this.pinchState = null;
            this.pointerStart = null;
            this.rangePointer = null;
            this.resizeAnchor = null;
            this.viewport = null;
            this.source = '';
            this.route = '';
            this.lastReaderScrollAt = 0;
            this.scrollbarPointerId = null;
            this.isDraggingScrollbar = false;

            document.documentElement.classList.remove('nh-reading-open');
            document.body.classList.remove('nh-reading-open');
            OverlayScrollLock.release('reader', { restore: !fromNavigation });
            this.updateEntryButtonText();
        },

        refresh() {
            if (this.isOpen() && (this.route !== location.href || !this.isEnabled())) {
                this.close({ fromNavigation: this.route !== location.href });
            }
            this.ensureEntryButton();
            if (this.isOpen()) {
                this.applyOverlayPreferences();
                this.images.updatePreload(this.currentPage - 1);
            }
        }
    };

    const Diagnostics = {
        panel: null,
        timer: null,
        intervalMs: 2000,
        infiniteScrollDebug: {
            lastActivationSource: '',
            lastResetReason: '',
            lastNextUrlSyncSource: ''
        },

        recordInfiniteScrollDebug(key, value) {
            if (!key) return;
            this.infiniteScrollDebug[key] = value || '';
        },

        getInfiniteScrollDebug() {
            return { ...this.infiniteScrollDebug };
        },

        resetInfiniteScrollDebug() {
            this.infiniteScrollDebug = {
                lastActivationSource: '',
                lastResetReason: '',
                lastNextUrlSyncSource: ''
            };
        },

        formatValue(value) {
            if (typeof value === 'boolean') return value ? '是' : '否';
            if (value === null || typeof value === 'undefined' || value === '') return '—';
            return String(value);
        },

        formatUrlLike(value) {
            if (!value) return '—';
            try {
                const parsed = new URL(value, location.origin);
                return `${parsed.pathname}${parsed.search}`;
            } catch (error) {
                return String(value);
            }
        },

        formatTime(value) {
            if (!value) return '—';
            try {
                return new Date(value).toLocaleTimeString('zh-CN', { hour12: false });
            } catch (error) {
                return '—';
            }
        },

        getApiKeyStatusRows() {
            const configured = Boolean(String(Config.get('apiKey') || '').trim());
            const testStatus = Config.get('apiKeyTestStatus');
            const testLabel = testStatus === 'success'
                ? '测试成功'
                : (testStatus === 'failure' ? '测试失败' : '—');
            return [
                ['API Key', configured ? '已配置' : '未配置'],
                ['最近测试', testLabel],
                ['测试时间', this.formatTime(Config.get('apiKeyTestedAt'))]
            ];
        },

        renderGroupSections(sections = []) {
            return sections.map(section => `
                <div class="gsh">${section.title}</div>
                <div class="gsb">
                    ${section.rows.map(([k, v]) => `<div class="k">${k}</div><div class="v">${v}</div>`).join('')}
                </div>
            `).join('');
        },

        ensurePanel() {
            if (this.panel && this.panel.isConnected) return;
            this.panel = document.createElement('div');
            this.panel.id = 'nh-dev-panel';
            document.body.appendChild(this.panel);
        },

        render() {
            this.ensurePanel();
            const metaSnapshot = GalleryMeta.snapshot();
            const queueStats = metaSnapshot.queue;
            const prefetchStats = metaSnapshot.prefetch;
            const images = ImageLoader.snapshot();
            const infiniteStats = InfiniteScroll.getStats();
            const groups = [
                {
                    title: '请求队列',
                    sections: [
                        {
                            title: '基础指标',
                            rows: [
                                ['图片加载中 / 上限', `${images.active}/${images.limit}`],
                                ['图片排队 / 订阅', `${images.queued}/${images.subscribers}`],
                                ['图片复用 / 回退 / 失败', `${images.shared}/${images.fallbacks}/${images.failed}`],
                                ['队列长度', queueStats.queueLength],
                                ['进行中请求', queueStats.inFlight],
                                ['限速间隔(ms)', queueStats.minInterval],
                                ['窗口请求数', `${queueStats.recentRequestCount}/${queueStats.maxRequestsPerWindow}`],
                                ['缓存大小', queueStats.cacheSize],
                                ['缓存命中率', `${(queueStats.cacheHitRate * 100).toFixed(1)}%`],
                                ['429 次数', queueStats.fetch429],
                                ['列表 API 请求', queueStats.pageListFetch],
                                ['最近失败(1m)', queueStats.recentFailures]
                            ]
                        },
                        {
                            title: '最近事件',
                            rows: [
                                ['Abort 次数', queueStats.fetchAbort],
                                ['最近 Abort', this.formatTime(queueStats.lastAbortAt)],
                                ['最近 429', this.formatTime(queueStats.last429At)],
                                ['最近错误类型', this.formatValue(queueStats.lastErrorType)],
                                ['最近错误时间', this.formatTime(queueStats.lastErrorAt)]
                            ]
                        },
                        {
                            title: 'API Key',
                            rows: this.getApiKeyStatusRows()
                        }
                    ]
                },
                {
                    title: '预取',
                    sections: [
                        {
                            title: '预取状态',
                            rows: [
                                ['预取排队数', prefetchStats.pending],
                                ['预取已调度', prefetchStats.prefetchScheduled],
                                ['预取已跳过', prefetchStats.prefetchSkipped]
                            ]
                        }
                    ]
                },
                {
                    title: '无限滚动',
                    sections: [
                        {
                            title: '基础状态',
                            rows: [
                                ['是否列表页', this.formatValue(infiniteStats.isListPage)],
                                ['当前路由', this.formatUrlLike(infiniteStats.currentRouteUrl)],
                                ['当前 listKey', this.formatValue(infiniteStats.currentListKey)],
                                ['当前 nextUrl', this.formatUrlLike(infiniteStats.nextUrl)],
                                ['pendingRequestUrl', this.formatUrlLike(infiniteStats.pendingRequestUrl)],
                                ['lastLoadedPageUrl', this.formatUrlLike(infiniteStats.lastLoadedPageUrl)],
                                ['loading', this.formatValue(infiniteStats.loading)],
                                ['userScrolledSinceInit', this.formatValue(infiniteStats.userScrolledSinceInit)],
                                ['inputIntentSinceInit', this.formatValue(infiniteStats.inputIntentSinceInit)],
                                ['loadedUrls', infiniteStats.loadedUrlCount],
                                ['sentinel 存在', this.formatValue(infiniteStats.sentinelPresent)],
                                ['sentinel 文案', this.formatValue(infiniteStats.sentinelText)]
                            ]
                        },
                        {
                            title: '最近决策',
                            rows: [
                                ['basePageNumber', this.formatValue(infiniteStats.basePageNumber)],
                                ['originRouteUrl', this.formatUrlLike(infiniteStats.originRouteUrl)],
                                ['paginationRecoveryAttempts', this.formatValue(infiniteStats.paginationRecoveryAttempts)],
                                ['hasPaginationContext', this.formatValue(infiniteStats.hasPaginationContext)],
                                ['hasAppendedPageNodes', this.formatValue(infiniteStats.hasAppendedPageNodes)],
                                ['lastActivationSource', this.formatValue(infiniteStats.lastActivationSource)],
                                ['lastResetReason', this.formatValue(infiniteStats.lastResetReason)],
                                ['lastNextUrlSyncSource', this.formatValue(infiniteStats.lastNextUrlSyncSource)]
                            ]
                        }
                    ]
                }
            ];

            this.panel.innerHTML = `
                <div class="hd">nH Pro Dev</div>
                <div class="groups">
                    ${groups.map(group => `
                        <div class="group">
                            <div class="gh">${group.title}</div>
                            ${this.renderGroupSections(group.sections)}
                        </div>
                    `).join('')}
                </div>
            `;
        },

        start() {
            if (this.timer) return;
            Styles.ensureFeatureStyles('diagnostics');
            this.render();
            this.timer = setInterval(() => this.render(), this.intervalMs);
        },

        stop() {
            if (this.timer) {
                clearInterval(this.timer);
                this.timer = null;
            }
            if (this.panel && this.panel.isConnected) {
                this.panel.remove();
            }
            this.panel = null;
        },

        sync() {
            if (Config.get('showDevPanel')) this.start();
            else this.stop();
        }
    };

    // ===== 6. 封面预览会话 =====
    const MAX_PREVIEW_STATES = 600;
    const previewStates = new Map();
    let hoveredGallery = null;
    let hoverTimeout = null;
    const PREVIEW_POPUP_SESSION_LOCK_MS = 180;
    const PREVIEW_POPUP_SESSION_TOLERANCE = 24;
    let previewPopupHideTimer = null;
    const previewPopupState = {
        root: null,
        media: null,
        image: null,
        tagTrigger: null,
        tagPopup: null,
        seek: null,
        tip: null,
        barFill: null,
        activeGallery: null,
        isDragging: false,
        seekRaf: 0,
        pendingSeekPage: null,
        lockUntil: 0,
        lockOwner: null,
        pendingGallery: null,
        pointerX: null,
        pointerY: null,
        sessionSerial: 0,
        frozenLeft: null,
        frozenTop: null
    };

    function getPreviewState(id) {
        const state = previewStates.get(id) || {
            curr: 1,
            req: 0,
            meta: null,
            tagsHtml: '',
            preloaded: new Set(),
            preloads: new Map(),
            popupFrameRatio: null,
            popupFrameWidth: null,
            popupFrameHeight: null
        };
        if (previewStates.has(id)) previewStates.delete(id);
        previewStates.set(id, state);
        if (previewStates.size > MAX_PREVIEW_STATES) {
            const oldestKey = previewStates.keys().next().value;
            const oldestState = previewStates.get(oldestKey);
            releasePreviewImages(oldestState);
            previewStates.delete(oldestKey);
        }
        return state;
    }

    function stopPreviewPreload(gallery) {
        releasePreviewImages(previewStates.get(gallery?.dataset?.gid));
    }

    function releasePreviewImages(state) {
        if (!state) return;
        state.req++;
        state.generation = (state.generation || 0) + 1;
        state.currentImage?.cancel();
        state.currentImage = null;
        for (const request of state.preloads.values()) request.cancel();
        state.preloads.clear();
    }

    function preloadPreviewImages(meta, state) {
        if (!meta?.pages?.length) return;
        const wanted = new Map();
        for (const delta of ImageLoader.mobile() ? [1, -1] : [1, -1, 2]) {
            const data = meta.pages[state.curr + delta - 1];
            if (!data) continue;
            const urls = buildPreviewImageCandidateUrls(meta, data, true);
            if (urls.length) wanted.set(urls[0], urls);
        }
        for (const [key, sub] of state.preloads) {
            if (wanted.has(key)) continue;
            sub.cancel();
            state.preloads.delete(key);
        }
        for (const [key, urls] of wanted) {
            if (state.preloaded.has(key) || state.preloads.has(key)) continue;
            const sub = ImageLoader.subscribe(urls, 'preload');
            state.preloads.set(key, sub);
            sub.promise.then(url => {
                if (state.preloads.get(key) !== sub) return;
                state.preloads.delete(key);
                if (url) state.preloaded.add(key);
            });
        }
    }

    const previewWide = matchMedia('(width > 900px)');
    const previewPointer = matchMedia('(hover: hover) and (pointer: fine)');
    const supportsPopupPreview = () => previewWide.matches && previewPointer.matches;
    function refreshPreviewLayout() {
        // 防抖期间可能已切换到点击大图。只有悬停模式依赖媒体查询。
        const mode = Config.get('previewMode');
        if (mode === 'hover') remountPreviews();
        if (mode === 'click') PreviewModal.syncActionBar();
    }

    const ownedInlinePreview = '.inline-preview-ui[data-nh-owned="1"]';
    function bindPreviewOwnership() {
        // 画廊复用时，旧的统一清理还会在 dispose 后查询一次封面。两条路径遵守同一归属约束。
        const selectAll = queryAll;
        queryAll = (root, selector) => selectAll(root, selector.includes('.inline-preview-ui')
            ? selector.replace(/\.inline-preview-ui(?=\s*(?:,|$))/g, ownedInlinePreview)
            : selector);
    }

    function remountPreviews() {
        resetPreviewSessions();
        const galleries = getGalleryNodes(document);
        galleries.forEach(disposeGalleryPreview);
        galleries.forEach(initPreviewUI);
    }

    // 站点会复用封面节点。节点的监听生命周期与按作品 ID 缓存的预览数据分开管理。
    const previewBindings = new WeakMap();

    function disposeGalleryPreview(gallery) {
        stopPreviewPreload(gallery);
        previewBindings.get(gallery)?.abort();
        previewBindings.delete(gallery);
        gallery.querySelectorAll(ownedInlinePreview + ', .nh-preview-launch-btn[data-nh-owned="1"]')
            .forEach(node => node.remove());
        gallery.classList.remove(GALLERY_STATE_CLASSES.previewing);
        delete gallery.dataset.init;
        delete gallery.dataset.gid;
        if (hoveredGallery === gallery) {
            clearHoverTimeout();
            hoveredGallery = null;
        }
        if (previewPopupState.activeGallery === gallery) {
            clearPreviewPopupHideTimer();
            hidePreviewPopup(true);
        }
    }

    function resetPreviewSessions() {
        clearHoverTimeout();
        clearPreviewPopupHideTimer();
        hidePreviewPopup(true);
        hoveredGallery = null;
        PreviewModal.close();
        previewPopupState.root?.remove();
        for (const key of ['root','image','media','tagTrigger','tagPopup','seek','tip','barFill','seekController']) {
            previewPopupState[key] = null;
        }
        previewStates.forEach(releasePreviewImages);
        previewStates.clear();
    }

    function isPreviewTargetCurrent(gallery, binding) {
        return Boolean(binding && !binding.signal.aborted && gallery.isConnected
            && previewBindings.get(gallery) === binding && gallery.dataset.gid === getGalleryNodeId(gallery));
    }

    // 滑动时即时显示页码，停留或松开时才加载，慢请求只更新发起拖动的那张封面。
    function createPreviewSeekController({ seek, tip, getContext, getPagePrefix, requestPreview, onDragStateChange }) {
        let drag = null;
        let timer = null;

        function stop() {
            clearTimeout(timer);
            drag = null;
            onDragStateChange?.(false);
        }

        function pageAt(x, meta) {
            const { width, left } = seek.getBoundingClientRect();
            if (!width || !meta?.total) return null;
            const offset = Math.max(0, Math.min(width, x - left));
            const page = Math.max(1, Math.ceil(offset / width * meta.total));
            tip.style.left = `${offset}px`;
            tip.textContent = `${getPagePrefix()}${page}`;
            return page;
        }

        function commit() {
            if (!drag || !drag.meta) return;
            const { gallery, id } = drag.context;
            const current = getContext();
            if (current?.gallery !== gallery || current.id !== id || !isPreviewTargetCurrent(gallery, drag.binding)) {
                stop();
                return;
            }
            const page = pageAt(drag.x, drag.meta);
            if (page && page !== drag.lastPage) {
                drag.lastPage = page;
                requestPreview(drag.context, page);
            }
            if (drag?.released) stop();
        }

        return {
            stop,
            start(event) {
                event.preventDefault();
                event.stopPropagation();
                stop();
                const context = getContext();
                if (!context?.id) return;
                const binding = previewBindings.get(context.gallery);
                const state = getPreviewState(context.id);
                const active = { context, binding, x: event.clientX, meta: state.meta };
                drag = active;
                onDragStateChange?.(true);
                if (active.meta) {
                    commit();
                    return;
                }
                GalleryMeta.get(context.id, { priority: 'interactive' }).then(meta => {
                    if (active !== drag) return;
                    if (!meta || !isPreviewTargetCurrent(context.gallery, binding)) return stop();
                    active.meta = state.meta = meta;
                    commit();
                }).catch(error => {
                    if (active === drag) stop();
                    console.error('[nHentai Pro] Preview seek failed:', error);
                });
            },
            move(event) {
                if (!drag || drag.released) {
                    const id = getContext()?.id;
                    if (id) pageAt(event.clientX, previewStates.get(id)?.meta);
                    return;
                }
                drag.x = event.clientX;
                pageAt(drag.x, drag.meta);
                clearTimeout(timer);
                timer = setTimeout(commit, 90);
            },
            click(event) {
                event.preventDefault();
                event.stopPropagation();
            },
            pointerUp(event) {
                event.preventDefault();
                event.stopPropagation();
                if (!drag) return;
                clearTimeout(timer);
                drag.x = event.clientX;
                drag.released = true;
                onDragStateChange?.(false);
                commit();
            },
            pointerLeave() {
                if (!drag?.released) stop();
            }
        };
    }

    // 原生 dialog 隔离背景；显式循环 Tab，避免焦点移到浏览器工具栏。
    function trapModalTab(event, root) {
        if (event.key !== 'Tab') return;
        const items = [...root.querySelectorAll('button, a[href], input, select, [tabindex]')]
            .filter(el => el.tabIndex >= 0 && !el.disabled && el.getClientRects().length
                && (el.type !== 'radio' || el.checked));
        const index = items.indexOf(document.activeElement);
        if (index < 0 || (event.shiftKey ? index === 0 : index === items.length - 1)) {
            event.preventDefault();
            (event.shiftKey ? items.at(-1) : items[0])?.focus();
        }
    }

    const PreviewModal = (() => {
        let active = null;
        const t = key => getUIText(key);
        function previewLabel(key, zh, en) {
            const label = t(key);
            return label && label !== key ? label : getSettingsLanguage() === 'en' ? en : zh;
        }
        const resizeOwners = new WeakMap();
        const dirtyCards = new Set();
        let resizeObserver = null;
        let layoutPending = false;

        function unobserveCard(card) {
            dirtyCards.delete(card);
            for (const node of card.targets) {
                if (resizeOwners.get(node) !== card) continue;
                resizeObserver.unobserve(node);
                resizeOwners.delete(node);
            }
        }

        function positionButtons() {
            layoutPending = false;
            const updates = [];
            for (const card of dirtyCards) {
                const { gallery, img, remove, btn } = card;
                if (!btn.isConnected || !gallery.isConnected) {
                    unobserveCard(card);
                    continue;
                }
                // caption 可能在流内，也可能悬在卡片下方。读完本帧所有矩形再写样式。
                const rect = gallery.getBoundingClientRect();
                const cover = img.getBoundingClientRect();
                const corner = remove?.getBoundingClientRect();
                const collision = corner?.width && corner.right > cover.right - 48 && corner.bottom > cover.bottom - 48;
                updates.push({
                    btn,
                    bottom: Math.max(8, rect.bottom - cover.bottom + 8) + 'px',
                    right: Math.max(8, rect.right - (collision ? corner.left : cover.right) + 8) + 'px'
                });
            }
            dirtyCards.clear();
            for (const { btn, bottom, right } of updates) {
                if (btn.style.bottom !== bottom) btn.style.bottom = bottom;
                if (btn.style.right !== right) btn.style.right = right;
            }
        }

        function onResize(entries) {
            for (const entry of entries) {
                const card = resizeOwners.get(entry.target);
                if (card) dirtyCards.add(card);
            }
            if (layoutPending || !dirtyCards.size) return;
            layoutPending = true;
            requestAnimationFrame(positionButtons);
        }

        function mount(gallery, link, id, signal) {
            if (signal.aborted || !/^[1-9]\d*$/.test(id)) return;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'nh-preview-launch-btn';
            btn.setAttribute('data-nh-owned', '1');
            btn.title = t('preview_click');
            btn.setAttribute('aria-label', btn.title + ' · ' + (gallery.querySelector('.caption')?.textContent || id));
            btn.setAttribute('aria-haspopup', 'dialog');
            btn.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 9V4h5m8 0h5v5m0 6v5h-5M8 20H3v-5"/><circle cx="12" cy="12" r="3"/></svg>';
            gallery.append(btn);
            const img = link.querySelector('img') || link;
            const remove = gallery.querySelector('.remove-button');
            const card = { gallery, img, remove, btn, targets: remove ? [gallery, img, remove] : [gallery, img] };
            resizeObserver ??= new ResizeObserver(onResize);
            for (const node of card.targets) {
                resizeOwners.set(node, card);
                resizeObserver.observe(node);
            }
            signal.addEventListener('abort', () => {
                unobserveCard(card);
                if (active?.btn === btn) close(location.href === active.route ? undefined : 'navigation');
            }, { once: true });
            btn.onclick = event => {
                event.stopPropagation();
                if (!signal.aborted && id === getGalleryNodeId(gallery)) open(id, btn, link);
            };
        }

        function isSessionCurrent(sessionId) {
            const s = active;
            return !!s && s.root.open && s.sessionId === sessionId && s.route === location.href
                && s.btn.isConnected && getGalleryNodeId(s.btn.closest('.gallery')) === s.id;
        }

        function removeDialog(root) {
            try {
                if (root.open) root.close?.();
            } catch (error) {
                console.warn('[nHentai Pro] Failed to close preview dialog', error);
            }
            try {
                root.remove?.();
            } catch (error) {
                console.warn('[nHentai Pro] Failed to remove preview dialog', error);
            }
            if (root.parentNode) root.parentNode.removeChild(root);
        }

        function close(reason) {
            const s = active;
            if (!s) return;
            active = null;
            const restore = reason !== 'reader' && reason !== 'navigation';
            try {
                try {
                    s.controller.abort();
                    if (s.openingReader && ReadingMode.pendingOpen?.source === 'preview') ReadingMode.cancelOpen();
                    releasePreviewImages(s);
                } finally {
                    s.root.oncancel = s.root.onclick = s.root.onkeydown = null;
                    document.documentElement.classList.remove('nh-preview-open');
                    removeDialog(s.root);
                }
                if (restore && s.btn.isConnected) s.btn.focus({ preventScroll: true });
            } finally {
                OverlayScrollLock.release('preview', { restore });
            }
        }

        function open(id, btn, link) {
            if (active || ReadingMode.isOpen() || ReadingMode.pendingOpen) return;
            const root = document.createElement('dialog');
            root.id = 'nh-preview-modal';
            root.setAttribute('aria-labelledby', 'nh-preview-title');
            const button = (name, label, content = t(label)) =>
                `<button type="button" class="nh-light-${name}" aria-label="${t(label)}">${content}</button>`;
            root.innerHTML = `
                <div class="nh-light-top">
                    ${button('close','preview_close','×')}
                    <strong id="nh-preview-title"></strong>
                    ${button('tags','preview_tags')}
                    <a class="nh-light-detail" target="_blank" rel="noopener">${t('preview_detail')} ↗</a>
                </div>
                <div class="nh-light-stage">
                    <img alt="" referrerpolicy="no-referrer" hidden>
                    <div class="nh-light-wait" role="status">${t('preview_loading')}</div>
                    ${button('retry','reading_mode_retry')}
                </div>
                <div class="nh-light-bottom">
                    ${button('prev','reading_mode_prev','‹')}
                    <output aria-live="polite">—</output>
                    ${button('next','reading_mode_next','›')}
                    <div class="nh-light-slider">
                        <input type="range" min="1" max="1" value="1" aria-label="${t('reading_mode_tool_page_label')}">
                        <span hidden></span>
                    </div>
                </div>
                <div class="nh-light-actions">${button('read','reading_mode_enter')}</div>
                <aside id="nh-light-drawer" tabindex="0" hidden></aside>`;
            const s = active = {
                root, btn, id, controller: new AbortController(), sessionId: crypto.randomUUID(),
                route: location.href, curr: 1, req: 0,
                preloads: new Map(), preloaded: new Set()
            };
            const failed = error => {
                if (active === s) close();
                console.error('[nHentai Pro] Failed to initialize preview', error);
            };
            try {
                OverlayScrollLock.acquire('preview', { anchor: btn.closest('.gallery') || btn });
                initialize(s, link, failed).catch(failed);
            } catch (error) {
                failed(error);
            }
        }

        function createQuickActions(s) {
            const { id, root } = s;
            const { signal } = s.controller;
            const quick = document.createElement('div');
            quick.className = 'nh-light-quick';
            const current = () => !signal.aborted && isSessionCurrent(s.sessionId);
            const error = message => {
                if (!current()) return;
                const toast = showToast(message, { type: 'error' });
                if (toast) {
                    toast.setAttribute('role', 'alert');
                    root.append(toast);
                }
            };
            function iconButton(name, path) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'nh-light-' + name;
                button.innerHTML = '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">' + path + '</svg>';
                quick.append(button);
                return button;
            }
            if (typeof FavoriteService !== 'undefined' && typeof FavoriteService?.mountButton === 'function') {
                quick.append(FavoriteService.mountButton(id, { compact: true, className: 'nh-light-favorite', signal }));
            }
            const library = typeof ReadingLibrary !== 'undefined' ? ReadingLibrary : null;
            const ui = typeof ReadingLibraryUI !== 'undefined' ? ReadingLibraryUI : null;
            const writer = typeof ui?.toggleReadLater === 'function' ? ui : library;
            if (typeof writer?.toggleReadLater === 'function') {
                const mark = iconButton('later', '<path d="M5 3h14v18l-7-5-7 5z"/>');
                const render = on => {
                    mark.title = on ? previewLabel('preview_later_remove', '移出稍后阅读', 'Remove from Read Later')
                        : previewLabel('preview_later_add', '稍后阅读', 'Read Later');
                    mark.setAttribute('aria-label', mark.title);
                    if (typeof on === 'boolean') mark.setAttribute('aria-pressed', String(on));
                    else mark.removeAttribute('aria-pressed');
                };
                async function update(toggle) {
                    if (!current() || mark.disabled) return;
                    mark.disabled = true;
                    try {
                        let on;
                        if (toggle) {
                            const meta = s.meta;
                            on = await writer.toggleReadLater(id, {
                                title: meta?.title || root.querySelector('#nh-preview-title').textContent,
                                thumbnail: meta?.thumbnail || '', total: meta?.total || meta?.pages?.length || 0,
                                languageIds: (meta?.tags || []).filter(tag => tag.type === 'language').map(tag => tag.id)
                            });
                        }
                        if (typeof on !== 'boolean' && typeof library?.isReadLater === 'function') {
                            on = await library.isReadLater(id);
                        }
                        if (current()) render(on);
                    } catch {
                        error(previewLabel('preview_later_error', '无法更新稍后阅读，请重试', 'Could not update Read Later. Try again.'));
                    } finally {
                        mark.disabled = false;
                    }
                }
                render();
                mark.onclick = () => update(true);
                void update(false);
            }
            if (typeof GalleryBlocklist !== 'undefined' && typeof GalleryBlocklist?.block === 'function') {
                const block = iconButton('block', '<circle cx="12" cy="12" r="9"/><path d="M6 6l12 12"/>');
                const failed = () => error(previewLabel('preview_block_error', '屏蔽失败，请重试', 'Could not block this gallery. Try again.'));
                block.title = previewLabel('preview_block', '屏蔽这本作品', 'Block this gallery');
                block.setAttribute('aria-label', block.title);
                block.onclick = async () => {
                    if (!current() || block.disabled) return;
                    block.disabled = true;
                    try {
                        const title = s.meta?.title || root.querySelector('#nh-preview-title').textContent;
                        const result = await GalleryBlocklist.block(id, title);
                        if (active !== s) return;
                        if (result !== false || GalleryBlocklist.has?.(id)) close();
                        else failed();
                    } catch {
                        failed();
                    } finally {
                        block.disabled = false;
                    }
                };
            }
            return quick.childElementCount ? quick : null;
        }

        function syncActionBar() {
            const root = active?.root;
            if (!root?.open) return;
            const bar = root.querySelector(supportsPopupPreview() ? '.nh-light-top' : '.nh-light-bottom');
            const actions = root.querySelector('.nh-light-actions');
            if (actions.parentElement === bar) return;
            // 旋转屏幕后沿用原按钮和订阅，避免在窄屏把操作挤出顶栏。
            const focused = document.activeElement;
            if (active.quick) bar.append(active.quick);
            bar.append(actions);
            if (focused && document.activeElement !== focused && bar.contains(focused)) {
                focused.focus({ preventScroll: true });
            }
        }

        function initialize(s, link, failed) {
            const { root, btn, id, sessionId } = s;
            const { signal } = s.controller;
            const $ = selector => root.querySelector(selector);
            const title = $('#nh-preview-title'), drawer = $('aside'), tags = $('.nh-light-tags');
            const read = $('.nh-light-read'), retry = $('.nh-light-retry'), wait = $('.nh-light-wait');
            const actions = $('.nh-light-actions'), seek = $('input'), tip = $('.nh-light-slider span');
            let img = $('img'), firstImage = img, pendingImage = null;
            let resume = null;
            const prev = $('.nh-light-prev'), next = $('.nh-light-next');
            title.textContent = link.closest('.gallery').querySelector('.caption')?.textContent || '#' + id;
            // 详情入口只使用当前站点，不能让页面的 <base> 决定目标站点。
            if (window.location?.origin) {
                $('.nh-light-detail').href = new URL('/g/' + id + '/', window.location.origin).href;
            }
            tags.setAttribute('aria-controls', drawer.id);
            tags.setAttribute('aria-expanded', 'false');
            actions.hidden = !ReadingMode.isEnabled();
            document.body.append(root);
            document.documentElement.classList.add('nh-preview-open');
            // 原生 close 事件异步派发。旧窗口的迟到事件不能清理新会话。
            root.addEventListener('close', () => {
                if (active === s) close(location.href === s.route ? undefined : 'navigation');
            }, { once: true, signal });
            root.showModal();
            s.quick = createQuickActions(s);
            syncActionBar();
            OverlayScrollLock.ensurePosition();
            requestAnimationFrame(() => {
                if (active !== s) return;
                try {
                    OverlayScrollLock.ensurePosition();
                } catch (error) {
                    failed(error);
                }
            });
            window.addEventListener('popstate', () => {
                if (location.href !== s.route) close('navigation');
            }, { capture: true, signal });
            const current = () => isSessionCurrent(sessionId);
            const setStatus = status => {
                retry.hidden = status !== 'error';
                wait.hidden = status !== 'loading';
                root.setAttribute('aria-busy', String(!wait.hidden));
            };
            function discardPendingImage() {
                if (!pendingImage) return;
                pendingImage.onload = pendingImage.onerror = null;
                pendingImage.removeAttribute('src');
                pendingImage = null;
            }
            signal.addEventListener('abort', discardPendingImage, { once: true });

            function show(page, force = false) {
                if (!current() || !s.meta || s.openingReader) return;
                page = clampPreviewPage(page, s.meta.pages.length);
                if (!force && page === s.curr) return;
                s.curr = page;
                const req = ++s.req;
                const isLatest = () => current() && s.req === req;
                discardPendingImage();
                setStatus('loading');
                $('output').textContent = page + ' / ' + seek.max;
                prev.disabled = page === 1;
                next.disabled = page === Number(seek.max);
                seek.value = page;
                seek.style.setProperty('--nh-fill', (page - 1) / Math.max(1, seek.max - 1) * 100 + '%');
                const urls = buildPreviewImageCandidateUrls(s.meta, s.meta.pages[page - 1], true);
                // 先获得前台订阅，再释放可能指向同一 URL 的预取订阅。
                const request = ImageLoader.subscribe(urls, 'current');
                s.currentImage?.cancel();
                s.currentImage = request;
                preloadPreviewImages(s.meta, s);
                request.promise.then(url => {
                    if (!isLatest()) return;
                    s.currentImage = null;
                    if (!url) return setStatus('error');
                    // 预取成功不保证展示请求成功。每次使用独立节点，旧页保留到新图真正加载完成。
                    const incoming = firstImage || document.createElement('img');
                    firstImage = null;
                    pendingImage = incoming;
                    incoming.alt = '';
                    incoming.referrerPolicy = 'no-referrer';
                    incoming.onload = () => {
                        if (!isLatest() || pendingImage !== incoming) return;
                        incoming.onload = incoming.onerror = null;
                        pendingImage = null;
                        incoming.hidden = false;
                        if (incoming !== img) img.replaceWith(incoming);
                        img = incoming;
                        s.preloaded.add(urls[0]);
                        setStatus('ok');
                    };
                    incoming.onerror = () => {
                        if (!isLatest() || pendingImage !== incoming) return;
                        discardPendingImage();
                        s.preloaded.delete(urls[0]);
                        setStatus('error');
                    };
                    incoming.src = url;
                });
            }
            async function load() {
                setStatus('loading');
                tags.disabled = read.disabled = seek.disabled = prev.disabled = next.disabled = true;
                const req = ++s.req;
                const meta = await GalleryMeta.get(id, { priority: 'interactive' }).catch(() => null);
                if (!current() || req !== s.req) return;
                if (!meta?.pages?.length) return setStatus('error');
                s.meta = meta;
                title.textContent = meta.title || title.textContent;
                drawer.innerHTML = buildTagList(meta.tags || []);
                seek.max = meta.pages.length;
                const saved = !actions.hidden && ReadingModeStorage.get(id);
                const savedPage = Math.min(saved?.page || 1, meta.pages.length);
                if (savedPage > 1) {
                    read.textContent = previewLabel('preview_read_current', '从当前预览页读', 'Read from this page');
                    read.setAttribute('aria-label', read.textContent);
                    resume = document.createElement('button');
                    resume.type = 'button';
                    resume.className = 'nh-light-resume';
                    resume.textContent = previewLabel('preview_resume_page', '继续第 {page} 页', 'Resume at page {page}')
                        .replace('{page}', String(savedPage));
                    resume.onclick = () => openReader(resume, savedPage);
                    actions.append(resume);
                }
                tags.disabled = read.disabled = seek.disabled = false;
                show(1, true);
            }
            retry.onclick = () => s.meta ? show(s.curr, true) : load();
            $('.nh-light-close').onclick = () => close();
            function dismiss(event) {
                event.preventDefault();
                if (event.repeat) return;
                if (drawer.hidden) return close();
                drawer.hidden = true;
                tags.setAttribute('aria-expanded', 'false');
                tags.focus({ preventScroll: true });
            }
            root.oncancel = dismiss;
            root.onclick = event => {
                if (event.target === root || event.target.matches('.nh-light-stage')) close();
            };
            tags.onclick = () => {
                drawer.hidden = !drawer.hidden;
                tags.setAttribute('aria-expanded', String(!drawer.hidden));
            };
            read.onclick = () => openReader(read, s.curr);
            async function openReader(button, startPage) {
                if (button.disabled || actions.hidden || !current()) return;
                const label = button.textContent;
                s.openingReader = read.disabled = seek.disabled = true;
                if (resume) resume.disabled = true;
                button.textContent = t('preview_loading');
                try {
                    const ok = await ReadingMode.openGallery({
                        galleryId: id, startPage, source: 'preview', returnFocus: btn, previewSessionId: sessionId
                    });
                    if (ok && active === s) {
                        close('reader');
                        // 模态框关闭前，页面中的阅读器无法获得焦点。
                        ReadingMode.overlay?.focus({ preventScroll: true });
                        OverlayScrollLock.ensurePosition();
                    }
                } finally {
                    if (active === s) {
                        s.openingReader = read.disabled = seek.disabled = false;
                        if (resume) resume.disabled = false;
                        button.textContent = label;
                    }
                }
            }
            const turn = delta => { if (tip.hidden) show(s.curr + delta); };
            prev.onclick = () => turn(-1);
            next.onclick = () => turn(1);
            seek.oninput = () => {
                tip.hidden = false;
                tip.textContent = seek.value;
                tip.style.left = (seek.value - 1) / Math.max(1, seek.max - 1) * 100 + '%';
            };
            seek.onchange = () => { tip.hidden = true; show(Number(seek.value)); };
            seek.onpointercancel = () => { tip.hidden = true; seek.value = s.curr; };
            seek.onpointerup = () => { tip.hidden = true; };
            seek.onlostpointercapture = () => { tip.hidden = true; };
            let sum = 0, last = 0, blocked = 0;
            root.addEventListener('wheel', event => {
                if (event.ctrlKey || event.metaKey) return;
                event.stopPropagation();
                if (drawer.contains(event.target)) return;
                event.preventDefault();
                const now = performance.now();
                if (now - last > 150) sum = 0;
                last = now;
                if (now < blocked) return;
                sum += event.deltaY * (event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? 100 : 1);
                if (Math.abs(sum) < 55) return;
                turn(Math.sign(sum));
                blocked = now + 300;
                sum = 0;
            }, { passive: false, signal });
            root.onkeydown = event => {
                event.stopPropagation();
                trapModalTab(event, root);
                if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
                const key = event.key.toLowerCase();
                if (key === 'escape') return dismiss(event);
                if (isEditableKeyTarget(event.target)) return;
                if (['arrowleft','arrowright','a','d'].includes(key)) {
                    event.preventDefault();
                    turn(key === 'a' || key === 'arrowleft' ? -1 : 1);
                }
            };
            let start;
            const stage = $('.nh-light-stage');
            stage.ontouchstart = e => { start = e.touches.length === 1 ? e.touches[0] : null; };
            stage.ontouchend = e => {
                if (!start) return;
                const dx = e.changedTouches[0].clientX - start.clientX;
                const dy = e.changedTouches[0].clientY - start.clientY;
                start = null;
                if (Math.abs(dx) > Math.max(45, Math.abs(dy) * 1.5)) turn(-Math.sign(dx));
            };
            return load();
        }
        return { mount, close, isSessionCurrent, syncActionBar, get sessionId() { return active?.sessionId; } };
    })();

    function buildTagList(tags) {
        const groups = { artist: [], parody: [], character: [], tag: [] };
        const fmt = (n) => n >= 1000 ? (n / 1000).toFixed(1) + 'k' : n;
        const mode = Config.get('translationMode');

        tags.forEach(t => {
            const count = t.count || 0;
            const enName = String(t.name || '');
            const matched = lookupTagTranslation(enName, t.type, t.url || '');
            const cnName = matched?.cnName || null;

            const safeEn = escapeHtml(enName);
            const safeCn = escapeHtml(cnName);
            let displayName = safeEn;
            if (cnName) {
                if (mode === 'clean') displayName = safeCn;
                else if (mode === 'original') displayName = safeEn;
                else if (mode === 'replace') displayName = `${safeCn} <span class="nh-original-tag nh-inline-subtag">${safeEn}</span>`;
                else displayName = `${safeEn} <span class="nh-translated-tag nh-inline-subtag">${safeCn}</span>`;
            }

            const html = `<span class="tag-pill" title="${safeEn} (${escapeHtml(fmt(count))})">${displayName}</span>`;
            if (groups[t.type]) groups[t.type].push(html);
            else if (t.type === 'group') groups.artist.push(`<span class="tag-pill">[${displayName}]</span>`);
        });

        const uiLang = getSettingsLanguage();
        let html = '';
        const addGroup = (title, list) => {
            if (list.length) html += `<div class="tag-category">${title}</div>${list.join('')}`;
        };
        addGroup(getUIText('preview_group_artists', uiLang), groups.artist);
        addGroup(getUIText('preview_group_parodies', uiLang), groups.parody);
        addGroup(getUIText('preview_group_characters', uiLang), groups.character);
        addGroup(getUIText('preview_group_tags', uiLang), groups.tag);
        return html || `<div class="nh-empty-state">${getUIText('preview_no_tags', uiLang)}</div>`;
    }

    function resolvePopupFrameRatio(meta, state) {
        if (Number.isFinite(state?.popupFrameRatio) && state.popupFrameRatio > 0) {
            return state.popupFrameRatio;
        }
        const pages = Array.isArray(meta?.pages) ? meta.pages : [];
        if (!pages.length) return 0.72;

        const sampleOrder = [3, 4, 2, 5, 1, 6];
        const ratios = [];
        sampleOrder.forEach((pageNumber) => {
            const pageData = pages[pageNumber - 1];
            const width = Number(pageData?.width);
            const height = Number(pageData?.height);
            if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
                ratios.push(width / height);
            }
        });

        if (!ratios.length) return 0.72;

        ratios.sort((a, b) => a - b);
        const medianRatio = ratios[Math.floor(ratios.length / 2)];
        const normalizedRatio = Math.max(0.55, Math.min(1.85, medianRatio));
        if (state) state.popupFrameRatio = normalizedRatio;
        return normalizedRatio;
    }

    function resolvePopupFrameDimensions(meta, state) {
        if (
            Number.isFinite(state?.popupFrameWidth) && state.popupFrameWidth > 0
            && Number.isFinite(state?.popupFrameHeight) && state.popupFrameHeight > 0
        ) {
            return {
                width: state.popupFrameWidth,
                height: state.popupFrameHeight
            };
        }

        const pages = Array.isArray(meta?.pages) ? meta.pages : [];
        const primaryOrder = [3, 4];
        const fallbackOrder = [2, 5, 1, 6];
        const samples = [];

        const pushSample = (pageNumber) => {
            const pageData = pages[pageNumber - 1];
            const width = Number(pageData?.width);
            const height = Number(pageData?.height);
            if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return false;
            samples.push({ width, height });
            return true;
        };

        primaryOrder.forEach(pushSample);
        if (samples.length < 2) fallbackOrder.some(pushSample);

        if (!samples.length) {
            // 元数据尚未返回或缺少尺寸，临时占位不参与后续缓存命中。
            const fallbackRatio = resolvePopupFrameRatio(meta, state);
            const fallbackWidth = 900;
            const fallbackHeight = Math.round(fallbackWidth / fallbackRatio);
            return { width: fallbackWidth, height: fallbackHeight };
        }

        const avgWidth = Math.round(samples.reduce((sum, sample) => sum + sample.width, 0) / samples.length);
        const avgHeight = Math.round(samples.reduce((sum, sample) => sum + sample.height, 0) / samples.length);
        if (state) {
            state.popupFrameWidth = avgWidth;
            state.popupFrameHeight = avgHeight;
            state.popupFrameRatio = avgWidth / avgHeight;
        }
        return { width: avgWidth, height: avgHeight };
    }

    function applyPopupFrameSize(root, state, meta = null) {
        if (!root) return;
        const config = getPopupPreviewConfig();
        const frame = resolvePopupFrameDimensions(meta, state);
        const maxMediaWidth = Math.max(260, Math.round(window.innerWidth * (config.width / 100)) - 20);
        const maxMediaHeight = Math.max(280, Math.min(window.innerHeight - 56, Math.round(window.innerHeight * (config.maxHeightVh / 100))));
        const scaleFactor = Math.min(maxMediaWidth / frame.width, maxMediaHeight / frame.height);
        const mediaWidth = Math.max(220, Math.round(frame.width * scaleFactor));
        const mediaHeight = Math.max(220, Math.round(frame.height * scaleFactor));
        const popupWidth = Math.max(240, Math.min(window.innerWidth - 24, mediaWidth + 20));

        root.style.setProperty('--nh-preview-popup-media-height', `${mediaHeight}px`);
        root.style.setProperty('--nh-preview-popup-media-width', `${mediaWidth}px`);
        root.style.width = `${popupWidth}px`;
    }

    function beginPopupPreviewSession(gallery) {
        previewPopupState.sessionSerial += 1;
        previewPopupState.activeGallery = gallery || null;
        return previewPopupState.sessionSerial;
    }

    function isPopupPreviewSessionCurrent(gallery, sessionSerial) {
        return Boolean(
            previewPopupState.root
            && previewPopupState.activeGallery === gallery
            && previewPopupState.sessionSerial === sessionSerial
        );
    }

    function getPreviewCoverImage(gallery) {
        return gallery?.querySelector?.(GALLERY_SELECTORS.coverImage + ':not(.inline-preview-ui *, .tag-popup *)');
    }

    function getGalleryCoverPlaceholderSrc(gallery) {
        const coverImage = getPreviewCoverImage(gallery);
        if (!coverImage) return '';
        const dataSrc = coverImage.getAttribute('data-src') || coverImage.dataset?.src || '';
        const src = coverImage.getAttribute('src') || '';
        return trustedImageUrl(dataSrc) || trustedImageUrl(src);
    }

    // 内联预览尺寸接近封面：缩略图像素足够覆盖显示尺寸（含设备像素比）时优先缩略图，否则用原图。
    function buildInlineThumbnailUrl(gallery, img, pageData) {
        const thumbPath = pageData?.thumbnail;
        const thumbWidth = Number(pageData?.thumbnailWidth) || 0;
        const neededWidth = (img?.clientWidth || 0) * (window.devicePixelRatio || 1);
        if (!thumbPath || !thumbWidth || !neededWidth || neededWidth > thumbWidth * 1.15) return '';
        if (typeof thumbPath !== 'string') return '';
        if (/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(thumbPath.trim())) return trustedImageUrl(thumbPath);
        return trustedImageUrl(buildThumbCandidateUrls(thumbPath)[0]);
    }

    function renderPreviewLoadingState({ root, image: popupImage, tagPopup, barFill, tip }, gallery = null) {
        if (!root) return;
        root.classList.add('is-visible');

        if (popupImage) {
            popupImage.style.aspectRatio = '';
            const placeholderSrc = getGalleryCoverPlaceholderSrc(gallery);
            if (placeholderSrc) {
                popupImage.classList.remove('is-empty');
                popupImage.src = placeholderSrc;
            } else {
                popupImage.removeAttribute('src');
                popupImage.classList.add('is-empty');
            }
        }

        if (tagPopup) {
            tagPopup.innerHTML = `<div class="nh-tag-popup-state">${getUIText('preview_loading', getSettingsLanguage())}</div>`;
            tagPopup.classList.remove('is-loaded');
        }

        if (barFill) {
            barFill.style.width = '0%';
        }

        if (tip) {
            tip.textContent = `${getUIText('preview_page_prefix', getSettingsLanguage())}1`;
        }
    }

    function clearHoverTimeout() {
        if (hoverTimeout) {
            clearTimeout(hoverTimeout);
            hoverTimeout = null;
        }
    }

    function clearPreviewPopupHideTimer() {
        if (previewPopupHideTimer) {
            clearTimeout(previewPopupHideTimer);
            previewPopupHideTimer = null;
        }
    }

    function rememberPreviewPointer(event) {
        if (!event) return;
        if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
        previewPopupState.pointerX = event.clientX;
        previewPopupState.pointerY = event.clientY;
    }

    function clearPreviewPopupSessionLock() {
        previewPopupState.lockUntil = 0;
        previewPopupState.lockOwner = null;
        previewPopupState.pendingGallery = null;
    }

    function lockPreviewPopupSession(gallery = previewPopupState.activeGallery, event = null, duration = PREVIEW_POPUP_SESSION_LOCK_MS) {
        rememberPreviewPointer(event);
        if (!gallery) return;
        previewPopupState.lockOwner = gallery;
        previewPopupState.lockUntil = Date.now() + Math.max(0, duration);
    }

    function isPointInsideElement(element, x = previewPopupState.pointerX, y = previewPopupState.pointerY, padding = 0) {
        if (!element || !document.body.contains(element)) return false;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
        const rect = element.getBoundingClientRect();
        return x >= rect.left - padding
            && x <= rect.right + padding
            && y >= rect.top - padding
            && y <= rect.bottom + padding;
    }

    function isPopupPreviewSessionLocked(now = Date.now()) {
        return Boolean(previewPopupState.lockOwner && previewPopupState.lockUntil > now);
    }

    function isPointInsidePopupSession(x = previewPopupState.pointerX, y = previewPopupState.pointerY, gallery = previewPopupState.activeGallery) {
        const popup = previewPopupState.root;
        if (!gallery || !popup || !popup.classList.contains('is-visible')) return false;
        if (!document.body.contains(gallery)) return false;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
        const galleryRect = gallery.getBoundingClientRect();
        const popupRect = popup.getBoundingClientRect();
        const padding = PREVIEW_POPUP_SESSION_TOLERANCE;
        const left = Math.min(galleryRect.left, popupRect.left) - padding;
        const right = Math.max(galleryRect.right, popupRect.right) + padding;
        const top = Math.min(galleryRect.top, popupRect.top) - padding;
        const bottom = Math.max(galleryRect.bottom, popupRect.bottom) + padding;
        return x >= left && x <= right && y >= top && y <= bottom;
    }

    function getGalleryAtPreviewPointer() {
        if (!document.elementFromPoint) return null;
        if (!Number.isFinite(previewPopupState.pointerX) || !Number.isFinite(previewPopupState.pointerY)) return null;
        const element = document.elementFromPoint(previewPopupState.pointerX, previewPopupState.pointerY);
        const gallery = element?.closest?.('.gallery');
        if (!gallery?.dataset?.gid || gallery.dataset.init !== '1') return null;
        return gallery;
    }

    function isPopupPreviewModeEnabled() {
        return Config.get('previewMode') === 'hover' && supportsPopupPreview();
    }

    function clampPreviewPage(nextPage, totalPages) {
        if (nextPage < 1) return 1;
        if (nextPage > totalPages) return totalPages;
        return nextPage;
    }

    function buildPreviewImageCandidateUrls(meta, pageData, usePopupMode = false) {
        const candidates = [];
        const pushCandidate = (url) => {
            if (!url || candidates.includes(url)) return;
            candidates.push(url);
        };

        if (pageData?.path) {
            buildImageCandidateUrls(pageData.path).forEach(pushCandidate);
        }

        if ((!pageData?.path || candidates.length === 0) && meta?.mediaId && pageData?.number) {
            const ext = EXT_MAP[pageData.t] || 'jpg';
            const path = `galleries/${meta.mediaId}/${pageData.number}.${ext}`;
            buildImageCandidateUrls(path).forEach(pushCandidate);
        }

        return candidates;
    }

    function getPopupPreviewConfig() {
        const scale = Math.max(60, Math.min(160, Number(Config.get('popupHoverPreviewImageScalePercent')) || 100));
        return {
            scale,
            width: Math.max(24, Math.min(80, 34 * (scale / 100))),
            maxHeightVh: Math.max(40, Math.min(90, 70 * (scale / 100))),
            position: ['auto', 'top', 'right', 'left'].includes(Config.get('popupHoverPreviewPosition'))
                ? Config.get('popupHoverPreviewPosition')
                : 'auto'
        };
    }

    function resolvePreferredPreviewImageUrl(meta, pageData, usePopupMode = false) {
        return buildPreviewImageCandidateUrls(meta, pageData, usePopupMode)[0] || '';
    }

    function ensurePreviewTagsLoaded(popup, meta, state) {
        if (!popup) return;
        if (!state.tagsHtml) {
            state.tagsHtml = buildTagList(meta.tags || []);
        }
        popup.innerHTML = state.tagsHtml;
        popup.classList.add('is-loaded');
    }

    function updatePreviewProgress(gallery, barFill, currentPage, totalPages, usePopupMode) {
        if (!usePopupMode && currentPage !== 1) {
            gallery.classList.add(GALLERY_STATE_CLASSES.previewing);
        }
        if (barFill) {
            barFill.style.width = `${(currentPage / totalPages) * 100}%`;
        }
    }

    function applyPreviewImage(img, pageData, sources, state, reqId, gallery = null, popupSessionSerial = 0, usePopupMode = false) {
        const binding = previewBindings.get(gallery);
        const candidateSources = Array.isArray(sources) ? sources.filter(Boolean) : [sources].filter(Boolean);
        if (!candidateSources.length) return;

        const request = ImageLoader.subscribe(candidateSources, 'current');
        state.currentImage?.cancel();
        state.currentImage = request;
        request.promise.then(currentSrc => {
            if (state.currentImage === request) state.currentImage = null;
            if (!currentSrc) return;
            if (state.req !== reqId || !isPreviewTargetCurrent(gallery, binding)) return;
            if (usePopupMode && !isPopupPreviewSessionCurrent(gallery, popupSessionSerial)) return;
            if (!usePopupMode) {
                const original = img.getAttribute('src');
                const ratio = img.style.aspectRatio;
                if (!binding.restore) {
                    binding.restore = () => {
                        if (img.getAttribute('src') !== binding.lastSrc) return;
                        if (original == null) img.removeAttribute('src');
                        else img.setAttribute('src', original);
                        img.style.aspectRatio = ratio;
                    };
                    binding.signal.addEventListener('abort', binding.restore, { once: true });
                }
            }
            if (!usePopupMode && pageData.width && pageData.height) {
                img.style.aspectRatio = `${pageData.width}/${pageData.height}`;
            } else if (usePopupMode) {
                img.style.aspectRatio = '';
            }
            img.classList.remove('is-empty');
            img.src = currentSrc;
            if (usePopupMode) state.preloaded.add(candidateSources[0]);
            else binding.lastSrc = img.getAttribute('src');
        });
    }

    function positionPreviewPopup(gallery) {
        const popup = previewPopupState.root;
        const media = previewPopupState.media;
        if (!popup || !gallery || !document.body.contains(gallery)) return;
        const config = getPopupPreviewConfig();
        const rect = gallery.getBoundingClientRect();
        popup.style.left = '0px';
        popup.style.top = '0px';
        popup.classList.add('is-visible');
        const popupRect = media?.getBoundingClientRect?.() || popup.getBoundingClientRect();
        const gap = 6;
        const centeredLeft = rect.left + (rect.width - popupRect.width) / 2;
        const rightLeft = rect.right + gap;
        const leftSideLeft = rect.left - popupRect.width - gap;
        const centeredTop = rect.top + (rect.height - popupRect.height) / 2;
        const canShowAbove = rect.top >= popupRect.height + gap;
        const canShowBelow = rect.bottom + popupRect.height + gap <= window.innerHeight;
        let left = centeredLeft;
        let top = canShowAbove ? (rect.top - popupRect.height - gap) : Math.min(window.innerHeight - popupRect.height - gap, rect.bottom + gap);

        if (config.position === 'right') {
            left = rightLeft;
            top = centeredTop;
        } else if (config.position === 'left') {
            left = leftSideLeft;
            top = centeredTop;
        } else if (config.position === 'top') {
            left = centeredLeft;
            top = canShowAbove ? (rect.top - popupRect.height - gap) : Math.min(window.innerHeight - popupRect.height - gap, rect.bottom + gap);
        } else {
            if (canShowAbove) {
                left = centeredLeft;
                top = rect.top - popupRect.height - gap;
            } else if (rightLeft + popupRect.width <= window.innerWidth - gap) {
                left = rightLeft;
                top = centeredTop;
            } else if (leftSideLeft >= gap) {
                left = leftSideLeft;
                top = centeredTop;
            } else if (canShowBelow) {
                left = centeredLeft;
                top = rect.bottom + gap;
            }
        }

        left = Math.max(gap, Math.min(window.innerWidth - popupRect.width - gap, left));
        top = Math.max(gap, Math.min(window.innerHeight - popupRect.height - gap, top));
        popup.style.left = `${Math.round(left)}px`;
        popup.style.top = `${Math.round(top)}px`;
        previewPopupState.frozenLeft = Math.round(left);
        previewPopupState.frozenTop = Math.round(top);
    }

    function syncPreviewPopupSettings(root = previewPopupState.root) {
        if (!root) return;
        const config = getPopupPreviewConfig();
        root.style.setProperty('--nh-preview-popup-width', `${config.width}vw`);
        root.style.setProperty('--nh-preview-popup-max-height', `${config.maxHeightVh}vh`);
    }

    function stopPopupSeekDragging() {
        previewPopupState.seekController?.stop?.();
    }

    function activatePopupPreviewGallery(gallery, resetToFirstPage = true) {
        const id = gallery?.dataset?.gid;
        if (!id) return;
        const state = getPreviewState(id);
        const popup = ensurePreviewPopup();
        const isSameVisibleSession = popup.activeGallery === gallery && popup.root?.classList.contains('is-visible');
        if (popup.activeGallery && popup.activeGallery !== gallery) {
            stopPreviewPreload(popup.activeGallery);
        }
        hoveredGallery = gallery;
        clearHoverTimeout();
        clearPreviewPopupHideTimer();
        clearPreviewPopupSessionLock();
        if (!popup.listeners) {
            popup.listeners = new AbortController();
            const options = { capture: true, signal: popup.listeners.signal };
            const sync = () => positionPreviewPopup(popup.activeGallery);
            document.addEventListener('mousemove', rememberPreviewPointer, options);
            window.addEventListener('scroll', sync, options);
            window.addEventListener('resize', sync, options);
        }
        if (isSameVisibleSession && !resetToFirstPage) return;
        beginPopupPreviewSession(gallery);
        applyPopupFrameSize(popup.root, state);
        positionPreviewPopup(gallery);
        renderPreviewLoadingState(popup, gallery);
        if (resetToFirstPage) {
            state.curr = 1;
        }
        updatePreview(gallery, 1, true);
    }

    function tryTakeOverPopupPreviewFromPointer() {
        const currentGallery = previewPopupState.activeGallery;
        let nextGallery = previewPopupState.pendingGallery;
        if (nextGallery === currentGallery || !isPointInsideElement(nextGallery)) {
            nextGallery = getGalleryAtPreviewPointer();
        }
        previewPopupState.pendingGallery = null;
        if (!nextGallery || nextGallery === currentGallery) return false;
        activatePopupPreviewGallery(nextGallery, true);
        return true;
    }

    function hidePreviewPopup(force = false) {
        const popup = previewPopupState.root;
        if (!popup) return;
        const gallery = previewPopupState.activeGallery;
        if (!force) {
            if (popup.matches(':hover') || gallery?.matches?.(':hover')) return;
            if (isPopupPreviewSessionLocked() && isPointInsidePopupSession(undefined, undefined, gallery)) return;
        }
        previewPopupState.listeners?.abort();
        previewPopupState.listeners = null;
        popup.classList.remove('is-visible', 'is-dragging');
        stopPopupSeekDragging();
        stopPreviewPreload(gallery);
        previewPopupState.activeGallery = null;
        clearPreviewPopupSessionLock();
        hoveredGallery = null;
    }

    function scheduleHidePreviewPopup(delay = 120) {
        clearPreviewPopupHideTimer();
        previewPopupHideTimer = setTimeout(() => {
            previewPopupHideTimer = null;
            const gallery = previewPopupState.activeGallery;
            const popup = previewPopupState.root;
            if (!popup || !gallery) {
                hidePreviewPopup(true);
                return;
            }
            if (popup.matches(':hover') || gallery.matches(':hover')) {
                return;
            }
            if (isPopupPreviewSessionLocked() && isPointInsidePopupSession(undefined, undefined, gallery)) {
                const remaining = Math.max(24, previewPopupState.lockUntil - Date.now());
                scheduleHidePreviewPopup(remaining);
                return;
            }
            if (tryTakeOverPopupPreviewFromPointer()) {
                return;
            }
            hidePreviewPopup(true);
        }, Math.max(24, delay));
    }

    function ensurePreviewPopup() {
        if (previewPopupState.root) return previewPopupState;
        Styles.ensureFeatureStyles('preview');
        const uiLang = getSettingsLanguage();
        const root = document.createElement('div');
        root.className = 'nh-preview-popup';
        root.innerHTML = `
            <div class="nh-preview-media">
                <img class="nh-preview-image" alt="">
                <button type="button" class="nh-preview-hotzone nh-preview-hotzone-left" aria-label="Previous preview page"></button>
                <button type="button" class="nh-preview-hotzone nh-preview-hotzone-right" aria-label="Next preview page"></button>
                <div class="tag-trigger">${getUIText('preview_tags', uiLang)}</div>
                <div class="tag-popup"><div class="nh-tag-popup-state">${getUIText('preview_loading', uiLang)}</div></div>
            </div>
            <div class="seek-container">
                <div class="seek-bg"><div class="seek-fill"></div></div>
                <div class="seek-tooltip">${getUIText('preview_page_prefix', uiLang)}1</div>
            </div>
        `;
        document.body.appendChild(root);

        previewPopupState.root = root;
        previewPopupState.media = root.querySelector('.nh-preview-media');
        previewPopupState.image = root.querySelector('.nh-preview-image');
        previewPopupState.tagTrigger = root.querySelector('.tag-trigger');
        previewPopupState.tagPopup = root.querySelector('.tag-popup');
        previewPopupState.seek = root.querySelector('.seek-container');
        previewPopupState.tip = root.querySelector('.seek-tooltip');
        previewPopupState.barFill = root.querySelector('.seek-fill');
        previewPopupState.seekController = createPreviewSeekController({
            seek: previewPopupState.seek,
            tip: previewPopupState.tip,
            getContext: () => {
                const gallery = previewPopupState.activeGallery;
                return gallery ? { gallery, id: gallery.dataset.gid } : null;
            },
            getPagePrefix: () => getUIText('preview_page_prefix', getSettingsLanguage()),
            requestPreview: ({ gallery }, page) => updatePreview(gallery, page, true),
            onDragStateChange: (dragging) => {
                previewPopupState.isDragging = dragging;
                previewPopupState.root?.classList.toggle('is-dragging', dragging);
            }
        });
        syncPreviewPopupSettings(root);

        root.addEventListener('mouseenter', () => {
            clearPreviewPopupHideTimer();
            clearPreviewPopupSessionLock();
            if (previewPopupState.activeGallery) {
                hoveredGallery = previewPopupState.activeGallery;
            }
        });
        root.addEventListener('mouseleave', (event) => {
            rememberPreviewPointer(event);
            const gallery = previewPopupState.activeGallery;
            if (gallery && event.relatedTarget && gallery.contains(event.relatedTarget)) return;
            hoveredGallery = gallery;
            lockPreviewPopupSession(gallery, event);
            scheduleHidePreviewPopup();
        });
        root.querySelector('.nh-preview-hotzone-left').addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (previewPopupState.activeGallery) updatePreview(previewPopupState.activeGallery, -1);
        });
        root.querySelector('.nh-preview-hotzone-right').addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (previewPopupState.activeGallery) updatePreview(previewPopupState.activeGallery, 1);
        });
        previewPopupState.tagTrigger.addEventListener('mouseenter', () => {
            clearHoverTimeout();
            clearPreviewPopupHideTimer();
            if (!previewPopupState.activeGallery) return;
            const id = previewPopupState.activeGallery.dataset.gid;
            updatePreview(previewPopupState.activeGallery, getPreviewState(id).curr, true);
        });
        previewPopupState.seek.addEventListener('mousedown', (event) => {
            previewPopupState.seekController.start(event);
        });
        previewPopupState.seek.addEventListener('mousemove', (event) => {
            previewPopupState.seekController.move(event);
        });
        previewPopupState.seek.addEventListener('mouseup', (event) => {
            previewPopupState.seekController.pointerUp(event);
        });
        previewPopupState.seek.addEventListener('mouseleave', () => {
            previewPopupState.seekController.pointerLeave();
        });
        previewPopupState.seek.addEventListener('click', (event) => {
            previewPopupState.seekController.click(event);
        });

        return previewPopupState;
    }

    function updatePreview(gallery, val, isJump = false) {
        const id = gallery?.dataset?.gid;
        const binding = previewBindings.get(gallery);
        if (!id || !isPreviewTargetCurrent(gallery, binding)) return Promise.resolve(null);
        const state = getPreviewState(id);
        const usePopupMode = isPopupPreviewModeEnabled();
        const popup = usePopupMode ? ensurePreviewPopup() : null;
        const controls = usePopupMode ? popup : binding.inline;
        const img = usePopupMode ? popup.image : getPreviewCoverImage(gallery);
        const popupSessionSerial = usePopupMode ? previewPopupState.sessionSerial : 0;
        if (!img || !controls) return Promise.resolve(null);

        if (usePopupMode) {
            clearPreviewPopupHideTimer();
            syncPreviewPopupSettings(popup.root);
            applyPopupFrameSize(popup.root, state);
            const shouldReposition = popup.activeGallery !== gallery
                || !popup.root.classList.contains('is-visible')
                || !popup.root.matches(':hover');
            if (shouldReposition) {
                positionPreviewPopup(gallery);
            } else if (Number.isFinite(previewPopupState.frozenLeft) && Number.isFinite(previewPopupState.frozenTop)) {
                popup.root.style.left = `${previewPopupState.frozenLeft}px`;
                popup.root.style.top = `${previewPopupState.frozenTop}px`;
            }
        }

        // 仅在离开或卸载时使待返回的元数据失效，连续按键仍按顺序叠加。
        const revision = state.generation;
        return GalleryMeta.get(id, { priority: 'interactive' }).then(meta => {
            if (state.generation !== revision || !isPreviewTargetCurrent(gallery, binding)) return null;
            if (usePopupMode && !isPopupPreviewSessionCurrent(gallery, popupSessionSerial)) return null;
            if (!meta) return null;
            state.meta = meta;
            if (usePopupMode) {
                applyPopupFrameSize(popup.root, state, meta);
                if (!popup.root.matches(':hover')) {
                    positionPreviewPopup(gallery);
                }
            }
            let next = isJump ? val : state.curr + val;
            next = clampPreviewPage(next, meta.total);
            ensurePreviewTagsLoaded(controls.tagPopup, meta, state);
            if (next === state.curr && !isJump && val !== 0) return meta;
            state.curr = next;
            const reqId = ++state.req;
            updatePreviewProgress(gallery, controls.barFill, state.curr, meta.total, usePopupMode);
            const pageData = meta.pages[state.curr - 1];
            if (!pageData) return meta;
            const sources = buildPreviewImageCandidateUrls(meta, pageData, usePopupMode);
            if (!usePopupMode) {
                const thumbUrl = buildInlineThumbnailUrl(gallery, img, pageData);
                if (thumbUrl) sources.unshift(thumbUrl);
            }
            if (!sources.length) return meta;
            applyPreviewImage(img, pageData, sources, state, reqId, gallery, popupSessionSerial, usePopupMode);
            if (usePopupMode) {
                preloadPreviewImages(meta, state);
            }
            return meta;
        });
    }

    function bindInlineTags(gallery, { root, tagPopup, tagTrigger: trigger }) {
        let pinned = false;
        const show = open => {
            if (open === root.classList.contains('is-tags-open')) return;
            root.classList.toggle('is-tags-open', open);
            trigger.setAttribute('aria-expanded', String(open));
            if (open) {
                clearHoverTimeout();
                updatePreview(gallery, 0);
            }
        };
        const consume = event => {
            event.preventDefault();
            event.stopPropagation();
        };
        const toggle = event => {
            consume(event);
            if (event.repeat) return;
            pinned = !pinned;
            if (pinned) trigger.focus({ preventScroll: true });
            show(pinned);
        };
        trigger.onclick = toggle;
        const dismiss = event => {
            if (event.key !== 'Escape' || !root.classList.contains('is-tags-open')) return;
            consume(event);
            pinned = false;
            trigger.focus({ preventScroll: true });
            show(false);
        };
        trigger.onkeydown = event => {
            if (event.key === 'Enter' || event.key === ' ') toggle(event);
            else dismiss(event);
        };
        // 点击面板时焦点仍留在自建控件内，不能在 click 到达前因按钮失焦而露出封面链接。
        tagPopup.tabIndex = -1;
        tagPopup.onkeydown = dismiss;
        tagPopup.onclick = consume;
        root.onfocusout = event => {
            if (root.contains(event.relatedTarget)) return;
            pinned = false;
            show(false);
        };
        // 鼠标可悬停预览，点击后固定。触屏不响应合成的鼠标悬停。
        trigger.onpointerenter = event => {
            if (event.pointerType === 'mouse') show(true);
        };
        trigger.onpointerleave = tagPopup.onpointerleave = event => {
            if (!pinned && event.relatedTarget !== trigger && !tagPopup.contains(event.relatedTarget)) show(false);
        };
    }

    function initPreviewUI(gallery) {
        const mode = Config.get('previewMode');
        if (mode === 'off') return;
        if (gallery.dataset.init) return;
        Styles.ensureFeatureStyles('preview');
        const link = gallery.querySelector(GALLERY_SELECTORS.coverLink);
        if (!link) return;
        const id = link.href.match(/\/g\/(\d+)\//)?.[1];
        if (!id) return;

        const usePopupMode = isPopupPreviewModeEnabled();
        gallery.dataset.gid = id;
        gallery.dataset.init = '1';
        const binding = new AbortController();
        previewBindings.set(gallery, binding);
        const { signal } = binding;
        if (mode === 'click') {
            PreviewModal.mount(gallery, link, id, signal);
            return;
        }
        let inlinePointerId = null;

        if (!usePopupMode) {
            const uiLang = getSettingsLanguage();
            const pagePrefix = getUIText('preview_page_prefix', uiLang);
            const ui = document.createElement('div');
            ui.className = 'inline-preview-ui';
            ui.dataset.nhOwned = '1';
            ui.innerHTML = `
                <button type="button" class="tag-trigger" aria-expanded="false">${getUIText('preview_tags', uiLang)}</button>
                <div class="tag-popup"><div class="nh-tag-popup-state">${getUIText('preview_loading', uiLang)}</div></div>
                <div class="hotzone hotzone-left"></div>
                <div class="hotzone hotzone-right"></div>
                <div class="seek-container"><div class="seek-bg"><div class="seek-fill"></div></div><div class="seek-tooltip">${pagePrefix}1</div></div>
            `;
            ui.addEventListener('dragstart', (event) => {
                event.preventDefault();
                return false;
            });
            // Ctrl/⌘/Shift+点击是在新标签或新窗口打开，交还给封面链接处理。
            const isOpenLinkClick = (event) => event.ctrlKey || event.metaKey || event.shiftKey;
            ui.querySelector('.hotzone-left').onclick = (event) => {
                if (isOpenLinkClick(event)) return;
                event.preventDefault();
                event.stopPropagation();
                updatePreview(gallery, -1);
            };
            ui.querySelector('.hotzone-right').onclick = (event) => {
                if (isOpenLinkClick(event)) return;
                event.preventDefault();
                event.stopPropagation();
                updatePreview(gallery, 1);
            };

            const seek = ui.querySelector('.seek-container');
            binding.inline = {
                root: ui, tagTrigger: ui.querySelector('.tag-trigger'), tagPopup: ui.querySelector('.tag-popup'),
                barFill: ui.querySelector('.seek-fill'), tip: ui.querySelector('.seek-tooltip')
            };
            bindInlineTags(gallery, binding.inline);
            const inlineSeekController = createPreviewSeekController({
                seek,
                tip: binding.inline.tip,
                getContext: () => ({ gallery, id }),
                getPagePrefix: () => pagePrefix,
                requestPreview: ({ gallery: currentGallery }, page) => updatePreview(currentGallery, page, true),
                onDragStateChange: dragging => ui.classList.toggle('is-dragging', dragging)
            });
            const releasePointer = () => {
                const id = inlinePointerId;
                inlinePointerId = null;
                if (id !== null && seek.hasPointerCapture(id)) seek.releasePointerCapture(id);
            };
            const cancelSeek = () => {
                releasePointer();
                inlineSeekController.stop();
            };
            signal.addEventListener('abort', cancelSeek, { once: true });
            seek.onpointerdown = event => {
                if (inlinePointerId !== null || event.button !== 0) return;
                seek.setPointerCapture(event.pointerId);
                inlinePointerId = event.pointerId;
                inlineSeekController.start(event);
            };
            seek.onpointermove = event => {
                if (inlinePointerId === null || event.pointerId === inlinePointerId) inlineSeekController.move(event);
            };
            seek.onpointerup = event => {
                if (event.pointerId !== inlinePointerId) return;
                // 正常松手后的 lostpointercapture 不应取消等待元数据的跳页。
                releasePointer();
                inlineSeekController.pointerUp(event);
            };
            seek.onpointercancel = seek.onlostpointercapture = event => {
                if (event.pointerId === inlinePointerId) cancelSeek();
            };
            seek.onclick = (event) => inlineSeekController.click(event);

            const position = link.style.position;
            signal.addEventListener('abort', () => { link.style.position = position; }, { once: true });
            link.style.position = 'relative';
            link.appendChild(ui);
        } else {
            ensurePreviewPopup();
        }

        gallery.addEventListener('mouseenter', (event) => {
            rememberPreviewPointer(event);
            hoveredGallery = gallery;
            clearHoverTimeout();
            clearPreviewPopupHideTimer();
            if (usePopupMode) {
                const popup = ensurePreviewPopup();
                const sameSessionGallery = popup.activeGallery === gallery && popup.root?.classList.contains('is-visible');
                activatePopupPreviewGallery(gallery, !sameSessionGallery);
                return;
            }
            if (!getPreviewState(id).meta) {
                hoverTimeout = setTimeout(() => { updatePreview(gallery, 0); }, 300);
            } else {
                updatePreview(gallery, 0);
            }
        }, { signal });

        gallery.addEventListener('mouseleave', (event) => {
            clearHoverTimeout();
            if (usePopupMode) {
                rememberPreviewPointer(event);
                const popupRoot = ensurePreviewPopup().root;
                if (popupRoot && event.relatedTarget && popupRoot.contains(event.relatedTarget)) {
                    return;
                }
                hoveredGallery = gallery;
                lockPreviewPopupSession(gallery, event);
                scheduleHidePreviewPopup();
                return;
            }
            if (inlinePointerId !== null) return;
            hoveredGallery = null;
            if (!binding.inline.root.classList.contains('is-tags-open')) stopPreviewPreload(gallery);
        }, { signal });
    }

    // ===== 7. 启动流程与动态观察器 =====
    const managedObserverSelector = [
        '#nh-reading-overlay', '#nh-settings-overlay', '#nh-preview-modal', '.nh-preview-popup',
        '#nh-dev-panel', '#nh-toast-root', '.nh-tag-blacklist-btn', '#nh-infinite-sentinel', '.nh-scroll-page-marker',
        '#nh-library-overlay', '#nh-block-manager', '#nh-gallery-filters', '#nh-block-detail',
        '.nh-explore-bar', '.nh-related-actions', '.nh-related-badge', '.inline-preview-ui[data-nh-owned="1"]'
    ].join(', ');
    const isManagedMutation = node => Boolean(node?.closest?.(managedObserverSelector));

    function getTopLevelObservedNodes(nodes) {
        const liveNodes = [...new Set(nodes)];
        return liveNodes.filter((node, index) => {
            if (!node || !document.contains(node)) return false;
            return !liveNodes.some((candidate, candidateIndex) => {
                return candidateIndex !== index
                    && candidate instanceof Node
                    && candidate.contains?.(node);
            });
        });
    }

    // 汉化与增强都只处理 context 的后代；新增的是叶子节点（单个标签、时间、标题）时改用父节点作上下文。
    function getObservedNodeContext(node) {
        if (node.closest?.('.bl-row')) return node.closest('.acc-page') || node;
        if (!node?.matches?.('.tag, .tagchip, .name, .count, a, span, time, h1, h2')) return node;
        return node.parentElement || node;
    }

    // 一次批量里新增节点过多时，逐个增量处理反而比整页刷新慢。
    const MAX_INCREMENTAL_OBSERVED_NODES = 40;

    function processObservedNodes(liveNodes, { fullRefresh = false } = {}) {
        if (!liveNodes.length) return;

        if (fullRefresh) {
            runUITranslation(document);
            refreshGalleryEnhancements(document, { translate: true });
            ReadingMode.refresh();
            return;
        }

        const topLevelNodes = getTopLevelObservedNodes(liveNodes.map(getObservedNodeContext));
        topLevelNodes.forEach(node => {
            runUITranslation(node);
            runContentTranslation(node);
        });

        refreshGalleryEnhancements(topLevelNodes);
        ReadingMode.refresh();
    }

    // 动态内容更新频繁时，先收集节点再批量处理，避免每次 DOM 变化都全量重跑。
    function createContentObserver() {
        let observerTimeout;
        let pendingNodes = new Set();
        let needsFullRefresh = false;

        const isGalleryRelatedNode = (node) => {
            if (!node || node.nodeType !== 1) return false;
            if (node.matches('#bigcontainer .buttons, #info .buttons') || node.querySelector('#bigcontainer .buttons, #info .buttons')) return true;
            if (node.closest?.('#info-container') || node.querySelector?.('#info-container')) return true;
            if (node.closest?.('#tags, #tag-container') || node.querySelector?.('#tags, #tag-container')) return true;
            if (node.matches?.('#related-container, #related-container h2, #related-container h3')
                || node.querySelector?.('#related-container')) return true;
            if (node.matches?.('.tag, .tagchip, .sort, h1')) return true;
            if (node.querySelector?.('.tag, .tagchip, .sort, h1')) return true;
            if (node.matches?.(GALLERY_SELECTORS.dynamicRoot)) return true;
            return !!node.querySelector?.(GALLERY_SELECTORS.dynamicRoot);
        };

        return new MutationObserver((mutations) => {
            const menus = new Set();
            let detached = false;
            mutations.forEach(mutation => {
                const target = mutation.type === 'characterData' ? mutation.target.parentElement : mutation.target;
                if (!target || isManagedMutation(target)) return;
                // 移动菜单可能单独挂载，左侧菜单的指纹不会随之变化。
                if (mutation.type === 'characterData' || mutation.type === 'childList' || mutation.attributeName === 'href') {
                    const menu = target.closest?.(NAVBAR_MENU_SELECTOR);
                    if (menu) menus.add(menu);
                }
                if (mutation.type === 'characterData') return;
                if (mutation.type === 'childList' && mutation.target.matches?.('.acc-page .tag-list')) {
                    pendingNodes.add(mutation.target.closest('.acc-page'));
                }
                if (mutation.type === 'attributes') {
                    const isGalleryClassMutation = mutation.attributeName === 'class' && target.classList?.contains('gallery');
                    const isCoverHrefMutation = mutation.attributeName === 'href' && target.matches?.(GALLERY_SELECTORS.coverLink);
                    const isIndexTagHrefMutation = mutation.attributeName === 'href' && target.matches?.('a.tag, a.tagchip');

                    if (!isGalleryClassMutation && !isCoverHrefMutation && !isIndexTagHrefMutation) {
                        return;
                    }

                    if (
                        isGalleryClassMutation
                        && normalizeObservedGalleryClassName(mutation.oldValue) === normalizeObservedGalleryClassName(target.className)
                    ) {
                        return;
                    }
                    const gallery = target.closest?.(GALLERY_SELECTORS.gallery);
                    if (gallery) {
                        resetSingleGalleryEnhancementState(gallery);
                        pendingNodes.add(gallery);
                        return;
                    }

                    if (isIndexTagHrefMutation) {
                        pendingNodes.add(target.closest?.('#tags, #tag-container') || target);
                        needsFullRefresh = true;
                    }
                    return;
                }

                for (const node of mutation.removedNodes) {
                    if (node.nodeType !== 1 || node.isConnected) continue;
                    detached = true;
                    if (node.matches('.gallery')) disposeGalleryPreview(node);
                    node.querySelectorAll('.gallery[data-init]').forEach(disposeGalleryPreview);
                }
                if (mutation.addedNodes.length > 0) mutation.addedNodes.forEach(node => {
                    if (node.matches?.(GALLERY_SELECTORS.coverLink)) {
                        const gallery = node.closest(GALLERY_SELECTORS.gallery);
                        if (gallery) {
                            disposeGalleryPreview(gallery);
                            pendingNodes.add(gallery);
                            return;
                        }
                    }
                    // 无限滚动追加的节点已在 appendLoadedPage 中增强过，避免每追加一页都触发整页全量刷新。
                    if (node.dataset?.nhInfiniteAppended === '1') return;
                    if (isManagedMutation(node)) return;
                    const menuSelector = NAVBAR_MENU_SELECTOR + ', ' + HIDDEN_PROMO_SELECTOR;
                    if (node.matches?.(menuSelector) || node.querySelector?.(menuSelector)) menus.add(node);
                    if (node.nodeType === 1 && isGalleryRelatedNode(node)) {
                        pendingNodes.add(node);
                    }
                });
            });

            if (detached && typeof GalleryMeta !== 'undefined' && typeof GalleryMeta.pruneDetached === 'function') {
                GalleryMeta.pruneDetached();
            }
            for (const menu of menus) hideNavbarPromotions(menu);
            if (!pendingNodes.size) return;
            clearTimeout(observerTimeout);
            observerTimeout = setTimeout(() => {
                const liveNodes = Array.from(pendingNodes).filter(node => document.contains(node));
                pendingNodes.clear();
                processObservedNodes(liveNodes, {
                    fullRefresh: needsFullRefresh || liveNodes.length > MAX_INCREMENTAL_OBSERVED_NODES
                });
                needsFullRefresh = false;
            }, 100);
        });
    }

    function initCoreUI() {
        Styles.inject();
        bindSiteBlacklist();
        SiteBlacklist.init();
        // 同步存储立即可用，GM4 回读完成后只更新受影响的卡片。
        if (typeof GalleryBlocklist !== 'undefined') void GalleryBlocklist.init?.();
        Diagnostics.sync();
        setupSettingsUI();
        updatePageSettingsButton();
        setupLanguageFilterUI();
        runLanguageFilter();
        runUITranslation();
        void refreshDetailQuickBlacklistButtons(document);
        ReadingMode.refresh();
    }
    async function initSearchAndTranslation() {
        // 搜索表单先绑定，词库就绪后无需重复绑定或等待 Worker。
        setupSearchUI();
        await DB.init();
        DB.initialized = true;
        runContentTranslation();
    }

    function initPageMetaFeatures() {
        CDN.ensure();
        GalleryMeta.refresh(document);
        queryAll(document, GALLERY_SELECTORS.uninitializedGallery).forEach(initPreviewUI);
        applyReadingProgressBadges(document);
        InfiniteScroll.init();
    }

    function refreshNavbarUI() {
        const nav = document.querySelector('nav');
        if (!nav) return;
        updatePageSettingsButton();
        setupLanguageFilterUI();
        setupSearchUI();
        runUITranslation(nav);
        if (isUserLoggedIn()) {
            if (!SiteBlacklist.hasSyncedOnce) void SiteBlacklist.sync();
            if (isGalleryDetailRoute()) void refreshDetailQuickBlacklistButtons(document);
        }
    }

    function isNavbarRelatedNode(node) {
        if (!node || node.nodeType !== 1 || isManagedMutation(node)) return false;
        const selector = 'nav, .collapse, ul.menu.left, ul.menu.right, form[action="/search/"], input[name="q"]';
        return node.matches?.(selector) || Boolean(node.querySelector?.(selector));
    }

    function createNavbarObserver() {
        let navObserverTimer = null;
        let lastNavFingerprint = '';
        let observedNav = null;
        let observedMenu = null;
        let layoutFrame = null;

        // 几何变化独立于菜单内容指纹。一次展开引发的属性与尺寸变化合并到同一帧。
        function scheduleLayout() {
            if (layoutFrame !== null) return;
            layoutFrame = requestAnimationFrame(() => {
                layoutFrame = null;
                if (observedNav?.isConnected) syncNavbarLayout(observedNav);
            });
        }
        const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleLayout) : null;
        const attributes = new MutationObserver(scheduleLayout);

        function bindLayout(nav, menuLeft) {
            if (nav !== observedNav || menuLeft !== observedMenu) {
                resize?.disconnect();
                observedNav = nav;
                observedMenu = menuLeft;
                lastNavFingerprint = '';
                if (nav) resize?.observe(nav);
                if (menuLeft) resize?.observe(menuLeft);
            }
            // SvelteKit 也可能只替换抽屉或开关，保留外层 nav。
            attributes.disconnect();
            if (!nav) return;
            for (const node of nav.querySelectorAll('.collapse, ' + NAVBAR_TOGGLE_SELECTOR)) {
                if (node.closest('.nh-nav-item, form')) continue;
                attributes.observe(node, {
                    attributes: true,
                    attributeFilter: ['class', 'hidden', 'aria-expanded', 'style']
                });
            }
            scheduleLayout();
        }

        const scheduleNavbarRefresh = () => {
            clearTimeout(navObserverTimer);
            navObserverTimer = setTimeout(() => {
                setupSearchUI();
                const nav = document.querySelector('nav');
                const menuLeft = nav?.querySelector('ul.menu.left');
                bindLayout(nav, menuLeft);
                if (!nav) {
                    lastNavFingerprint = '';
                    return;
                }

                const fingerprint = [
                    isUserLoggedIn(),
                    menuLeft?.childElementCount,
                    Boolean(document.getElementById('nh-web-settings-btn')),
                    Boolean(document.getElementById('nh-lang-filter')),
                    menuLeft?.textContent.replace(/\s+/g, ' ').trim()
                ].join('|');

                if (fingerprint === lastNavFingerprint) return;
                lastNavFingerprint = fingerprint;
                refreshNavbarUI();
            }, 80);
        };

        scheduleNavbarRefresh();

        return new MutationObserver((mutations) => {
            const shouldRefresh = mutations.some(mutation => {
                if (isManagedMutation(mutation.target)) return false;
                if (mutation.target.matches?.('ul.menu.left, ul.menu.right')) return true;
                if (mutation.target.closest?.('nav') && [...mutation.addedNodes, ...mutation.removedNodes].some(node =>
                    node.matches?.('a[href]') || node.querySelector?.('a[href]')
                    || node.matches?.(NAVBAR_TOGGLE_SELECTOR) || node.querySelector?.(NAVBAR_TOGGLE_SELECTOR)
                )) return true;
                return Array.from(mutation.addedNodes).some(isNavbarRelatedNode)
                    || Array.from(mutation.removedNodes).some(isNavbarRelatedNode);
            });

            if (shouldRefresh) {
                scheduleNavbarRefresh();
            }
        });
    }

    function initDynamicObservers() {
        const observer = createContentObserver();
        const navObserver = createNavbarObserver();
        const contentRoot = document.body || document.documentElement;
        if (contentRoot) {
            observer.observe(contentRoot, {
                childList: true,
                characterData: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['class', 'href'],
                attributeOldValue: true
            });
        }
        navObserver.observe(document.body, {
            childList: true,
            subtree: true
        });
        return { observer, navObserver };
    }

    function handlePreviewKeyNavigation(e) {
        // 输入框里的方向键用于移动光标，组合键留给浏览器/站点。
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if (isEditableKeyTarget(e.target)) return;
        if (OverlayScrollLock.isLocked()) return;
        if (hoveredGallery && !ReadingMode.overlay && !document.fullscreenElement) {
            if (e.key === 'ArrowRight') {
                e.preventDefault();
                updatePreview(hoveredGallery, 1);
            } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                updatePreview(hoveredGallery, -1);
            }
        }
    }

    function bindGlobalInteractions() {
        const refresh = debounce(refreshPreviewLayout, 40);
        previewWide.addEventListener('change', refresh);
        previewPointer.addEventListener('change', refresh);
        document.addEventListener('keydown', handlePreviewKeyNavigation);
    }

    function isUserscriptPageName(data, candidates = []) {
        return NhentaiUserscriptBridge.isPageName(
            NhentaiUserscriptBridge.getCurrentPageName(data),
            candidates
        );
    }

    function isUserscriptListPage(data = NhentaiUserscriptBridge.getData()) {
        return isUserscriptPageName(data, [
            'homepage',
            'search',
            'tagDetail',
            'favorites',
            'userFavorites',
            'profile',
            'userProfile'
        ]);
    }

    function isUserscriptDetailPage(data = NhentaiUserscriptBridge.getData()) {
        return isUserscriptPageName(data, ['galleryDetail', 'gallery']);
    }

    function debounceUserscriptRefresh(refresh) {
        const delayed = debounce((data, receivedGen) => {
            if (currentPageSession().generation === receivedGen) refresh(data);
        }, 80);
        return (data = NhentaiUserscriptBridge.getData()) => {
            const receivedGen = currentPageSession().generation;
            captureGalleryBlacklistGeneration(data, receivedGen);
            delayed(data, receivedGen);
        };
    }

    const scheduleUserscriptListRefresh = debounceUserscriptRefresh(data => {
        if (!isUserscriptListPage(data)) return;
        runUITranslation(document);
        refreshGalleryEnhancements(document, {
            translate: true,
            metaData: data
        });
    });

    const scheduleUserscriptDetailRefresh = debounceUserscriptRefresh(data => {
        if (!isUserscriptDetailPage(data)) return;
        resetTagTranslationState(document);
        runUITranslation(document);
        refreshGalleryEnhancements(document, {
            translate: true,
            metaData: data
        });
        void refreshDetailQuickBlacklistButtons(document);
        ReadingMode.refresh();
    });

    const PageScopedMounts = {
        galleryDetailUnsubscribe: null,
        galleryDataUnsubscribe: null,
        settingsUnsubscribe: null,
        favoritesUnsubscribe: null,
        profileUnsubscribe: null,
        galleriesUnsubscribe: null,
        started: false,

        async init() {
            if (this.started) return;
            this.started = true;
            await NhentaiUserscriptBridge.ready();
            this.galleryDetailUnsubscribe = NhentaiUserscriptBridge.whilePage('galleryDetail', () => {
                ReadingMode.mountGalleryDetail();
                refreshDetailQuickBlacklistButtons(document);
                scheduleUserscriptDetailRefresh();
                return () => {
                    clearDetailQuickBlacklistButtons(document);
                    ReadingMode.unmountGalleryDetail();
                };
            }) || null;

            this.settingsUnsubscribe = NhentaiUserscriptBridge.whilePage('settings', () => {
                UserSettingsBlacklistFilter.init(document);
                return () => {
                    UserSettingsBlacklistFilter.teardown(document);
                };
            }) || null;

            this.favoritesUnsubscribe = NhentaiUserscriptBridge.whilePage('favorites', () => {
                scheduleUserscriptListRefresh();
                return () => {};
            }) || null;

            this.profileUnsubscribe = NhentaiUserscriptBridge.whilePage('profile', () => {
                scheduleUserscriptListRefresh();
                return () => {};
            }) || null;

            this.galleryDataUnsubscribe = NhentaiUserscriptBridge.onGallery((gallery, data) => {
                if (!gallery || !isUserscriptDetailPage(data)) return;
                scheduleUserscriptDetailRefresh({ ...data, gallery });
            }) || null;

            this.galleriesUnsubscribe = NhentaiUserscriptBridge.onGalleries((galleries, data) => {
                if (!isUserscriptListPage(data) || !Array.isArray(galleries) || galleries.length === 0) return;
                scheduleUserscriptListRefresh({ ...data, galleries });
            }) || null;
        }
    };

    const Bootstrap = {
        runSyncPhase() {
            bindPreviewOwnership();
            initCoreUI();
            initPageMetaFeatures();
            initRouteWatcher();
            initDynamicObservers();
            bindGlobalInteractions();
            void PageScopedMounts.init();
        },

        async runAsyncPhase() {
            await initSearchAndTranslation();
        },

        async start() {
            console.log('[nHentai Pro] 正在启动...');
            await GMCompat.init();
            Config.load();
            this.runSyncPhase();
            await this.runAsyncPhase();
        }
    };

    async function main() {
        await Bootstrap.start();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main);
    else main();
})();
