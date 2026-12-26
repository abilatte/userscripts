    // 原生 dialog 隔离背景；显式循环 Tab，避免焦点移到浏览器工具栏。
    function trapModalTab(event, root) {
        if (event.key !== 'Tab') return;
        const items = [...root.querySelectorAll('button, a[href], input, select, [tabindex]')]
            .filter(el => el.tabIndex >= 0 && !el.disabled && el.getClientRects().length
                && (el.type !== 'radio' || el.checked));
        const index = items.indexOf(document.activeElement);
        if (index < 0 || (event.shiftKey ? index === 0 : index === items.length - 1)) {
            event.preventDefault();
            (event.shiftKey ? items.at(-1) : items[0])?.focus();
        }
    }

    const PreviewModal = (() => {
        let active = null;
        const t = key => getUIText(key);

        function mount(gallery, link, id, signal) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'nh-preview-launch-btn';
            btn.title = t('preview_click');
            btn.setAttribute('aria-label', btn.title + ' · ' + (gallery.querySelector('.caption')?.textContent || id));
            btn.setAttribute('aria-haspopup', 'dialog');
            btn.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 9V4h5m8 0h5v5m0 6v5h-5M8 20H3v-5"/><circle cx="12" cy="12" r="3"/></svg>';
            gallery.append(btn);
            const img = link.querySelector('img') || link;
            const observer = new ResizeObserver(() => {
                // caption 可能在流内，也可能悬在卡片下方。
                const rect = gallery.getBoundingClientRect();
                const cover = img.getBoundingClientRect();
                const remove = gallery.querySelector('.remove-button')?.getBoundingClientRect();
                const collision = remove?.width && remove.right > cover.right - 48 && remove.bottom > cover.bottom - 48;
                btn.style.bottom = Math.max(8, rect.bottom - cover.bottom + 8) + 'px';
                btn.style.right = Math.max(8, rect.right - (collision ? remove.left : cover.right) + 8) + 'px';
            });
            observer.observe(gallery);
            observer.observe(img);
            const remove = gallery.querySelector('.remove-button');
            if (remove) observer.observe(remove);
            signal.addEventListener('abort', () => {
                observer.disconnect();
                if (active?.btn === btn) close(location.href === active.route ? undefined : 'navigation');
            }, { once: true });
            btn.onclick = event => {
                event.stopPropagation();
                if (!signal.aborted && id === getGalleryNodeId(gallery)) open(id, btn, link);
            };
        }

        function isSessionCurrent(sessionId) {
            const s = active;
            return !!s && s.sessionId === sessionId && s.route === location.href
                && s.btn.isConnected && getGalleryNodeId(s.btn.closest('.gallery')) === s.id;
        }

        function removeDialog(root) {
            try {
                root.close?.();
            } catch (error) {
                console.warn('[nHentai Pro] Failed to close preview dialog', error);
            }
            try {
                root.remove?.();
            } catch (error) {
                console.warn('[nHentai Pro] Failed to remove preview dialog', error);
            }
            if (root.parentNode) root.parentNode.removeChild(root);
        }

        function close(reason) {
            const s = active;
            if (!s) return;
            active = null;
            const restore = reason !== 'reader' && reason !== 'navigation';
            try {
                try {
                    s.controller.abort();
                    if (s.openingReader && ReadingMode.pendingOpen?.source === 'preview') ReadingMode.cancelOpen();
                    releasePreviewImages(s);
                } finally {
                    document.documentElement.classList.remove('nh-preview-open');
                    removeDialog(s.root);
                }
                if (restore && s.btn.isConnected) s.btn.focus({ preventScroll: true });
            } finally {
                OverlayScrollLock.release('preview', { restore });
            }
        }

        function open(id, btn, link) {
            if (active || ReadingMode.isOpen() || ReadingMode.pendingOpen) return;
            const root = document.createElement('dialog');
            root.id = 'nh-preview-modal';
            root.setAttribute('aria-labelledby', 'nh-preview-title');
            const button = (name, label, content = t(label)) =>
                `<button type="button" class="nh-light-${name}" aria-label="${t(label)}">${content}</button>`;
            root.innerHTML = `
                <div class="nh-light-top">
                    ${button('close','preview_close','×')}
                    <strong id="nh-preview-title"></strong>
                    ${button('tags','preview_tags')}
                    <a class="nh-light-detail" target="_blank" rel="noopener">${t('preview_detail')} ↗</a>
                </div>
                <div class="nh-light-stage">
                    <img alt="" referrerpolicy="no-referrer" hidden>
                    <div class="nh-light-wait" role="status">${t('preview_loading')}</div>
                    ${button('retry','reading_mode_retry')}
                </div>
                <div class="nh-light-bottom">
                    ${button('prev','reading_mode_prev','‹')}
                    <output aria-live="polite">—</output>
                    ${button('next','reading_mode_next','›')}
                    <div class="nh-light-slider">
                        <input type="range" min="1" max="1" value="1" aria-label="${t('reading_mode_tool_page_label')}">
                        <span hidden></span>
                    </div>
                </div>
                ${button('read','reading_mode_enter')}
                <aside id="nh-light-drawer" tabindex="0" hidden></aside>`;
            const s = active = {
                root, btn, id, controller: new AbortController(), sessionId: crypto.randomUUID(),
                route: location.href, curr: 1, req: 0,
                preloads: new Map(), preloaded: new Set()
            };
            const failed = error => {
                if (active === s) close();
                console.error('[nHentai Pro] Failed to initialize preview', error);
            };
            try {
                OverlayScrollLock.acquire('preview', { anchor: btn.closest('.gallery') || btn });
                initialize(s, link, failed).catch(failed);
            } catch (error) {
                failed(error);
            }
        }

        function initialize(s, link, failed) {
            const { root, btn, id, sessionId } = s;
            const { signal } = s.controller;
            const $ = selector => root.querySelector(selector);
            const title = $('#nh-preview-title'), drawer = $('aside'), tags = $('.nh-light-tags');
            const read = $('.nh-light-read'), retry = $('.nh-light-retry'), wait = $('.nh-light-wait');
            const img = $('img'), seek = $('input'), tip = $('.nh-light-slider span');
            const prev = $('.nh-light-prev'), next = $('.nh-light-next');
            title.textContent = link.closest('.gallery').querySelector('.caption')?.textContent || '#' + id;
            $('a').href = link.href;
            tags.setAttribute('aria-controls', drawer.id);
            tags.setAttribute('aria-expanded', 'false');
            read.hidden = !ReadingMode.isEnabled();
            (supportsPopupPreview() ? $('.nh-light-top') : $('.nh-light-bottom')).append(read);
            document.body.append(root);
            document.documentElement.classList.add('nh-preview-open');
            root.showModal();
            OverlayScrollLock.ensurePosition();
            requestAnimationFrame(() => {
                if (active !== s) return;
                try {
                    OverlayScrollLock.ensurePosition();
                } catch (error) {
                    failed(error);
                }
            });
            window.addEventListener('popstate', () => {
                if (location.href !== s.route) close('navigation');
            }, { capture: true, signal });
            const current = () => isSessionCurrent(sessionId);
            const setStatus = status => {
                img.hidden = status !== 'ok';
                retry.hidden = status !== 'error';
                wait.hidden = status !== 'loading';
                root.setAttribute('aria-busy', String(!wait.hidden));
            };
            function show(page, force = false) {
                if (!current() || !s.meta || s.openingReader) return;
                page = clampPreviewPage(page, s.meta.pages.length);
                if (!force && page === s.curr) return;
                s.curr = page;
                const req = ++s.req;
                setStatus('loading');
                img.removeAttribute('src');
                $('output').textContent = page + ' / ' + seek.max;
                prev.disabled = page === 1;
                next.disabled = page === Number(seek.max);
                seek.value = page;
                seek.style.setProperty('--nh-fill', (page - 1) / Math.max(1, seek.max - 1) * 100 + '%');
                const urls = buildPreviewImageCandidateUrls(s.meta, s.meta.pages[page - 1], true);
                // 先获得前台订阅，再释放可能指向同一 URL 的预取订阅。
                const request = ImageLoader.subscribe(urls, 'current');
                s.currentImage?.cancel();
                s.currentImage = request;
                preloadPreviewImages(s.meta, s);
                request.promise.then(url => {
                    if (!current() || s.curr !== page || s.req !== req) return;
                    s.currentImage = null;
                    if (url) {
                        s.preloaded.add(urls[0]);
                        img.src = url;
                    }
                    setStatus(url ? 'ok' : 'error');
                });
            }
            async function load() {
                setStatus('loading');
                tags.disabled = read.disabled = seek.disabled = prev.disabled = next.disabled = true;
                const req = ++s.req;
                const meta = await GalleryMeta.get(id, { priority: 'interactive' }).catch(() => null);
                if (!current() || req !== s.req) return;
                if (!meta?.pages?.length) return setStatus('error');
                s.meta = meta;
                title.textContent = meta.title || title.textContent;
                drawer.innerHTML = buildTagList(meta.tags || []);
                seek.max = meta.pages.length;
                tags.disabled = read.disabled = seek.disabled = false;
                show(1, true);
            }
            retry.onclick = () => s.meta ? show(s.curr, true) : load();
            $('.nh-light-close').onclick = () => close();
            root.oncancel = event => { event.preventDefault(); close(); };
            root.onclick = event => {
                if (event.target === root || event.target.matches('.nh-light-stage')) close();
            };
            tags.onclick = () => {
                drawer.hidden = !drawer.hidden;
                tags.setAttribute('aria-expanded', String(!drawer.hidden));
            };
            read.onclick = async () => {
                if (read.disabled || !current()) return;
                const label = read.textContent;
                s.openingReader = read.disabled = seek.disabled = true;
                read.textContent = t('preview_loading');
                try {
                    const ok = await ReadingMode.openGallery({
                        galleryId: id, startPage: s.curr, source: 'preview', returnFocus: btn, previewSessionId: sessionId
                    });
                    if (ok && active === s) {
                        close('reader');
                        // 模态框关闭前，页面中的阅读器无法获得焦点。
                        ReadingMode.overlay?.focus({ preventScroll: true });
                        OverlayScrollLock.ensurePosition();
                    }
                } finally {
                    if (active === s) {
                        s.openingReader = read.disabled = seek.disabled = false;
                        read.textContent = label;
                    }
                }
            };
            const turn = delta => { if (tip.hidden) show(s.curr + delta); };
            prev.onclick = () => turn(-1);
            next.onclick = () => turn(1);
            seek.oninput = () => {
                tip.hidden = false;
                tip.textContent = seek.value;
                tip.style.left = (seek.value - 1) / Math.max(1, seek.max - 1) * 100 + '%';
            };
            seek.onchange = () => { tip.hidden = true; show(Number(seek.value)); };
            seek.onpointercancel = () => { tip.hidden = true; seek.value = s.curr; };
            seek.onpointerup = () => { tip.hidden = true; };
            seek.onlostpointercapture = () => { tip.hidden = true; };
            let sum = 0, last = 0, blocked = 0;
            root.addEventListener('wheel', event => {
                event.stopPropagation();
                if (drawer.contains(event.target)) return;
                event.preventDefault();
                const now = performance.now();
                if (now - last > 150) sum = 0;
                last = now;
                if (now < blocked) return;
                sum += event.deltaY * (event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? 100 : 1);
                if (Math.abs(sum) < 55) return;
                turn(Math.sign(sum));
                blocked = now + 300;
                sum = 0;
            }, { passive: false });
            root.onkeydown = event => {
                event.stopPropagation();
                trapModalTab(event, root);
                if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
                const key = event.key.toLowerCase();
                if (key === 'escape') { event.preventDefault(); close(); return; }
                if (isEditableKeyTarget(event.target)) return;
                if (['arrowleft','arrowright','a','d'].includes(key)) {
                    event.preventDefault();
                    turn(key === 'a' || key === 'arrowleft' ? -1 : 1);
                }
            };
            let start;
            const stage = $('.nh-light-stage');
            stage.ontouchstart = e => { start = e.touches.length === 1 ? e.touches[0] : null; };
            stage.ontouchend = e => {
                if (!start) return;
                const dx = e.changedTouches[0].clientX - start.clientX;
                const dy = e.changedTouches[0].clientY - start.clientY;
                start = null;
                if (Math.abs(dx) > Math.max(45, Math.abs(dy) * 1.5)) turn(-Math.sign(dx));
            };
            return load();
        }
        return { mount, close, isSessionCurrent, get sessionId() { return active?.sessionId; } };
    })();
