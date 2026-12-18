    // 滑动时即时显示页码，停留或松开时才加载，慢请求只更新发起拖动的那张封面。
    function createPreviewSeekController({ seek, tip, getContext, getPagePrefix, requestPreview, onDragStateChange }) {
        let drag = null;
        let timer = null;

        function stop() {
            clearTimeout(timer);
            drag = null;
            onDragStateChange?.(false);
        }

        function pageAt(x, meta) {
            const { width, left } = seek.getBoundingClientRect();
            if (!width || !meta?.total) return null;
            const offset = Math.max(0, Math.min(width, x - left));
            const page = Math.max(1, Math.ceil(offset / width * meta.total));
            tip.style.left = `${offset}px`;
            tip.textContent = `${getPagePrefix()}${page}`;
            return page;
        }

        function commit() {
            if (!drag || !drag.meta) return;
            const { gallery, id } = drag.context;
            const current = getContext();
            if (current?.gallery !== gallery || current.id !== id || !isPreviewTargetCurrent(gallery, drag.binding)) {
                stop();
                return;
            }
            const page = pageAt(drag.x, drag.meta);
            if (page && page !== drag.lastPage) {
                drag.lastPage = page;
                requestPreview(drag.context, page);
            }
            if (drag?.released) stop();
        }

        return {
            stop,
            start(event) {
                event.preventDefault();
                event.stopPropagation();
                stop();
                const context = getContext();
                if (!context?.id) return;
                const binding = previewBindings.get(context.gallery);
                const state = getPreviewState(context.id);
                const active = { context, binding, x: event.clientX, meta: state.meta };
                drag = active;
                onDragStateChange?.(true);
                if (active.meta) {
                    commit();
                    return;
                }
                GalleryMeta.get(context.id, { priority: 'interactive' }).then(meta => {
                    if (active !== drag) return;
                    if (!meta || !isPreviewTargetCurrent(context.gallery, binding)) return stop();
                    active.meta = state.meta = meta;
                    commit();
                }).catch(error => {
                    if (active === drag) stop();
                    console.error('[nHentai Pro] Preview seek failed:', error);
                });
            },
            move(event) {
                if (!drag || drag.released) {
                    const id = getContext()?.id;
                    if (id) pageAt(event.clientX, previewStates.get(id)?.meta);
                    return;
                }
                drag.x = event.clientX;
                pageAt(drag.x, drag.meta);
                clearTimeout(timer);
                timer = setTimeout(commit, 90);
            },
            click(event) {
                event.preventDefault();
                event.stopPropagation();
            },
            pointerUp(event) {
                event.preventDefault();
                event.stopPropagation();
                if (!drag) return;
                clearTimeout(timer);
                drag.x = event.clientX;
                drag.released = true;
                onDragStateChange?.(false);
                commit();
            },
            pointerLeave() {
                if (!drag?.released) stop();
            }
        };
    }
