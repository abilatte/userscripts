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

        function checkRequest(owner) {
            assertPageSession(owner.session);
            if (Date.now() < retryAt) throw Object.assign(new Error('Favorite cooldown'), { status: 429, cooldown: true });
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

        function run(id, change, remove = false, originalOwnerId = '') {
            id = String(id);
            const owner = currentAccount();
            if (!owner.eligible || !/^[1-9]\d*$/.test(id)) {
                if (remove) report({ status: 401 });
                return Promise.resolve('unknown');
            }
            if (Date.now() < retryAt) {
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
                if (!alreadyOpen && account.eligible && !account.session.expired) void run(id, false);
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
