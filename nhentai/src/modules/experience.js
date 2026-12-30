    // 诊断信息来自固定字段，绝不复制请求、站点地址、用户设置或账号数据。
    const Experience = (() => {
        const build = 'v__NH_VERSION__ · __NH_BUILD_ID__';
        const visited = new Set();
        function tip(root, kind) {
            if (!root || visited.has(kind)) return;
            visited.add(kind);
            const key = 'nh-tip-v1-' + kind;
            try {
                if (sessionStorage.getItem(key)) return;
                sessionStorage.setItem(key, '1');
            } catch {}
            const message = document.createElement('div');
            message.className = 'nh-first-tip';
            message.setAttribute('role', 'status');
            const en = getSettingsLanguage() === 'en';
            message.textContent = kind === 'preview'
                ? (en ? '♡ Favorite this gallery · Bookmark icon adds to Read later' : '♡ 收藏到账号　·　书签图标加入稍后阅读')
                : (en ? 'Bookmark saves this page · Grid opens thumbnails' : '书签标记本页　·　九宫格查看缩略图');
            root.append(message);
            // 阅读提示随工具栏第一次收起，只有预览提示使用独立计时。
            if (kind === 'preview') setTimeout(() => message.remove(), 4300);
        }
        function diagnostics(en) {
            const text = (zh, english) => en ? english : zh;
            const count = selector => document.querySelectorAll(selector).length;
            const db = DB.initialized && DB.data?.tag ? text('已加载', 'Ready') : text('等待或不可用', 'Pending or unavailable');
            return [
                ['nHentai Pro', build],
                [text('管理器', 'Manager'), Startup.manager()],
                [text('存储', 'Storage'), GMCompat.capabilities.storage],
                ...Startup.rows(en),
                [text('词库', 'Dictionary'), db],
                [text('搜索索引', 'Search index'), DB.indexReady ? text('就绪', 'Ready') : DB.workerFailed
                    ? text('加载失败', 'Failed') : DB.workerWanted ? text('准备中', 'Starting') : text('按需加载', 'On demand')],
                [text('扩展菜单', 'Extension menu'), GMCompat.capabilities.menuCommand ? text('可用', 'Available') : text('页内入口', 'On-page fallback')],
                [text('页面入口数量 · 设置 / 阅读 / 语言', 'Mounts · Settings / Library / Language'),
                    ['#nh-web-settings-btn', '#nh-library-nav-btn', '#nh-lang-filter'].map(count).join(' / ')],
                [text('搜索绑定数量', 'Search bindings'), count('input[data-nh-search-enhanced]')]
            ].map(row => row.join('   ')).join('\n');
        }
        function settings(modal, en) {
            const text = (zh, english) => en ? english : zh;
            const report = modal.querySelector('.nh-safe-report');
            const copy = async value => {
                try {
                    await navigator.clipboard.writeText(value);
                    showToast(text('已复制', 'Copied'));
                } catch { window.prompt(text('可手动复制', 'Copy manually'), value); }
            };
            const badge = modal.querySelector('.nh-build-badge');
            badge.title = text('复制构建标识', 'Copy build ID') + ' · ' + build;
            badge.setAttribute('aria-label', badge.title);
            badge.onclick = () => copy(build);
            const refresh = () => { report.textContent = diagnostics(en); };
            report.closest('details').addEventListener('toggle', refresh);
            modal.querySelector('.nh-diag-refresh').onclick = refresh;
            modal.querySelector('.nh-diag-copy').onclick = () => { refresh(); void copy(report.textContent); };
            refresh();
            const strip = modal.querySelector('.nh-tabs');
            const reveal = () => {
                const current = strip.querySelector('.active');
                if (!current || !strip.offsetWidth) return;
                if (strip.scrollWidth > strip.clientWidth) {
                    const dx = current.getBoundingClientRect().left - strip.getBoundingClientRect().left;
                    strip.scrollLeft += dx - (strip.clientWidth - current.offsetWidth) / 2;
                }
            };
            const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(reveal) : null;
            resize?.observe(strip);
            return () => resize?.disconnect();
        }
        return { tip, settings };
    })();
