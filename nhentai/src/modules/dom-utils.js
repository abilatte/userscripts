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
        return Boolean(target?.isContentEditable || target?.closest?.(
            'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'));
    }

    function isEditingKeyEvent(event) {
        return isEditableKeyTarget(event.composedPath?.()[0] || event.target)
            || isEditableKeyTarget(document.activeElement);
    }

    function isPlainEscape(event) {
        return event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229
            && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
    }

    // 普通 dialog[open] 不独占键盘。兼容不支持 :modal 的浏览器、脚本弹窗及站点自定义遮罩。
    function hasVisibleModal(ignore = () => false) {
        let native = [];
        try {
            native = queryAll(document, 'dialog:modal');
        } catch {
            // 旧浏览器仍可检查下方的 ARIA 属性和脚本弹窗。
        }
        if (native.some(node => !ignore(node))) return true;
        return queryAll(document, '[aria-modal="true"], #nh-settings-modal[open], #nh-preview-modal[open], '
            + '#nh-reading-library[open], #nh-library-overlay[open], #nh-block-manager[open], #nh-shortcuts-modal[open]')
            .some(node => {
                if (ignore(node) || node.hidden || node.closest?.('[hidden], [aria-hidden="true"]')) return false;
                if (node.checkVisibility) return node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
                for (let el = node; el; el = el.parentElement) {
                    const style = window.getComputedStyle?.(el);
                    if (style?.display === 'none' || style?.visibility === 'hidden' || style?.opacity === '0') return false;
                }
                return true;
            });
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
