    const READING_MODE_PROGRESS_KEY = 'nh_reading_mode_progress_v1';

    const ReadingModeStorage = {
        parse(raw) {
            const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
            return data && typeof data === 'object' && !Array.isArray(data) ? { ...data } : {};
        },

        readAll() {
            try {
                return this.parse(GMCompat.getValue(READING_MODE_PROGRESS_KEY));
            } catch (error) {
                return {};
            }
        },

        get(galleryId) {
            if (!galleryId) return null;
            const all = this.readAll();
            const record = all[galleryId];
            if (!record || typeof record !== 'object') return null;
            const page = Number(record.page);
            if (!Number.isSafeInteger(page) || page < 1) return null;
            return {
                page,
                total: Number(record.total) || 0,
                updatedAt: Number(record.updatedAt) || 0
            };
        },

        set(galleryId, record, preserveExisting = false) {
            if (!galleryId) return;
            return this.merge({ [galleryId]: { ...record, updatedAt: record.updatedAt ?? Date.now() } }, preserveExisting);
        },

        // 只保留最近更新的 200 本。
        trim(all) {
            return Object.fromEntries(
                Object.entries(all)
                    .sort((a, b) => (Number(b[1]?.updatedAt) || 0) - (Number(a[1]?.updatedAt) || 0))
                    .slice(0, 200)
            );
        },

        // 只提交本次阅读或导入的记录，避免把旧缓存中已淘汰的作品带回来。
        merge(records, preserveExisting = false) {
            if (!records || typeof records !== 'object') return 0;
            let merged = 0;
            GMCompat.updateValue(READING_MODE_PROGRESS_KEY, raw => {
                const all = this.parse(raw);
                merged = 0;
                for (const [galleryId, record] of Object.entries(records)) {
                    const page = Number(record?.page);
                    if (!/^\d+$/.test(galleryId) || !Number.isSafeInteger(page) || page < 1) continue;
                    const updatedAt = Number(record.updatedAt) || 0;
                    const existing = all[galleryId];
                    if (preserveExisting && existing?.page > 0) continue;
                    if ((Number(existing?.updatedAt) || 0) > updatedAt) continue;
                    all[galleryId] = { page, total: Number(record.total) || 0, updatedAt };
                    merged++;
                }
                return merged ? JSON.stringify(this.trim(all)) : undefined;
            }, { optimistic: true });
            return merged;
        }
    };

    // 列表封面上的阅读进度角标：与详情页按钮一致，读到第 2 页及以后才显示。
    function applyReadingProgressBadges(context, targetId = '') {
        const galleries = Array.isArray(context) ? context : getGalleryNodes(context);
        if (!galleries.length) return;
        const all = ReadingMode.isEnabled() ? ReadingModeStorage.readAll() : {};
        galleries.forEach(gallery => {
            const cover = gallery.querySelector(GALLERY_SELECTORS.coverLink);
            if (!cover) return;
            const id = (cover.getAttribute('href') || '').match(/\/g\/(\d+)\//)?.[1];
            if (targetId && targetId !== id) return;
            const record = id ? all[id] : null;
            const page = Number(record?.page) || 0;
            let badge = cover.querySelector('.nh-read-progress');
            if (page <= 1) {
                badge?.remove();
                return;
            }
            if (!badge) {
                badge = document.createElement('div');
                badge.className = 'nh-read-progress';
                if (getComputedStyle(cover).position === 'static') {
                    cover.style.position = 'relative';
                }
                cover.appendChild(badge);
            }
            const total = Number(record.total) || 0;
            const finished = total > 0 && page >= total;
            badge.classList.toggle('is-finished', finished);
            badge.textContent = finished
                ? getUIText('reading_progress_finished')
                : `${page}${total ? `/${total}` : ''}`;
        });
    }
