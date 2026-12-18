    const READING_MODE_PROGRESS_KEY = 'nh_reading_mode_progress_v1';

    const ReadingModeStorage = {
        readAll() {
            try {
                const raw = GMCompat.getValue(READING_MODE_PROGRESS_KEY, '{}');
                const parsed = JSON.parse(raw);
                return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
            } catch (error) {
                return {};
            }
        },

        writeAll(data) {
            try {
                GMCompat.setValue(READING_MODE_PROGRESS_KEY, JSON.stringify(data));
            } catch (error) {}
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

        set(galleryId, record) {
            if (!galleryId) return;
            const all = this.readAll();
            all[galleryId] = {
                page: Number(record.page) || 1,
                total: Number(record.total) || 0,
                updatedAt: Date.now()
            };

            this.writeAll(this.trim(all));
        },

        // 只保留最近更新的 200 本。
        trim(all) {
            return Object.fromEntries(
                Object.entries(all)
                    .sort((a, b) => (Number(b[1]?.updatedAt) || 0) - (Number(a[1]?.updatedAt) || 0))
                    .slice(0, 200)
            );
        },

        // 导入备份：同一本取更新时间较新的一条，格式不对的条目丢弃。
        merge(records) {
            if (!records || typeof records !== 'object') return 0;
            const all = this.readAll();
            let merged = 0;
            Object.entries(records).forEach(([galleryId, record]) => {
                const page = Number(record?.page);
                if (!/^\d+$/.test(galleryId) || !Number.isSafeInteger(page) || page < 1) return;
                const updatedAt = Number(record.updatedAt) || 0;
                if ((Number(all[galleryId]?.updatedAt) || 0) > updatedAt) return;
                all[galleryId] = { page, total: Number(record.total) || 0, updatedAt };
                merged += 1;
            });
            this.writeAll(this.trim(all));
            return merged;
        }
    };

    // 列表封面上的阅读进度角标：与详情页按钮一致，读到第 2 页及以后才显示。
    function applyReadingProgressBadges(galleries, targetId = '') {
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
