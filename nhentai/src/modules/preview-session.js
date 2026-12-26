    // ===== 6. 封面预览会话 =====
    const MAX_PREVIEW_STATES = 600;
    const previewStates = new Map();
    let hoveredGallery = null;
    let hoverTimeout = null;
    const PREVIEW_POPUP_SESSION_LOCK_MS = 180;
    const PREVIEW_POPUP_SESSION_TOLERANCE = 24;
    let previewPopupHideTimer = null;
    const previewPopupState = {
        root: null,
        media: null,
        image: null,
        tagTrigger: null,
        tagPopup: null,
        seek: null,
        tip: null,
        barFill: null,
        activeGallery: null,
        isDragging: false,
        seekRaf: 0,
        pendingSeekPage: null,
        lockUntil: 0,
        lockOwner: null,
        pendingGallery: null,
        pointerX: null,
        pointerY: null,
        sessionSerial: 0,
        frozenLeft: null,
        frozenTop: null
    };

    function getPreviewState(id) {
        const state = previewStates.get(id) || {
            curr: 1,
            req: 0,
            meta: null,
            tagsHtml: '',
            preloaded: new Set(),
            preloads: new Map(),
            popupFrameRatio: null,
            popupFrameWidth: null,
            popupFrameHeight: null
        };
        if (previewStates.has(id)) previewStates.delete(id);
        previewStates.set(id, state);
        if (previewStates.size > MAX_PREVIEW_STATES) {
            const oldestKey = previewStates.keys().next().value;
            const oldestState = previewStates.get(oldestKey);
            releasePreviewImages(oldestState);
            previewStates.delete(oldestKey);
        }
        return state;
    }

    function stopPreviewPreload(gallery) {
        releasePreviewImages(previewStates.get(gallery?.dataset?.gid));
    }

    function releasePreviewImages(state) {
        if (!state) return;
        state.req++;
        state.generation = (state.generation || 0) + 1;
        state.currentImage?.cancel();
        state.currentImage = null;
        for (const request of state.preloads.values()) request.cancel();
        state.preloads.clear();
    }

    function preloadPreviewImages(meta, state) {
        if (!meta?.pages?.length) return;
        const wanted = new Map();
        for (const delta of ImageLoader.mobile() ? [1, -1] : [1, -1, 2]) {
            const data = meta.pages[state.curr + delta - 1];
            if (!data) continue;
            const urls = buildPreviewImageCandidateUrls(meta, data, true);
            if (urls.length) wanted.set(urls[0], urls);
        }
        for (const [key, sub] of state.preloads) {
            if (wanted.has(key)) continue;
            sub.cancel();
            state.preloads.delete(key);
        }
        for (const [key, urls] of wanted) {
            if (state.preloaded.has(key) || state.preloads.has(key)) continue;
            const sub = ImageLoader.subscribe(urls, 'preload');
            state.preloads.set(key, sub);
            sub.promise.then(url => {
                if (state.preloads.get(key) !== sub) return;
                state.preloads.delete(key);
                if (url) state.preloaded.add(key);
            });
        }
    }

    const previewWide = matchMedia('(width > 900px)');
    const previewPointer = matchMedia('(hover: hover) and (pointer: fine)');
    const supportsPopupPreview = () => previewWide.matches && previewPointer.matches;
    function refreshPreviewLayout() {
        // 防抖期间可能已切换到点击大图。只有悬停模式依赖媒体查询。
        const mode = Config.get('previewMode');
        if (mode === 'hover') remountPreviews();
        if (mode === 'click') PreviewModal.syncActionBar();
    }

    const ownedInlinePreview = '.inline-preview-ui[data-nh-owned="1"]';
    function bindPreviewOwnership() {
        // 内联进度条在自建容器插入封面之前初始化，此时能准确取得所属节点。
        const createSeek = createPreviewSeekController;
        createPreviewSeekController = options => {
            const ui = options.seek.parentElement;
            if (ui?.classList.contains('inline-preview-ui')) ui.dataset.nhOwned = '1';
            return createSeek(options);
        };

        // 画廊复用时，旧的统一清理还会在 dispose 后查询一次封面。两条路径遵守同一归属约束。
        const selectAll = queryAll;
        queryAll = (root, selector) => {
            const nodes = selectAll(root, selector);
            if (!selector.includes('.inline-preview-ui')) return nodes;
            return nodes.filter(node => !node.matches('.inline-preview-ui') || node.matches(ownedInlinePreview));
        };
    }

    function remountPreviews() {
        resetPreviewSessions();
        const galleries = getGalleryNodes(document);
        galleries.forEach(disposeGalleryPreview);
        galleries.forEach(initPreviewUI);
    }

    // 站点会复用封面节点。节点的监听生命周期与按作品 ID 缓存的预览数据分开管理。
    const previewBindings = new WeakMap();

    function disposeGalleryPreview(gallery) {
        stopPreviewPreload(gallery);
        previewBindings.get(gallery)?.abort();
        previewBindings.delete(gallery);
        gallery.querySelectorAll(ownedInlinePreview + ', .nh-preview-launch-btn[data-nh-owned="1"]')
            .forEach(node => node.remove());
        gallery.classList.remove(GALLERY_STATE_CLASSES.previewing);
        delete gallery.dataset.init;
        delete gallery.dataset.gid;
        if (hoveredGallery === gallery) {
            clearHoverTimeout();
            hoveredGallery = null;
        }
        if (previewPopupState.activeGallery === gallery) {
            clearPreviewPopupHideTimer();
            hidePreviewPopup(true);
        }
    }

    function resetPreviewSessions() {
        clearHoverTimeout();
        clearPreviewPopupHideTimer();
        hidePreviewPopup(true);
        hoveredGallery = null;
        PreviewModal.close();
        previewPopupState.root?.remove();
        for (const key of ['root','image','media','tagTrigger','tagPopup','seek','tip','barFill','seekController']) {
            previewPopupState[key] = null;
        }
        previewStates.forEach(releasePreviewImages);
        previewStates.clear();
    }

    function isPreviewTargetCurrent(gallery, binding) {
        return Boolean(binding && !binding.signal.aborted && gallery.isConnected
            && previewBindings.get(gallery) === binding && gallery.dataset.gid === getGalleryNodeId(gallery));
    }
