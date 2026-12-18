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
        gallery.querySelectorAll('.inline-preview-ui, .nh-preview-launch-btn').forEach(node => node.remove());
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
