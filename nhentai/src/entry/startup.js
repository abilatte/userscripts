    // 标记只属于本页 Document。Safari 复制标签页会复制 sessionStorage，不能用它判断是否已经启动。
    const bootKey = Symbol.for('nh-pro.document-start');
    try {
        if (document[bootKey] === document) return;
        document[bootKey] = document;
    } catch { /* 部分隔离环境禁止给 document 增加属性，仍由本次闭包保证只挂载一次。 */ }

    // 检测脚本只检查当前文档是否有响应。使用原生事件，不跨沙箱传递对象或 GM 权限。
    document.addEventListener('nh-pro:ping', event => event.preventDefault());

    // 独立于 GM、设置面板和站点菜单。即使模块初始化出错，也能从 #nh-startup 查看本页状态。
    const Startup = (() => {
        let entered;
        const initial = document.readyState;
        const wasHidden = !!document.hidden;
        const issues = new Map();
        let phase = 'dom', trigger = '—', lastResume = '—', resumes = 0, mountedMs = null;
        let start, repair, started = false, observer, timer, checkTimer;
        let button, panel, report, dismissed = false;
        let requested = location.hash === '#nh-startup';
        let panelObserver;
        let storage = '—', readErrors = 0, english = false;
        let expected = [true, true, true];
        const selectors = ['#nh-web-settings-btn', '#nh-library-nav-btn', '#nh-lang-filter'];
        const stages = {
            dom: ['等待页面', 'Waiting for page'], visible: ['等待前台', 'Waiting for foreground'],
            storage: ['读取存储', 'Reading storage'], config: ['读取设置', 'Loading settings'],
            ui: ['挂载界面', 'Mounting UI'], dictionary: ['界面已挂载，加载词库', 'UI mounted, loading dictionary'],
            ready: ['已就绪', 'Ready'], error: ['启动中断', 'Startup interrupted']
        };

        function manager() {
            try {
                const info = typeof GM_info !== 'undefined' ? GM_info : typeof GM !== 'undefined' ? GM.info : null;
                return ['Tampermonkey', 'Violentmonkey', 'Stay', 'Userscripts', 'Greasemonkey', 'ScriptCat']
                    .find(name => name.toLowerCase() === info?.scriptHandler?.toLowerCase()) || '—';
            } catch { return '—'; }
        }
        const deferHidden = manager() === 'Stay' || (typeof navigator !== 'undefined'
            && (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)));
        const menu = () => document.querySelector('nav ul.menu.left');
        function missing() {
            const nav = menu();
            return expected.some((enabled, index) => enabled && !nav?.querySelector(selectors[index]));
        }
        const label = (zh, en) => english ? en : zh;

        function rows(en = english) {
            const t = (zh, eng) => en ? eng : zh;
            const state = stages[phase][en ? 1 : 0];
            const visibility = hidden => hidden ? t('后台', 'hidden') : t('前台', 'visible');
            return [
                [t('已注入', 'Injected'), initial + ' · ' + visibility(wasHidden) + ' → ' + visibility(document.hidden)],
                [t('启动阶段', 'Startup stage'), state],
                [t('启动触发', 'Started by'), trigger],
                [t('界面挂载耗时', 'UI mount time'), mountedMs === null ? '—' : mountedMs + ' ms'],
                [t('最近恢复 / 次数', 'Last resume / count'), lastResume + ' / ' + resumes],
                [t('启动读取失败数', 'Failed startup reads'), readErrors],
                [t('导航菜单', 'Navigation'), menu() ? t('已找到', 'Present') : t('未找到', 'Missing')],
                [t('异常环节', 'Issues'), Array.from(issues, ([name, kind]) => name + ' (' + kind + ')').join(', ') || t('无', 'None')]
            ];
        }
        function describe() {
            return [
                ['nHentai Pro', 'v__NH_VERSION__ · __NH_BUILD_ID__'],
                [label('管理器 / 存储', 'Manager / storage'), manager() + ' / ' + storage],
                ...rows(),
                [label('设置 / 阅读 / 语言', 'Settings / library / language'),
                    selectors.map(selector => document.querySelectorAll(selector).length).join(' / ')]
            ].map(row => row.join('   ')).join('\n');
        }
        function update() {
            if (report?.isConnected) report.textContent = describe();
        }
        function action(title, click) {
            const node = document.createElement('button');
            node.type = 'button';
            node.textContent = title;
            node.style.cssText = 'border:1px solid #ffffff38;border-radius:10px;padding:8px 12px;min-height:44px;background:#30313b;color:#fff;font:600 14px/1.4 system-ui;cursor:pointer';
            node.onclick = click;
            return node;
        }
        function open() {
            if (!document.body) return;
            button?.remove();
            if (panel?.isConnected) return update();
            panel = document.createElement('section');
            panel.id = 'nh-startup-panel';
            panel.setAttribute('role', 'dialog');
            const title = label('启动诊断', 'Startup diagnostics');
            panel.setAttribute('aria-label', title);
            panel.style.cssText = 'position:fixed;z-index:2147483647;bottom:max(12px,env(safe-area-inset-bottom));right:12px;box-sizing:border-box;width:min(390px,calc(100vw - 24px));max-height:80vh;overflow:auto;overscroll-behavior:contain;padding:16px;border:1px solid #ffffff38;border-radius:16px;background:#191a21;color:#fafafa;box-shadow:0 8px 40px #0008;font:600 17px/1.5 system-ui;text-align:left';
            panel.textContent = title;
            report = document.createElement('pre');
            report.style.cssText = 'font:400 13px/1.65 system-ui;white-space:pre-wrap;overflow-wrap:anywhere;color:#e1e3eb;margin:10px 0;padding:0;background:transparent';
            const actions = document.createElement('div');
            actions.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap';
            const copy = action(label('复制诊断', 'Copy report'), async () => {
                const value = describe();
                try {
                    await navigator.clipboard.writeText(value);
                    copy.textContent = label('已复制', 'Copied');
                } catch { window.prompt(label('请手动复制', 'Copy manually'), value); }
            });
            const close = () => {
                dismissed = true;
                panelObserver?.disconnect();
                panel.remove();
            };
            actions.append(copy, action(label('重新检查', 'Recheck'), () => wake('manual')), action(label('关闭', 'Close'), close));
            panel.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
            panel.append(report, actions);
            document.body.append(panel);
            // 页面水合或前台恢复可能覆盖 body；诊断打开期间保留原面板与按钮。
            if (typeof MutationObserver === 'function') {
                panelObserver?.disconnect();
                panelObserver = new MutationObserver(() => {
                    if (dismissed || panel.isConnected || !document.body) return;
                    document.body.append(panel);
                    watchPanel();
                    update();
                });
                function watchPanel() {
                    panelObserver.disconnect();
                    panelObserver.observe(document.documentElement, { childList: true });
                    panelObserver.observe(document.body, { childList: true });
                }
                watchPanel();
            }
            update();
            copy.focus({ preventScroll: true });
        }
        function inspect() {
            if (document.hidden || !document.body) return;
            update();
            if (dismissed || panel?.isConnected || (mountedMs !== null && !missing() && !issues.size && !readErrors)) {
                button?.remove();
                return;
            }
            if (!button) {
                button = action(label('nH · 启动诊断', 'nH · Diagnostics'), open);
                button.id = 'nh-startup-btn';
                button.style.cssText += ';position:fixed;z-index:2147483646;bottom:max(12px,env(safe-area-inset-bottom));right:12px;box-shadow:0 3px 16px #0007';
            }
            if (!button.isConnected) document.body.append(button);
        }

        function notifyCheck() {
            if (document.getElementById('nh-stay-check')) document.dispatchEvent(new Event('nh-pro:mounted'));
        }

        function note(name, error) {
            // 固定阶段和错误类型即可定位问题。错误消息、堆栈及地址可能含有用户数据。
            const kind = ['TypeError', 'ReferenceError', 'RangeError', 'SecurityError', 'QuotaExceededError', 'AbortError']
                .find(type => type === error?.name) || 'Error';
            issues.set(name, kind);
            console.warn('[nHentai Pro]', name, kind);
            update();
            if (mountedMs !== null) inspect();
        }
        function step(name, fn) {
            try {
                const result = fn();
                if (typeof result?.then === 'function') result.catch(error => note(name, error));
                return result;
            } catch (error) { note(name, error); }
        }
        function fail(name, error) {
            phase = 'error';
            note(name, error);
            inspect();
        }
        function checkFragment() {
            const match = location.hash === '#nh-startup';
            if (match && !requested) dismissed = false;
            requested = match;
            if (match && !dismissed && !panel?.isConnected) open();
        }
        function wake(source) {
            if (!document.head || !document.body) {
                if (!observer && typeof MutationObserver === 'function') {
                    observer = new MutationObserver(() => {
                        if (document.head && document.body) wake('DOM');
                    });
                    observer.observe(document, { childList: true, subtree: true });
                }
                return;
            }
            observer?.disconnect();
            observer = null;
            if ((requested || location.hash === '#nh-startup') && !dismissed) open();
            checkFragment();
            if (!start || (phase === 'error' && mountedMs === null)) return inspect();
            if (document.hidden && deferHidden && source !== 'interaction' && source !== 'manual') {
                if (!started) phase = 'visible';
                update();
                return;
            }
            if (!started) {
                if (document.readyState === 'loading' && !['DOMContentLoaded', 'load', 'pageshow', 'manual', 'interaction', 'timeout'].includes(source)) return;
                started = true;
                document.removeEventListener?.('pointerdown', onInteraction, true);
                entered = Date.now();
                trigger = source;
                checkTimer = setTimeout(inspect, 2800);
                void start().catch(error => fail(phase, error));
            } else if (mountedMs !== null && !document.hidden) {
                clearTimeout(timer);
                timer = setTimeout(() => {
                    if (document.hidden) return;
                    lastResume = source;
                    resumes++;
                    step('resume', repair);
                    inspect();
                }, 80);
            }
            update();
        }
        function bind(main, restore) {
            start = main;
            repair = restore;
            wake('injection');
        }
        document.addEventListener('DOMContentLoaded', () => wake('DOMContentLoaded'), { once: true });
        document.addEventListener('readystatechange', () => {
            if (!started && document.readyState !== 'loading') wake('readystatechange');
        });
        window.addEventListener('load', () => { if (!started) wake('load'); }, { once: true });
        window.addEventListener('pageshow', e => wake(e.persisted ? 'bfcache' : 'pageshow'));
        window.addEventListener('focus', () => wake('focus'));
        document.addEventListener('visibilitychange', () => { if (!document.hidden) wake('visibilitychange'); });
        // 后台页面可能漏掉 visibilitychange。首次真实触摸也能唤醒等待中的启动流程。
        function onInteraction(event) {
            if (event.isTrusted && !started) wake('interaction');
        }
        if (deferHidden) document.addEventListener('pointerdown', onInteraction, { capture: true, passive: true });
        window.addEventListener('hashchange', checkFragment);
        document.addEventListener('nh-pro:diagnose', () => {
            dismissed = false;
            open();
        });
        if (typeof setTimeout === 'function') setTimeout(() => {
            if (!started && !document.hidden && document.querySelector('nav ul.menu.left')) wake('timeout');
        }, 2500);
        return {
            bind, step, fail, rows, manager, checkFragment, deferHidden,
            navbarChanged() {
                notifyCheck();
                if (mountedMs !== null && (button?.isConnected || panel?.isConnected)) inspect();
            },
            setPhase(value) {
                phase = value;
                if (value === 'dictionary') {
                    mountedMs = Date.now() - entered;
                    notifyCheck();
                    clearTimeout(checkTimer);
                    button?.remove();
                    checkTimer = setTimeout(inspect, 1800);
                }
                update();
            },
            configure(mode, errors, en, showSettings, showLanguage) {
                storage = mode;
                readErrors = errors;
                english = en;
                expected = [showSettings, true, showLanguage];
            }
        };
    })();

    try {
