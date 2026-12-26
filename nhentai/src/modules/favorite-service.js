    // 私人状态只存于当前账号的内存作用域，绝不合并到 GalleryMeta。
    const FavoriteService = (() => {
        const listeners = new Map();
        const mounted = new Map();
        const identityUrl = '/api/v2/user';
        let account = null;
        let observer = null;

        function label(key, zh, en) {
            const value = getUIText(key);
            return value && value !== key ? value : getSettingsLanguage() === 'en' ? en : zh;
        }

        function failureText(error) {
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

        function replaceAccount(identity, expired = false) {
            const previous = account;
            account = {
                ...identity, expired, entries: new Map(), controller: new AbortController(),
                userId: expired || identity.auth.startsWith('Key ') ? '' : identity.siteId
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
            const user = window.nhentai_userscript_v1?.get?.()?.user || window.nhentai_data_v1?.user
                || (window._n_app ?? window.n)?.user;
            const profile = document.querySelector('nav a[href^="/users/"], .menu.right a[href^="/users/"]')?.pathname || '';
            const siteId = Number(user?.id) > 0 ? String(user.id) : '';
            let auth = '';
            try {
                auth = buildNhentaiApiHeaders(identityUrl).Authorization || '';
            } catch (error) {
                // 损坏的 access_token 不能导致整个灯箱打不开。
                if (!(error instanceof URIError)) throw error;
            }
            const key = auth.startsWith('Key ');
            const eligible = key || (!!auth && !hasGuestNavigation());
            if (account && account.auth === auth && account.siteId === siteId
                && account.profile === profile && account.eligible === eligible) return account;
            return replaceAccount({ auth, siteId, profile, eligible });
        }

        // 无可靠页面 ID（或 API Key 拥有者可能不同）时，所有挂载共享一次身份确认。
        async function identify(owner) {
            if (owner.userId) return;
            owner.identifying ??= requestNhentaiApiJson(identityUrl, {
                method: 'GET', signal: owner.controller.signal
            }).then(user => {
                if (!Number.isSafeInteger(Number(user?.id)) || Number(user.id) < 1) throw new Error('Invalid user');
                owner.userId = String(user.id);
                owner.expired = false;
            }).finally(() => { owner.identifying = null; });
            await owner.identifying;
        }

        function getState(id) {
            return currentAccount().entries.get(String(id))?.state || 'unknown';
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
                    if (records.some(record => record.target.closest?.('nav, .menu.right')
                        || [...record.addedNodes, ...record.removedNodes].some(node =>
                            node.matches?.('nav, .menu.right') || node.querySelector?.('nav, .menu.right')))) currentAccount();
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

        function run(id, change) {
            id = String(id);
            const owner = currentAccount();
            if (!owner.eligible || !/^[1-9]\d*$/.test(id)) return Promise.resolve('unknown');
            let entry = owner.entries.get(id);
            if (entry?.flight) return entry.flight;
            if (!entry) {
                entry = { state: 'unknown' };
                owner.entries.set(id, entry);
            }
            // 未知时点击只能重新查询。进行中的点击合并，绝不排队反向写入。
            const method = !change || entry.state === 'unknown' ? 'GET'
                : entry.state === 'favorited' ? 'DELETE' : 'POST';
            entry.state = 'pending';
            entry.flight = Promise.resolve().then(async () => {
                let next = 'unknown';
                try {
                    if (owner !== currentAccount()) return next;
                    await identify(owner);
                    if (method !== 'GET') await Config.refreshCredentials?.();
                    if (owner !== currentAccount()) return next;
                    const payload = await requestNhentaiApiJson('/api/v2/galleries/' + id + '/favorite', {
                        // 封装内部也会异步刷新凭据，避免已确认的写操作被换到另一账号。
                        method, signal: owner.controller.signal, headers: { Authorization: owner.auth }
                    });
                    if ((method === 'GET' || Object.hasOwn(payload ?? {}, 'favorited'))
                        && typeof payload?.favorited !== 'boolean') throw new Error('Invalid favorite');
                    // 成功写入允许空响应；服务端明确返回布尔值时以它为准。
                    const on = typeof payload?.favorited === 'boolean' ? payload.favorited : method === 'POST';
                    next = on ? 'favorited' : 'unfavorited';
                } catch (error) {
                    if (owner !== currentAccount()) return 'unknown';
                    report(error);
                    if (error.status === 401) {
                        const { auth, siteId, profile, eligible } = owner;
                        replaceAccount({ auth, siteId, profile, eligible }, true);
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
                const shown = button.dataset.state;
                if (button.disabled || shown !== getState(id)) return;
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
                if (!alreadyOpen && account.eligible && !account.expired) void run(id, false);
            }
            return button;
        }

        return { getState, subscribe, mountButton, refresh: id => run(id, false), toggle: id => run(id, true) };
    })();
