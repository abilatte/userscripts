    // ===== 6. 无限滚动与路由同步 =====
    let lastObservedUrl = location.href;
    let suppressRouteRefreshUntil = 0;
    let suppressedRouteUrl = '';

    function normalizeRouteUrl(url = location.href) {
        try {
            const parsed = new URL(url, location.origin);
            return `${parsed.pathname}${parsed.search}`;
        } catch (error) {
            return String(url || '');
        }
    }

    function suppressRouteRefresh(duration = 1500, routeUrl = location.href) {
        suppressRouteRefreshUntil = Date.now() + duration;
        suppressedRouteUrl = normalizeRouteUrl(routeUrl);
    }

    function isRouteRefreshSuppressed(url = location.href) {
        if (Date.now() >= suppressRouteRefreshUntil) return false;
        return normalizeRouteUrl(url) === suppressedRouteUrl;
    }

    function syncObservedUrl(url = location.href) {
        // 路由刷新会合并多次导航，离开时立即作废旧标记，避免快速往返漏判。
        const route = normalizeRouteUrl(url);
        if (route !== InfiniteScroll.deferredRouteSyncFromUrl) InfiniteScroll.deferredRouteSyncFromUrl = '';
        if (route !== InfiniteScroll.viewportRouteUrl) InfiniteScroll.viewportRouteUrl = '';
        if (route !== suppressedRouteUrl) suppressRouteRefreshUntil = 0;
        lastObservedUrl = url;
    }

    function recordInfiniteScrollDebug(key, value) {
        if (typeof Diagnostics === 'undefined') return;
        Diagnostics.recordInfiniteScrollDebug?.(key, value);
    }

    function getInfiniteScrollDebug() {
        if (typeof Diagnostics === 'undefined') return {};
        return Diagnostics.getInfiniteScrollDebug?.() || {};
    }

    function resetInfiniteScrollDebug() {
        if (typeof Diagnostics === 'undefined') return;
        Diagnostics.resetInfiniteScrollDebug?.();
    }

    const InfiniteScroll = {
        observer: null,
        sentinel: null,
        scrollHandler: null,
        userscriptPaginationUnsubscribe: null,
        nextUrl: '',
        status: 'idle',
        loading: false,
        pendingRequestUrl: '',
        pendingRequestToken: '',
        lastLoadedPageUrl: '',
        lastSyncedRouteUrl: '',
        viewportRouteUrl: '',
        pageSections: [],
        deferredRouteSyncFromUrl: '',
        userScrolledSinceInit: false,
        inputIntentSinceInit: false,
        visibilityCheckTimers: [],
        nextUrlRecoveryTimers: [],
        paginationRecoveryAttempts: 0,
        lastAttemptAt: 0,
        currentListKey: '',
        basePageNumber: 0,
        originRouteUrl: '',
        loadedUrls: new Set(),
        wheelHandler: null,
        touchHandler: null,
        retryTimer: null,
        failureStatus: 0,
        accountError: '',
        middleClickHandler: null,
        generation: 0,
        requestSerial: 0,
        // 连续失败达到上限后停止自动重试，改为点击哨兵手动重试。
        maxAutoRetries: 3,
        retryBaseDelayMs: 1200,
        consecutiveErrors: 0,
        retryNotBefore: 0,
        manualRetryRequired: false,
        // 语言筛选/黑名单把整页都隐藏时哨兵一直可见，连续空页达到上限后暂停自动加载。
        maxConsecutiveEmptyPages: 5,
        consecutiveEmptyPages: 0,
        pausedForEmptyPages: false,
        offscreenObserver: null,

        isListPage() {
            if (!Config.get('enableInfiniteScroll')) return false;
            if (/^\/g\/\d+/.test(location.pathname)) return false;
            return Boolean(document.querySelector(GALLERY_SELECTORS.gallery));
        },

        getContentRoot() {
            const root = document.getElementById('content');
            return root?.querySelector(':scope > div.container > .gallery-grid')?.parentElement || root;
        },

        getListKey(href = location.href) {
            const url = new URL(href, location.origin);
            if (/^\/user\/favorites\/?$/.test(url.pathname)) {
                // 站点生成的分页链接可能补尾斜杠，且省略默认排序与空搜索词。
                const sort = privateFavoritesSort(url.searchParams.get('sort'));
                return '/user/favorites?sort=' + sort + '&q=' + encodeURIComponent(url.searchParams.get('q') || '');
            }
            url.searchParams.delete('page');
            return `${url.pathname}?${url.searchParams.toString()}`;
        },

        getCurrentRouteUrl() {
            return `${location.pathname}${location.search}`;
        },

        markActivationSource(source = '') {
            if (!source) return;
            recordInfiniteScrollDebug('lastActivationSource', source);
        },

        recordResetReason(reason = '') {
            if (!reason) return;
            recordInfiniteScrollDebug('lastResetReason', reason);
        },

        getTailPagination(root = document) {
            if (!root) return null;

            const directChildren = Array.from(root.children || []);
            for (let index = directChildren.length - 1; index >= 0; index--) {
                const node = directChildren[index];
                if (node?.matches?.(GALLERY_SELECTORS.pagination)) {
                    return node;
                }
            }

            const paginations = queryAll(root, GALLERY_SELECTORS.pagination);
            return paginations.length ? paginations[paginations.length - 1] : null;
        },

        getNextUrl(root = document) {
            const pagination = this.getTailPagination(root);
            if (pagination?.dataset?.nhFavoritesPager === '1') return '';
            const nextLink = pagination?.querySelector?.('a.next') || null;
            const href = nextLink?.getAttribute?.('href') ?? nextLink?.href;
            const link = getSameOriginUrl(href, location.href);
            // SPA 先切换 URL 再更新原分页，不能把旧排序的下一页拼到新列表。
            if (link && /^\/user\/favorites\/?$/.test(location.pathname) && this.getListKey(link.href) !== this.getListKey()) return '';
            return link?.href || '';
        },

        deriveImplicitNextUrl() {
            const isHome = location.pathname === '/' && !new URL(location.href).searchParams.has('page');
            if (!isHome) return '';
            return `${location.origin}/?page=2`;
        },

        deriveUserscriptNextUrl(pagination = null) {
            const pageInfo = pagination || NhentaiUserscriptBridge.getData()?.pagination || null;
            const currentPage = Number(pageInfo?.page || 0);
            const totalPages = Number(pageInfo?.numPages || 0);
            if (!Number.isFinite(currentPage) || !Number.isFinite(totalPages) || currentPage <= 0 || totalPages <= 0) {
                return '';
            }
            if (currentPage >= totalPages) return '';
            return NhentaiUserscriptBridge.buildPageUrl(currentPage + 1);
        },

        syncNextUrlFromDom(root = this.getContentRoot(), { preserveWhenMissing = false, source = 'dom' } = {}) {
            const domNextUrl = this.getNextUrl(root);
            const hasApiAppendedPages = this.hasAppendedPageNodes(root) && Boolean(this.lastLoadedPageUrl);
            const nextUrl = domNextUrl
                || (hasApiAppendedPages ? this.nextUrl : (this.deriveUserscriptNextUrl() || this.deriveImplicitNextUrl()));
            recordInfiniteScrollDebug('lastNextUrlSyncSource', `${source}:${nextUrl ? 'hit' : 'miss'}${!nextUrl && preserveWhenMissing ? ':preserved' : ''}`);
            if (nextUrl || !preserveWhenMissing) {
                this.nextUrl = nextUrl;
            }
            return this.nextUrl;
        },

        syncNextUrlFromUserscriptPagination(pagination = null) {
            if (!this.isListPage()) return;
            if (this.hasAppendedPageNodes() && this.lastLoadedPageUrl) {
                const loadedPage = this.getPageNumberFromUrl(this.lastLoadedPageUrl);
                const bridgePage = Number(pagination?.page || 0);
                if (loadedPage > bridgePage) return;
            }
            const nextUrl = this.deriveUserscriptNextUrl(pagination);
            if (!nextUrl && this.hasNextPage()) return;
            this.nextUrl = nextUrl;
            if (!this.isLoadingState()) {
                this.syncStatusByNextUrl();
            } else {
                this.updateSentinelState();
            }
        },

        hasUserScrollActivation() {
            if (this.hasReadingOverlay()) return false;
            if (this.userScrolledSinceInit || this.inputIntentSinceInit || window.scrollY > 8) return true;
            // 过滤后首屏可能没有滚动条。无操作时最多补五页，出现滚动条后等待用户继续。
            const root = document.scrollingElement || document.documentElement;
            return root?.scrollHeight > 0 && root.scrollHeight <= window.innerHeight + 1
                && this.loadedUrls.size < this.maxConsecutiveEmptyPages;
        },

        clearScheduledVisibilityChecks() {
            this.visibilityCheckTimers.forEach(timer => clearTimeout(timer));
            this.visibilityCheckTimers = [];
        },

        clearScheduledNextUrlRecovery() {
            this.nextUrlRecoveryTimers.forEach(timer => clearTimeout(timer));
            this.nextUrlRecoveryTimers = [];
        },

        resetPaginationRecovery() {
            this.paginationRecoveryAttempts = 0;
        },

        scheduleVisibilityChecks() {
            this.clearScheduledVisibilityChecks();
            const delays = [120, 360, 900];
            this.visibilityCheckTimers = delays.map(delay => setTimeout(() => {
                this.checkSentinelVisibility(`visibility-${delay}`);
            }, delay));
        },

        recoverNextUrlFromDom() {
            if (this.isLoadingState() || !this.isListPage()) return false;
            const contentRoot = this.getContentRoot();
            if (!contentRoot) return false;
            const nextUrl = this.syncNextUrlFromDom(contentRoot, { preserveWhenMissing: false, source: 'recovery-window' });
            if (!nextUrl) return false;
            this.ensureSentinel(contentRoot);
            this.syncStatusByNextUrl();
            this.ensureFallbackListener();
            this.observe();
            return true;
        },

        scheduleNextUrlRecoveryChecks() {
            this.clearScheduledNextUrlRecovery();
            const delays = [120, 360, 900, 1600];
            const generation = this.generation;
            this.nextUrlRecoveryTimers = delays.map(delay => setTimeout(() => {
                if (generation !== this.generation) return;
                const recovered = this.recoverNextUrlFromDom();
                if (recovered) {
                    this.clearScheduledNextUrlRecovery();
                }
            }, delay));
        },

        hasNextPage() {
            return Boolean(this.nextUrl);
        },

        isLoadingState() {
            return this.status === 'loading';
        },

        nextGeneration() {
            this.generation += 1;
            this.requestSerial = 0;
            this.pendingRequestToken = '';
            return this.generation;
        },

        createRequestToken() {
            const token = `${this.generation}:${++this.requestSerial}`;
            this.pendingRequestToken = token;
            return token;
        },

        isRequestTokenActive(token) {
            return Boolean(token) && token === this.pendingRequestToken;
        },

        setStatus(status, { sentinelState = '' } = {}) {
            this.status = status;
            this.loading = status === 'loading';
            if (status !== 'loading') {
                this.pendingRequestUrl = '';
                this.pendingRequestToken = '';
            }
            this.updateSentinelState(sentinelState);
        },

        syncStatusByNextUrl({ sentinelState = '' } = {}) {
            if (this.hasNextPage() && (this.manualRetryRequired || Date.now() < this.retryNotBefore)) {
                this.setStatus('error');
                return;
            }
            this.setStatus(this.hasNextPage() ? 'idle' : 'done', { sentinelState });
        },

        getStats() {
            const isListPage = this.isListPage();
            const contentRoot = this.getContentRoot();
            const sentinelText = this.sentinel?.textContent?.replace(/\s+/g, ' ').trim() || '';
            return {
                isListPage,
                currentRouteUrl: this.getCurrentRouteUrl(),
                currentListKey: this.currentListKey || (isListPage ? this.getListKey() : ''),
                nextUrl: this.nextUrl || '',
                pendingRequestUrl: this.pendingRequestUrl || '',
                pendingRequestToken: this.pendingRequestToken || '',
                lastLoadedPageUrl: this.lastLoadedPageUrl || '',
                lastSyncedRouteUrl: this.lastSyncedRouteUrl,
                deferredRouteSyncFromUrl: this.deferredRouteSyncFromUrl,
                status: this.status,
                loading: this.loading,
                userScrolledSinceInit: this.userScrolledSinceInit,
                inputIntentSinceInit: this.inputIntentSinceInit,
                loadedUrlCount: this.loadedUrls.size,
                sentinelPresent: Boolean(this.sentinel && this.sentinel.isConnected),
                sentinelText,
                basePageNumber: this.basePageNumber,
                originRouteUrl: this.originRouteUrl || '',
                paginationRecoveryAttempts: this.paginationRecoveryAttempts,
                hasPaginationContext: Boolean(this.getTailPagination(contentRoot)),
                hasAppendedPageNodes: this.hasAppendedPageNodes(contentRoot),
                ...getInfiniteScrollDebug(),
                generation: this.generation
            };
        },

        getPageNumberFromUrl(url = location.href) {
            try {
                const parsedUrl = new URL(url, location.origin);
                const page = Number(parsedUrl.searchParams.get('page') || '1');
                return Number.isFinite(page) && page > 0 ? page : 1;
            } catch (error) {
                return 1;
            }
        },

        getPageMarkerText(pageNumber) {
            return getUIText('infinite_page_marker').replace('{page}', String(Number(pageNumber) || 1));
        },

        createPageMarker(pageNumber) {
            const marker = document.createElement('div');
            marker.className = 'nh-scroll-page-marker';
            marker.dataset.pageNumber = String(pageNumber);
            marker.textContent = this.getPageMarkerText(pageNumber);
            return marker;
        },

        markInfiniteAppended(node) {
            if (!node) return node;
            node.dataset.nhInfiniteAppended = '1';
            return node;
        },

        hasAppendedPageNodes(contentRoot = this.getContentRoot()) {
            return Boolean(queryOne(contentRoot, '[data-nh-infinite-appended="1"]'));
        },

        removeAppendedPageNodes(contentRoot = this.getContentRoot()) {
            if (!contentRoot) return;
            queryAll(contentRoot, '[data-nh-infinite-appended="1"]').forEach(node => node.remove());
        },

        removeExistingPagination(contentRoot) {
            // 收藏页切换排序时会复用同一个分页节点，保留它供站点更新链接。
            const favorites = /^\/user\/favorites\/?$/.test(location.pathname);
            queryAll(contentRoot, GALLERY_SELECTORS.pagination).forEach(pagination => {
                if (favorites && !pagination.dataset.nhInfiniteAppended) pagination.dataset.nhFavoritesPager = '1';
                else pagination.remove();
            });
            const sentinel = contentRoot.querySelector('#nh-infinite-sentinel');
            sentinel?.remove();
        },

        clearPageMarkers(contentRoot = this.getContentRoot()) {
            if (!contentRoot) return;
            queryAll(contentRoot, '.nh-scroll-page-marker').forEach(marker => marker.remove());
        },

        ensureInitialPageMarker(contentRoot) {
            const firstContainer = queryOne(contentRoot, GALLERY_SELECTORS.listContainer);
            if (!firstContainer) return;
            const pageNumber = this.getPageNumberFromUrl(location.href);
            const isImplicitHomePageOne = location.pathname === '/' && !new URL(location.href).searchParams.has('page') && pageNumber === 1;
            if (isImplicitHomePageOne) return;
            const existingMarker = firstContainer.previousElementSibling;
            if (existingMarker?.classList?.contains('nh-scroll-page-marker')) {
                existingMarker.dataset.pageNumber = String(pageNumber);
                existingMarker.textContent = this.getPageMarkerText(pageNumber);
                return;
            }
            firstContainer.before(this.createPageMarker(pageNumber));
        },

        ensureSentinel(contentRoot) {
            if (!this.sentinel || !this.sentinel.isConnected) {
                this.sentinel = document.createElement('button');
                this.sentinel.type = 'button';
                this.sentinel.id = 'nh-infinite-sentinel';
                this.sentinel.addEventListener('click', () => this.handleSentinelClick());
            }
            contentRoot.appendChild(this.sentinel);
            this.updateSentinelState();
        },

        resetRetryState() {
            clearTimeout(this.retryTimer);
            this.retryTimer = null;
            this.failureStatus = 0;
            this.accountError = '';
            this.consecutiveErrors = 0;
            this.retryNotBefore = 0;
            this.manualRetryRequired = false;
        },

        resetEmptyPageState() {
            this.consecutiveEmptyPages = 0;
            this.pausedForEmptyPages = false;
        },

        scheduleRetry() {
            clearTimeout(this.retryTimer);
            if (!this.sentinel) return;
            const generation = this.generation;
            const delay = Math.max(0, this.retryNotBefore - Date.now());
            this.retryTimer = setTimeout(() => {
                if (generation !== this.generation || !this.sentinel?.isConnected || this.isLoadingState()) return;
                if (this.pauseForRateLimit()) return;
                this.syncStatusByNextUrl();
                if (!this.manualRetryRequired && this.hasNextPage()) this.observe();
            }, this.failureStatus === 429 ? Math.min(1000, delay + 20) : delay + 20);
        },

        pauseForRateLimit() {
            const shared = GalleryMeta.getRateLimitRemainingMs?.() || 0;
            const now = Date.now();
            if (!shared && !(this.failureStatus === 429 && this.retryNotBefore > now)) return false;
            this.failureStatus = 429;
            this.retryNotBefore = Math.max(this.retryNotBefore, now + shared);
            this.setStatus('error');
            this.disconnectObserver();
            this.scheduleRetry();
            return true;
        },

        isAutoLoadPaused(manual) {
            return !manual && typeof GalleryRuntimeBridge !== 'undefined' && GalleryRuntimeBridge.isPassiveNetworkPaused?.();
        },

        assertCanFetch(session, manual) {
            assertPageSession(session);
            if (this.isAutoLoadPaused(manual)) {
                throw Object.assign(new Error('Automatic pagination paused'), { paused: true });
            }
            if (GalleryMeta.getRateLimitRemainingMs?.() > 0) {
                throw Object.assign(new Error('Pagination cooldown'), { cooldown: true });
            }
        },

        // 就绪时也可直接点击。手动重试同样遵守服务端退避。
        handleSentinelClick({ singlePage = false } = {}) {
            if (this.isLoadingState() || !this.hasNextPage() || this.hasReadingOverlay()) return;
            if (this.pauseForRateLimit()) return;
            this.resetRetryState();
            this.resetEmptyPageState();
            this.lastAttemptAt = 0;
            this.markActivationSource(singlePage ? 'filter-next' : 'sentinel-click');
            this.inputIntentSinceInit = !singlePage;
            this.syncStatusByNextUrl();
            return this.loadNextPage({ manual: true });
        },

        updateSentinelState(state = '') {
            if (!this.sentinel) return;
            this.sentinel.classList.remove('is-loading', 'is-error', 'is-done', 'is-actionable');

            const seconds = Math.ceil((this.retryNotBefore - Date.now()) / 1000);
            const limited = this.failureStatus === 429 && seconds > 0;
            let key = 'infinite_ready';
            if (state === 'syncing') {
                key = 'infinite_sync';
            } else if (state === 'error' || this.status === 'error') {
                if (limited) key = 'infinite_limited';
                else if (this.failureStatus === 400) key = 'infinite_bad_request';
                else if ([401, 403].includes(this.failureStatus)) key = 'infinite_auth';
                else key = this.manualRetryRequired ? 'infinite_error_manual' : 'infinite_error';
                this.sentinel.classList.add('is-error');
            } else if (state === 'loading' || this.isLoadingState()) {
                key = 'infinite_loading';
                this.sentinel.classList.add('is-loading');
            } else if (state === 'done' || this.status === 'done' || !this.hasNextPage()) {
                key = 'infinite_done';
                this.sentinel.classList.add('is-done');
            } else if (this.pausedForEmptyPages) {
                key = 'infinite_paused_empty';
            }
            this.sentinel.disabled = limited || this.isLoadingState() || !this.hasNextPage() || state === 'syncing';
            if (!this.sentinel.disabled) this.sentinel.classList.add('is-actionable');
            this.sentinel.textContent = (!limited && this.accountError) || getUIText(key)
                .replace('{count}', String(this.consecutiveEmptyPages))
                .replace('{seconds}', String(seconds));
            if (typeof GalleryFilters !== 'undefined') GalleryFilters.syncEmpty?.();
        },

        // 离视口很远的已加载分页跳过渲染；进入视口附近前恢复，避免 paint containment 裁掉悬停浮层。
        observeOffscreenPage(container) {
            if (!container || typeof IntersectionObserver !== 'function') return;
            if (!window.CSS?.supports?.('content-visibility', 'auto')) return;
            if (!this.offscreenObserver) {
                this.offscreenObserver = new IntersectionObserver(entries => {
                    entries.forEach(entry => {
                        entry.target.classList.toggle('nh-offscreen-page', !entry.isIntersecting);
                    });
                }, { rootMargin: '1500px 0px' });
            }
            this.offscreenObserver.observe(container);
        },

        disconnectObserver() {
            if (this.observer) {
                this.observer.disconnect();
            }
        },

        setLoading(loading, state = '') {
            this.setStatus(loading ? 'loading' : 'idle', { sentinelState: state });
        },

        observe() {
            if (!this.sentinel || !this.hasNextPage()) return;
            if (!this.observer) {
                this.observer = new IntersectionObserver(entries => {
                    if (entries.some(entry => entry.isIntersecting) && this.hasUserScrollActivation()) {
                        this.markActivationSource('observer');
                        this.loadNextPage();
                    }
                }, { rootMargin: '300px 0px' });
            }
            this.disconnectObserver();
            this.observer.observe(this.sentinel);
            this.checkSentinelVisibility('observe-initial');
            this.scheduleVisibilityChecks();
        },

        ensureFallbackListener() {
            if (!this.scrollHandler) {
                this.scrollHandler = debounce(() => {
                    if (window.scrollY > 8) {
                        this.userScrolledSinceInit = true;
                        this.markActivationSource('scroll');
                    }
                    this.syncViewportRoute();
                    this.checkSentinelVisibility('scroll');
                }, 80);
                window.addEventListener('scroll', this.scrollHandler, { passive: true });
                window.addEventListener('resize', this.scrollHandler, { passive: true });
            }
            if (!this.wheelHandler) {
                this.wheelHandler = (event) => {
                    if (event.deltaY <= 0 || this.hasReadingOverlay()) return;
                    this.inputIntentSinceInit = true;
                    this.markActivationSource('wheel');
                    this.checkSentinelVisibility('wheel');
                };
                window.addEventListener('wheel', this.wheelHandler, { passive: true });
            }
            if (!this.touchHandler) {
                let startY = null;
                this.touchHandler = event => {
                    if (this.hasReadingOverlay() || event.touches.length !== 1) {
                        startY = null;
                        return;
                    }
                    const y = event.touches[0].clientY;
                    if (event.type === 'touchstart') startY = y;
                    else if (startY !== null && startY - y >= 16) {
                        startY = null;
                        this.inputIntentSinceInit = true;
                        this.checkSentinelVisibility('touch');
                    }
                };
                window.addEventListener('touchstart', this.touchHandler, { passive: true });
                window.addEventListener('touchmove', this.touchHandler, { passive: true });
            }
            if (!this.middleClickHandler) {
                this.middleClickHandler = (event) => {
                    if (event.button !== 1) return;
                    this.inputIntentSinceInit = true;
                    this.markActivationSource('middle-click');
                    this.scheduleVisibilityChecks();
                    this.checkSentinelVisibility('middle-click');
                };
                window.addEventListener('mousedown', this.middleClickHandler, { passive: true });
            }
        },

        checkSentinelVisibility(source = 'manual-check') {
            if (!this.sentinel || !this.hasNextPage() || this.isLoadingState() || !this.hasUserScrollActivation()) return;
            if (this.pauseForRateLimit() || Date.now() < this.retryNotBefore) return;
            const rect = this.sentinel.getBoundingClientRect();
            if (rect.top <= window.innerHeight + 520) {
                this.markActivationSource(source);
                this.loadNextPage();
            }
        },

        cleanup(options) {
            this.userscriptPaginationUnsubscribe?.();
            this.userscriptPaginationUnsubscribe = null;
            this.cleanupList(options);
        },

        // 分页订阅跨列表复用，切页只释放本次列表的资源。
        cleanupList({ keepLoadedUrls = false } = {}) {
            const contentRoot = this.getContentRoot();
            this.nextGeneration();
            this.disconnectObserver();
            if (this.observer) {
                this.observer = null;
            }
            if (this.scrollHandler) {
                window.removeEventListener('scroll', this.scrollHandler);
                window.removeEventListener('resize', this.scrollHandler);
                this.scrollHandler = null;
            }
            if (this.wheelHandler) {
                window.removeEventListener('wheel', this.wheelHandler);
                this.wheelHandler = null;
            }
            if (this.touchHandler) {
                window.removeEventListener('touchstart', this.touchHandler);
                window.removeEventListener('touchmove', this.touchHandler);
                this.touchHandler = null;
            }
            if (this.middleClickHandler) {
                window.removeEventListener('mousedown', this.middleClickHandler);
                this.middleClickHandler = null;
            }
            if (this.sentinel?.isConnected) {
                this.sentinel.remove();
            }
            this.sentinel = null;
            if (this.offscreenObserver) {
                this.offscreenObserver.disconnect();
                this.offscreenObserver = null;
            }
            this.resetRetryState();
            this.resetEmptyPageState();
            if (contentRoot) {
                queryAll(contentRoot, '[data-nh-favorites-pager]').forEach(node => node.removeAttribute('data-nh-favorites-pager'));
                this.removeAppendedPageNodes(contentRoot);
                this.clearPageMarkers(contentRoot);
            }
            this.clearScheduledVisibilityChecks();
            this.clearScheduledNextUrlRecovery();
            this.status = 'idle';
            this.loading = false;
            this.pendingRequestUrl = '';
            this.pendingRequestToken = '';
            this.lastLoadedPageUrl = '';
            this.lastSyncedRouteUrl = '';
            this.viewportRouteUrl = '';
            this.pageSections = [];
            this.deferredRouteSyncFromUrl = '';
            this.userScrolledSinceInit = false;
            this.inputIntentSinceInit = false;
            this.nextUrl = '';
            this.lastAttemptAt = 0;
            this.currentListKey = '';
            this.basePageNumber = 0;
            this.originRouteUrl = '';
            this.resetPaginationRecovery();
            resetInfiniteScrollDebug();
            if (!keepLoadedUrls) {
                this.loadedUrls.clear();
            }
        },

        safeThumbnail(src, base = location.href) {
            if (typeof src !== 'string' || !src.trim()) return '';
            try {
                const url = new URL(src, base);
                if (url.username || url.password || !/^https?:$/.test(url.protocol)) return '';
                return url.origin === location.origin || /^https:\/\/t[1-4]?\.nhentai\.net$/.test(url.origin)
                    ? url.href : '';
            } catch {
                return '';
            }
        },

        rebuildPagination(source, base) {
            const pagination = document.createElement('section');
            pagination.className = 'pagination';
            const current = this.getPageNumberFromUrl(base.href);
            for (const link of queryAll(source, 'a[href]')) {
                const url = getSameOriginUrl(link.getAttribute('href'), base.href);
                if (!url || url.pathname !== base.pathname) continue;
                const value = url.searchParams.get('page') ?? '1';
                const page = Number(value);
                if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(page) || page === current) continue;
                // 仅复用页码；列表路径和其它查询参数全部来自已校验的请求。
                const anchor = document.createElement('a');
                anchor.href = NhentaiUserscriptBridge.buildPageUrl(page, base.href);
                anchor.textContent = String(page);
                if (link.classList.contains('next') && page > current) anchor.className = 'next';
                else if (link.classList.contains('previous') && page < current) anchor.className = 'previous';
                else anchor.className = 'page';
                pagination.appendChild(anchor);
            }
            return pagination.childElementCount ? pagination : null;
        },

        parseNextPageDocument(htmlText, base) {
            // template 的内容保持惰性。只读取原始属性，不采用返回文档的 base，也不移植任何节点。
            const template = document.createElement('template');
            template.innerHTML = htmlText;
            const source = queryOne(template.content, GALLERY_SELECTORS.listContainer);
            const entries = [];
            for (const card of queryAll(source, GALLERY_SELECTORS.gallery)) {
                const id = getGalleryNodeId(card);
                if (!id) continue;
                const img = queryOne(card.querySelector(GALLERY_SELECTORS.coverLink), 'img');
                const entry = {
                    id,
                    english_title: queryOne(card, '.caption')?.textContent?.trim() || img?.getAttribute('alt') || '',
                    thumbnail: this.safeThumbnail(img?.getAttribute('data-src'), base.href)
                        || this.safeThumbnail(img?.getAttribute('src'), base.href),
                    languages: Object.values(LANG_CLASS_MAP).flat().filter(name => card.classList.contains(name))
                };
                const tags = card.getAttribute('data-tags');
                if (tags && /^\s*\d+(?:\s+\d+)*\s*$/.test(tags)) {
                    entry.tag_ids = normalizeGalleryTagIds({ tag_ids: tags.trim().split(/\s+/) });
                }
                if (card.classList.contains('blacklisted')) entry.blacklisted = true;
                entries.push(entry);
            }
            const pagination = this.rebuildPagination(queryOne(template.content, GALLERY_SELECTORS.pagination), base);
            return { entries, pagination };
        },

        async resolveApiTagId(namespace, slug, requestToken, beforeFetch) {
            const key = `${namespace}:${slug}`;
            if (resolvedTagIds.has(key)) return resolvedTagIds.get(key);
            const currentTag = NhentaiUserscriptBridge.getCurrentTag();
            if (
                currentTag
                && String(currentTag.type || '') === String(namespace)
                && String(currentTag.slug || '') === String(slug)
                && Number(currentTag.id) > 0
            ) {
                return rememberNhentaiTagId(key, currentTag.id);
            }
            const tagId = await requestNhentaiTagId(namespace, slug, beforeFetch);
            return this.isRequestTokenActive(requestToken) ? tagId : 0;
        },

        createRemoveFavoriteButton(gallery, id) {
            const session = currentPageSession();
            const { accountEpoch } = session;
            const ownerId = session.ownerId || session.siteId;
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'remove-button nh-unfavorite';
            button.title = getUIText('unfavorite');
            button.setAttribute('aria-label', button.title);
            button.textContent = '×';
            button.onclick = async event => {
                event.preventDefault();
                event.stopPropagation();
                if (button.disabled) return;
                button.disabled = true;
                const owner = currentPageSession();
                try {
                    let state;
                    if (typeof FavoriteService !== 'undefined') {
                        state = await FavoriteService.remove(id, accountEpoch, ownerId);
                    } else {
                        if (owner.accountEpoch !== accountEpoch) throw Object.assign(new Error('Account changed'), { accountChanged: true });
                        const userId = await verifyPageSessionOwner(owner, { ownerId });
                        state = await requestFavoriteState(id, 'DELETE', owner, () => assertAccountOwner(owner, userId, ownerId));
                    }
                    if (state === 'unfavorited' && currentPageSession() === owner) gallery.remove();
                } catch (error) {
                    if (error.status === 401) expirePageSession(owner);
                    const message = error.accountChanged || error.accountMismatch
                        ? accountErrorText(error) : getApiFailureText('unfavorite', error.status);
                    showToast(message, { type: 'error' });
                } finally {
                    button.disabled = false;
                }
            };
            return button;
        },

        buildGalleryListContainerFromEntries(entries, pathname = location.pathname) {
            const isSearchGrid = /^\/search\/?$/.test(pathname) || Boolean(queryOne(this.getContentRoot(), '.gallery-grid'));
            const container = document.createElement('div');
            container.className = isSearchGrid ? 'gallery-grid' : 'container index-container';

            entries.forEach(entry => {
                const id = String(entry?.id || '');
                if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) return;
                const tagIds = Array.isArray(entry.tag_ids)
                    ? entry.tag_ids.map(tid => Number(tid)).filter(tid => Number.isFinite(tid) && tid > 0)
                    : [];

                const gallery = document.createElement('div');
                gallery.className = 'gallery';
                if (Array.isArray(entry.languages)) {
                    for (const name of Object.values(LANG_CLASS_MAP).flat()) {
                        if (entry.languages.includes(name)) gallery.classList.add(name);
                    }
                }
                if (tagIds.includes(Number(LANG_IDS.CHINESE))) gallery.classList.add('lang-cn');
                if (tagIds.includes(Number(LANG_IDS.ENGLISH))) gallery.classList.add('lang-gb');
                if (tagIds.includes(Number(LANG_IDS.JAPANESE))) gallery.classList.add('lang-jp');
                if (tagIds.length) gallery.dataset.nhTagIds = tagIds.join(' ');
                if (entry.blacklisted === true) gallery.dataset.nhBlacklisted = 'true';

                const cover = document.createElement('a');
                cover.className = 'cover';
                cover.href = new URL('/g/' + id + '/', window.location.origin).href;
                const tw = Number(entry.thumbnail_width) || 0;
                const th = Number(entry.thumbnail_height) || 0;
                const paddingRatio = (tw > 0 && th > 0) ? ((th / tw) * 100).toFixed(2).replace(/\.00$/, '') : '140';
                cover.style.padding = `0 0 ${paddingRatio}%`;

                const title = String(entry.english_title || entry.japanese_title || '');
                const img = document.createElement('img');
                img.loading = 'lazy';
                img.className = 'lazyload';
                img.alt = title;
                const thumbPath = typeof entry.thumbnail === 'string' ? entry.thumbnail : (entry.thumbnail?.path || '');
                const thumbSrc = this.safeThumbnail(buildThumbCandidateUrls(thumbPath)[0]);
                if (thumbSrc) img.src = thumbSrc;

                const caption = document.createElement('div');
                caption.className = 'caption';
                caption.textContent = title;

                cover.appendChild(img);
                cover.appendChild(caption);
                gallery.appendChild(cover);
                if (/^\/user\/favorites\/?$/.test(pathname)) {
                    gallery.appendChild(this.createRemoveFavoriteButton(gallery, id));
                }
                container.appendChild(gallery);
            });

            return container;
        },

        async fetchNextPageViaApi(requestUrl, requestToken, session = currentPageSession(), manual = false) {
            const parsed = new URL(requestUrl, location.origin);
            const pathname = parsed.pathname;
            const page = this.getPageNumberFromUrl(requestUrl);
            const sort = parsed.searchParams.get('sort');
            let endpoint = '';
            const beforeFetch = () => {
                this.assertCanFetch(session, manual);
                if (requestToken && !this.isRequestTokenActive(requestToken)) throw new Error('Stale pagination request');
            };
            beforeFetch();
            const privateFavorites = /^\/user\/favorites\/?$/.test(pathname);

            if (pathname === '/') {
                endpoint = `/api/v2/galleries?page=${page}`;
            } else if (/^\/search\/?$/.test(pathname)) {
                const query = parsed.searchParams.get('q') || '';
                endpoint = `/api/v2/search?query=${encodeURIComponent(query)}&sort=${encodeURIComponent(sort || 'date')}&page=${page}`;
            } else if (privateFavorites) {
                endpoint = privateFavoritesEndpoint({
                    page, query: parsed.searchParams.get('q'), sort
                });
            } else {
                const nsMatch = pathname.match(/^\/(tag|artist|group|parody|character|language|category)\/([^/]+)\/?$/);
                if (!nsMatch) return null;
                const tagId = await this.resolveApiTagId(nsMatch[1], decodeURIComponent(nsMatch[2]), requestToken, beforeFetch);
                if (!tagId || !this.isRequestTokenActive(requestToken)) return null;
                endpoint = `/api/v2/galleries/tagged?tag_id=${tagId}&sort=${encodeURIComponent(sort || 'date')}&page=${page}`;
            }

            const payload = privateFavorites
                ? await requestPrivateFavoritesPage(endpoint, session, { beforeFetch })
                : await requestNhentaiApiJson(endpoint, { method: 'GET', beforeFetch });
            assertPageSession(session);
            const entries = Array.isArray(payload?.result)
                ? payload.result
                : (Array.isArray(payload?.galleries) ? payload.galleries : []);
            if (!entries.length) return null;

            const numPages = Number(payload?.num_pages || 0);
            if (!privateFavorites) GalleryMeta.rememberListResponse?.(endpoint, entries, numPages, session);
            const nextPageUrl = (Number.isFinite(numPages) && numPages > page)
                ? NhentaiUserscriptBridge.buildPageUrl(page + 1, requestUrl)
                : '';

            return {
                nextPageUrl,
                entries
            };
        },

        appendLoadedPage(contentRoot, entries, pagination, pageNumber, pathname, session = currentPageSession()) {
            assertPageSession(session);
            const container = this.buildGalleryListContainerFromEntries(entries, pathname);
            if (!container.childElementCount) throw new Error('No valid galleries in pagination response');
            assertPageSession(session);
            rememberGalleryListEntries(entries);
            assertPageSession(session);
            this.removeExistingPagination(contentRoot);
            const shouldWrapSearchGrid = container.matches?.('.gallery-grid') && !contentRoot.matches('.container');
            const pageMarker = this.markInfiniteAppended(this.createPageMarker(pageNumber));

            if (shouldWrapSearchGrid) {
                const wrapper = this.markInfiniteAppended(document.createElement('div'));
                wrapper.className = 'container';
                wrapper.appendChild(pageMarker);
                this.markInfiniteAppended(container);
                wrapper.appendChild(container);
                contentRoot.appendChild(wrapper);
            } else {
                contentRoot.appendChild(pageMarker);
                this.markInfiniteAppended(container);
                contentRoot.appendChild(container);
            }
            if (pagination) {
                this.markInfiniteAppended(pagination);
                contentRoot.appendChild(pagination);
                runUITranslation(pagination);
            }
            this.ensureSentinel(contentRoot);
            refreshGalleryEnhancements(container, {
                translate: true,
                metaData: { galleries: entries }
            });
            this.observeOffscreenPage(container);
            this.trackEmptyPage(container);
            return { marker: pageMarker, container };
        },

        trackEmptyPage(container) {
            const galleries = queryAll(container, GALLERY_SELECTORS.gallery);
            // offsetParent 为 null 表示被语言筛选或黑名单隐藏（display: none）。
            const hasVisibleGallery = galleries.some(gallery => gallery.offsetParent !== null);
            if (hasVisibleGallery) {
                this.resetEmptyPageState();
                return;
            }
            this.consecutiveEmptyPages += 1;
            if (this.consecutiveEmptyPages >= this.maxConsecutiveEmptyPages) {
                this.pausedForEmptyPages = true;
            }
        },

        hasReadingOverlay() {
            return OverlayScrollLock.isLocked()
                || !!document.getElementById('nh-preview-modal')
                || !!document.getElementById('nh-settings-overlay') || ReadingMode.isOpen();
        },

        // 页尾决定下一次请求，视口决定刷新、复制链接和浏览器返回时的页码。
        // 以视口上方三分之一为阅读位置，贴底时允许最后一页不足一屏。
        syncViewportRoute() {
            if (!this.pageSections.length || this.isLoadingState() || this.hasReadingOverlay()
                || this.currentListKey !== this.getListKey() || this.getCurrentRouteUrl() !== this.lastSyncedRouteUrl) return;
            const last = this.pageSections.at(-1);
            if (!last.marker.isConnected) return;
            const bottom = window.scrollY + window.innerHeight >= document.scrollingElement?.scrollHeight - 2;
            const line = bottom ? window.innerHeight : window.innerHeight / 3;
            let lo = 0, hi = window.scrollY > 8 ? this.pageSections.length : 0;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (this.pageSections[mid].marker.getBoundingClientRect().top <= line) lo = mid + 1;
                else hi = mid;
            }
            // 整页被筛选隐藏时，不把只有分隔线的页作为刷新目标。
            while (lo && !Array.from(this.pageSections[lo - 1].container.children).some(node => node.offsetWidth)) lo--;
            const route = lo ? this.pageSections[lo - 1].url : this.originRouteUrl;
            if (normalizeRouteUrl(route) !== this.lastSyncedRouteUrl) this.syncRouteAfterAppend(route, location.href);
            this.viewportRouteUrl = this.lastSyncedRouteUrl;
        },

        recoverList() {
            if (!this.isListPage() || this.currentListKey !== this.getListKey()) return;
            const root = this.getContentRoot();
            if (!root || !this.getTailPagination(root)) return;
            if (this.pageSections.length && !this.hasAppendedPageNodes(root)) {
                if (this.getCurrentRouteUrl() === this.lastSyncedRouteUrl && this.lastSyncedRouteUrl !== this.originRouteUrl
                    && this.getPageNumberFromUrl(this.getNextUrl(root)) === this.basePageNumber + 1) {
                    this.syncRouteAfterAppend(this.originRouteUrl, location.href);
                }
                this.init(true);
            } else this.init();
        },

        syncRouteAfterAppend(requestUrl, initialUrl) {
            if (location.href !== initialUrl) {
                this.deferredRouteSyncFromUrl = '';
                return;
            }
            if (this.hasReadingOverlay()) {
                this.deferredRouteSyncFromUrl = normalizeRouteUrl(initialUrl);
                return;
            }
            suppressRouteRefresh(2200, requestUrl);
            // 保留站点原有 history state，避免后退时 URL 已变化但路由状态丢失。
            history.replaceState(history.state, '', requestUrl);
            if (typeof GalleryBlocklist !== 'undefined') GalleryBlocklist.syncRoute?.();
            this.deferredRouteSyncFromUrl = '';
            this.lastSyncedRouteUrl = normalizeRouteUrl(requestUrl);
            syncObservedUrl(location.href);
        },

        finishLoadWithObserver() {
            this.syncStatusByNextUrl();
            this.clearScheduledNextUrlRecovery();
            if (this.hasNextPage()) {
                this.observe();
            } else {
                this.disconnectObserver();
            }
        },

        handleLoadError(error) {
            this.clearScheduledVisibilityChecks();
            this.clearScheduledNextUrlRecovery();
            if (error.cooldown && this.pauseForRateLimit()) return;
            this.consecutiveErrors += 1;
            this.failureStatus = error?.status || 0;
            this.accountError = error.accountMismatch || error.accountChanged ? accountErrorText(error) : '';
            if (this.accountError) showToast(this.accountError, { type: 'error' });
            if (this.failureStatus === 429 && !error.rateLimitNoted) GalleryMeta.noteRateLimit(error.headers, 429);
            const backoff = this.failureStatus === 429 ? GalleryMeta.getRateLimitRemainingMs() : 0;
            const now = Date.now();
            const needsAction = !!this.accountError || [400, 401, 403].includes(this.failureStatus);
            this.manualRetryRequired = needsAction || this.consecutiveErrors >= this.maxAutoRetries;
            const retryDelay = needsAction ? 0 : backoff || this.retryBaseDelayMs * (2 ** (this.consecutiveErrors - 1));
            this.retryNotBefore = now + retryDelay;
            this.setStatus('error');
            this.disconnectObserver();
            clearTimeout(this.retryTimer);
            if (!needsAction) this.scheduleRetry();
        },

        handleDuplicateNextUrl(contentRoot, requestUrl) {
            const syncedNextUrl = this.syncNextUrlFromDom(contentRoot, {
                preserveWhenMissing: false,
                source: 'duplicate-next-url'
            });

            if (syncedNextUrl && syncedNextUrl !== requestUrl && !this.loadedUrls.has(syncedNextUrl)) {
                this.syncStatusByNextUrl();
                this.observe();
                return;
            }

            if (syncedNextUrl === requestUrl) {
                this.nextUrl = '';
                this.setStatus('idle', { sentinelState: 'syncing' });
                this.disconnectObserver();
                this.scheduleNextUrlRecoveryChecks();
                return;
            }

            this.nextUrl = '';
            this.setStatus('done');
            this.disconnectObserver();
        },

        resetForList(contentRoot, listKey, nextUrl) {
            this.cleanupList();
            this.currentListKey = listKey;
            this.basePageNumber = this.getPageNumberFromUrl(location.href);
            this.originRouteUrl = this.getCurrentRouteUrl();
            this.lastSyncedRouteUrl = this.originRouteUrl;
            this.removeAppendedPageNodes(contentRoot);
            this.clearPageMarkers(contentRoot);
            this.nextUrl = nextUrl || '';
            this.syncNextUrlFromDom(contentRoot, { preserveWhenMissing: false, source: 'reset-for-list' });
            this.ensureInitialPageMarker(contentRoot);
        },

        buildInitContext(contentRoot = this.getContentRoot()) {
            const listKey = this.getListKey();
            const tailPagination = this.getTailPagination(contentRoot);
            const nextUrl = this.getNextUrl(contentRoot) || this.deriveUserscriptNextUrl() || this.deriveImplicitNextUrl();
            const currentRouteUrl = this.getCurrentRouteUrl();
            const hasAppendedNodes = this.hasAppendedPageNodes(contentRoot);
            // API 追加后可能已移除分页控件，末页也要保留已有分页上下文。
            const hasPaginationContext = Boolean(tailPagination || nextUrl
                || (hasAppendedNodes && this.lastLoadedPageUrl && this.currentListKey === listKey));
            const normalizedLastLoadedPageUrl = this.lastLoadedPageUrl ? normalizeRouteUrl(this.lastLoadedPageUrl) : '';
            return {
                contentRoot,
                listKey,
                tailPagination,
                nextUrl,
                currentRouteUrl,
                hasAppendedNodes,
                hasPaginationContext,
                normalizedLastLoadedPageUrl
            };
        },

        sameContextSync(context) {
            this.recordResetReason('same_context_sync');
            this.syncNextUrlFromDom(context.contentRoot, { preserveWhenMissing: true, source: 'same-context-sync' });
            this.ensureFallbackListener();
            this.ensureSentinel(context.contentRoot);
            if (!this.isLoadingState()) {
                this.syncStatusByNextUrl();
            } else {
                this.updateSentinelState();
            }
            if (this.isLoadingState()) return;
            if (this.hasNextPage()) this.observe();
            else this.disconnectObserver();
        },

        sameContextReset(context, reason = 'same_context_reset') {
            this.recordResetReason(reason);
            this.resetForList(context.contentRoot, context.listKey, context.nextUrl);
            this.ensureFallbackListener();
            this.ensureSentinel(context.contentRoot);
            if (!this.hasNextPage()) {
                this.setStatus('idle', { sentinelState: 'syncing' });
                this.scheduleNextUrlRecoveryChecks();
                return;
            }
            this.syncStatusByNextUrl();
            this.observe();
        },

        newContextReset(context) {
            this.recordResetReason('new_context_reset');
            this.resetForList(context.contentRoot, context.listKey, context.nextUrl);
            this.ensureFallbackListener();
            this.ensureSentinel(context.contentRoot);
            if (!this.hasNextPage()) {
                this.setStatus('idle', { sentinelState: 'syncing' });
                this.scheduleNextUrlRecoveryChecks();
                return;
            }
            this.syncStatusByNextUrl();
            this.observe();
        },

        async loadNextPage({ manual = false } = {}) {
            if (this.isLoadingState() || !this.hasNextPage() || this.hasReadingOverlay()) return;
            if (this.pauseForRateLimit()) return;
            if (this.isAutoLoadPaused(manual)) return;
            const initialUrl = location.href;
            if (!manual && (this.manualRetryRequired || this.pausedForEmptyPages)) return;

            const now = Date.now();
            // 失败后的退避窗口内，滚动/可见性检查都不再触发请求。
            if (now < this.retryNotBefore && (!manual || this.failureStatus === 429)) return;
            if (now - this.lastAttemptAt < 600) return;
            this.lastAttemptAt = now;

            const contentRoot = this.getContentRoot();
            if (!contentRoot) {
                this.cleanup();
                return;
            }

            const requestUrl = this.nextUrl;
            if (this.loadedUrls.has(requestUrl)) {
                this.handleDuplicateNextUrl(contentRoot, requestUrl);
                return;
            }

            const requestToken = this.createRequestToken();
            this.pendingRequestUrl = requestUrl;
            this.setStatus('loading');

            try {
                // 首页无分页控件时 page=2 只是推测。短首屏可能在首批列表返回前就触发哨兵。
                if (!manual && requestUrl === this.deriveImplicitNextUrl() && !this.getNextUrl(contentRoot)
                    && !this.deriveUserscriptNextUrl() && GalleryMeta.isSinglePageHome) {
                    const onlyPage = await GalleryMeta.isSinglePageHome();
                    if (!this.isRequestTokenActive(requestToken)) return;
                    if (this.nextUrl !== requestUrl || location.href !== initialUrl) {
                        this.syncStatusByNextUrl();
                        return;
                    }
                    if (onlyPage && !this.getNextUrl(contentRoot) && !this.deriveUserscriptNextUrl()) {
                        this.nextUrl = '';
                        this.setStatus('done');
                        this.disconnectObserver();
                        return;
                    }
                }
                const target = new URL(requestUrl, location.origin);
                if (target.origin !== location.origin || !/^https?:$/.test(target.protocol) || target.username || target.password) {
                    throw new Error('Invalid pagination URL');
                }
                const session = currentPageSession();
                const privateFavorites = /^\/user\/favorites\/?$/.test(target.pathname);
                // 优先走 /api/v2/* 列表 JSON：规避 Cloudflare 对 fetch(HTML) 的 403 拦截，且自带页数与标签元数据。
                let apiResult = null;
                try {
                    apiResult = await this.fetchNextPageViaApi(requestUrl, requestToken, session, manual);
                } catch (apiError) {
                    if (privateFavorites || apiError.paused || apiError.accountMismatch || apiError.accountChanged || apiError.cooldown
                        || [401, 403, 429].includes(apiError?.status)) throw apiError;
                    apiResult = null;
                }
                if (!this.isRequestTokenActive(requestToken)) return;
                assertPageSession(session);

                let pagination = null;
                let entries = apiResult?.entries;
                if (!apiResult) {
                    // 私人 API 的授权可能来自 Key，HTML 则始终使用浏览器 Cookie，不能切换凭据回退。
                    if (privateFavorites) throw new Error('No valid private favorites in pagination response');
                    this.assertCanFetch(session, manual);
                    const res = await fetch(target.href, { mode: 'same-origin', credentials: 'same-origin' });
                    if (!res.ok) {
                        const error = new Error(res.statusText || `HTTP ${res.status}`);
                        error.status = res.status;
                        error.headers = res.headers;
                        throw error;
                    }
                    if (!this.isRequestTokenActive(requestToken)) return;
                    const finalUrl = getSameOriginUrl(res.url);
                    if (!finalUrl) throw new Error('Invalid pagination response URL');

                    const htmlText = await res.text();
                    if (!this.isRequestTokenActive(requestToken)) return;
                    assertPageSession(session);
                    ({ entries, pagination } = this.parseNextPageDocument(htmlText, finalUrl));
                    if (!entries.length) throw new Error('No valid galleries in pagination response');
                }

                const latestContentRoot = this.getContentRoot();
                if (!this.isRequestTokenActive(requestToken)) return;
                if (!latestContentRoot || latestContentRoot !== contentRoot || normalizeRouteUrl() !== normalizeRouteUrl(initialUrl)) {
                    this.setStatus('idle');
                    return;
                }
                const pageNumber = this.getPageNumberFromUrl(requestUrl);
                assertPageSession(session);
                const section = this.appendLoadedPage(latestContentRoot, entries, pagination, pageNumber, target.pathname, session);
                if (!this.isRequestTokenActive(requestToken)) return;
                this.loadedUrls.add(requestUrl);
                this.lastLoadedPageUrl = requestUrl;
                this.resetPaginationRecovery();
                this.resetRetryState();
                if (apiResult) {
                    this.nextUrl = apiResult.nextPageUrl || '';
                } else {
                    this.nextUrl = pagination?.querySelector('a.next')?.href || '';
                }

                if (!apiResult) {
                    this.syncNextUrlFromDom(latestContentRoot, { preserveWhenMissing: true });
                }
                if (section?.marker?.getBoundingClientRect && this.originRouteUrl) {
                    this.pageSections.push({ ...section, url: requestUrl });
                    this.viewportRouteUrl = this.lastSyncedRouteUrl;
                    if (this.hasReadingOverlay()) this.deferredRouteSyncFromUrl = normalizeRouteUrl(initialUrl);
                } else this.syncRouteAfterAppend(requestUrl, initialUrl);
                this.finishLoadWithObserver();
                this.syncViewportRoute();
            } catch (error) {
                if (!this.isRequestTokenActive(requestToken)) {
                    if (error.status === 429 && !error.rateLimitNoted) GalleryMeta.noteRateLimit(error.headers, 429);
                    return;
                }
                if (error.paused) {
                    this.lastAttemptAt = 0;
                    this.syncStatusByNextUrl();
                    return;
                }
                this.handleLoadError(error);
            }
        },

        init(force = false) {
            if (!this.isListPage()) {
                this.cleanup();
                return;
            }

            if (!this.userscriptPaginationUnsubscribe) {
                this.userscriptPaginationUnsubscribe = NhentaiUserscriptBridge.onPagination((pagination) => {
                    this.syncNextUrlFromUserscriptPagination(pagination);
                });
            }

            const contentRoot = this.getContentRoot();
            if (!contentRoot) {
                this.cleanup();
                return;
            }

            const context = this.buildInitContext(contentRoot);
            const sameList = !force && this.currentListKey === context.listKey;
            if (context.currentRouteUrl !== this.deferredRouteSyncFromUrl) this.deferredRouteSyncFromUrl = '';
            // SPA 可能先替换列表，再挂载分页控件。切页时先清理旧请求和去重记录。
            const changedPage = context.hasAppendedNodes
                ? context.currentRouteUrl !== (this.viewportRouteUrl || context.normalizedLastLoadedPageUrl) && !this.deferredRouteSyncFromUrl
                : context.currentRouteUrl !== this.originRouteUrl;
            if (sameList && changedPage) {
                this.sameContextReset(context);
                return;
            }

            // 搜索或排序后即使新列表还没挂载分页（包括只有一页的结果），也要立刻清掉旧页。
            if (!sameList && context.hasAppendedNodes) {
                this.newContextReset(context);
                return;
            }

            if (!context.hasPaginationContext && !context.nextUrl) {
                this.paginationRecoveryAttempts += 1;
                if (this.paginationRecoveryAttempts <= 4) {
                    this.ensureFallbackListener();
                    this.ensureSentinel(context.contentRoot);
                    this.setStatus('idle', { sentinelState: 'syncing' });
                    this.scheduleNextUrlRecoveryChecks();
                    this.recordResetReason('pagination_recovery_wait');
                    return;
                }
                this.cleanup();
                this.removeAppendedPageNodes(context.contentRoot);
                this.clearPageMarkers(context.contentRoot);
                this.recordResetReason('non_paginated_list');
                return;
            }

            this.resetPaginationRecovery();

            if (sameList) this.sameContextSync(context);
            else this.newContextReset(context);
        }
    };

