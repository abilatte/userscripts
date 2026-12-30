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
        const pendingResume = new Map();
        let resumeTimer;

        // iOS 恢复一次常同时发出 focus 和 visibilitychange。只合并被动刷新，
        // 保留独立记录的回调、凭据校验及用户主动读写的即时性。
        function refreshOnResume(keys) {
            if (typeof Startup === 'undefined' || !Startup.deferHidden || keys.some(isCredential)) {
                return refreshValues(keys);
            }
            if (document.hidden) return;
            pendingResume.set(keys[0], keys);
            clearTimeout(resumeTimer);
            resumeTimer = setTimeout(() => {
                const groups = Array.from(pendingResume.values());
                pendingResume.clear();
                if (!document.hidden) {
                    for (const group of groups) void refreshValues(group);
                }
            }, 90);
        }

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
                    const registration = typeof GM_addValueChangeListener === 'function'
                        ? GM_addValueChangeListener(key, listener) : gm?.addValueChangeListener?.(key, listener);
                    Promise.resolve(registration).catch(() => {});
                } catch {
                    // 部分管理器仅支持主动读取。
                }
            }
            const refresh = () => refreshOnResume(keys);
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
        const isCredential = key => key.startsWith('nh_api_credentials') || key === 'nh_github_sync_token_v1';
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
            get failedReadCount() { return readErrors.size; },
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
            registerMenuCommand(label, callback, unavailable) {
                if (!capabilities.menuCommand) return false;
                const failed = () => {
                    if (!capabilities.menuCommand) return;
                    capabilities.menuCommand = false;
                    console.warn('[nHentai Pro] 扩展菜单注册失败，使用页面内设置入口');
                    unavailable?.();
                };
                try {
                    const result = GM_registerMenuCommand(label, callback);
                    if (typeof result?.then === 'function') Promise.resolve(result).catch(failed);
                    return true;
                } catch {
                    failed();
                    return false;
                }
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
