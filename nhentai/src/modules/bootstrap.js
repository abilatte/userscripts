    // ===== 7. 启动流程与动态观察器 =====
    const managedObserverSelector = [
        '#nh-startup-panel', '#nh-startup-btn', '#nh-reading-overlay', '#nh-settings-overlay', '#nh-preview-modal', '.nh-preview-popup',
        '#nh-dev-panel', '#nh-toast-root', '.nh-tag-blacklist-btn', '#nh-infinite-sentinel', '.nh-scroll-page-marker',
        '#nh-library-overlay', '#nh-shortcuts-modal', '#nh-gallery-filters', '#nh-block-detail',
        '.nh-explore-bar', '.nh-related-actions', '.nh-related-badge', '.inline-preview-ui[data-nh-owned="1"]'
    ].join(', ');
    const isManagedMutation = node => Boolean(node?.closest?.(managedObserverSelector));

    function getTopLevelObservedNodes(nodes) {
        const liveNodes = [...new Set(nodes)];
        return liveNodes.filter((node, index) => {
            if (!node || !document.contains(node)) return false;
            return !liveNodes.some((candidate, candidateIndex) => {
                return candidateIndex !== index
                    && candidate instanceof Node
                    && candidate.contains?.(node);
            });
        });
    }

    // 汉化与增强都只处理 context 的后代；新增的是叶子节点（单个标签、时间、标题）时改用父节点作上下文。
    function getObservedNodeContext(node) {
        if (node.closest?.('.bl-row')) return node.closest('.acc-page') || node;
        if (!node?.matches?.('.tag, .tagchip, .name, .count, a, span, time, h1, h2')) return node;
        return node.parentElement || node;
    }

    // 一次批量里新增节点过多时，逐个增量处理反而比整页刷新慢。
    const MAX_INCREMENTAL_OBSERVED_NODES = 40;

    function processObservedNodes(liveNodes, { fullRefresh = false } = {}) {
        if (!liveNodes.length) return;

        if (fullRefresh) {
            runUITranslation(document);
            refreshGalleryEnhancements(document, { translate: true });
            ReadingMode.refresh();
            return;
        }

        const topLevelNodes = getTopLevelObservedNodes(liveNodes.map(getObservedNodeContext));
        topLevelNodes.forEach(node => {
            runUITranslation(node);
            runContentTranslation(node);
        });

        refreshGalleryEnhancements(topLevelNodes);
        ReadingMode.refresh();
    }

    // 动态内容更新频繁时，先收集节点再批量处理，避免每次 DOM 变化都全量重跑。
    function createContentObserver() {
        let observerTimeout;
        let pendingNodes = new Set();
        let needsFullRefresh = false;

        const isGalleryRelatedNode = (node) => {
            if (!node || node.nodeType !== 1) return false;
            if (node.matches('#bigcontainer .buttons, #info .buttons') || node.querySelector('#bigcontainer .buttons, #info .buttons')) return true;
            if (node.closest?.('#info-container') || node.querySelector?.('#info-container')) return true;
            if (node.closest?.('#tags, #tag-container') || node.querySelector?.('#tags, #tag-container')) return true;
            if (node.matches?.('#related-container, #related-container h2, #related-container h3')
                || node.querySelector?.('#related-container')) return true;
            if (node.matches?.('.tag, .tagchip, .sort, h1')) return true;
            if (node.querySelector?.('.tag, .tagchip, .sort, h1')) return true;
            if (node.matches?.(GALLERY_SELECTORS.dynamicRoot)) return true;
            return !!node.querySelector?.(GALLERY_SELECTORS.dynamicRoot);
        };

        return new MutationObserver((mutations) => {
            const menus = new Set();
            let detached = false;
            mutations.forEach(mutation => {
                const target = mutation.type === 'characterData' ? mutation.target.parentElement : mutation.target;
                if (!target || isManagedMutation(target)) return;
                // 移动菜单可能单独挂载，左侧菜单的指纹不会随之变化。
                if (mutation.type === 'characterData' || mutation.type === 'childList' || mutation.attributeName === 'href') {
                    const menu = target.closest?.(NAVBAR_MENU_SELECTOR);
                    if (menu) menus.add(menu);
                }
                if (mutation.type === 'characterData') return;
                if (mutation.type === 'childList' && mutation.target.matches?.('.acc-page .tag-list')) {
                    pendingNodes.add(mutation.target.closest('.acc-page'));
                }
                if (mutation.type === 'attributes') {
                    const isGalleryClassMutation = mutation.attributeName === 'class' && target.classList?.contains('gallery');
                    const isCoverHrefMutation = mutation.attributeName === 'href' && target.matches?.(GALLERY_SELECTORS.coverLink);
                    const isIndexTagHrefMutation = mutation.attributeName === 'href' && target.matches?.('a.tag, a.tagchip');

                    if (!isGalleryClassMutation && !isCoverHrefMutation && !isIndexTagHrefMutation) {
                        return;
                    }

                    if (
                        isGalleryClassMutation
                        && normalizeObservedGalleryClassName(mutation.oldValue) === normalizeObservedGalleryClassName(target.className)
                    ) {
                        return;
                    }
                    const gallery = target.closest?.(GALLERY_SELECTORS.gallery);
                    if (gallery) {
                        resetSingleGalleryEnhancementState(gallery);
                        pendingNodes.add(gallery);
                        return;
                    }

                    if (isIndexTagHrefMutation) {
                        pendingNodes.add(target.closest?.('#tags, #tag-container') || target);
                        needsFullRefresh = true;
                    }
                    return;
                }

                for (const node of mutation.removedNodes) {
                    if (node.nodeType !== 1 || node.isConnected) continue;
                    detached = true;
                    if (node.matches('.gallery')) disposeGalleryPreview(node);
                    node.querySelectorAll('.gallery[data-init]').forEach(disposeGalleryPreview);
                }
                if (mutation.addedNodes.length > 0) mutation.addedNodes.forEach(node => {
                    if (node.matches?.(GALLERY_SELECTORS.coverLink)) {
                        const gallery = node.closest(GALLERY_SELECTORS.gallery);
                        if (gallery) {
                            disposeGalleryPreview(gallery);
                            pendingNodes.add(gallery);
                            return;
                        }
                    }
                    // 无限滚动追加的节点已在 appendLoadedPage 中增强过，避免每追加一页都触发整页全量刷新。
                    if (node.dataset?.nhInfiniteAppended === '1') return;
                    if (isManagedMutation(node)) return;
                    const menuSelector = NAVBAR_MENU_SELECTOR + ', ' + HIDDEN_PROMO_SELECTOR;
                    if (node.matches?.(menuSelector) || node.querySelector?.(menuSelector)) menus.add(node);
                    if (node.nodeType === 1 && isGalleryRelatedNode(node)) {
                        pendingNodes.add(node);
                    }
                });
            });

            if (detached && typeof GalleryMeta !== 'undefined' && typeof GalleryMeta.pruneDetached === 'function') {
                GalleryMeta.pruneDetached();
            }
            for (const menu of menus) hideNavbarPromotions(menu);
            if (!pendingNodes.size) return;
            clearTimeout(observerTimeout);
            observerTimeout = setTimeout(() => {
                const liveNodes = Array.from(pendingNodes).filter(node => document.contains(node));
                pendingNodes.clear();
                processObservedNodes(liveNodes, {
                    fullRefresh: needsFullRefresh || liveNodes.length > MAX_INCREMENTAL_OBSERVED_NODES
                });
                // 同 URL 下站点可能用新列表替换首屏，旧哨兵和已追加节点随之脱离。
                if (liveNodes.length && typeof InfiniteScroll !== 'undefined'
                    && InfiniteScroll.sentinel && !InfiniteScroll.sentinel.isConnected) {
                    InfiniteScroll.recoverList();
                }
                needsFullRefresh = false;
            }, 100);
        });
    }

    function initCoreUI(step = (_, run) => run()) {
        step('styles', () => Styles.inject());
        step('site-blacklist', () => {
            bindSiteBlacklist();
            return SiteBlacklist.init();
        });
        // 同步存储立即可用。各模块独立回读 GM4，单项失败不能中断其他界面和监听器的挂载。
        async function initStore(name, store) {
            try {
                await store.init();
            } catch (error) {
                console.warn('[nHentai Pro] Failed to initialize ' + name, error);
            }
        }
        if (typeof GalleryBlocklist !== 'undefined') void initStore('GalleryBlocklist', GalleryBlocklist);
        if (typeof TagAliases !== 'undefined') void initStore('TagAliases', TagAliases);
        if (typeof PageBookmarks !== 'undefined') void initStore('PageBookmarks', PageBookmarks);
        step('debug', () => Diagnostics.sync());
        step('settings', updatePageSettingsButton);
        step('languages', setupLanguageFilterUI);
        step('menu', setupSettingsUI);
        step('filter', runLanguageFilter);
        step('translation', runUITranslation);
        step('detail', () => refreshDetailQuickBlacklistButtons(document));
        step('reader', () => ReadingMode.refresh());
    }

    async function initSearchAndTranslation() {
        // 搜索表单先绑定，词库就绪后无需重复绑定或等待 Worker。
        setupSearchUI();
        await DB.init();
        DB.initialized = true;
        runContentTranslation();
    }

    function initPageMetaFeatures() {
        CDN.ensure();
        GalleryMeta.refresh(document);
        queryAll(document, GALLERY_SELECTORS.uninitializedGallery).forEach(initPreviewUI);
        applyReadingProgressBadges(document);
        InfiniteScroll.init();
    }

    function refreshNavbarUI() {
        const nav = document.querySelector('nav');
        if (!nav) return;
        updatePageSettingsButton();
        setupLanguageFilterUI();
        setupSearchUI();
        runUITranslation(nav);
        if (isUserLoggedIn()) {
            if (!SiteBlacklist.hasSyncedOnce) void SiteBlacklist.sync();
            if (isGalleryDetailRoute()) void refreshDetailQuickBlacklistButtons(document);
        }
    }

    function isNavbarRelatedNode(node) {
        if (!node || node.nodeType !== 1 || isManagedMutation(node)) return false;
        const selector = 'nav, .collapse, ul.menu.left, ul.menu.right, form[action="/search/"], input[name="q"]';
        return node.matches?.(selector) || Boolean(node.querySelector?.(selector));
    }

    function createNavbarObserver() {
        let navObserverTimer = null;
        let lastNavFingerprint = '';
        let observedNav = null;
        let observedMenu = null;
        let layoutFrame = null;

        // 几何变化独立于菜单内容指纹。一次展开引发的属性与尺寸变化合并到同一帧。
        function scheduleLayout() {
            if (layoutFrame !== null) return;
            layoutFrame = requestAnimationFrame(() => {
                layoutFrame = null;
                if (observedNav?.isConnected) syncNavbarLayout(observedNav);
            });
        }
        const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleLayout) : null;
        const attributes = new MutationObserver(scheduleLayout);

        function bindLayout(nav, menuLeft) {
            if (nav !== observedNav || menuLeft !== observedMenu) {
                resize?.disconnect();
                observedNav = nav;
                observedMenu = menuLeft;
                lastNavFingerprint = '';
                if (nav) resize?.observe(nav);
                if (menuLeft) resize?.observe(menuLeft);
            }
            // SvelteKit 也可能只替换抽屉或开关，保留外层 nav。
            attributes.disconnect();
            if (!nav) return;
            for (const node of nav.querySelectorAll('.collapse, ' + NAVBAR_TOGGLE_SELECTOR)) {
                if (node.closest('.nh-nav-item, form')) continue;
                attributes.observe(node, {
                    attributes: true,
                    attributeFilter: ['class', 'hidden', 'aria-expanded', 'style']
                });
            }
            scheduleLayout();
        }

        const scheduleNavbarRefresh = () => {
            clearTimeout(navObserverTimer);
            navObserverTimer = setTimeout(() => {
                setupSearchUI();
                const nav = document.querySelector('nav');
                const menuLeft = nav?.querySelector('ul.menu.left');
                bindLayout(nav, menuLeft);
                if (!nav) {
                    lastNavFingerprint = '';
                    return;
                }

                const fingerprint = [
                    isUserLoggedIn(),
                    menuLeft?.childElementCount,
                    Boolean(document.getElementById('nh-web-settings-btn')),
                    Boolean(document.getElementById('nh-library-nav-btn')),
                    Boolean(document.getElementById('nh-lang-filter')),
                    menuLeft?.textContent.replace(/\s+/g, ' ').trim()
                ].join('|');

                if (fingerprint === lastNavFingerprint) return;
                lastNavFingerprint = fingerprint;
                refreshNavbarUI();
                if (typeof Startup !== 'undefined') Startup.navbarChanged();
            }, 80);
        };

        scheduleNavbarRefresh();

        return new MutationObserver((mutations) => {
            const shouldRefresh = mutations.some(mutation => {
                if (isManagedMutation(mutation.target)) return false;
                if (mutation.target.matches?.('ul.menu.left, ul.menu.right')) return true;
                if (mutation.target.closest?.('nav') && [...mutation.addedNodes, ...mutation.removedNodes].some(node =>
                    node.matches?.('a[href]') || node.querySelector?.('a[href]')
                    || node.matches?.(NAVBAR_TOGGLE_SELECTOR) || node.querySelector?.(NAVBAR_TOGGLE_SELECTOR)
                )) return true;
                return Array.from(mutation.addedNodes).some(isNavbarRelatedNode)
                    || Array.from(mutation.removedNodes).some(isNavbarRelatedNode);
            });

            if (shouldRefresh) {
                scheduleNavbarRefresh();
            }
        });
    }

    function initDynamicObservers() {
        const observer = createContentObserver();
        const navObserver = createNavbarObserver();
        const contentRoot = document.documentElement;
        if (contentRoot) {
            observer.observe(contentRoot, {
                childList: true,
                characterData: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['class', 'href'],
                attributeOldValue: true
            });
        }
        navObserver.observe(contentRoot, {
            childList: true,
            subtree: true
        });
        return { observer, navObserver };
    }

    // 恢复只补当前文档丢失的节点，不重复执行模块初始化、菜单注册或词库下载。
    function restorePageUI() {
        Startup.step('styles', () => {
            Styles.inject();
            for (const node of Styles.styleElements.values()) {
                if (!node.isConnected) document.head.appendChild(node);
            }
        });
        const menu = document.querySelector('nav ul.menu.left');
        if (menu) {
            if (!menu.querySelector('#nh-library-nav-btn')
                || ((!GMCompat.capabilities.menuCommand || Config.get('showPageSettingsButton'))
                    && !menu.querySelector('#nh-web-settings-btn'))) Startup.step('settings', updatePageSettingsButton);
            if (Config.get('showLangDropDown') && !menu.querySelector('#nh-lang-filter')) {
                Startup.step('languages', setupLanguageFilterUI);
            }
            Startup.step('layout', () => syncNavbarLayout());
        }
        Startup.step('search', setupSearchUI);
        if (InfiniteScroll.sentinel && !InfiniteScroll.sentinel.isConnected) InfiniteScroll.recoverList();
        else InfiniteScroll.syncViewportRoute();
    }

    function handlePreviewKeyNavigation(e) {
        // 输入框里的方向键用于移动光标，组合键留给浏览器/站点。
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if (isEditableKeyTarget(e.target)) return;
        if (OverlayScrollLock.isLocked()) return;
        if (hoveredGallery && !ReadingMode.overlay && !document.fullscreenElement) {
            if (e.key === 'ArrowRight') {
                e.preventDefault();
                updatePreview(hoveredGallery, 1);
            } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                updatePreview(hoveredGallery, -1);
            }
        }
    }

    function bindGlobalInteractions() {
        if (typeof ShortcutsHelp !== 'undefined') ShortcutsHelp.init();
        const refresh = debounce(refreshPreviewLayout, 40);
        previewWide.addEventListener('change', refresh);
        previewPointer.addEventListener('change', refresh);
        document.addEventListener('keydown', handlePreviewKeyNavigation);
    }

    function isUserscriptPageName(data, candidates = []) {
        return NhentaiUserscriptBridge.isPageName(
            NhentaiUserscriptBridge.getCurrentPageName(data),
            candidates
        );
    }

    function isUserscriptListPage(data = NhentaiUserscriptBridge.getData()) {
        return isUserscriptPageName(data, [
            'homepage',
            'search',
            'tagDetail',
            'favorites',
            'userFavorites',
            'profile',
            'userProfile'
        ]);
    }

    function isUserscriptDetailPage(data = NhentaiUserscriptBridge.getData()) {
        return isUserscriptPageName(data, ['galleryDetail', 'gallery']);
    }

    function debounceUserscriptRefresh(refresh) {
        const delayed = debounce((data, receivedGen) => {
            if (currentPageSession().generation === receivedGen) refresh(data);
        }, 80);
        return (data = NhentaiUserscriptBridge.getData()) => {
            const receivedGen = currentPageSession().generation;
            captureGalleryBlacklistGeneration(data, receivedGen);
            delayed(data, receivedGen);
        };
    }

    const scheduleUserscriptListRefresh = debounceUserscriptRefresh(data => {
        if (!isUserscriptListPage(data)) return;
        runUITranslation(document);
        refreshGalleryEnhancements(document, {
            translate: true,
            metaData: data
        });
    });

    const scheduleUserscriptDetailRefresh = debounceUserscriptRefresh(data => {
        if (!isUserscriptDetailPage(data)) return;
        resetTagTranslationState(document);
        runUITranslation(document);
        refreshGalleryEnhancements(document, {
            translate: true,
            metaData: data
        });
        void refreshDetailQuickBlacklistButtons(document);
        ReadingMode.refresh();
    });

    const PageScopedMounts = {
        galleryDetailUnsubscribe: null,
        galleryDataUnsubscribe: null,
        settingsUnsubscribe: null,
        favoritesUnsubscribe: null,
        profileUnsubscribe: null,
        galleriesUnsubscribe: null,
        started: false,

        async init() {
            if (this.started) return;
            this.started = true;
            await NhentaiUserscriptBridge.ready();
            this.galleryDetailUnsubscribe = NhentaiUserscriptBridge.whilePage('galleryDetail', () => {
                ReadingMode.mountGalleryDetail();
                refreshDetailQuickBlacklistButtons(document);
                scheduleUserscriptDetailRefresh();
                return () => {
                    clearDetailQuickBlacklistButtons(document);
                    ReadingMode.unmountGalleryDetail();
                };
            }) || null;

            this.settingsUnsubscribe = NhentaiUserscriptBridge.whilePage('settings', () => {
                UserSettingsBlacklistFilter.init(document);
                return () => {
                    UserSettingsBlacklistFilter.teardown(document);
                };
            }) || null;

            this.favoritesUnsubscribe = NhentaiUserscriptBridge.whilePage('favorites', () => {
                scheduleUserscriptListRefresh();
                return () => {};
            }) || null;

            this.profileUnsubscribe = NhentaiUserscriptBridge.whilePage('profile', () => {
                scheduleUserscriptListRefresh();
                return () => {};
            }) || null;

            this.galleryDataUnsubscribe = NhentaiUserscriptBridge.onGallery((gallery, data) => {
                if (!gallery || !isUserscriptDetailPage(data)) return;
                scheduleUserscriptDetailRefresh({ ...data, gallery });
            }) || null;

            this.galleriesUnsubscribe = NhentaiUserscriptBridge.onGalleries((galleries, data) => {
                if (!isUserscriptListPage(data) || !Array.isArray(galleries) || galleries.length === 0) return;
                scheduleUserscriptListRefresh({ ...data, galleries });
            }) || null;
        }
    };

    const Bootstrap = {
        runSyncPhase() {
            const step = Startup.step;
            step('preview', bindPreviewOwnership);
            step('observers', initDynamicObservers);
            initCoreUI(step);
            step('routes', initRouteWatcher);
            step('list-tools', () => ListTools.start());
            step('shortcuts', bindGlobalInteractions);
            step('galleries', initPageMetaFeatures);
            step('page-data', () => PageScopedMounts.init());
        },

        async runAsyncPhase() {
            // 云同步独立启动。存储、锁和网络的等待或失败都不能挡住搜索表单和词库。
            void Promise.resolve().then(() => {
                const unbind = GitHubSyncData.bindLocalChanges(domain => GitHubSync.notifyLocalChange(domain));
                return GitHubSync.init(unbind);
            }).catch(() => console.warn('[nHentai Pro] GitHub sync initialization failed'));
            await initSearchAndTranslation();
        },

        async start() {
            console.log('[nHentai Pro] 正在启动...');
            const boot = typeof Startup === 'undefined' ? null : Startup;
            boot?.setPhase('storage');
            await GMCompat.init();
            boot?.setPhase('config');
            Config.load();
            boot?.configure(GMCompat.capabilities.storage, GMCompat.failedReadCount,
                getSettingsLanguage() === 'en', !GMCompat.capabilities.menuCommand || Config.get('showPageSettingsButton'),
                Config.get('showLangDropDown'));
            boot?.setPhase('ui');
            this.runSyncPhase();
            boot?.setPhase('dictionary');
            await this.runAsyncPhase();
            boot?.setPhase('ready');
        }
    };

    async function main() {
        await Bootstrap.start();
    }

    Startup.bind(main, restorePageUI);
    } catch (error) {
        Startup.fail('modules', error);
        throw error;
    }
})();
