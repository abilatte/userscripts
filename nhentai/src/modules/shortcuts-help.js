    const ShortcutsHelp = (() => {
        let active = null;
        let bound = false;

        function build(lang) {
            const t = key => getUIText(key, lang);
            function element(tag, className, text) {
                const node = document.createElement(tag);
                if (className) node.className = className;
                if (text) node.textContent = text;
                return node;
            }

            const root = element('dialog');
            root.id = 'nh-shortcuts-modal';
            root.setAttribute('role', 'dialog');
            root.setAttribute('aria-modal', 'true');
            root.setAttribute('aria-labelledby', 'nh-shortcuts-title');
            const panel = element('div', 'nh-shortcuts-panel');
            const header = element('div', 'nh-modal-header');
            const title = t('shortcuts_title');
            const heading = element('h2', '', title);
            heading.id = 'nh-shortcuts-title';
            const dismiss = element('button', 'nh-shortcuts-close', '×');
            dismiss.type = 'button';
            dismiss.setAttribute('aria-label', t('reading_mode_dismiss'));
            header.append(heading, dismiss);
            const body = element('div', 'nh-modal-body');
            body.tabIndex = 0;

            function section(label, rows) {
                const group = element('section');
                const list = element('dl');
                for (const [description, keys, click] of rows) {
                    const row = element('div', 'nh-shortcuts-row');
                    const combo = element('dd');
                    keys.forEach((key, index) => {
                        const cap = element('kbd', '', key);
                        if (!index) return combo.append(cap);
                        const alternative = element('span', 'nh-shortcuts-alternative', '/');
                        alternative.append(cap);
                        combo.append(alternative);
                    });
                    if (click) combo.append(element('span', '', '+'), element('span', 'nh-shortcuts-click', click));
                    row.append(element('dt', '', description), combo);
                    list.append(row);
                }
                group.append(element('h3', '', label), list);
                body.append(group);
            }
            section(t('shortcuts_global'), [
                [title, ['?']],
                [t('shortcuts_search'), ['/']],
                [t('shortcuts_exclude'), ['Shift'], t('shortcuts_click')],
                [t('shortcuts_close'), ['Esc']]
            ]);
            section(t('shortcuts_reader'), [
                [t('shortcuts_navigate'), ['↑', '↓', 'J', 'K', 'Space']],
                [t('shortcuts_thumbnails'), ['G']],
                [t('shortcuts_bookmark'), ['B']],
                [t('shortcuts_back'), ['Backspace']],
                [t('reading_mode_autoscroll'), ['A']],
                [t('reading_mode_fullscreen'), ['F']],
                [t('shortcuts_zoom'), ['+', '-', '0']],
                [t('shortcuts_retry'), ['R']],
                [t('shortcuts_exit'), ['Esc']]
            ]);
            panel.append(header, body);
            root.append(panel);
            return { root, dismiss, anchor: document.activeElement };
        }

        function blocked(settings = active?.settings) {
            const overlay = document.getElementById('nh-settings-overlay');
            if (overlay && overlay !== settings) return true;
            // 可从阅读器或设置按钮打开。设置仍持有自己的滚动锁、草稿和焦点。
            return hasVisibleModal(node => node === active?.root || node.id === 'nh-reading-overlay'
                || (settings && (settings.contains(node) || node.id === 'nh-reading-thumbnails')));
        }

        function close() {
            const session = active;
            if (!session) return;
            active = null;
            try {
                session.watcher?.destroy();
            } catch (error) {
                console.warn('[nHentai Pro] Failed to destroy CloseWatcher', error);
            }
            try {
                if (session.root.open) session.root.close?.();
                session.root.remove();
                if (session.anchor?.isConnected) session.anchor.focus({ preventScroll: true });
            } finally {
                OverlayScrollLock.release('shortcuts');
            }
        }

        function open({ settings, lang } = {}) {
            if (active?.root.showModal && active.root.open === false) close();
            if (active || !document.body || blocked(settings)) return;
            init();
            const session = active = { ...build(lang), settings };
            const { root, anchor, dismiss } = session;
            // 原生 close 事件可能在下一次打开后才到达。
            const closeCurrent = () => { if (active === session) close(); };
            dismiss.onclick = closeCurrent;
            root.onclick = event => { if (event.target === root) closeCurrent(); };
            root.oncancel = event => { event.preventDefault(); closeCurrent(); };
            root.addEventListener('close', closeCurrent, { once: true });
            root.onkeydown = event => {
                if (event.key === 'Tab' && !event.isComposing) trapModalTab(event, root);
            };
            try {
                OverlayScrollLock.acquire('shortcuts', { anchor });
                document.body.appendChild(root);
                // showModal 自带系统关闭请求处理，不能再注册第二个 CloseWatcher。
                if (root.showModal) root.showModal();
                else {
                    root.setAttribute('open', '');
                    if (typeof CloseWatcher === 'function') {
                        try {
                            session.watcher = new CloseWatcher();
                            session.watcher.onclose = closeCurrent;
                        } catch (error) {
                            console.warn('[nHentai Pro] CloseWatcher unavailable', error);
                        }
                    }
                }
                dismiss.focus({ preventScroll: true });
                OverlayScrollLock.ensurePosition();
            } catch (error) {
                closeCurrent();
                throw error;
            }
        }

        function toggle() {
            if (active) close();
            else open();
        }

        function onKeydown(event) {
            if (event.repeat) return;
            if (event.key === '?') {
                if (event.defaultPrevented || event.isComposing || event.keyCode === 229
                    || event.ctrlKey || event.altKey || event.metaKey || isEditingKeyEvent(event)) return;
            } else if (!active || !isPlainEscape(event)) return;
            if (active && blocked()) return;
            const wasOpen = !!active;
            toggle();
            if (!wasOpen && !active) return;
            event.preventDefault();
            event.stopImmediatePropagation();
        }

        function init() {
            if (bound) return;
            document.addEventListener('keydown', onKeydown, { capture: true });
            bound = true;
        }

        function destroy() {
            document.removeEventListener('keydown', onKeydown, { capture: true });
            bound = false;
            close();
        }

        return { init, open, close, toggle, isOpen: () => !!active, destroy };
    })();
