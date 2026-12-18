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
                if (typeof result?.then === 'function') capabilities.storage = 'async';
                const value = await result;
                return value === undefined ? defaultValue : value;
            } catch {
                readFailed(key);
                return defaultValue;
            }
        }

        // 同步管理器保留即时写入。异步写入与删除共用队列，单次失败不阻塞后续操作。
        function persist(key, legacy, method, ...args) {
            if (capabilities.storage === 'memory' || readErrors.has(key)) return;
            const failed = () => console.warn('[nHentai Pro] GM 写入失败', key);
            if (capabilities.storage === 'sync' && legacy) {
                try {
                    const result = legacy(key, ...args);
                    if (typeof result?.then !== 'function') return;
                    capabilities.storage = 'async';
                    writes = Promise.resolve(result).catch(failed);
                } catch {
                    failed();
                }
                return;
            }
            writes = writes.then(() => {
                if (typeof gm?.[method] === 'function') return gm[method](key, ...args);
                if (legacy) return legacy(key, ...args);
                failed();
            }).catch(failed);
        }

        return {
            capabilities,
            async init(keys = ['user_settings', 'nh_reading_mode_layout_preset_v2', 'nh_reading_mode_progress_v1']) {
                initialization ??= Promise.all(keys.map(async key => {
                    const value = await getValueAsync(key, undefined);
                    if (value !== undefined) gmValues.set(key, value);
                }));
                await initialization;
            },
            hasReadError: key => readErrors.has(key),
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
            setValue(key, value) {
                gmValues.set(key, value);
                persist(key, legacySet, 'setValue', value);
            },
            deleteValue(key) {
                gmValues.delete(key);
                persist(key, legacyDelete, 'deleteValue');
            },
            flush: () => writes,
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
