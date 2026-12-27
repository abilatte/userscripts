    // 同步元数据单独提交。业务键已有各自的监听器，不能覆盖 GMCompat 的单键回调。
    const GitHubSyncState = (() => {
        const key = 'nh_github_sync_state_v1';
        const domains = GitHubSyncData.FILE_DOMAINS;
        const targetKey = (config, file) => config.repo.toLowerCase() + '|' + config[file + 'Path'];
        const enabledDomains = (config, file) => domains[file].filter(domain =>
            config['sync' + domain[0].toUpperCase() + domain.slice(1)] === true);
        const fileFor = domain => Object.keys(domains).find(file => domains[file].includes(domain));

        function emptyDomainState() {
            return { initialized: false, base: null, upsert: [], remove: [], revision: 0, needsFullPull: false };
        }

        function emptyFileState(targetKey = '') {
            return {
                targetKey, repoId: null, sha: '', etag: '', lastCheckTime: 0, lastSyncTime: 0,
                lastError: '', revision: 0, domains: {}, inFlight: null
            };
        }

        function decode(raw) {
            if (raw === undefined) {
                return {
                    schema: 1, configRevision: 0,
                    files: { blocklist: emptyFileState(), profile: emptyFileState() }
                };
            }
            // 损坏的状态不能按首次同步处理，否则可能重建用户在远端删除的文件。
            const state = JSON.parse(typeof raw === 'string' ? raw : JSON.stringify(raw));
            const record = value => value && typeof value === 'object' && !Array.isArray(value);
            const counter = value => Number.isSafeInteger(value) && value >= 0;
            if (state?.schema !== 1 || !counter(state.configRevision)) throw new Error('STORAGE');
            for (const [file, names] of Object.entries(domains)) {
                const data = state.files?.[file];
                if (!record(data) || typeof data.targetKey !== 'string' || !counter(data.revision)
                    || !record(data.domains) || typeof data.sha !== 'string' || typeof data.etag !== 'string'
                    || !counter(data.lastCheckTime) || !counter(data.lastSyncTime)
                    || (data.repoId !== null && !counter(data.repoId))
                    || (data.inFlight !== null && !record(data.inFlight))) throw new Error('STORAGE');
                for (const [name, item] of Object.entries(data.domains)) {
                    if (!names.includes(name) || !record(item) || !counter(item.revision)
                        || typeof item.initialized !== 'boolean' || (item.initialized && !record(item.base))
                        || !Array.isArray(item.upsert) || !Array.isArray(item.remove)) throw new Error('STORAGE');
                }
            }
            return state;
        }

        function load() {
            try {
                const raw = GMCompat.getValue(key);
                if (!GMCompat.hasReadError(key)) return decode(raw);
            } catch { /* 不传播底层异常或记录内容 */ }
            throw new Error('STORAGE');
        }

        // updater 在最新快照上原地编辑，可被 GMCompat 重放。返回 false 表示版本已过期。
        async function update(updater, options) {
            let accepted = false;
            const ok = await GMCompat.updateValue(key, raw => {
                const state = decode(raw);
                const next = updater(state);
                accepted = next !== false;
                if (accepted) return JSON.stringify(next?.schema === 1 ? next : state);
            }, options);
            if (!ok) throw new Error('STORAGE');
            return accepted;
        }

        function alignTarget(state, config, file) {
            const target = targetKey(config, file);
            const previous = state.files[file];
            if (previous.targetKey !== target) {
                state.files[file] = emptyFileState(target);
                // 文件路径可以改，同仓库已核实的身份不能随之丢失。
                if (previous.targetKey.startsWith(config.repo.toLowerCase() + '|')) {
                    state.files[file].repoId = previous.repoId;
                }
            }
            return state.files[file];
        }

        // 先使旧任务失效。等新配置真正提交、首次认领文件或记日志时再切换目标，
        // 否则设置键拒写会让原目标丢失基线、待删除项及仓库 ID。
        function prepareConfig(config, previous) {
            return update(state => {
                state.configRevision++;
                for (const name of Object.keys(domains)) {
                    const file = state.files[name];
                    if (!config.enabled || file.targetKey !== targetKey(config, name)) continue;
                    const active = previous.enabled ? enabledDomains(previous, name) : [];
                    for (const domain of enabledDomains(config, name)) {
                        const item = file.domains[domain];
                        if (item && !active.includes(domain)) item.needsFullPull = true;
                    }
                }
            });
        }

        function recordLocalChange(domain, config = Config.get('githubSync'), local) {
            const file = fileFor(domain);
            if (!file) return false;
            const expected = load().configRevision;
            return update(state => {
                if (state.configRevision !== expected) return false;
                const committed = Config.refreshGitHubSettings();
                if (!committed.enabled || !enabledDomains(committed, file).includes(domain)
                    || targetKey(committed, file) !== targetKey(config, file)) return false;
                const data = alignTarget(state, config, file);
                const item = data.domains[domain] ??= emptyDomainState();
                // 已落库的合并结果就是本次 PUT 的快照。等待响应期间的编辑相对它记账。
                item.revision++;
                const plan = data.inFlight?.domains[domain];
                if (!local || (plan && !plan.applied)) item.needsFullPull = true;
                else {
                    const needsFullPull = item.needsFullPull || !item.initialized || !!plan;
                    setDiff(item, journal(domain, plan?.merged ?? item.base, local, item));
                    if (needsFullPull) item.needsFullPull = true;
                }
            }, { refreshBefore: ['user_settings'] });
        }

        function journal(domain, base, local, item, applied) {
            const diff = GitHubSyncData.diff(domain, base, local);
            // PUT 结果未知时，即使远端已再次修改、只能用旧远端作三方基线，也要重放落库后的删除。
            if (applied && applied !== base) {
                const after = GitHubSyncData.diff(domain, applied, local);
                diff.remove = [...new Set([...diff.remove, ...after.remove])];
            }
            if (item && (item.upsert.length || item.remove.length)) {
                // 两次同步之间先新增再删除，基线和当前快照都可能没有这一项。
                const present = new Set(GitHubSyncData.diff(domain, null, local).upsert);
                const removed = new Set([...diff.remove, ...item.upsert, ...item.remove]);
                diff.remove = [...removed].filter(key => !present.has(key));
            }
            if (diff.remove.length) diff.changed = true;
            return diff;
        }

        function setDiff(item, diff) {
            item.upsert = diff.upsert;
            item.remove = diff.remove;
            item.needsFullPull = diff.changed && !diff.upsert.length && !diff.remove.length;
        }

        function hasPending(fileState, enabledDomains) {
            return [...enabledDomains].some(name => {
                const item = fileState.domains[name];
                return item && (item.needsFullPull || item.upsert.length || item.remove.length);
            });
        }

        return {
            key, domains, targetKey, enabledDomains, fileFor, emptyFileState, emptyDomainState,
            load, update, alignTarget, prepareConfig, recordLocalChange, journal, setDiff, hasPending
        };
    })();
