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
        function previewLabel(key, zh, en) {
            const label = t(key);
            return label && label !== key ? label : getSettingsLanguage() === 'en' ? en : zh;
        }
        const resizeOwners = new WeakMap();
        const dirtyCards = new Set();
        let resizeObserver = null;
        let layoutPending = false;

        function unobserveCard(card) {
            dirtyCards.delete(card);
            for (const node of card.targets) {
                if (resizeOwners.get(node) !== card) continue;
                resizeObserver.unobserve(node);
                resizeOwners.delete(node);
            }
        }

        function positionButtons() {
            layoutPending = false;
            const updates = [];
            for (const card of dirtyCards) {
                const { gallery, img, remove, btn } = card;
                if (!btn.isConnected || !gallery.isConnected) {
                    unobserveCard(card);
                    continue;
                }
                // caption 可能在流内，也可能悬在卡片下方。读完本帧所有矩形再写样式。
                const rect = gallery.getBoundingClientRect();
                const cover = img.getBoundingClientRect();
                const corner = remove?.getBoundingClientRect();
                const collision = corner?.width && corner.right > cover.right - 48 && corner.bottom > cover.bottom - 48;
                updates.push({
                    btn,
                    bottom: Math.max(8, rect.bottom - cover.bottom + 8) + 'px',
                    right: Math.max(8, rect.right - (collision ? corner.left : cover.right) + 8) + 'px'
                });
            }
            dirtyCards.clear();
            for (const { btn, bottom, right } of updates) {
                if (btn.style.bottom !== bottom) btn.style.bottom = bottom;
                if (btn.style.right !== right) btn.style.right = right;
            }
        }

        function onResize(entries) {
            for (const entry of entries) {
                const card = resizeOwners.get(entry.target);
                if (card) dirtyCards.add(card);
            }
            if (layoutPending || !dirtyCards.size) return;
            layoutPending = true;
            requestAnimationFrame(positionButtons);
        }

        function mount(gallery, link, id, signal) {
            if (signal.aborted || !/^[1-9]\d*$/.test(id)) return;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'nh-preview-launch-btn';
            btn.setAttribute('data-nh-owned', '1');
            btn.title = t('preview_click');
            btn.setAttribute('aria-label', btn.title + ' · ' + (gallery.querySelector('.caption')?.textContent || id));
            btn.setAttribute('aria-haspopup', 'dialog');
            btn.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 9V4h5m8 0h5v5m0 6v5h-5M8 20H3v-5"/><circle cx="12" cy="12" r="3"/></svg>';
            gallery.append(btn);
            const img = link.querySelector('img') || link;
            const remove = gallery.querySelector('.remove-button');
            const card = { gallery, img, remove, btn, targets: remove ? [gallery, img, remove] : [gallery, img] };
            resizeObserver ??= new ResizeObserver(onResize);
            for (const node of card.targets) {
                resizeOwners.set(node, card);
                resizeObserver.observe(node);
            }
            signal.addEventListener('abort', () => {
                unobserveCard(card);
                if (active?.btn === btn) close(location.href === active.route ? undefined : 'navigation');
            }, { once: true });
            btn.onclick = event => {
                event.stopPropagation();
                if (!signal.aborted && id === getGalleryNodeId(gallery)) open(id, btn, link);
            };
        }

        function isSessionCurrent(sessionId) {
            const s = active;
            return !!s && s.root.open && s.sessionId === sessionId && s.route === location.href
                && s.btn.isConnected && getGalleryNodeId(s.btn.closest('.gallery')) === s.id;
        }

        function removeDialog(root) {
            try {
                if (root.open) root.close?.();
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
                    s.root.oncancel = s.root.onclick = s.root.onkeydown = null;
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
                <div class="nh-light-actions">${button('read','reading_mode_enter')}</div>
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

        function createQuickActions(s) {
            const { id, root } = s;
            const { signal } = s.controller;
            const quick = document.createElement('div');
            quick.className = 'nh-light-quick';
            const current = () => !signal.aborted && isSessionCurrent(s.sessionId);
            const error = message => {
                if (!current()) return;
                const toast = showToast(message, { type: 'error' });
                if (toast) {
                    toast.setAttribute('role', 'alert');
                    root.append(toast);
                }
            };
            function iconButton(name, path) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'nh-light-' + name;
                button.innerHTML = '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">' + path + '</svg>';
                quick.append(button);
                return button;
            }
            if (typeof FavoriteService !== 'undefined' && typeof FavoriteService?.mountButton === 'function') {
                quick.append(FavoriteService.mountButton(id, { compact: true, className: 'nh-light-favorite', signal }));
            }
            const library = typeof ReadingLibrary !== 'undefined' ? ReadingLibrary : null;
            const ui = typeof ReadingLibraryUI !== 'undefined' ? ReadingLibraryUI : null;
            const writer = typeof ui?.toggleReadLater === 'function' ? ui : library;
            if (typeof writer?.toggleReadLater === 'function') {
                const mark = iconButton('later', '<path d="M5 3h14v18l-7-5-7 5z"/>');
                const render = on => {
                    mark.title = on ? previewLabel('preview_later_remove', '移出稍后阅读', 'Remove from Read Later')
                        : previewLabel('preview_later_add', '稍后阅读', 'Read Later');
                    mark.setAttribute('aria-label', mark.title);
                    if (typeof on === 'boolean') mark.setAttribute('aria-pressed', String(on));
                    else mark.removeAttribute('aria-pressed');
                };
                async function update(toggle) {
                    if (!current() || mark.disabled) return;
                    mark.disabled = true;
                    try {
                        let on;
                        if (toggle) {
                            const meta = s.meta;
                            on = await writer.toggleReadLater(id, {
                                title: meta?.title || root.querySelector('#nh-preview-title').textContent,
                                thumbnail: meta?.thumbnail || '', total: meta?.total || meta?.pages?.length || 0,
                                languageIds: (meta?.tags || []).filter(tag => tag.type === 'language').map(tag => tag.id)
                            });
                        }
                        if (typeof on !== 'boolean' && typeof library?.isReadLater === 'function') {
                            on = await library.isReadLater(id);
                        }
                        if (current()) render(on);
                    } catch {
                        error(previewLabel('preview_later_error', '无法更新稍后阅读，请重试', 'Could not update Read Later. Try again.'));
                    } finally {
                        mark.disabled = false;
                    }
                }
                render();
                mark.onclick = () => update(true);
                void update(false);
            }
            if (typeof GalleryBlocklist !== 'undefined' && typeof GalleryBlocklist?.block === 'function') {
                const block = iconButton('block', '<circle cx="12" cy="12" r="9"/><path d="M6 6l12 12"/>');
                const failed = () => error(previewLabel('preview_block_error', '屏蔽失败，请重试', 'Could not block this gallery. Try again.'));
                block.title = previewLabel('preview_block', '屏蔽这本作品', 'Block this gallery');
                block.setAttribute('aria-label', block.title);
                block.onclick = async () => {
                    if (!current() || block.disabled) return;
                    block.disabled = true;
                    try {
                        const title = s.meta?.title || root.querySelector('#nh-preview-title').textContent;
                        const gallery = s.btn.closest('.gallery');
                        const result = await GalleryBlocklist.block(id, title, { gallery, thumbnail: s.meta?.thumbnail });
                        if (active !== s) return;
                        if (result !== false || GalleryBlocklist.has?.(id)) close();
                        else failed();
                    } catch {
                        failed();
                    } finally {
                        block.disabled = false;
                    }
                };
            }
            return quick.childElementCount ? quick : null;
        }

        function syncActionBar() {
            const root = active?.root;
            if (!root?.open) return;
            const bar = root.querySelector(supportsPopupPreview() ? '.nh-light-top' : '.nh-light-bottom');
            const actions = root.querySelector('.nh-light-actions');
            if (actions.parentElement === bar) return;
            // 旋转屏幕后沿用原按钮和订阅，避免在窄屏把操作挤出顶栏。
            const focused = document.activeElement;
            if (active.quick) bar.append(active.quick);
            bar.append(actions);
            if (focused && document.activeElement !== focused && bar.contains(focused)) {
                focused.focus({ preventScroll: true });
            }
        }

        function initialize(s, link, failed) {
            const { root, btn, id, sessionId } = s;
            const { signal } = s.controller;
            const $ = selector => root.querySelector(selector);
            const title = $('#nh-preview-title'), drawer = $('aside'), tags = $('.nh-light-tags');
            const read = $('.nh-light-read'), retry = $('.nh-light-retry'), wait = $('.nh-light-wait');
            const actions = $('.nh-light-actions'), seek = $('input'), tip = $('.nh-light-slider span');
            let img = $('img'), firstImage = img, pendingImage = null;
            let resume = null;
            const prev = $('.nh-light-prev'), next = $('.nh-light-next');
            title.textContent = link.closest('.gallery').querySelector('.caption')?.textContent || '#' + id;
            // 详情入口只使用当前站点，不能让页面的 <base> 决定目标站点。
            if (window.location?.origin) {
                $('.nh-light-detail').href = new URL('/g/' + id + '/', window.location.origin).href;
            }
            tags.setAttribute('aria-controls', drawer.id);
            tags.setAttribute('aria-expanded', 'false');
            actions.hidden = !ReadingMode.isEnabled();
            document.body.append(root);
            document.documentElement.classList.add('nh-preview-open');
            // 原生 close 事件异步派发。旧窗口的迟到事件不能清理新会话。
            root.addEventListener('close', () => {
                if (active === s) close(location.href === s.route ? undefined : 'navigation');
            }, { once: true, signal });
            root.showModal();
            s.quick = createQuickActions(s);
            if (s.quick && typeof Experience !== 'undefined') Experience.tip(root, 'preview');
            syncActionBar();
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
                retry.hidden = status !== 'error';
                wait.hidden = status !== 'loading';
                root.setAttribute('aria-busy', String(!wait.hidden));
            };
            function discardPendingImage() {
                if (!pendingImage) return;
                pendingImage.onload = pendingImage.onerror = null;
                pendingImage.removeAttribute('src');
                pendingImage = null;
            }
            signal.addEventListener('abort', discardPendingImage, { once: true });

            function show(page, force = false) {
                if (!current() || !s.meta || s.openingReader) return;
                page = clampPreviewPage(page, s.meta.pages.length);
                if (!force && page === s.curr) return;
                s.curr = page;
                const req = ++s.req;
                const isLatest = () => current() && s.req === req;
                discardPendingImage();
                setStatus('loading');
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
                    if (!isLatest()) return;
                    s.currentImage = null;
                    if (!url) return setStatus('error');
                    // 预取成功不保证展示请求成功。每次使用独立节点，旧页保留到新图真正加载完成。
                    const incoming = firstImage || document.createElement('img');
                    firstImage = null;
                    pendingImage = incoming;
                    incoming.alt = '';
                    incoming.referrerPolicy = 'no-referrer';
                    incoming.onload = () => {
                        if (!isLatest() || pendingImage !== incoming) return;
                        incoming.onload = incoming.onerror = null;
                        pendingImage = null;
                        incoming.hidden = false;
                        if (incoming !== img) img.replaceWith(incoming);
                        img = incoming;
                        s.preloaded.add(urls[0]);
                        setStatus('ok');
                    };
                    incoming.onerror = () => {
                        if (!isLatest() || pendingImage !== incoming) return;
                        discardPendingImage();
                        s.preloaded.delete(urls[0]);
                        setStatus('error');
                    };
                    incoming.src = url;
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
                const saved = !actions.hidden && ReadingModeStorage.get(id);
                const savedPage = Math.min(saved?.page || 1, meta.pages.length);
                if (savedPage > 1) {
                    read.textContent = previewLabel('preview_read_current', '从当前预览页读', 'Read from this page');
                    read.setAttribute('aria-label', read.textContent);
                    resume = document.createElement('button');
                    resume.type = 'button';
                    resume.className = 'nh-light-resume';
                    resume.textContent = previewLabel('preview_resume_page', '继续第 {page} 页', 'Resume at page {page}')
                        .replace('{page}', String(savedPage));
                    resume.onclick = () => openReader(resume, savedPage);
                    actions.append(resume);
                }
                tags.disabled = read.disabled = seek.disabled = false;
                show(1, true);
            }
            retry.onclick = () => s.meta ? show(s.curr, true) : load();
            $('.nh-light-close').onclick = () => close();
            function dismiss(event) {
                event.preventDefault();
                if (event.repeat) return;
                if (drawer.hidden) return close();
                drawer.hidden = true;
                tags.setAttribute('aria-expanded', 'false');
                tags.focus({ preventScroll: true });
            }
            root.oncancel = dismiss;
            root.onclick = event => {
                if (event.target === root || event.target.matches('.nh-light-stage')) close();
            };
            tags.onclick = () => {
                drawer.hidden = !drawer.hidden;
                tags.setAttribute('aria-expanded', String(!drawer.hidden));
            };
            read.onclick = () => openReader(read, s.curr);
            async function openReader(button, startPage) {
                if (button.disabled || actions.hidden || !current()) return;
                const label = button.textContent;
                s.openingReader = read.disabled = seek.disabled = true;
                if (resume) resume.disabled = true;
                button.textContent = t('preview_loading');
                try {
                    const ok = await ReadingMode.openGallery({
                        galleryId: id, startPage, source: 'preview', returnFocus: btn, previewSessionId: sessionId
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
                        if (resume) resume.disabled = false;
                        button.textContent = label;
                    }
                }
            }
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
                if (event.ctrlKey || event.metaKey) return;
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
            }, { passive: false, signal });
            root.onkeydown = event => {
                event.stopPropagation();
                trapModalTab(event, root);
                if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
                const key = event.key.toLowerCase();
                if (key === 'escape') return dismiss(event);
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
        return { mount, close, isSessionCurrent, syncActionBar, get sessionId() { return active?.sessionId; } };
    })();
