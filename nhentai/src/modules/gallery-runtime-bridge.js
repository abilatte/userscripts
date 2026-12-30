    function getGalleryNodes(context = document) {
        const unique = new Set();
        const collect = (node) => {
            if (!node) return;
            if (node.classList && node.classList.contains('gallery')) {
                unique.add(node);
            }
            if (node.querySelectorAll) {
                node.querySelectorAll(GALLERY_SELECTORS.gallery).forEach(gallery => unique.add(gallery));
            }
        };

        if (Array.isArray(context) || context instanceof Set) {
            Array.from(context).forEach(collect);
        } else {
            collect(context);
        }

        return Array.from(unique);
    }

    function setGalleryClass(gallery, name, enabled) {
        if (gallery.classList.contains(name) !== enabled) gallery.classList.toggle(name, enabled);
    }

    function galleryUIText(key, zh, en) {
        const translated = getUIText(key);
        return translated && translated !== key ? translated : getSettingsLanguage() === 'en' ? en : zh;
    }

    function galleryButton(className, label, action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = className;
        button.textContent = label;
        button.onclick = event => {
            event.preventDefault();
            event.stopPropagation();
            action();
        };
        return button;
    }

    // 这两个独立键不在启动预读列表内。GM4 首次读取也走带版本保护的 refreshValues，
    // 点击时先更新本页，再由 GMCompat 在写入队列内基于最新数据重复执行纯更新。
    function createGalleryStore(key, parse, onChange) {
        let value = parse(undefined);
        let lastRaw, ready, pending;
        const decode = raw => parse(typeof raw === 'string' ? JSON.parse(raw) : raw);
        function applyRaw(raw, notify = true) {
            if (raw === lastRaw) return;
            const previous = value;
            try {
                value = decode(raw);
            } catch {
                console.warn('[nHentai Pro] Invalid gallery data', key);
                return;
            }
            lastRaw = raw;
            if (notify) onChange(previous);
        }
        function read(notify = true) {
            const raw = GMCompat.getValue(key);
            if (!GMCompat.hasReadError(key)) applyRaw(raw, notify);
        }
        function init() {
            if (ready) return ready;
            GMCompat.watchValues([key], read);
            read(false);
            // watchValues 的 focus 兜底仅刷新 GM4，同步管理器需主动读。
            window.addEventListener('focus', () => {
                if (GMCompat.capabilities.storage === 'sync') read();
            });
            ready = GMCompat.refreshValues([key]);
            return ready;
        }
        async function snapshot() {
            await init();
            // 等待本键已排队的提交。没有监听器的管理器也必须导出实际存储值。
            let latest;
            do {
                latest = pending;
                await latest;
                await GMCompat.refreshValues([key]);
            } while (latest !== pending);
            const raw = GMCompat.getValue(key);
            if (GMCompat.hasReadError(key)) throw new Error('Gallery store read failed');
            applyRaw(raw);
            return decode(raw);
        }
        async function update(edit, { origin, onCommit, refreshBefore } = {}) {
            init();
            let changed = false;
            pending = GMCompat.updateValue(key, (raw, replay) => {
                const next = edit(decode(raw));
                // 写前重读取代预演；写后重放可能已经看见本次编辑。
                if (!replay || next !== undefined) changed = next !== undefined;
                return next === undefined ? undefined : JSON.stringify(next);
            }, { optimistic: origin !== 'remote', refreshBefore });
            const ok = await pending;
            if (!ok) {
                await GMCompat.refreshValues([key]);
                showToast(getUIText('storage_write_failed'), { type: 'error' });
            }
            // GMCompat 已撤回本次预演。即使回读失败，仍可用已提交的值或失败前的快照。
            applyRaw(GMCompat.getValue(key));
            if (ok && changed && origin !== 'remote') onCommit?.();
            return ok;
        }
        return { init, update, snapshot, get: () => value };
    }

    const SiteBlacklist = {
        tagSet: new Set(),
        invalidatedBlacklistIds: new WeakMap(),
        syncTimer: null,
        syncAttempts: 0,
        maxSyncAttempts: 12,
        hasSyncedOnce: false,
        syncPromise: null,
        hookedOptions: null,
        patchedArray: null,

        getApp() {
            return window._n_app ?? window.n ?? null;
        },

        applyCurrentBlacklistState() {
            this.apply(document);
            refreshDetailQuickBlacklistButtons(document);
        },

        replaceTagSet(nextSet) {
            let changed = nextSet.size !== this.tagSet.size;
            if (!changed) {
                for (const tagId of nextSet) {
                    if (!this.tagSet.has(tagId)) {
                        changed = true;
                        break;
                    }
                }
            }

            const firstSync = !this.hasSyncedOnce;
            this.hasSyncedOnce = true;
            this.tagSet = nextSet;
            // 不在这里回写页面：来源是页面时回写会触发 blacklisted_tags setter → syncFromPage → 无限递归。
            return changed || firstSync;
        },

        syncFromPage() {
            const app = this.getApp();
            const rawList = app?.options?.blacklisted_tags;
            if (!Array.isArray(rawList) || (!rawList.length && !isUserLoggedIn() && !hasGuestNavigation())) {
                return false;
            }

            const nextSet = new Set(
                rawList
                    .map(tagId => Number(tagId))
                    .filter(tagId => Number.isFinite(tagId) && tagId > 0)
            );
            return this.replaceTagSet(nextSet);
        },

        async syncFromApi() {
            try {
                const data = await requestNhentaiApiJson(API_ENDPOINTS.blacklistIds, {
                    method: 'GET'
                });
                const rawList = Array.isArray(data)
                    ? data
                    : (Array.isArray(data?.ids)
                        ? data.ids
                        : (Array.isArray(data?.result) ? data.result : null));
                if (!Array.isArray(rawList)) {
                    return false;
                }
                const nextSet = new Set(
                    rawList
                        .map(tagId => Number(tagId))
                        .filter(tagId => Number.isFinite(tagId) && tagId > 0)
                );
                const changed = this.replaceTagSet(nextSet);
                // API 是页面之外的来源，需要同步回页面；随后的 setter → syncFromPage 读到同一集合，不会再回写。
                syncBlacklistAppOptions(nextSet);
                return changed;
            } catch (error) {
                return false;
            }
        },

        applyDiff(added = [], removed = []) {
            const nextSet = new Set(this.tagSet);
            added.forEach(tagId => {
                const normalized = Number(tagId);
                if (Number.isFinite(normalized) && normalized > 0) {
                    nextSet.add(normalized);
                }
            });
            removed.forEach(tagId => {
                const normalized = Number(tagId);
                if (Number.isFinite(normalized) && normalized > 0) {
                    nextSet.delete(normalized);
                }
            });
            this.hasSyncedOnce = true;
            this.tagSet = nextSet;
            syncBlacklistAppOptions(nextSet);
            if (added.length || removed.length) this.apply(document, removed.length > 0);
        },

        patchBlacklistArray(arrayRef) {
            if (!Array.isArray(arrayRef) || this.patchedArray === arrayRef) return;
            const methods = ['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse'];
            methods.forEach(methodName => {
                const original = arrayRef[methodName];
                if (typeof original !== 'function' || original.__nhPatched) return;
                const wrapped = (...args) => {
                    const result = original.apply(arrayRef, args);
                    const changed = this.syncFromPage();
                    if (changed) this.applyCurrentBlacklistState();
                    return result;
                };
                wrapped.__nhPatched = true;
                arrayRef[methodName] = wrapped;
            });
            this.patchedArray = arrayRef;
        },

        hookAppOptions() {
            const app = this.getApp();
            const options = app?.options;
            if (!options || this.hookedOptions === options) {
                this.patchBlacklistArray(options?.blacklisted_tags);
                return;
            }

            const descriptor = Object.getOwnPropertyDescriptor(options, 'blacklisted_tags');
            if (descriptor && descriptor.configurable === false) {
                this.hookedOptions = options;
                this.patchBlacklistArray(options.blacklisted_tags);
                return;
            }

            let currentValue = options.blacklisted_tags;
            Object.defineProperty(options, 'blacklisted_tags', {
                configurable: true,
                enumerable: true,
                get: () => currentValue,
                set: (nextValue) => {
                    currentValue = nextValue;
                    this.patchBlacklistArray(currentValue);
                    const changed = this.syncFromPage();
                    if (changed) this.applyCurrentBlacklistState();
                }
            });
            this.hookedOptions = options;
            this.patchBlacklistArray(currentValue);
        },

        parseGalleryTags(gallery) {
            const rawTags = gallery?.dataset?.tags || gallery?.getAttribute?.('data-tags') || '';
            const rawMetaTags = gallery?.dataset?.nhTagIds || '';
            const source = `${rawTags} ${rawMetaTags}`.trim();
            if (!source) return [];
            return source
                .split(/\s+/)
                .map(tagId => Number(tagId))
                .filter(tagId => Number.isFinite(tagId) && tagId > 0);
        },

        isBlacklistedGallery(gallery, tags) {
            if (!Config.get('enableFullBlacklistHide')) return false;
            if (gallery?.dataset?.nhBlacklisted === 'true') return true;
            if (!this.tagSet.size) return false;
            return (tags ?? this.parseGalleryTags(gallery)).some(tagId => this.tagSet.has(tagId));
        },

        applyToGallery(gallery, invalidateBlacklist = false, session = currentPageSession()) {
            if (!gallery) return;
            const meta = syncGalleryNodeMetaState(gallery, session);
            let tags;
            // 列表缓存刷新时也可能写回旧标记。同一卡片以最新标签集合为准，节点复用后重新采信元数据。
            if (invalidateBlacklist || this.invalidatedBlacklistIds.has(gallery)) {
                const id = getGalleryNodeId(gallery);
                if (invalidateBlacklist) this.invalidatedBlacklistIds.set(gallery, id);
                if (this.invalidatedBlacklistIds.get(gallery) === id) {
                    tags = this.parseGalleryTags(gallery);
                    // 空标签表示尚未取得元数据，不能据此解除原站的屏蔽。
                    if (tags.length) delete gallery.dataset.nhBlacklisted;
                } else this.invalidatedBlacklistIds.delete(gallery);
            }
            const blocked = this.isBlacklistedGallery(gallery, tags);
            if (tags?.length && !tags.some(tagId => this.tagSet.has(tagId))) {
                if (gallery.dataset.nhUnblacklisted !== '1') gallery.dataset.nhUnblacklisted = '1';
            } else if (gallery.dataset.nhUnblacklisted !== undefined) {
                delete gallery.dataset.nhUnblacklisted;
            }
            setGalleryClass(gallery, GALLERY_STATE_CLASSES.blacklisted, blocked);
            if (blocked || gallery.dataset.nhBlacklisted !== undefined || gallery.dataset.nhUnblacklisted !== undefined) {
                const generation = String(session.generation);
                if (gallery.dataset.nhBlacklistGen !== generation) gallery.dataset.nhBlacklistGen = generation;
            } else if (gallery.dataset.nhBlacklistGen !== undefined) {
                delete gallery.dataset.nhBlacklistGen;
            }
            return meta;
        },

        syncHideClass() {
            const enabled = Boolean(Config.get('enableFullBlacklistHide'));
            document.documentElement.classList.toggle('nh-full-blacklist-hide', enabled);
        },

        apply(context = document, invalidateBlacklist = false) {
            this.syncHideClass();
            applyGalleryVisibility(getGalleryNodes(context), Config.get('langFilter'), invalidateBlacklist);
        },

        sync() {
            if (this.syncPromise) return this.syncPromise;
            if (this.hasSyncedOnce || !isUserLoggedIn()) return Promise.resolve();
            this.hookAppOptions();
            this.syncPromise = (async () => {
                if (!this.syncFromPage()) await this.syncFromApi();
                this.apply(document);
            })().finally(() => { this.syncPromise = null; });
            return this.syncPromise;
        },

        scheduleSync(delay = 300) {
            if (this.syncTimer) return;
            this.syncTimer = setTimeout(async () => {
                const session = currentPageSession();
                this.syncTimer = null;
                const remaining = getApiCooldownMs();
                if (remaining > 0 && !this.hasSyncedOnce && !session.guest) {
                    this.scheduleSync(remaining);
                    return;
                }
                this.syncAttempts += 1;
                this.hookAppOptions();
                if (!this.hasSyncedOnce && session.loggedIn && !session.conflict && !session.accountMismatch) {
                    await this.sync();
                    if (this.hasSyncedOnce) void refreshDetailQuickBlacklistButtons(document);
                }

                if (!this.hasSyncedOnce && !hasGuestNavigation() && this.syncAttempts < this.maxSyncAttempts) {
                    this.scheduleSync(Math.min(1800, delay + 200));
                }
            }, delay);
        },

        init() {
            this.syncHideClass();
            this.syncAttempts = 0;
            this.hasSyncedOnce = false;
            this.hookedOptions = null;
            this.patchedArray = null;
            this.hookAppOptions();
            this.scheduleSync(120);
        }
    };

    // 关闭页数角标后，已有的列表预取可能只更新本地缓存，不产生 DOM 变更。
    // 在列表归一化入口旁听这一批结果，保留原返回值，不触发请求或预取。
    function observeGalleryListEntries(onEntries) {
        const remember = rememberGalleryListEntries;
        rememberGalleryListEntries = entries => {
            const normalized = remember(entries);
            onEntries(normalized);
            return normalized;
        };
    }

    const GalleryRuntimeBridge = {
        isPassiveNetworkPaused() {
            return typeof GalleryFilters !== 'undefined' && GalleryFilters.isPassiveNetworkPaused();
        }
    };

    // 观察器、延时检查、resize 和滚动兜底共用这一入口。只在筛选条首次挂载时接入，
    // 点击哨兵仍由 InfiniteScroll 自己处理，包括 429 退避和手动重试。
    function guardGalleryAutoRefill(isSuppressed) {
        if (typeof InfiniteScroll === 'undefined') return;
        const activated = InfiniteScroll.hasUserScrollActivation;
        InfiniteScroll.hasUserScrollActivation = function () {
            return !isSuppressed() && activated.call(this);
        };
    }

    function mountGalleryControls() {
        // 启动、路由和增量刷新共用此入口，离开详情页时也要解绑旧节点。
        if (typeof DetailExplore !== 'undefined') DetailExplore.refresh?.(document);
        if (typeof GalleryBlocklist === 'undefined' && typeof GalleryFilters === 'undefined') return;
        const active = document.querySelector(GALLERY_SELECTORS.listContainer)
            || document.querySelector(GALLERY_SELECTORS.gallery) || isGalleryDetailRoute();
        if (active && typeof filtersCss !== 'undefined' && !document.getElementById('nh-filters-style')) {
            const style = document.createElement('style');
            style.id = 'nh-filters-style';
            style.textContent = filtersCss;
            document.head.appendChild(style);
        }
        if (typeof GalleryBlocklist !== 'undefined') GalleryBlocklist.mountDetail?.();
        if (typeof GalleryFilters !== 'undefined') GalleryFilters.mount();
    }

    function applyGalleryVisibility(galleries, langIds = Config.get('langFilter'), invalidateBlacklist = false) {
        const showAllLangs = !langIds?.length || langIds.length === 3;
        const blocks = typeof GalleryBlocklist !== 'undefined' && GalleryBlocklist;
        const filters = typeof GalleryFilters !== 'undefined' && GalleryFilters;
        const progress = filters && filters.progress();
        // 一次同步遍历共用会话，避免逐卡重扫整份导航。
        const session = galleries.length ? currentPageSession() : null;
        galleries.forEach(gallery => {
            const meta = SiteBlacklist.applyToGallery(gallery, invalidateBlacklist, session);
            const id = getGalleryNodeId(gallery);
            const blocked = blocks && blocks.apply(gallery, id, meta);
            const filtered = filters && filters.apply(gallery, id, meta, progress);
            if ((blocked || filtered) && !gallery.classList.contains(GALLERY_STATE_CLASSES.hidden)) {
                filters?.suppressAutoRefill?.(gallery);
            }
            const language = !showAllLangs && !resolveGalleryLanguageMatch(gallery, langIds);
            if (filters) filters.setLanguageHidden?.(gallery, language);
            // 账号屏蔽独立保留。其余原因只写一次，预取和空页判断共享最终结果。
            setGalleryClass(gallery, GALLERY_STATE_CLASSES.hidden, blocked || filtered || language);
        });
        if (filters) filters.updateCounts(galleries);
    }

    function runLanguageFilter(context = document, langIds = Config.get('langFilter')) {
        mountGalleryControls();
        applyGalleryVisibility(getGalleryNodes(context), langIds);
    }

    function refreshGalleryEnhancements(
        context = document,
        { translate = false, metaData = NhentaiUserscriptBridge.getData() } = {}
    ) {
        GalleryMeta.refresh(context, metaData);
        mountGalleryControls();
        const galleries = getGalleryNodes(context);
        if (!galleries.length) {
            if (translate) runContentTranslation(context);
            return;
        }
        applyGalleryVisibility(galleries);
        galleries.forEach(initPreviewUI);
        applyReadingProgressBadges(galleries);
        if (translate) runContentTranslation(context);
    }

    function resetSingleGalleryEnhancementState(gallery) {
        if (!gallery) return;

        disposeGalleryPreview(gallery);
        // 重用节点时保留已有隐藏状态，避免观察器下一批刷新前闪现被屏蔽作品。
        delete gallery.dataset.nhUnblacklisted;
        gallery.classList.remove(GALLERY_STATE_CLASSES.previewing);
        delete gallery.dataset.init;
        delete gallery.dataset.gid;
        delete gallery.dataset.tagsLoaded;
        delete gallery.dataset.nhTagIds;
        delete gallery.dataset.nhBlacklisted;
        delete gallery.dataset.nhThumbOrigin;

        const cover = gallery.querySelector(GALLERY_SELECTORS.coverLink);
        if (cover) {
            delete cover.dataset.pageProcessed;
            queryAll(cover, '.nh-page-number, .nh-read-progress, .inline-preview-ui').forEach(node => node.remove());
        }
        queryAll(gallery, '.nh-page-number').forEach(node => {
            if (node.parentElement !== cover) node.remove();
        });
    }

    function resetGalleryEnhancementState(context = document) {
        const galleries = getGalleryNodes(context);
        resetPreviewSessions();
        galleries.forEach(gallery => {
            resetSingleGalleryEnhancementState(gallery);
        });
    }

    const OBSERVED_GALLERY_CLASS_IGNORES = new Set([
        'downloaded',
        'uncensored'
    ]);

    function normalizeObservedGalleryClassName(className = '') {
        return String(className)
            .split(/\s+/)
            .filter(token => (
                token
                && token !== GALLERY_STATE_CLASSES.previewing
                && !token.startsWith('nh-')
                && !token.startsWith('nhentai-helper-')
                && !OBSERVED_GALLERY_CLASS_IGNORES.has(token)
            ))
            .sort()
            .join(' ');
    }

    let routeRefreshGeneration = 0;
    let routeRefreshTimers = [];
    let userscriptRouteUnsubscribe = null;
    let routeWatcherIntervalId = 0;

    function clearScheduledRouteRefresh() {
        routeRefreshTimers.forEach(timer => clearTimeout(timer));
        routeRefreshTimers = [];
    }

    function runRouteRefreshPass(generation, { resetGalleryState = false } = {}) {
        if (generation !== routeRefreshGeneration) return;
        if (resetGalleryState) {
            resetGalleryEnhancementState(document);
            resetTagTranslationState(document);
        }
        refreshNavbarUI();
        runUITranslation(document);
        void refreshDetailQuickBlacklistButtons(document);
        refreshGalleryEnhancements(document, { translate: true });
        InfiniteScroll.init();
        ReadingMode.refresh();
    }

    function scheduleRouteRefresh({ source = 'fallback' } = {}) {
        // 延迟刷新会合并快速往返，还会关闭灯箱。先记录本次导航和遮罩状态。
        ReadingMode.syncDetailVisit();
        routeRefreshGeneration += 1;
        const generation = routeRefreshGeneration;
        clearScheduledRouteRefresh();

        const passes = source === 'userscript'
            ? [
                { delay: 0, resetGalleryState: true },
                { delay: 220, resetGalleryState: false }
            ]
            : [
                { delay: 0, resetGalleryState: true },
                { delay: 300, resetGalleryState: false },
                { delay: 1200, resetGalleryState: false }
            ];

        routeRefreshTimers = passes.map(pass => setTimeout(() => {
            runRouteRefreshPass(generation, pass);
        }, pass.delay));
    }

    function syncRouteRefreshFromUserscript(data = NhentaiUserscriptBridge.getData()) {
        const pageName = NhentaiUserscriptBridge.getCurrentPageName(data);
        if (!pageName) return;
        if (typeof Startup !== 'undefined') Startup.checkFragment();
        if (isRouteRefreshSuppressed()) return;
        const nextUrl = location.href;
        if (nextUrl === lastObservedUrl) return;
        syncObservedUrl(nextUrl);
        scheduleRouteRefresh({ source: 'userscript' });
    }

    function handlePotentialRouteChange() {
        if (location.href === lastObservedUrl) return;
        // history.replaceState / pushState 修改片段不会触发 hashchange。
        if (typeof Startup !== 'undefined') Startup.checkFragment();
        if (isRouteRefreshSuppressed()) {
            syncObservedUrl(location.href);
            return;
        }
        syncObservedUrl(location.href);
        scheduleRouteRefresh();
    }

    function initRouteWatcher() {
        const wrapHistoryMethod = (methodName) => {
            const original = history[methodName];
            if (typeof original !== 'function' || original.__nhWrapped) return;

            const wrapped = function(...args) {
                const result = original.apply(this, args);
                handlePotentialRouteChange();
                return result;
            };
            wrapped.__nhWrapped = true;
            history[methodName] = wrapped;
        };

        wrapHistoryMethod('pushState');
        wrapHistoryMethod('replaceState');
        window.addEventListener('popstate', handlePotentialRouteChange);
        if (!routeWatcherIntervalId) {
            const hasUserscriptUpdate = Boolean(NhentaiUserscriptBridge.getApi()?.onUpdate);
            routeWatcherIntervalId = setInterval(handlePotentialRouteChange, hasUserscriptUpdate ? 1200 : 400);
        }
        if (!userscriptRouteUnsubscribe) {
            userscriptRouteUnsubscribe = NhentaiUserscriptBridge.onUpdate((data) => {
                syncRouteRefreshFromUserscript(data);
            });
        }
    }


