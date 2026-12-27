    const GitHubSync = (() => {
        const State = GitHubSyncState;
        const TOKEN_KEY = 'nh_github_sync_token_v1';
        const liveKeys = [State.key, TOKEN_KEY, 'user_settings'];
        const FILES = ['blocklist', 'profile'];
        const ERRORS = new Set([
            'NOT_PRIVATE', '401', '403', '404', 'REMOTE_MISSING', '409', '422', 'INVALID_REMOTE',
            'CAPACITY_EXCEEDED', 'SECRET_LEAK_BLOCKED', 'INVALID_CONFIG', 'NO_TOKEN',
            'NETWORK', 'TIMEOUT', 'STORAGE'
        ]);
        const listeners = new Set();
        const controllers = new Set();
        const scheduled = new Set();
        const timeoutMs = 30000;
        const pullInterval = 120_000;
        let generation = 0, retryAfter = 0;
        let changes = Promise.resolve(), queue = Promise.resolve();
        let started = false, destroyed = false, activeFiles = [], pushTimer, pullTask, unbindLocal;
        // 文件的常规错误保存在 State 内。只有连错误状态都无法提交时才需要本页记录。
        const storageErrors = new Set();

        function fail(code) {
            throw new Error(code);
        }

        function errorCode(error, fallback = 'STORAGE') {
            const code = error?.errorCode ?? error?.code ?? error?.message;
            return ERRORS.has(code) ? code : fallback;
        }

        const invalid = () => ({ ok: false, errorCode: 'INVALID_CONFIG' });
        const trim = value => typeof value === 'string' ? value.trim() : '';
        const sameSyncConfig = (current, expected) => Object.keys(DEFAULT_CONFIG.githubSync)
            .every(key => current[key] === expected[key]);

        function validateRepo(repo) {
            return validGitHubRepo(trim(repo)) ? { ok: true } : invalid();
        }

        function validatePaths(blocklistPath, profilePath) {
            const a = trim(blocklistPath), b = trim(profilePath);
            return a !== b && validGitHubPath(a) && validGitHubPath(b) ? { ok: true } : invalid();
        }

        function readToken() {
            const token = GMCompat.getValue(TOKEN_KEY, '');
            if (GMCompat.hasReadError(TOKEN_KEY) || typeof token !== 'string' || /[\r\n]/.test(token)) fail('STORAGE');
            return token.trim();
        }

        function getTokenState() {
            try {
                return { configured: !!readToken(), readError: false };
            } catch {
                return { configured: false, readError: true };
            }
        }

        function assertNoSecret(text, token) {
            if (/(?:gh[pous]|github_pat)_/i.test(text)) fail('SECRET_LEAK_BLOCKED');
            for (const secret of [token, Config.get('apiKey')]) {
                if (secret && (text.includes(secret) || text.includes(JSON.stringify(secret).slice(1, -1)))) {
                    fail('SECRET_LEAK_BLOCKED');
                }
            }
        }

        function emit() {
            if (destroyed || !listeners.size) return;
            const status = getStatus();
            for (const listener of listeners) {
                try { listener(status); } catch { /* 单个面板不能中断同步 */ }
            }
        }

        function subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        }

        function cancel(clearScheduled = false) {
            generation++;
            if (clearScheduled) {
                clearTimeout(pushTimer);
                scheduled.clear();
            }
            for (const controller of controllers) controller.abort();
        }

        // 配置与凭据操作可以中断正在等待网络的同步，不排在同步队列尾部。
        function change(operation, clearScheduled = false) {
            cancel(clearScheduled);
            changes = changes.then(async () => {
                try {
                    await operation();
                    storageErrors.clear();
                    return { ok: true };
                } catch (error) {
                    const code = errorCode(error);
                    if (code === 'STORAGE') for (const name of FILES) storageErrors.add(name);
                    return { ok: false, errorCode: code };
                } finally {
                    emit();
                }
            });
            return changes;
        }

        function writeToken(token) {
            return change(async () => {
                if (GMCompat.capabilities.storage === 'memory') fail('STORAGE');
                let ok;
                try {
                    // 仅在管理器没有删除能力时写空串。拒写或失去租约不能触发第二次盲写。
                    const canDelete = typeof GM_deleteValue === 'function'
                        || (typeof GM !== 'undefined' && typeof GM?.deleteValue === 'function');
                    ok = !token && canDelete && typeof GMCompat.deleteValue === 'function'
                        ? await GMCompat.deleteValue(TOKEN_KEY) : await GMCompat.setValue(TOKEN_KEY, token);
                } finally {
                    // GM4 的 setValue 会预写缓存，拒写时也要恢复真实的已提交值。
                    await GMCompat.refreshValues([TOKEN_KEY]);
                }
                if (!ok || readToken() !== token) fail('STORAGE');
                await State.update(state => { state.configRevision++; });
            }, !token);
        }

        async function saveToken(value) {
            const token = trim(value);
            if (!token) return { ok: false, errorCode: 'NO_TOKEN' };
            if (/[\r\n]/.test(token)) return invalid();
            return writeToken(token);
        }

        function clearToken() {
            return writeToken('');
        }

        async function saveConfig(partial) {
            if (!partial || typeof partial !== 'object' || Array.isArray(partial)) return invalid();
            return change(async () => {
                await GMCompat.refreshValues(['user_settings', TOKEN_KEY]);
                const previous = Config.refreshGitHubSettings();
                const options = { ...previous, ...partial };
                if (typeof options.repo !== 'string' || ((options.enabled || options.repo.trim()) && !validateRepo(options.repo).ok)
                    || !validatePaths(options.blocklistPath, options.profilePath).ok) fail('INVALID_CONFIG');
                const config = normalizeGitHubSync(options);
                assertNoSecret([config.repo, config.blocklistPath, config.profilePath].join('\n'), readToken());
                // enabled 是自动同步的开关。状态键提交成功后才允许其他页面看见新配置。
                await State.prepareConfig(config, previous);
                const draft = new Map();
                try {
                    if (!await Config.setMany({ githubSync: config }, draft)) fail('STORAGE');
                } catch {
                    Config.rollbackDraft(draft);
                    fail('STORAGE');
                }
            });
        }

        function header(response, key) {
            const headers = response.responseHeaders;
            if (typeof headers?.get === 'function') return headers.get(key) || '';
            const line = String(headers || '').split(/\r?\n/).find(item => item.toLowerCase().startsWith(key + ':'));
            return line ? line.slice(key.length + 1).trim() : '';
        }

        function rememberRateLimit(response) {
            const value = header(response, 'retry-after');
            const until = /^\d+$/.test(value) ? Date.now() + Number(value) * 1000 : Date.parse(value);
            if (Number.isFinite(until)) retryAfter = Math.max(retryAfter, until);
        }

        // 只向固定 API 主机发请求。超时、取消、GM 回调和迟到的响应共享一个终态。
        function request(context, endpoint = '', { etag, body } = {}) {
            const { repo, token, signal } = context;
            if (signal.aborted) fail('INVALID_CONFIG');
            if (Date.now() < retryAfter) fail('403');
            const url = 'https://api.github.com/repos/' + repo + endpoint;
            const headers = {
                Authorization: 'Bearer ' + token,
                Accept: endpoint.startsWith('/contents/') && !body
                    ? 'application/vnd.github.object+json' : 'application/vnd.github+json'
            };
            if (etag) headers['If-None-Match'] = etag;
            if (body) headers['Content-Type'] = 'application/json';
            return new Promise((resolve, reject) => {
                let handle, timer, settled = false;
                function finish(error, response, abort = false) {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    signal.removeEventListener('abort', cancelRequest);
                    if (error) reject(new Error(error));
                    else resolve(response);
                    if (abort) {
                        try { handle?.abort?.(); } catch { /* 请求已结算 */ }
                    }
                }
                const cancelRequest = () => finish('INVALID_CONFIG', null, true);
                const timeout = () => finish('TIMEOUT', null, true);
                signal.addEventListener('abort', cancelRequest, { once: true });
                timer = setTimeout(timeout, timeoutMs);
                try {
                    handle = GMCompat.xmlhttpRequest({
                        url, method: body ? 'PUT' : 'GET', headers, data: body,
                        anonymous: true, nocache: true, redirect: 'error', timeout: timeoutMs,
                        onload(response) {
                            if (settled) return;
                            if (!response || (response.finalUrl && response.finalUrl !== url)) return finish('NETWORK');
                            if (response.status === 403 || response.status === 429) {
                                rememberRateLimit(response);
                                return finish('403');
                            }
                            finish(null, response);
                        },
                        onerror: () => finish('NETWORK'), onabort: () => finish('NETWORK'), ontimeout: timeout
                    });
                } catch { finish('NETWORK'); }
            });
        }

        function json(response, statuses = [200]) {
            if (!statuses.includes(response.status)) {
                if ([401, 403, 404, 409, 422].includes(response.status)) fail(String(response.status));
                fail('NETWORK');
            }
            try {
                return typeof response.responseText === 'string' ? JSON.parse(response.responseText) : response.response;
            } catch { fail('INVALID_REMOTE'); }
        }

        async function verifyRepo(context, expectedId) {
            const data = json(await request(context));
            if (data?.private !== true || !Number.isSafeInteger(data.id) || data.id <= 0 || typeof data.full_name !== 'string'
                || data.full_name.toLowerCase() !== context.repo.toLowerCase()
                || (data.visibility && data.visibility !== 'private')
                || (expectedId != null && expectedId !== data.id)) fail('NOT_PRIVATE');
            return { ok: true, private: true, fullName: data.full_name, repoId: data.id };
        }

        // 仓库名可被复用。测试连接和两份文件的同步都必须核对同一份已确认的仓库 ID。
        function pinnedRepoId(state, repo) {
            const prefix = repo.toLowerCase() + '|';
            return Object.values(state.files).find(file => file.repoId && file.targetKey.startsWith(prefix))?.repoId;
        }

        async function testConnection({ repo = Config.get('githubSync').repo, token } = {}) {
            if (!validateRepo(repo).ok) return { ...invalid(), private: false };
            const controller = new AbortController();
            controllers.add(controller);
            try {
                const supplied = trim(token);
                await GMCompat.refreshValues(supplied ? [State.key] : [State.key, TOKEN_KEY]);
                const secret = supplied || readToken();
                if (!secret) fail('NO_TOKEN');
                if (/[\r\n]/.test(secret)) fail('INVALID_CONFIG');
                assertNoSecret(repo, secret);
                const target = repo.trim();
                return await verifyRepo({ repo: target, token: secret, signal: controller.signal },
                    pinnedRepoId(State.load(), target));
            } catch (error) {
                return { ok: false, private: false, errorCode: errorCode(error, 'NETWORK') };
            } finally {
                controllers.delete(controller);
            }
        }

        function encode(text) {
            const bytes = new TextEncoder().encode(text);
            let binary = '';
            for (let i = 0; i < bytes.length; i += 0x4000) {
                binary += String.fromCharCode(...bytes.subarray(i, i + 0x4000));
            }
            return btoa(binary);
        }

        function decode(blob) {
            if (blob.encoding !== 'base64' || typeof blob.content !== 'string') fail('INVALID_REMOTE');
            try {
                // GitHub 会给 Base64 换行。atob 也接受缺失填充及非规范尾位，不能把它们当成完整文件。
                const content = blob.content.replace(/\r?\n/g, '');
                const binary = atob(content);
                if (btoa(binary) !== content) fail('INVALID_REMOTE');
                const bytes = new Uint8Array(binary.length);
                for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
                return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            } catch { fail('INVALID_REMOTE'); }
        }

        const validSha = value => typeof value === 'string' && /^[\w-]+$/.test(value);

        async function download(context, file, etag) {
            const response = await request(context, context.endpoint, { etag });
            if (response.status === 304 && etag) return { unchanged: true };
            if (response.status === 404) {
                if (file.sha || file.inFlight?.sha || Object.values(file.domains).some(d => d.initialized)) {
                    fail('REMOTE_MISSING');
                }
                return { missing: true, sha: '', etag: '' };
            }
            const data = json(response);
            if (data?.type !== 'file' || !validSha(data.sha) || data.submodule_git_url) fail('INVALID_REMOTE');
            assertNoSecret(data.sha, context.token);
            let blob = data;
            if (data.size > 1024 * 1024 || data.encoding === 'none') {
                blob = json(await request(context, '/git/blobs/' + data.sha));
                if (blob?.sha !== data.sha) fail('INVALID_REMOTE');
            }
            return { sha: data.sha, etag: header(response, 'etag'), text: decode(blob) };
        }

        function missingSha(response) {
            if (response.status !== 422) return false;
            try {
                const data = json(response, [422]);
                return (/\bsha\b/i.test(data.message) && /supplied|missing|required|provide/i.test(data.message))
                    || data.errors?.some(item => item.field === 'sha' && /missing|required/.test(item.code));
            } catch { return false; }
        }

        async function upload(context, sha, text, round) {
            const body = JSON.stringify({
                message: 'Update nhentai Pro sync data', content: encode(text), ...(sha ? { sha } : {})
            });
            await checkCurrent(context);
            await verifyRepo(context, context.repoId);
            await checkCurrent(context);
            assertNoSecret(text, context.token);
            const response = await request(context, context.endpoint, { body });
            if (round < 2 && (response.status === 409 || (!sha && missingSha(response)))) return null;
            const next = json(response, [200, 201])?.content?.sha;
            if (!validSha(next)) fail('INVALID_REMOTE');
            return next;
        }

        async function readLocal(domains) {
            return Object.fromEntries(await Promise.all(domains.map(async domain =>
                [domain, await GitHubSyncData.snapshot(domain)])));
        }

        async function mergeDomain(domain, file, local, remote) {
            const item = file.domains[domain];
            let base = item?.base, applied;
            const previous = file.inFlight?.domains[domain];
            if (previous && (previous.applied || !GitHubSyncData.diff(domain, previous.merged, local).changed)) {
                applied = previous.merged;
                // 远端可以在 PUT 后继续追加。若仍缺少上传项或墓碑，保留旧远端基线，
                // 防止将 409 或未送达的 PUT 中的本地新增误判为远端删除。
                const tombstones = new Map(remote?.removed?.map(item => [item.hash, item.deletedAt]));
                const uploaded = remote && !GitHubSyncData.diff(domain, remote, applied).upsert.length
                    && (applied.removed ?? []).every(item => tombstones.get(item.hash) >= item.deletedAt);
                base = uploaded ? applied : previous.remote;
            }
            const journal = State.journal(domain, base, local, item, applied);
            const result = await GitHubSyncData.merge(domain, base, local, remote, journal);
            if (result.errorCode) fail(result.errorCode);
            return result;
        }

        async function settle(context, uploaded, sha, etag) {
            // 网络等待期间发生的本地编辑，必须相对于本轮真正上传的内容重新计算。
            const seen = await checkCurrent(context);
            const local = await readLocal(context.domains);
            const changes = {};
            for (const domain of context.domains) {
                changes[domain] = GitHubSyncData.diff(domain, uploaded[domain], local[domain]);
            }
            let pending;
            await commit(context, file => {
                for (const domain of context.domains) {
                    const revision = seen.domains[domain]?.revision ?? 0;
                    const item = file.domains[domain] ??= State.emptyDomainState();
                    item.base = uploaded[domain];
                    item.initialized = true;
                    State.setDiff(item, changes[domain]);
                    if (item.revision !== revision) item.needsFullPull = true;
                }
                // 同一个 profile 的 ETag 已经前移，未勾选域恢复启用后需要一次完整读取。
                for (const [domain, item] of Object.entries(file.domains)) {
                    if (file.sha !== sha && !context.domains.includes(domain)) item.needsFullPull = true;
                }
                file.inFlight = null;
                file.sha = sha;
                file.etag = etag;
                file.lastSyncTime = file.lastCheckTime = Date.now();
                file.lastError = '';
                pending = State.hasPending(file, context.domains);
            });
            context.planId = undefined;
            if (pending && !context.signal.aborted) schedule(context.name);
        }

        async function syncFile(context, force) {
            const { name, domains } = context;
            for (let round = 0; round < 3; round++) {
                const file = await checkCurrent(context);
                const conditional = !force && !round && file.sha && !file.inFlight
                    && domains.every(domain => file.domains[domain]?.initialized)
                    && !State.hasPending(file, domains);
                let remote = await download(context, file, conditional ? file.etag : '');
                const local = await readLocal(domains);
                if (remote.unchanged) {
                    if (domains.every(domain => !GitHubSyncData.diff(domain, file.domains[domain].base, local[domain]).changed)) {
                        await commit(context, data => {
                            data.lastCheckTime = Date.now();
                            data.lastError = '';
                        });
                        return;
                    }
                    // 未收到通知的编辑也要推送。304 没有未勾选的域，写入前必须重新取得整个文件。
                    remote = await download(context, file, '');
                }

                const original = remote.missing ? {} : GitHubSyncData.validate(name, remote.text);
                const next = JSON.parse(JSON.stringify(original));
                const plan = { runId: context.runId, sha: remote.sha, domains: {} };
                const apply = [];
                let changed = remote.missing;
                for (const domain of State.domains[name]) {
                    if (!domains.includes(domain)) {
                        // 创建时用数据模块的空域，绝不读取未授权的本地数据。
                        if (remote.missing) next[domain] = (await GitHubSyncData.merge(domain, null, null, null)).merged;
                        continue;
                    }
                    const before = local[domain];
                    const { merged, changedLocal, changedRemote } = await mergeDomain(domain, file, before, original[domain]);
                    if (changedRemote) changed = true;
                    if (changedLocal) apply.push(domain);
                    next[domain] = merged;
                    plan.domains[domain] = { applied: !changedLocal, merged, remote: original[domain] ?? null };
                }
                const text = GitHubSyncData.serialize(name, next, domains);
                assertNoSecret(text, context.token);
                if (changed || apply.length) {
                    // 先记恢复计划，再落业务键。冲突重试和崩溃重启都不能把远端刚带来的条目当成本地新增。
                    assertNoSecret(JSON.stringify(plan), context.token);
                    await commit(context, data => { data.inFlight = plan; });
                    context.planId = plan.runId;
                    for (const domain of apply) {
                        await checkCurrent(context);
                        await GitHubSyncData.applyRemote(domain, next[domain], {
                            refreshBefore: liveKeys, shouldApply: () => !!currentFile(context)
                        });
                        await commit(context, data => { data.inFlight.domains[domain].applied = true; });
                    }
                }
                let sha = remote.sha;
                if (changed) {
                    sha = await upload(context, remote.sha, text, round);
                    if (!sha) continue;
                }
                return settle(context, next, sha, changed ? '' : remote.etag);
            }
        }

        function current(context, state) {
            const file = state.files[context.name];
            return !context.signal.aborted && context.configRevision === state.configRevision
                && context.targetKey === file.targetKey && context.fileRevision === file.revision
                && context.planId === file.inFlight?.runId;
        }

        // GM4 由事务的 refreshBefore 在取锁后重读，同步 GM 在此直接读取已提交值。
        function currentFile(context) {
            if (context.signal.aborted) return;
            const config = Config.refreshGitHubSettings();
            const state = State.load();
            if (!config.enabled || !sameSyncConfig(config, context.options)
                || !current(context, state) || context.token !== readToken()) return;
            return state.files[context.name];
        }

        async function checkCurrent(context) {
            if (context.signal.aborted) fail('INVALID_CONFIG');
            await GMCompat.refreshValues(liveKeys);
            return currentFile(context) ?? fail('INVALID_CONFIG');
        }

        async function commit(context, edit) {
            const accepted = await State.update(state => {
                if (!current(context, state)) return false;
                edit(state.files[context.name]);
            });
            if (!accepted) fail('INVALID_CONFIG');
        }

        // 只在认领文件时增加文件版本。PUT 期间的本地修改只增加域版本，结算时仍可重算差异。
        async function claim(config, names, snapshot, token, signal) {
            const contexts = [];
            const runId = globalThis.crypto?.randomUUID?.() ?? Date.now() + '-' + Math.random();
            const accepted = await State.update(state => {
                if (signal.aborted || snapshot.configRevision !== state.configRevision) return false;
                contexts.length = 0;
                const pinned = pinnedRepoId(state, config.repo);
                for (const name of names) {
                    const file = State.alignTarget(state, config, name);
                    const path = config[name + 'Path'].split('/').map(encodeURIComponent).join('/');
                    contexts.push({
                        name, runId, signal, token, repo: config.repo, repoId: file.repoId ?? pinned,
                        options: { ...config }, domains: State.enabledDomains(config, name),
                        endpoint: '/contents/' + path, targetKey: file.targetKey, planId: file.inFlight?.runId,
                        configRevision: state.configRevision, fileRevision: ++file.revision
                    });
                }
            });
            if (!accepted) fail('INVALID_CONFIG');
            return contexts;
        }

        async function synchronize(contexts, force) {
            let firstError = '';
            let repo;
            for (const context of contexts) {
                try {
                    await checkCurrent(context);
                    repo ??= await verifyRepo(context, context.repoId);
                    if (!repo.repoId || (context.repoId && context.repoId !== repo.repoId)) fail('NOT_PRIVATE');
                    context.repoId = repo.repoId;
                    await commit(context, file => { file.repoId = repo.repoId; });
                    await syncFile(context, force);
                    storageErrors.delete(context.name);
                } catch (error) {
                    const code = errorCode(error);
                    if (context.signal.aborted || code === 'INVALID_CONFIG') return invalid();
                    try {
                        await commit(context, file => {
                            file.lastCheckTime = Date.now();
                            file.lastError = code;
                        });
                        storageErrors.delete(context.name);
                    } catch (writeError) {
                        const errorCodeOnWrite = errorCode(writeError);
                        if (errorCodeOnWrite === 'STORAGE') storageErrors.add(context.name);
                        return { ok: false, errorCode: errorCodeOnWrite };
                    }
                    firstError ||= code;
                    if (!repo || ['NOT_PRIVATE', '401', '403', 'STORAGE'].includes(code)) break;
                }
            }
            return firstError ? { ok: false, errorCode: firstError } : { ok: true };
        }

        async function execute({ force, pushOnly, files, smart, expectedConfig }, signal) {
            await GMCompat.refreshValues(liveKeys);
            if (signal.aborted) return invalid();
            const config = Config.refreshGitHubSettings();
            if (expectedConfig && !sameSyncConfig(config, expectedConfig)) return invalid();
            const state = State.load();
            const names = FILES.filter(name => {
                const domains = State.enabledDomains(config, name);
                if (!files.includes(name) || !domains.length || (smart && scheduled.has(name))) return false;
                const file = state.files[name];
                const sameTarget = file.targetKey === State.targetKey(config, name);
                const pending = sameTarget && (file.inFlight || State.hasPending(file, domains));
                if (pushOnly && !pending) return false;
                return !smart || pending || !sameTarget
                    || domains.some(domain => !file.domains[domain]?.initialized)
                    || Date.now() - file.lastCheckTime >= pullInterval;
            });
            if (!config.enabled || !names.length) return { ok: true };
            const token = readToken();
            if (!token) return smart ? { ok: true } : { ok: false, errorCode: 'NO_TOKEN' };
            if (!validateRepo(config.repo).ok || !validatePaths(config.blocklistPath, config.profilePath).ok) return invalid();
            assertNoSecret([config.repo, config.blocklistPath, config.profilePath].join('\n'), token);
            const contexts = await claim(config, names, state, token, signal);
            activeFiles = names;
            emit();
            return synchronize(contexts, force);
        }

        // 无 Web Locks 时，页内按顺序执行，跨页由 GM 读改写中的版本检查和 GitHub sha 兜底。
        function run({ force = false, pushOnly = false, files = FILES, smart = false, expectedConfig } = {}) {
            const version = generation;
            const options = {
                force, pushOnly, files: Array.isArray(files) ? [...files] : [], smart,
                expectedConfig: expectedConfig && { ...expectedConfig }
            };
            queue = queue.then(async () => {
                await changes;
                if (destroyed || version !== generation) return invalid();
                const controller = new AbortController();
                controllers.add(controller);
                const task = () => execute(options, controller.signal);
                try {
                    const locks = globalThis.navigator?.locks;
                    let result;
                    if (typeof locks?.request !== 'function') result = await task();
                    else if (typeof LockManager !== 'undefined' && locks instanceof LockManager) {
                        result = await locks.request('nh-pro:github-sync', { signal: controller.signal }, task);
                    } else result = await locks.request('nh-pro:github-sync', task);
                    return result;
                } catch (error) {
                    const code = controller.signal.aborted ? 'INVALID_CONFIG' : errorCode(error);
                    if (code === 'STORAGE') for (const name of options.files) storageErrors.add(name);
                    return { ok: false, errorCode: code };
                } finally {
                    controllers.delete(controller);
                    activeFiles = [];
                    emit();
                }
            });
            return queue;
        }

        function schedule(name) {
            if (destroyed) return;
            scheduled.add(name);
            clearTimeout(pushTimer);
            const delay = Math.max(30_000, retryAfter - Date.now());
            pushTimer = setTimeout(() => {
                const files = [...scheduled];
                scheduled.clear();
                void run({ files, pushOnly: true });
            }, delay);
        }

        async function notifyLocalChange(domain) {
            const name = State.fileFor(domain);
            const config = Config.get('githubSync');
            if (destroyed || !name || !config.enabled || !getTokenState().configured
                || !State.enabledDomains(config, name).includes(domain)) return;
            const version = generation;
            try {
                let local;
                try {
                    const snapshot = await GitHubSyncData.snapshot(domain);
                    // 搜索词和别名本身也可能是变更身份，不能把凭据复制到状态日志。
                    assertNoSecret(JSON.stringify(snapshot), readToken());
                    local = snapshot;
                } catch { /* 只记待重读标志 */ }
                if (version !== generation) return;
                if (await State.recordLocalChange(domain, config, local) && version === generation) schedule(name);
            } catch { storageErrors.add(name); }
            emit();
        }

        function getStatus(file) {
            const config = Config.get('githubSync');
            const token = getTokenState();
            let state;
            try { state = State.load(); } catch { /* 仅读取失败标志，不能返回损坏的数据 */ }
            const files = {};
            for (const name of FILES) {
                const stored = state?.files[name];
                const data = stored?.targetKey === State.targetKey(config, name) ? stored : null;
                const domains = State.enabledDomains(config, name);
                let pendingCount = 0;
                for (const domain of domains) {
                    const item = data?.domains[domain];
                    if (item) pendingCount += (item.upsert.length + item.remove.length) || Number(!!item.needsFullPull);
                }
                files[name] = {
                    enabled: config.enabled && !!domains.length, busy: activeFiles.includes(name), pendingCount,
                    lastSyncTime: data?.lastSyncTime || 0, lastCheckTime: data?.lastCheckTime || 0,
                    lastError: storageErrors.has(name) ? 'STORAGE' : ERRORS.has(data?.lastError) ? data.lastError : ''
                };
            }
            const selected = FILES.includes(file) ? [files[file]] : Object.values(files);
            return {
                enabled: FILES.includes(file) ? files[file].enabled : config.enabled,
                configured: token.configured, busy: selected.some(item => item.busy), files,
                pendingCount: selected.reduce((count, item) => count + item.pendingCount, 0),
                lastSyncTime: Math.max(...selected.map(item => item.lastSyncTime)),
                lastCheckTime: Math.max(...selected.map(item => item.lastCheckTime)),
                lastError: token.readError || !state ? 'STORAGE'
                    : selected.find(item => item.lastError && (FILES.includes(file) || item.enabled))?.lastError || ''
            };
        }

        function smartPull() {
            if (destroyed || globalThis.document?.hidden) return;
            if (!pullTask) {
                const task = run({ smart: true });
                pullTask = task;
                task.finally(() => { if (pullTask === task) pullTask = null; });
            }
            return pullTask;
        }

        async function init(unbind) {
            if (started) {
                unbind?.();
                return pullTask;
            }
            started = true;
            destroyed = false;
            unbindLocal = unbind ?? GitHubSyncData.bindLocalChanges(notifyLocalChange);
            window.addEventListener('focus', smartPull);
            globalThis.document?.addEventListener?.('visibilitychange', smartPull);
            if (globalThis.document?.hidden) {
                await GMCompat.refreshValues([State.key, TOKEN_KEY]);
                emit();
            } else return smartPull();
        }

        function destroy() {
            destroyed = true;
            started = false;
            pullTask = null;
            cancel(true);
            unbindLocal?.();
            unbindLocal = null;
            listeners.clear();
            window.removeEventListener?.('focus', smartPull);
            globalThis.document?.removeEventListener?.('visibilitychange', smartPull);
        }

        return {
            init, hasToken: getTokenState, getTokenState, saveToken, clearToken, saveConfig,
            validateRepo, validatePaths, testConnection, notifyLocalChange, run, getStatus, subscribe, destroy
        };
    })();
