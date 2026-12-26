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
        const match = document.cookie.match(/(?:^|; )access_token=([^;]*)/);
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

    function buildNhentaiApiHeaders(endpoint, options = {}) {
        const token = readAccessTokenCookie();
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

    // 超时覆盖响应体解析。即使 fetch 实现忽略 abort，也要让调用方结束等待。
    async function fetchNhentaiJson(endpoint, options = {}) {
        const { timeoutMs = 15000, signal, ...init } = options;
        const controller = new AbortController();
        const abort = () => controller.abort();
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
        let timer;
        try {
            const request = async () => {
                if (isNhentaiApiV2Endpoint(endpoint)) await Config.refreshCredentials?.();
                const response = await fetch(endpoint, {
                    credentials: 'same-origin', ...init,
                    headers: buildNhentaiApiHeaders(endpoint, init),
                    signal: controller.signal
                });
                let payload = null;
                try {
                    payload = await response.json();
                } catch (error) {
                    if (controller.signal.aborted) throw error;
                }
                return { response, payload };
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
        const { response, payload } = await fetchNhentaiJson(endpoint, options);
        // 登录失效时可能被重定向到 200 HTML，不能当作已完成的收藏或黑名单操作。
        const html = response.headers?.get('Content-Type')?.includes('text/html');
        if (!response.ok || html) {
            const message = payload?.detail || payload?.error || `${response.status} ${response.statusText}`.trim();
            const error = new Error(message || 'Request failed');
            error.status = response.ok && html && response.redirected ? 401 : response.status;
            error.headers = response.headers;
            throw error;
        }
        return payload;
    }

    function getApiFailureText(action, status) {
        if (status === 401 || status === 403) return getUIText(action + '_auth');
        if (status === 429) return getUIText(action + '_limited');
        return getUIText(action + '_error');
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

    async function updateQuickBlacklist(tagId, shouldBlacklist) {
        const normalizedId = Number(tagId);
        if (!Number.isFinite(normalizedId) || normalizedId <= 0) {
            throw new Error('Invalid tag id');
        }

        const payload = await requestNhentaiApiJson(API_ENDPOINTS.blacklist, {
            method: 'POST',
            body: JSON.stringify({
                added: shouldBlacklist ? [normalizedId] : [],
                removed: shouldBlacklist ? [] : [normalizedId]
            })
        });

        SiteBlacklist.applyDiff(
            shouldBlacklist ? [normalizedId] : [],
            shouldBlacklist ? [] : [normalizedId]
        );
        SiteBlacklist.apply(document);
        refreshRenderedQuickBlacklistButtons(document);
        return payload;
    }

    function showQuickBlacklistUndo(tagId, name, blocked) {
        const id = 'nh-blacklist-undo-' + tagId;
        document.getElementById(id)?.remove();
        const message = getUIText(blocked ? 'quick_blacklist_added' : 'quick_blacklist_removed');
        const toast = showToast(message.replace('{tag}', () => name), { duration: 5000 });
        if (!toast) return;
        toast.id = id;
        const undo = document.createElement('button');
        undo.type = 'button';
        undo.className = 'nh-blacklist-undo';
        undo.textContent = getUIText('quick_blacklist_undo');
        undo.onclick = () => {
            if (!toast.isConnected || DetailQuickBlacklistState.pendingTagIds.has(tagId)) return;
            toast.remove();
            // 只反转这一项，不覆盖其余标签，也不反转之后已经被其他操作修改的状态。
            if (SiteBlacklist.tagSet.has(tagId) !== blocked || !isUserLoggedIn()) return;
            return performQuickBlacklistChange(tagId, !blocked);
        };
        toast.appendChild(undo);
    }

    function handleQuickBlacklistToggle(event) {
        event.preventDefault();
        event.stopPropagation();

        const button = event.currentTarget;
        const tagId = Number(button?.dataset?.tagId || 0);
        if (!tagId || DetailQuickBlacklistState.pendingTagIds.has(tagId)) return;

        return performQuickBlacklistChange(tagId, button.dataset.blacklisted !== 'true', button.dataset.tagName || String(tagId));
    }

    async function performQuickBlacklistChange(tagId, shouldBlacklist, name) {
        DetailQuickBlacklistState.pendingTagIds.add(tagId);
        refreshRenderedQuickBlacklistButtons(document);

        try {
            await updateQuickBlacklist(tagId, shouldBlacklist);
            if (name) showQuickBlacklistUndo(tagId, name, shouldBlacklist);
        } catch (error) {
            console.error('[nHentai Pro] Failed to update quick blacklist:', error);
            showToast(getApiFailureText('quick_blacklist', error.status), { type: 'error' });
        } finally {
            DetailQuickBlacklistState.pendingTagIds.delete(tagId);
            refreshRenderedQuickBlacklistButtons(document);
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
        button.dataset.tagType = tag.type || '';
        button.dataset.tagName = tag.name || link.textContent?.trim() || String(tag.id);
        renderQuickBlacklistButton(button, tag.id);
        return button;
    }

    async function refreshDetailQuickBlacklistButtons(context = document) {
        const galleryId = getCurrentGalleryIdFromLocation();
        if (!galleryId || !Config.get('enableDetailQuickBlacklist') || !isUserLoggedIn()
            || !queryAll(context, '#tags .tag-container').length) return clearDetailQuickBlacklistButtons(context);
        await SiteBlacklist.sync();
        if (galleryId !== getCurrentGalleryIdFromLocation()) return;
        const meta = await getDetailBlacklistMeta(galleryId);
        if (galleryId !== getCurrentGalleryIdFromLocation()) return;
        if (!meta?.tags?.length || !Config.get('enableDetailQuickBlacklist') || !isUserLoggedIn()) {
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
