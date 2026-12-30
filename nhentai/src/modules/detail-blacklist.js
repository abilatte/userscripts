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

    // 列表、偏好词和分页共用公开的标签 ID，失败和无效响应不入缓存。
    const resolvedTagIds = new Map();
    function rememberNhentaiTagId(key, value) {
        const id = typeof value === 'string' ? Number(value) : value;
        if (!Number.isSafeInteger(id) || id <= 0) return 0;
        resolvedTagIds.set(key, id);
        if (resolvedTagIds.size > 500) resolvedTagIds.delete(resolvedTagIds.keys().next().value);
        return id;
    }

    // 共享查询，但每个调用方独立判断凭据刷新后是否仍需发送请求。
    const pendingTagIds = new Map();
    function requestNhentaiTagId(namespace, slug, beforeFetch) {
        const key = `${namespace}:${slug}`;
        if (resolvedTagIds.has(key)) return Promise.resolve(resolvedTagIds.get(key));
        const endpoint = `/api/v2/tags/${encodeURIComponent(namespace)}/${encodeURIComponent(slug)}`;
        return new Promise((resolve, reject) => {
            const caller = { beforeFetch, resolve, reject };
            const active = pendingTagIds.get(key);
            if (active) {
                if (active.sent) beforeFetch?.();
                active.callers.add(caller);
                return;
            }
            const flight = { sent: false, callers: new Set([caller]) };
            pendingTagIds.set(key, flight);
            fetchSharedTagId(key, endpoint, flight);
        });
    }

    async function fetchSharedTagId(key, endpoint, flight) {
        const beforeFetch = () => {
            for (const caller of flight.callers) {
                try {
                    caller.beforeFetch?.();
                } catch (error) {
                    flight.callers.delete(caller);
                    caller.reject(error);
                }
            }
            if (!flight.callers.size) {
                pendingTagIds.delete(key);
                throw new Error('No active tag lookup callers');
            }
            flight.sent = true;
        };
        try {
            const data = await requestNhentaiApiJson(endpoint, { method: 'GET', beforeFetch });
            const id = rememberNhentaiTagId(key, data?.id ?? data?.result?.id ?? data?.data?.id);
            for (const caller of flight.callers) caller.resolve(id);
        } catch (error) {
            for (const caller of flight.callers) caller.reject(error);
        } finally {
            if (pendingTagIds.get(key) === flight) pendingTagIds.delete(key);
        }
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

    // 收藏页的默认排序是最近收藏。站点会在下一页链接中省略它，搜索页的 date 在这里返回 400。
    function privateFavoritesSort(sort) {
        return ['newest', 'oldest', 'popular'].includes(sort) ? sort : 'favorited';
    }

    function privateFavoritesEndpoint({ page, query, sort }) {
        const params = [];
        if (query) params.push('q=' + encodeURIComponent(query));
        const order = privateFavoritesSort(sort);
        if (order !== 'favorited') params.push('sort=' + order);
        params.push('page=' + page);
        return '/api/v2/favorites?' + params.join('&');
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

        if (button.dataset.blacklisted !== 'true' && typeof window.confirm === 'function'
            && !window.confirm(getUIText('quick_blacklist_confirm').replace('{tag}', button.dataset.tagName || String(tagId)))) return;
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
