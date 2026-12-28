    function buildTagList(tags) {
        const groups = { artist: [], parody: [], character: [], tag: [] };
        const fmt = (n) => n >= 1000 ? (n / 1000).toFixed(1) + 'k' : n;
        const mode = Config.get('translationMode');

        tags.forEach(t => {
            const count = t.count || 0;
            const enName = String(t.name || '');
            const matched = lookupTagTranslation(enName, t.type, t.url || '');
            const cnName = matched?.cnName || null;

            const safeEn = escapeHtml(enName);
            const safeCn = escapeHtml(cnName);
            let displayName = safeEn;
            if (cnName) {
                if (mode === 'clean') displayName = safeCn;
                else if (mode === 'original') displayName = safeEn;
                else if (mode === 'replace') displayName = `${safeCn} <span class="nh-original-tag nh-inline-subtag">${safeEn}</span>`;
                else displayName = `${safeEn} <span class="nh-translated-tag nh-inline-subtag">${safeCn}</span>`;
            }

            const html = `<span class="tag-pill" title="${safeEn} (${escapeHtml(fmt(count))})">${displayName}</span>`;
            if (groups[t.type]) groups[t.type].push(html);
            else if (t.type === 'group') groups.artist.push(`<span class="tag-pill">[${displayName}]</span>`);
        });

        const uiLang = getSettingsLanguage();
        let html = '';
        const addGroup = (title, list) => {
            if (list.length) html += `<div class="tag-category">${title}</div>${list.join('')}`;
        };
        addGroup(getUIText('preview_group_artists', uiLang), groups.artist);
        addGroup(getUIText('preview_group_parodies', uiLang), groups.parody);
        addGroup(getUIText('preview_group_characters', uiLang), groups.character);
        addGroup(getUIText('preview_group_tags', uiLang), groups.tag);
        return html || `<div class="nh-empty-state">${getUIText('preview_no_tags', uiLang)}</div>`;
    }

    function resolvePopupFrameRatio(meta, state) {
        if (Number.isFinite(state?.popupFrameRatio) && state.popupFrameRatio > 0) {
            return state.popupFrameRatio;
        }
        const pages = Array.isArray(meta?.pages) ? meta.pages : [];
        if (!pages.length) return 0.72;

        const sampleOrder = [3, 4, 2, 5, 1, 6];
        const ratios = [];
        sampleOrder.forEach((pageNumber) => {
            const pageData = pages[pageNumber - 1];
            const width = Number(pageData?.width);
            const height = Number(pageData?.height);
            if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
                ratios.push(width / height);
            }
        });

        if (!ratios.length) return 0.72;

        ratios.sort((a, b) => a - b);
        const medianRatio = ratios[Math.floor(ratios.length / 2)];
        const normalizedRatio = Math.max(0.55, Math.min(1.85, medianRatio));
        if (state) state.popupFrameRatio = normalizedRatio;
        return normalizedRatio;
    }

    function resolvePopupFrameDimensions(meta, state) {
        if (
            Number.isFinite(state?.popupFrameWidth) && state.popupFrameWidth > 0
            && Number.isFinite(state?.popupFrameHeight) && state.popupFrameHeight > 0
        ) {
            return {
                width: state.popupFrameWidth,
                height: state.popupFrameHeight
            };
        }

        const pages = Array.isArray(meta?.pages) ? meta.pages : [];
        const primaryOrder = [3, 4];
        const fallbackOrder = [2, 5, 1, 6];
        const samples = [];

        const pushSample = (pageNumber) => {
            const pageData = pages[pageNumber - 1];
            const width = Number(pageData?.width);
            const height = Number(pageData?.height);
            if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return false;
            samples.push({ width, height });
            return true;
        };

        primaryOrder.forEach(pushSample);
        if (samples.length < 2) fallbackOrder.some(pushSample);

        if (!samples.length) {
            // 元数据尚未返回或缺少尺寸，临时占位不参与后续缓存命中。
            const fallbackRatio = resolvePopupFrameRatio(meta, state);
            const fallbackWidth = 900;
            const fallbackHeight = Math.round(fallbackWidth / fallbackRatio);
            return { width: fallbackWidth, height: fallbackHeight };
        }

        const avgWidth = Math.round(samples.reduce((sum, sample) => sum + sample.width, 0) / samples.length);
        const avgHeight = Math.round(samples.reduce((sum, sample) => sum + sample.height, 0) / samples.length);
        if (state) {
            state.popupFrameWidth = avgWidth;
            state.popupFrameHeight = avgHeight;
            state.popupFrameRatio = avgWidth / avgHeight;
        }
        return { width: avgWidth, height: avgHeight };
    }

    function applyPopupFrameSize(root, state, meta = null) {
        if (!root) return;
        const config = getPopupPreviewConfig();
        const frame = resolvePopupFrameDimensions(meta, state);
        const maxMediaWidth = Math.max(260, Math.round(window.innerWidth * (config.width / 100)) - 20);
        const maxMediaHeight = Math.max(280, Math.min(window.innerHeight - 56, Math.round(window.innerHeight * (config.maxHeightVh / 100))));
        const scaleFactor = Math.min(maxMediaWidth / frame.width, maxMediaHeight / frame.height);
        const mediaWidth = Math.max(220, Math.round(frame.width * scaleFactor));
        const mediaHeight = Math.max(220, Math.round(frame.height * scaleFactor));
        const popupWidth = Math.max(240, Math.min(window.innerWidth - 24, mediaWidth + 20));

        root.style.setProperty('--nh-preview-popup-media-height', `${mediaHeight}px`);
        root.style.setProperty('--nh-preview-popup-media-width', `${mediaWidth}px`);
        root.style.width = `${popupWidth}px`;
    }

    function beginPopupPreviewSession(gallery) {
        closePreviewTags(previewPopupState);
        previewPopupState.sessionSerial += 1;
        previewPopupState.activeGallery = gallery || null;
        return previewPopupState.sessionSerial;
    }

    function isPopupPreviewSessionCurrent(gallery, sessionSerial) {
        return Boolean(
            previewPopupState.root
            && previewPopupState.activeGallery === gallery
            && previewPopupState.sessionSerial === sessionSerial
        );
    }

    function getPreviewCoverImage(gallery) {
        return gallery?.querySelector?.(GALLERY_SELECTORS.coverImage + ':not(.inline-preview-ui *, .tag-popup *)');
    }

    // undefined 表示尚未替换封面。已经替换时即便原图无效，也不能让调用方回读内页。
    function getOriginalCoverUrl(gallery, galleryId) {
        const original = previewBindings.get(gallery)?.originalCover;
        if (!original) return undefined;
        return original.id === String(galleryId) ? original.url : '';
    }

    function getGalleryCoverPlaceholderSrc(gallery) {
        const coverImage = getPreviewCoverImage(gallery);
        if (!coverImage) return '';
        const dataSrc = coverImage.getAttribute('data-src') || coverImage.dataset?.src || '';
        const src = coverImage.getAttribute('src') || '';
        return trustedImageUrl(dataSrc) || trustedImageUrl(src);
    }

    // 内联预览尺寸接近封面：缩略图像素足够覆盖显示尺寸（含设备像素比）时优先缩略图，否则用原图。
    function buildInlineThumbnailUrl(gallery, img, pageData) {
        const thumbPath = pageData?.thumbnail;
        const thumbWidth = Number(pageData?.thumbnailWidth) || 0;
        const neededWidth = (img?.clientWidth || 0) * (window.devicePixelRatio || 1);
        if (!thumbPath || !thumbWidth || !neededWidth || neededWidth > thumbWidth * 1.15) return '';
        if (typeof thumbPath !== 'string') return '';
        if (/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(thumbPath.trim())) return trustedImageUrl(thumbPath);
        return trustedImageUrl(buildThumbCandidateUrls(thumbPath)[0]);
    }

    function renderPreviewLoadingState({ root, image: popupImage, tagPopup, barFill, tip }, gallery = null) {
        if (!root) return;
        root.classList.add('is-visible');

        if (popupImage) {
            popupImage.style.aspectRatio = '';
            const placeholderSrc = getGalleryCoverPlaceholderSrc(gallery);
            if (placeholderSrc) {
                popupImage.classList.remove('is-empty');
                popupImage.src = placeholderSrc;
            } else {
                popupImage.removeAttribute('src');
                popupImage.classList.add('is-empty');
            }
        }

        if (tagPopup) {
            tagPopup.innerHTML = `<div class="nh-tag-popup-state">${getUIText('preview_loading', getSettingsLanguage())}</div>`;
            tagPopup.classList.remove('is-loaded');
        }

        if (barFill) {
            barFill.style.width = '0%';
        }

        if (tip) {
            tip.textContent = `${getUIText('preview_page_prefix', getSettingsLanguage())}1`;
        }
    }

    function clearHoverTimeout() {
        if (hoverTimeout) {
            clearTimeout(hoverTimeout);
            hoverTimeout = null;
        }
    }

    function clearPreviewPopupHideTimer() {
        if (previewPopupHideTimer) {
            clearTimeout(previewPopupHideTimer);
            previewPopupHideTimer = null;
        }
    }

    function rememberPreviewPointer(event) {
        if (!event) return;
        if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
        previewPopupState.pointerX = event.clientX;
        previewPopupState.pointerY = event.clientY;
    }

    function clearPreviewPopupSessionLock() {
        previewPopupState.lockUntil = 0;
        previewPopupState.lockOwner = null;
        previewPopupState.pendingGallery = null;
    }

    function lockPreviewPopupSession(gallery = previewPopupState.activeGallery, event = null, duration = PREVIEW_POPUP_SESSION_LOCK_MS) {
        rememberPreviewPointer(event);
        if (!gallery) return;
        previewPopupState.lockOwner = gallery;
        previewPopupState.lockUntil = Date.now() + Math.max(0, duration);
    }

    function isPointInsideElement(element, x = previewPopupState.pointerX, y = previewPopupState.pointerY, padding = 0) {
        if (!element || !document.body.contains(element)) return false;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
        const rect = element.getBoundingClientRect();
        return x >= rect.left - padding
            && x <= rect.right + padding
            && y >= rect.top - padding
            && y <= rect.bottom + padding;
    }

    function isPopupPreviewSessionLocked(now = Date.now()) {
        return Boolean(previewPopupState.lockOwner && previewPopupState.lockUntil > now);
    }

    function isPointInsidePopupSession(x = previewPopupState.pointerX, y = previewPopupState.pointerY, gallery = previewPopupState.activeGallery) {
        const popup = previewPopupState.root;
        if (!gallery || !popup || !popup.classList.contains('is-visible')) return false;
        if (!document.body.contains(gallery)) return false;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
        const galleryRect = gallery.getBoundingClientRect();
        const popupRect = popup.getBoundingClientRect();
        const padding = PREVIEW_POPUP_SESSION_TOLERANCE;
        const left = Math.min(galleryRect.left, popupRect.left) - padding;
        const right = Math.max(galleryRect.right, popupRect.right) + padding;
        const top = Math.min(galleryRect.top, popupRect.top) - padding;
        const bottom = Math.max(galleryRect.bottom, popupRect.bottom) + padding;
        return x >= left && x <= right && y >= top && y <= bottom;
    }

    function getGalleryAtPreviewPointer() {
        if (!document.elementFromPoint) return null;
        if (!Number.isFinite(previewPopupState.pointerX) || !Number.isFinite(previewPopupState.pointerY)) return null;
        const element = document.elementFromPoint(previewPopupState.pointerX, previewPopupState.pointerY);
        const gallery = element?.closest?.('.gallery');
        if (!gallery?.dataset?.gid || gallery.dataset.init !== '1') return null;
        return gallery;
    }

    function isPopupPreviewModeEnabled() {
        return Config.get('previewMode') === 'hover' && supportsPopupPreview();
    }

    function clampPreviewPage(nextPage, totalPages) {
        if (nextPage < 1) return 1;
        if (nextPage > totalPages) return totalPages;
        return nextPage;
    }

    function buildPreviewImageCandidateUrls(meta, pageData, usePopupMode = false) {
        const candidates = [];
        const pushCandidate = (url) => {
            if (!url || candidates.includes(url)) return;
            candidates.push(url);
        };

        if (pageData?.path) {
            buildImageCandidateUrls(pageData.path).forEach(pushCandidate);
        }

        if ((!pageData?.path || candidates.length === 0) && meta?.mediaId && pageData?.number) {
            const ext = EXT_MAP[pageData.t] || 'jpg';
            const path = `galleries/${meta.mediaId}/${pageData.number}.${ext}`;
            buildImageCandidateUrls(path).forEach(pushCandidate);
        }

        return candidates;
    }

    function getPopupPreviewConfig() {
        const scale = Math.max(60, Math.min(160, Number(Config.get('popupHoverPreviewImageScalePercent')) || 100));
        return {
            scale,
            width: Math.max(24, Math.min(80, 34 * (scale / 100))),
            maxHeightVh: Math.max(40, Math.min(90, 70 * (scale / 100))),
            position: ['auto', 'top', 'right', 'left'].includes(Config.get('popupHoverPreviewPosition'))
                ? Config.get('popupHoverPreviewPosition')
                : 'auto'
        };
    }

    function resolvePreferredPreviewImageUrl(meta, pageData, usePopupMode = false) {
        return buildPreviewImageCandidateUrls(meta, pageData, usePopupMode)[0] || '';
    }

    function ensurePreviewTagsLoaded(popup, meta, state) {
        if (!popup) return;
        if (!state.tagsHtml) {
            state.tagsHtml = buildTagList(meta.tags || []);
        }
        popup.innerHTML = state.tagsHtml;
        popup.classList.add('is-loaded');
    }

    function updatePreviewProgress(gallery, barFill, currentPage, totalPages, usePopupMode) {
        if (!usePopupMode && currentPage !== 1) {
            gallery.classList.add(GALLERY_STATE_CLASSES.previewing);
        }
        if (barFill) {
            barFill.style.width = `${(currentPage / totalPages) * 100}%`;
        }
    }

    function applyPreviewImage(img, pageData, sources, state, reqId, gallery = null, popupSessionSerial = 0, usePopupMode = false) {
        const binding = previewBindings.get(gallery);
        const candidateSources = Array.isArray(sources) ? sources.filter(Boolean) : [sources].filter(Boolean);
        if (!candidateSources.length) return;

        const request = ImageLoader.subscribe(candidateSources, 'current');
        state.currentImage?.cancel();
        state.currentImage = request;
        request.promise.then(currentSrc => {
            if (state.currentImage === request) state.currentImage = null;
            if (!currentSrc) return;
            if (state.req !== reqId || !isPreviewTargetCurrent(gallery, binding)) return;
            if (usePopupMode && !isPopupPreviewSessionCurrent(gallery, popupSessionSerial)) return;
            if (!usePopupMode && !binding.restore) {
                const original = img.getAttribute('src');
                const ratio = img.style.aspectRatio;
                binding.originalCover = { id: gallery.dataset.gid, url: blockCoverFromImage(img) };
                binding.restore = () => {
                    delete binding.originalCover;
                    if (img.getAttribute('src') !== binding.lastSrc) return;
                    if (original == null) img.removeAttribute('src');
                    else img.setAttribute('src', original);
                    img.style.aspectRatio = ratio;
                };
                binding.signal.addEventListener('abort', binding.restore, { once: true });
            }
            if (!usePopupMode && pageData.width && pageData.height) {
                img.style.aspectRatio = `${pageData.width}/${pageData.height}`;
            } else if (usePopupMode) {
                img.style.aspectRatio = '';
            }
            img.classList.remove('is-empty');
            img.src = currentSrc;
            if (usePopupMode) state.preloaded.add(candidateSources[0]);
            else binding.lastSrc = img.getAttribute('src');
        });
    }

    function positionPreviewPopup(gallery) {
        const popup = previewPopupState.root;
        const media = previewPopupState.media;
        if (!popup || !gallery || !document.body.contains(gallery)) return;
        const config = getPopupPreviewConfig();
        const rect = gallery.getBoundingClientRect();
        popup.style.left = '0px';
        popup.style.top = '0px';
        popup.classList.add('is-visible');
        const popupRect = media?.getBoundingClientRect?.() || popup.getBoundingClientRect();
        const gap = 6;
        const centeredLeft = rect.left + (rect.width - popupRect.width) / 2;
        const rightLeft = rect.right + gap;
        const leftSideLeft = rect.left - popupRect.width - gap;
        const centeredTop = rect.top + (rect.height - popupRect.height) / 2;
        const canShowAbove = rect.top >= popupRect.height + gap;
        const canShowBelow = rect.bottom + popupRect.height + gap <= window.innerHeight;
        let left = centeredLeft;
        let top = canShowAbove ? (rect.top - popupRect.height - gap) : Math.min(window.innerHeight - popupRect.height - gap, rect.bottom + gap);

        if (config.position === 'right') {
            left = rightLeft;
            top = centeredTop;
        } else if (config.position === 'left') {
            left = leftSideLeft;
            top = centeredTop;
        } else if (config.position === 'top') {
            left = centeredLeft;
            top = canShowAbove ? (rect.top - popupRect.height - gap) : Math.min(window.innerHeight - popupRect.height - gap, rect.bottom + gap);
        } else {
            if (canShowAbove) {
                left = centeredLeft;
                top = rect.top - popupRect.height - gap;
            } else if (rightLeft + popupRect.width <= window.innerWidth - gap) {
                left = rightLeft;
                top = centeredTop;
            } else if (leftSideLeft >= gap) {
                left = leftSideLeft;
                top = centeredTop;
            } else if (canShowBelow) {
                left = centeredLeft;
                top = rect.bottom + gap;
            }
        }

        left = Math.max(gap, Math.min(window.innerWidth - popupRect.width - gap, left));
        top = Math.max(gap, Math.min(window.innerHeight - popupRect.height - gap, top));
        popup.style.left = `${Math.round(left)}px`;
        popup.style.top = `${Math.round(top)}px`;
        previewPopupState.frozenLeft = Math.round(left);
        previewPopupState.frozenTop = Math.round(top);
    }

    function syncPreviewPopupSettings(root = previewPopupState.root) {
        if (!root) return;
        const config = getPopupPreviewConfig();
        root.style.setProperty('--nh-preview-popup-width', `${config.width}vw`);
        root.style.setProperty('--nh-preview-popup-max-height', `${config.maxHeightVh}vh`);
    }

    function stopPopupSeekDragging() {
        previewPopupState.seekController?.stop?.();
    }

    function activatePopupPreviewGallery(gallery, resetToFirstPage = true) {
        const id = gallery?.dataset?.gid;
        if (!id) return;
        const state = getPreviewState(id);
        const popup = ensurePreviewPopup();
        const isSameVisibleSession = popup.activeGallery === gallery && popup.root?.classList.contains('is-visible');
        if (popup.activeGallery && popup.activeGallery !== gallery) {
            stopPreviewPreload(popup.activeGallery);
        }
        hoveredGallery = gallery;
        clearHoverTimeout();
        clearPreviewPopupHideTimer();
        clearPreviewPopupSessionLock();
        if (!popup.listeners) {
            popup.listeners = new AbortController();
            const options = { capture: true, signal: popup.listeners.signal };
            const sync = () => positionPreviewPopup(popup.activeGallery);
            document.addEventListener('mousemove', rememberPreviewPointer, options);
            window.addEventListener('scroll', sync, options);
            window.addEventListener('resize', sync, options);
        }
        if (isSameVisibleSession && !resetToFirstPage) return;
        beginPopupPreviewSession(gallery);
        applyPopupFrameSize(popup.root, state);
        positionPreviewPopup(gallery);
        renderPreviewLoadingState(popup, gallery);
        if (resetToFirstPage) {
            state.curr = 1;
        }
        updatePreview(gallery, 1, true);
    }

    function tryTakeOverPopupPreviewFromPointer() {
        const currentGallery = previewPopupState.activeGallery;
        let nextGallery = previewPopupState.pendingGallery;
        if (nextGallery === currentGallery || !isPointInsideElement(nextGallery)) {
            nextGallery = getGalleryAtPreviewPointer();
        }
        previewPopupState.pendingGallery = null;
        if (!nextGallery || nextGallery === currentGallery) return false;
        activatePopupPreviewGallery(nextGallery, true);
        return true;
    }

    function hidePreviewPopup(force = false) {
        const popup = previewPopupState.root;
        if (!popup) return;
        const gallery = previewPopupState.activeGallery;
        if (!force) {
            if (popup.matches(':hover') || gallery?.matches?.(':hover')) return;
            if (isPopupPreviewSessionLocked() && isPointInsidePopupSession(undefined, undefined, gallery)) return;
        }
        previewPopupState.listeners?.abort();
        previewPopupState.listeners = null;
        closePreviewTags(previewPopupState);
        popup.classList.remove('is-visible', 'is-dragging');
        stopPopupSeekDragging();
        stopPreviewPreload(gallery);
        previewPopupState.activeGallery = null;
        clearPreviewPopupSessionLock();
        hoveredGallery = null;
    }

    function scheduleHidePreviewPopup(delay = 120) {
        clearPreviewPopupHideTimer();
        previewPopupHideTimer = setTimeout(() => {
            previewPopupHideTimer = null;
            const gallery = previewPopupState.activeGallery;
            const popup = previewPopupState.root;
            if (!popup || !gallery) {
                hidePreviewPopup(true);
                return;
            }
            if (popup.matches(':hover') || gallery.matches(':hover') || popup.querySelector(':focus-visible')) {
                return;
            }
            if (isPopupPreviewSessionLocked() && isPointInsidePopupSession(undefined, undefined, gallery)) {
                const remaining = Math.max(24, previewPopupState.lockUntil - Date.now());
                scheduleHidePreviewPopup(remaining);
                return;
            }
            if (tryTakeOverPopupPreviewFromPointer()) {
                return;
            }
            hidePreviewPopup(true);
        }, Math.max(24, delay));
    }

    function ensurePreviewPopup() {
        if (previewPopupState.root) return previewPopupState;
        Styles.ensureFeatureStyles('preview');
        const uiLang = getSettingsLanguage();
        const root = document.createElement('div');
        root.className = 'nh-preview-popup';
        root.innerHTML = `
            <div class="nh-preview-media">
                <img class="nh-preview-image" alt="">
                <button type="button" class="nh-preview-hotzone nh-preview-hotzone-left" aria-label="Previous preview page"></button>
                <button type="button" class="nh-preview-hotzone nh-preview-hotzone-right" aria-label="Next preview page"></button>
                <button type="button" class="tag-trigger" aria-expanded="false">${getUIText('preview_tags', uiLang)}</button>
                <div class="tag-popup"><div class="nh-tag-popup-state">${getUIText('preview_loading', uiLang)}</div></div>
            </div>
            <div class="seek-container">
                <div class="seek-bg"><div class="seek-fill"></div></div>
                <div class="seek-tooltip">${getUIText('preview_page_prefix', uiLang)}1</div>
            </div>
        `;
        document.body.appendChild(root);

        previewPopupState.root = root;
        previewPopupState.media = root.querySelector('.nh-preview-media');
        previewPopupState.image = root.querySelector('.nh-preview-image');
        previewPopupState.tagTrigger = root.querySelector('.tag-trigger');
        previewPopupState.tagPopup = root.querySelector('.tag-popup');
        previewPopupState.seek = root.querySelector('.seek-container');
        previewPopupState.tip = root.querySelector('.seek-tooltip');
        previewPopupState.barFill = root.querySelector('.seek-fill');
        previewPopupState.seekController = createPreviewSeekController({
            seek: previewPopupState.seek,
            tip: previewPopupState.tip,
            getContext: () => {
                const gallery = previewPopupState.activeGallery;
                return gallery ? { gallery, id: gallery.dataset.gid } : null;
            },
            getPagePrefix: () => getUIText('preview_page_prefix', getSettingsLanguage()),
            requestPreview: ({ gallery }, page) => updatePreview(gallery, page, true),
            onDragStateChange: (dragging) => {
                previewPopupState.isDragging = dragging;
                previewPopupState.root?.classList.toggle('is-dragging', dragging);
            }
        });
        syncPreviewPopupSettings(root);

        root.addEventListener('mouseenter', () => {
            clearPreviewPopupHideTimer();
            clearPreviewPopupSessionLock();
            if (previewPopupState.activeGallery) {
                hoveredGallery = previewPopupState.activeGallery;
            }
        });
        root.addEventListener('mouseleave', (event) => {
            rememberPreviewPointer(event);
            const gallery = previewPopupState.activeGallery;
            if (gallery && event.relatedTarget && gallery.contains(event.relatedTarget)) return;
            hoveredGallery = gallery;
            lockPreviewPopupSession(gallery, event);
            scheduleHidePreviewPopup();
        });
        root.querySelector('.nh-preview-hotzone-left').addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (previewPopupState.activeGallery) updatePreview(previewPopupState.activeGallery, -1);
        });
        root.querySelector('.nh-preview-hotzone-right').addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (previewPopupState.activeGallery) updatePreview(previewPopupState.activeGallery, 1);
        });
        bindPreviewTags(previewPopupState, () => {
            clearPreviewPopupHideTimer();
            if (!previewPopupState.activeGallery) return;
            const id = previewPopupState.activeGallery.dataset.gid;
            updatePreview(previewPopupState.activeGallery, getPreviewState(id).curr, true);
        });
        previewPopupState.seek.addEventListener('mousedown', (event) => {
            previewPopupState.seekController.start(event);
        });
        previewPopupState.seek.addEventListener('mousemove', (event) => {
            previewPopupState.seekController.move(event);
        });
        previewPopupState.seek.addEventListener('mouseup', (event) => {
            previewPopupState.seekController.pointerUp(event);
        });
        previewPopupState.seek.addEventListener('mouseleave', () => {
            previewPopupState.seekController.pointerLeave();
        });
        previewPopupState.seek.addEventListener('click', (event) => {
            previewPopupState.seekController.click(event);
        });

        return previewPopupState;
    }

    function updatePreview(gallery, val, isJump = false) {
        const id = gallery?.dataset?.gid;
        const binding = previewBindings.get(gallery);
        if (!id || !isPreviewTargetCurrent(gallery, binding)) return Promise.resolve(null);
        const state = getPreviewState(id);
        const usePopupMode = isPopupPreviewModeEnabled();
        const popup = usePopupMode ? ensurePreviewPopup() : null;
        const controls = usePopupMode ? popup : binding.inline;
        const img = usePopupMode ? popup.image : getPreviewCoverImage(gallery);
        const popupSessionSerial = usePopupMode ? previewPopupState.sessionSerial : 0;
        if (!img || !controls) return Promise.resolve(null);

        if (usePopupMode) {
            clearPreviewPopupHideTimer();
            syncPreviewPopupSettings(popup.root);
            applyPopupFrameSize(popup.root, state);
            const shouldReposition = popup.activeGallery !== gallery
                || !popup.root.classList.contains('is-visible')
                || !popup.root.matches(':hover');
            if (shouldReposition) {
                positionPreviewPopup(gallery);
            } else if (Number.isFinite(previewPopupState.frozenLeft) && Number.isFinite(previewPopupState.frozenTop)) {
                popup.root.style.left = `${previewPopupState.frozenLeft}px`;
                popup.root.style.top = `${previewPopupState.frozenTop}px`;
            }
        }

        // 仅在离开或卸载时使待返回的元数据失效，连续按键仍按顺序叠加。
        const revision = state.generation;
        const render = meta => {
            if (state.generation !== revision || !isPreviewTargetCurrent(gallery, binding)) return null;
            if (usePopupMode && !isPopupPreviewSessionCurrent(gallery, popupSessionSerial)) return null;
            if (!meta) {
                if (controls.onTagsSettled) {
                    controls.tagPopup.innerHTML = buildTagList([]);
                    controls.onTagsSettled();
                }
                return null;
            }
            state.meta = meta;
            if (usePopupMode) {
                applyPopupFrameSize(popup.root, state, meta);
                if (!popup.root.matches(':hover')) {
                    positionPreviewPopup(gallery);
                }
            }
            let next = isJump ? val : state.curr + val;
            next = clampPreviewPage(next, meta.total);
            ensurePreviewTagsLoaded(controls.tagPopup, meta, state);
            controls.onTagsSettled?.();
            if (next === state.curr && !isJump && val !== 0) return meta;
            state.curr = next;
            const reqId = ++state.req;
            updatePreviewProgress(gallery, controls.barFill, state.curr, meta.total, usePopupMode);
            const pageData = meta.pages[state.curr - 1];
            if (!pageData) return meta;
            const sources = buildPreviewImageCandidateUrls(meta, pageData, usePopupMode);
            if (!usePopupMode) {
                const thumbUrl = buildInlineThumbnailUrl(gallery, img, pageData);
                if (thumbUrl) sources.unshift(thumbUrl);
            }
            if (!sources.length) return meta;
            applyPreviewImage(img, pageData, sources, state, reqId, gallery, popupSessionSerial, usePopupMode);
            if (usePopupMode) {
                preloadPreviewImages(meta, state);
            }
            return meta;
        };
        return GalleryMeta.get(id, { priority: 'interactive' }).then(render, () => render(null));
    }

    const TOUCH_TAGS_INITIAL_CLOSE_MS = 1600;
    const TOUCH_TAGS_OUTSIDE_CLOSE_MS = 1000;
    const TOUCH_TAGS_IDLE_AFTER_MOVE_MS = 4500;
    const TOUCH_TAGS_MOVE_THRESHOLD_PX = 6;
    const TOUCH_TAGS_LOAD_CAP_MS = 8000;

    function startTouchTagClose(controls) {
        const { tagPopup, tagTrigger } = controls;
        controls.touchAutoClose = true;
        controls.touchAbort = new AbortController();
        const { signal } = controls.touchAbort;
        const options = { signal, capture: true, passive: true };
        let touchCloseTimer, touchLoadFallbackTimer, deadline = null;
        // 原生滚动可能先触发 pointercancel，直到最后一个触点离开才算松手。
        let touchActive = false, pointerActive = false, outsideClosing = false;
        const isFingerInside = () => touchActive || pointerActive;
        let hasMovedInside = false, movedInCurrentGesture = false;
        let startX, startY;

        const clearTouchClose = () => {
            clearTimeout(touchCloseTimer);
            deadline = null;
        };
        const close = () => closePreviewTags(controls);
        const scheduleTouchClose = delay => {
            clearTouchClose();
            deadline = Date.now() + delay;
            touchCloseTimer = setTimeout(close, delay);
        };
        signal.addEventListener('abort', () => {
            clearTouchClose();
            clearTimeout(touchLoadFallbackTimer);
            controls.onTagsSettled = null;
        }, { once: true });

        // 只在本次展开首次渲染时开始计时。重复翻页、迟到的响应不能延长外部操作的期限。
        controls.onTagsSettled = () => {
            clearTimeout(touchLoadFallbackTimer);
            controls.onTagsSettled = null;
            if (!isFingerInside() && deadline === null) scheduleTouchClose(TOUCH_TAGS_INITIAL_CLOSE_MS);
        };
        if (tagPopup.classList.contains('is-loaded')) controls.onTagsSettled();
        else touchLoadFallbackTimer = setTimeout(close, TOUCH_TAGS_LOAD_CAP_MS);

        const outside = () => {
            outsideClosing = true;
            touchActive = pointerActive = hasMovedInside = false;
            if (deadline === null || deadline > Date.now() + TOUCH_TAGS_OUTSIDE_CLOSE_MS) {
                scheduleTouchClose(TOUCH_TAGS_OUTSIDE_CLOSE_MS);
            }
        };
        const down = event => {
            if (tagTrigger.contains(event.target)) return;
            if (!tagPopup.contains(event.target)) return outside();
            if (event.pointerType === 'mouse') return;
            const wasInside = isFingerInside();
            if (event.type === 'touchstart') touchActive = true;
            else pointerActive = true;
            if (wasInside) return;
            outsideClosing = false;
            const point = event.touches?.[0] ?? event;
            startX = point.clientX;
            startY = point.clientY;
            hasMovedInside = movedInCurrentGesture = false;
            clearTouchClose();
        };
        const move = event => {
            if (!isFingerInside() || event.pointerType === 'mouse') return;
            const { clientX: x, clientY: y } = event.touches?.[0] ?? event;
            // 触屏隐式捕获时，移出面板后 target 仍可能是最初按下的标签。
            const rect = tagPopup.getBoundingClientRect();
            if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return outside();
            if (movedInCurrentGesture || Math.hypot(x - startX, y - startY) < TOUCH_TAGS_MOVE_THRESHOLD_PX) return;
            movedInCurrentGesture = hasMovedInside = true;
            clearTouchClose();
        };
        const up = event => {
            if (!isFingerInside() || event.pointerType === 'mouse') return;
            if (event.type === 'touchend' || event.type === 'touchcancel') {
                if (event.touches?.length) return;
                touchActive = false;
            } else {
                pointerActive = false;
            }
            if (!isFingerInside() && !controls.onTagsSettled) {
                scheduleTouchClose(hasMovedInside ? TOUCH_TAGS_IDLE_AFTER_MOVE_MS : TOUCH_TAGS_INITIAL_CLOSE_MS);
            }
        };
        for (const type of ['pointerdown', 'touchstart']) document.addEventListener(type, down, options);
        for (const type of ['pointermove', 'touchmove']) document.addEventListener(type, move, options);
        for (const type of ['pointerup', 'pointercancel', 'touchend', 'touchcancel']) {
            document.addEventListener(type, up, options);
        }
        tagPopup.addEventListener('scroll', () => {
            // 离开后面板仍可能惯性滚动，只有重新按下面板才恢复交互。
            if (outsideClosing) return;
            hasMovedInside = true;
            clearTouchClose();
            if (!isFingerInside()) scheduleTouchClose(TOUCH_TAGS_IDLE_AFTER_MOVE_MS);
        }, { signal, passive: true });
        window.addEventListener('scroll', event => {
            if (event.target !== window && tagPopup.contains(event.target)) return;
            outside();
        }, options);
    }

    function closePreviewTags(controls) {
        controls.touchAbort?.abort();
        controls.touchAbort = null;
        controls.touchAutoClose = false;
        controls.tagsPinned = false;
        controls.root.classList.remove('is-tags-open');
        controls.tagTrigger.setAttribute('aria-expanded', 'false');
    }

    function bindPreviewTags(controls, onOpen, signal) {
        const { root, tagPopup, tagTrigger: trigger } = controls;
        signal?.addEventListener('abort', () => closePreviewTags(controls), { once: true });
        let lastTriggerPointerType;
        trigger.onpointerdown = event => { lastTriggerPointerType = event.pointerType; };
        trigger.onpointercancel = () => { lastTriggerPointerType = null; };
        const show = () => {
            if (root.classList.contains('is-tags-open')) return;
            root.classList.add('is-tags-open');
            trigger.setAttribute('aria-expanded', 'true');
            clearHoverTimeout();
            onOpen();
        };
        const consume = event => {
            event.preventDefault();
            event.stopPropagation();
        };
        const toggle = event => {
            consume(event);
            const pointer = lastTriggerPointerType || event.pointerType;
            lastTriggerPointerType = null;
            if (event.repeat) return;
            if (controls.tagsPinned) return closePreviewTags(controls);
            controls.tagsPinned = true;
            trigger.focus({ preventScroll: true });
            if (!event.key && (pointer === 'touch' || pointer === 'pen'
                || (pointer !== 'mouse' && window.matchMedia?.('(pointer: coarse)')?.matches))) {
                startTouchTagClose(controls);
            }
            show();
        };
        trigger.onclick = toggle;
        const dismiss = event => {
            if (event.key !== 'Escape' || !root.classList.contains('is-tags-open')) return;
            consume(event);
            trigger.focus({ preventScroll: true });
            closePreviewTags(controls);
        };
        trigger.onkeydown = event => {
            if (event.key === 'Enter' || event.key === ' ') toggle(event);
            else dismiss(event);
        };
        // 点击面板时焦点仍留在自建控件内，不能在 click 到达前因按钮失焦而露出封面链接。
        tagPopup.tabIndex = -1;
        tagPopup.onkeydown = dismiss;
        tagPopup.onclick = consume;
        root.onfocusout = event => {
            if (root.contains(event.relatedTarget)) return;
            if (controls.touchAutoClose && !event.relatedTarget) return;
            closePreviewTags(controls);
            if (controls === previewPopupState) scheduleHidePreviewPopup();
        };
        // 鼠标可悬停预览，点击后固定。触屏不响应合成的鼠标悬停。
        trigger.onpointerenter = event => {
            if (event.pointerType === 'mouse') show();
        };
        trigger.onpointerleave = tagPopup.onpointerleave = event => {
            if (!controls.tagsPinned && event.relatedTarget !== trigger && !tagPopup.contains(event.relatedTarget)) {
                closePreviewTags(controls);
            }
        };
    }

    function initPreviewUI(gallery) {
        const mode = Config.get('previewMode');
        if (mode === 'off') return;
        if (gallery.dataset.init) return;
        Styles.ensureFeatureStyles('preview');
        const link = gallery.querySelector(GALLERY_SELECTORS.coverLink);
        if (!link) return;
        const id = link.href.match(/\/g\/(\d+)\//)?.[1];
        if (!id) return;

        const usePopupMode = isPopupPreviewModeEnabled();
        gallery.dataset.gid = id;
        gallery.dataset.init = '1';
        const binding = new AbortController();
        previewBindings.set(gallery, binding);
        const { signal } = binding;
        if (mode === 'click') {
            PreviewModal.mount(gallery, link, id, signal);
            return;
        }
        let inlinePointerId = null;

        if (!usePopupMode) {
            const uiLang = getSettingsLanguage();
            const pagePrefix = getUIText('preview_page_prefix', uiLang);
            const ui = document.createElement('div');
            ui.className = 'inline-preview-ui';
            ui.dataset.nhOwned = '1';
            ui.innerHTML = `
                <button type="button" class="tag-trigger" aria-expanded="false">${getUIText('preview_tags', uiLang)}</button>
                <div class="tag-popup"><div class="nh-tag-popup-state">${getUIText('preview_loading', uiLang)}</div></div>
                <div class="hotzone hotzone-left"></div>
                <div class="hotzone hotzone-right"></div>
                <div class="seek-container"><div class="seek-bg"><div class="seek-fill"></div></div><div class="seek-tooltip">${pagePrefix}1</div></div>
            `;
            ui.addEventListener('dragstart', (event) => {
                event.preventDefault();
                return false;
            });
            // Ctrl/⌘/Shift+点击是在新标签或新窗口打开，交还给封面链接处理。
            const isOpenLinkClick = (event) => event.ctrlKey || event.metaKey || event.shiftKey;
            ui.querySelector('.hotzone-left').onclick = (event) => {
                if (isOpenLinkClick(event)) return;
                event.preventDefault();
                event.stopPropagation();
                updatePreview(gallery, -1);
            };
            ui.querySelector('.hotzone-right').onclick = (event) => {
                if (isOpenLinkClick(event)) return;
                event.preventDefault();
                event.stopPropagation();
                updatePreview(gallery, 1);
            };

            const seek = ui.querySelector('.seek-container');
            binding.inline = {
                root: ui, tagTrigger: ui.querySelector('.tag-trigger'), tagPopup: ui.querySelector('.tag-popup'),
                barFill: ui.querySelector('.seek-fill'), tip: ui.querySelector('.seek-tooltip')
            };
            bindPreviewTags(binding.inline, () => updatePreview(gallery, 0), signal);
            const inlineSeekController = createPreviewSeekController({
                seek,
                tip: binding.inline.tip,
                getContext: () => ({ gallery, id }),
                getPagePrefix: () => pagePrefix,
                requestPreview: ({ gallery: currentGallery }, page) => updatePreview(currentGallery, page, true),
                onDragStateChange: dragging => ui.classList.toggle('is-dragging', dragging)
            });
            const releasePointer = () => {
                const id = inlinePointerId;
                inlinePointerId = null;
                if (id !== null && seek.hasPointerCapture(id)) seek.releasePointerCapture(id);
            };
            const cancelSeek = () => {
                releasePointer();
                inlineSeekController.stop();
            };
            signal.addEventListener('abort', cancelSeek, { once: true });
            seek.onpointerdown = event => {
                if (inlinePointerId !== null || event.button !== 0) return;
                seek.setPointerCapture(event.pointerId);
                inlinePointerId = event.pointerId;
                inlineSeekController.start(event);
            };
            seek.onpointermove = event => {
                if (inlinePointerId === null || event.pointerId === inlinePointerId) inlineSeekController.move(event);
            };
            seek.onpointerup = event => {
                if (event.pointerId !== inlinePointerId) return;
                // 正常松手后的 lostpointercapture 不应取消等待元数据的跳页。
                releasePointer();
                inlineSeekController.pointerUp(event);
            };
            seek.onpointercancel = seek.onlostpointercapture = event => {
                if (event.pointerId === inlinePointerId) cancelSeek();
            };
            seek.onclick = (event) => inlineSeekController.click(event);

            const position = link.style.position;
            signal.addEventListener('abort', () => { link.style.position = position; }, { once: true });
            link.style.position = 'relative';
            link.appendChild(ui);
        } else {
            ensurePreviewPopup();
        }

        gallery.addEventListener('mouseenter', (event) => {
            rememberPreviewPointer(event);
            hoveredGallery = gallery;
            clearHoverTimeout();
            clearPreviewPopupHideTimer();
            if (usePopupMode) {
                const popup = ensurePreviewPopup();
                const sameSessionGallery = popup.activeGallery === gallery && popup.root?.classList.contains('is-visible');
                activatePopupPreviewGallery(gallery, !sameSessionGallery);
                return;
            }
            if (!getPreviewState(id).meta) {
                hoverTimeout = setTimeout(() => { updatePreview(gallery, 0); }, 300);
            } else {
                updatePreview(gallery, 0);
            }
        }, { signal });

        gallery.addEventListener('mouseleave', (event) => {
            clearHoverTimeout();
            if (usePopupMode) {
                rememberPreviewPointer(event);
                const popupRoot = ensurePreviewPopup().root;
                if (popupRoot && event.relatedTarget && popupRoot.contains(event.relatedTarget)) {
                    return;
                }
                hoveredGallery = gallery;
                lockPreviewPopupSession(gallery, event);
                scheduleHidePreviewPopup();
                return;
            }
            if (inlinePointerId !== null) return;
            hoveredGallery = null;
            if (!binding.inline.root.classList.contains('is-tags-open')) stopPreviewPreload(gallery);
        }, { signal });
    }

