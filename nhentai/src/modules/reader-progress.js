    const READING_MODE_PROGRESS_KEY = 'nh_reading_mode_progress_v1';
    const READING_LIBRARY_KEY = 'nh_reading_library_v1';
    const READING_RECORD_LIMIT = 200;

    // 兼容旧备份的数字字符串，避免 true、[1] 等经 Number 转成有效页码。
    function readingNumber(value) {
        return typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
    }

    function validReadingTimestamp(value) {
        return Number.isSafeInteger(value) && value >= 0 && value <= Date.now() + 86400000;
    }

    function validReadingId(value) {
        return (typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d*$/.test(value);
    }

    const ReadingModeStorage = {
        lastSave: null,

        getReadingState(progress) {
            const page = readingNumber(progress?.page);
            const total = readingNumber(progress?.total);
            if (total > 0 && page >= total) return 'finished';
            return page > 1 ? 'reading' : 'unread';
        },

        normalize(record) {
            const page = readingNumber(record?.page);
            const total = readingNumber(record?.total ?? 0);
            const updatedAt = readingNumber(record?.updatedAt ?? 0);
            // 旧版允许缺少总页数与时间，此时 0 代表未知。
            if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(total) || total < 0
                || (total && page > total) || !validReadingTimestamp(updatedAt)) return null;
            return { page, total, updatedAt };
        },

        parse(raw, includeDeleted = false) {
            const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
            const all = {};
            for (const [id, record] of Object.entries(data)) {
                if (!validReadingId(id)) continue;
                if (record?.deletedAt != null) {
                    if (includeDeleted && validReadingTimestamp(record.deletedAt)) all[id] = { deletedAt: record.deletedAt };
                    continue;
                }
                const normalized = this.normalize(record);
                if (normalized) all[id] = normalized;
            }
            return all;
        },

        readAll() {
            try {
                return this.parse(GMCompat.getValue(READING_MODE_PROGRESS_KEY));
            } catch (error) {
                return {};
            }
        },

        get(galleryId) {
            return validReadingId(galleryId) ? this.readAll()[galleryId] || null : null;
        },

        set(galleryId, record, preserveExisting = false) {
            if (!validReadingId(galleryId)) return 0;
            const id = String(galleryId);
            const next = this.normalize({ ...record, updatedAt: record?.updatedAt ?? Date.now() });
            if (!next) return 0;

            // close 会再次提交当前页。hasChangedPage 在首次翻页后一直为真，
            // 因而还要比较本会话上次提交的页码，不能用远端页码的大小判断回读。
            const active = typeof ReadingMode !== 'undefined' && ReadingMode.sessionId
                && String(ReadingMode.currentGalleryId) === id;
            const sessionId = active ? ReadingMode.sessionId : null;
            const save = { sessionId, id, page: next.page };
            if (active) preserveExisting ||= !ReadingMode.hasChangedPage;
            else if (record.updatedAt == null) preserveExisting ||= this.get(id)?.page === next.page;
            return this.merge({ [id]: next }, preserveExisting, save);
        },

        // 墓碑只供写事务使用，单独限量，不占用在读作品名额，也不进入导出。
        trim(all) {
            const entries = Object.entries(all);
            const recent = field => entries.filter(([, item]) => item[field] != null)
                .sort((a, b) => b[1][field] - a[1][field]).slice(0, READING_RECORD_LIMIT);
            return Object.fromEntries([...recent('updatedAt'), ...recent('deletedAt')]);
        },

        async erase(ids = null) {
            const ok = await GMCompat.updateValue(READING_MODE_PROGRESS_KEY, raw => {
                const all = this.parse(raw, true);
                const deletedAt = Date.now();
                for (const id of ids ?? Object.keys(all)) {
                    if (validReadingId(id) && all[id]?.deletedAt == null) all[id] = { deletedAt };
                }
                return JSON.stringify(this.trim(all));
            });
            if (!ok) throw new Error('Reading progress write failed');
        },

        // 只提交本次阅读或导入的记录，避免把旧缓存中已淘汰的作品带回来。
        merge(records, preserveExisting = false, save = null) {
            if (!records || typeof records !== 'object' || Array.isArray(records)) return 0;
            const incoming = this.parse(records);
            if (!Object.keys(incoming).length) return 0;
            let merged = 0;
            const result = GMCompat.updateValue(READING_MODE_PROGRESS_KEY, raw => {
                const all = this.parse(raw, true);
                // 上一次保存可能仍在排队。到实际提交时才知道是否需要重试。
                const repeated = save && this.lastSave?.sessionId === save.sessionId
                    && this.lastSave.id === save.id && this.lastSave.page === save.page;
                merged = 0;
                for (const [galleryId, record] of Object.entries(incoming)) {
                    const existing = all[galleryId];
                    if (existing && (preserveExisting || repeated || existing.updatedAt > record.updatedAt
                        || existing.deletedAt > record.updatedAt || (!save && existing.deletedAt === record.updatedAt))) continue;
                    all[galleryId] = record;
                    merged++;
                }
                return merged ? JSON.stringify(this.trim(all)) : undefined;
            }, { optimistic: true, keepInMemory: true });
            if (save) {
                const committed = ok => { if (ok) this.lastSave = save; };
                if (typeof result?.then === 'function') result.then(committed);
                else committed(result);
            }
            return merged;
        }
    };

    // watchValues 统一处理两种 GM 监听器及 focus / visibilitychange 兜底。
    // 阅读中的远端变更只更新缓存，不移动正在看的页面。
    GMCompat.watchValues([READING_MODE_PROGRESS_KEY], () => {
        if (typeof ReadingMode === 'undefined' || typeof getGalleryNodes !== 'function' || ReadingMode.isOpen()) return;
        ReadingMode.updateEntryButtonText();
        applyReadingProgressBadges(document);
    });

    // 独立于页码进度的阅读库。公开方法均可 await，GM4 首次读取不依赖启动预读。
    // 摘要与稍后阅读分别按 lastOpenedAt / readLaterAt 合并，取消标记也保留时间。
    const ReadingLibrary = (() => {
        const key = READING_LIBRARY_KEY;
        let loading;

        function normalize(input) {
            if (!validReadingId(input?.galleryId)) return null;
            const galleryId = String(input.galleryId);
            const total = readingNumber(input.total ?? 0);
            const lastOpenedAt = readingNumber(input.lastOpenedAt ?? 0);
            const readLaterAt = readingNumber(input.readLaterAt ?? 0);
            if (!Number.isSafeInteger(total) || total < 0
                || !validReadingTimestamp(lastOpenedAt) || !validReadingTimestamp(readLaterAt)) return null;
            const languageIds = Array.isArray(input.languageIds) ? input.languageIds : [];
            return {
                galleryId,
                title: typeof input.title === 'string' ? input.title.trim().slice(0, 512) : '',
                thumbnail: typeof input.thumbnail === 'string' ? input.thumbnail.trim().slice(0, 2048) : '',
                total,
                languageIds: [...new Set(languageIds.map(readingNumber)
                    .filter(id => Number.isSafeInteger(id) && id > 0).map(String))].slice(0, 32),
                lastOpenedAt,
                readLater: input.readLater === true,
                readLaterAt
            };
        }

        function combine(entries, input) {
            const next = normalize(input);
            if (!next) return false;
            const current = entries[next.galleryId];
            if (!current) {
                entries[next.galleryId] = next;
                return true;
            }
            const newer = next.lastOpenedAt >= current.lastOpenedAt;
            const marked = next.readLaterAt > current.readLaterAt
                || (!current.readLaterAt && !current.readLater && next.readLater);
            if (!newer && !marked) return false;
            const summary = newer ? next : current;
            const flag = marked ? next : current;
            entries[next.galleryId] = { ...summary, readLater: flag.readLater, readLaterAt: flag.readLaterAt };
            return true;
        }

        function parse(raw) {
            const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
            const entries = {};
            for (const record of Object.values(data?.entries ?? {})) combine(entries, record);
            return { paused: data?.paused === true, entries };
        }

        function recent(state) {
            const activity = item => Math.max(item.lastOpenedAt, item.readLaterAt);
            return Object.values(state.entries).sort((a, b) => activity(b) - activity(a)).slice(0, READING_RECORD_LIMIT);
        }

        async function read() {
            // 一次渲染的多次并发查询共享读取，下一次读取可见无监听器管理器上的跨页更改。
            loading ??= GMCompat.refreshValues([key]).finally(() => { loading = null; });
            await loading;
            const raw = GMCompat.getValue(key);
            if (GMCompat.hasReadError(key)) throw new Error('Reading library read failed');
            return parse(raw);
        }

        async function update(edit) {
            let result;
            const ok = await GMCompat.updateValue(key, raw => {
                const state = parse(raw);
                result = edit(state);
                if (result === undefined) return;
                state.entries = Object.fromEntries(recent(state).map(item => [item.galleryId, item]));
                return JSON.stringify(state);
            });
            if (!ok) throw new Error('Reading library write failed');
            return result;
        }

        return {
            async getAll() {
                return recent(await read());
            },
            async get(galleryId) {
                if (!validReadingId(galleryId)) return null;
                return (await read()).entries[galleryId] || null;
            },
            async upsert(summary) {
                const lastOpenedAt = summary?.lastOpenedAt ?? Date.now();
                return await update(({ entries, paused }) => {
                    if (paused) return;
                    const current = entries[summary?.galleryId];
                    const item = { ...current, ...summary, lastOpenedAt };
                    if (combine(entries, item)) return entries[item.galleryId];
                }) ?? null;
            },
            async remove(galleryId) {
                if (!validReadingId(galleryId)) return false;
                return await update(({ entries }) => {
                    if (!Object.hasOwn(entries, galleryId)) return;
                    delete entries[galleryId];
                    return true;
                }) ?? false;
            },
            clearTab(ids, tab) {
                return update(({ entries }) => {
                    let changed = false;
                    for (const id of ids) {
                        if (!validReadingId(id)) continue;
                        const item = entries[id];
                        if (!item) continue;
                        // 弹窗只提供目标 ID。是否仍需保留摘要以本次事务里的标记为准。
                        if (tab === 'later') {
                            if (!item.readLater) continue;
                            item.readLater = false;
                            item.readLaterAt = Math.max(Date.now(), item.readLaterAt + 1);
                        } else {
                            if (item.readLater) continue;
                            delete entries[id];
                        }
                        changed = true;
                    }
                    return changed || undefined;
                });
            },
            clear() {
                return update(state => {
                    state.entries = {};
                    return true;
                });
            },
            async merge(records) {
                if (!records || typeof records !== 'object') return 0;
                return await update(({ entries }) => {
                    let count = 0;
                    for (const record of Object.values(records)) {
                        if (combine(entries, record)) count++;
                    }
                    return count || undefined;
                }) ?? 0;
            },
            async getReadLater() {
                return recent(await read()).filter(item => item.readLater).sort((a, b) => b.readLaterAt - a.readLaterAt);
            },
            async toggleReadLater(galleryId, summary = {}) {
                if (!validReadingId(galleryId)) return null;
                return await update(({ entries }) => {
                    const current = entries[galleryId];
                    const item = normalize({
                        ...summary, ...current, galleryId,
                        lastOpenedAt: current?.lastOpenedAt ?? 0,
                        readLater: !current?.readLater,
                        readLaterAt: Math.max(Date.now(), (current?.readLaterAt ?? 0) + 1)
                    });
                    if (!item) return;
                    entries[galleryId] = item;
                    return item.readLater;
                }) ?? null;
            },
            async isReadLater(galleryId) {
                return (await this.get(galleryId))?.readLater === true;
            },
            async isPaused() {
                return (await read()).paused;
            },
            setPaused(paused) {
                return update(state => {
                    state.paused = paused === true;
                    return state.paused;
                });
            }
        };
    })();

    // 列表封面上的阅读进度角标，单页作品读到第一页即已读完。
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
            const state = ReadingModeStorage.getReadingState(record);
            if (state === 'unread') {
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
            const finished = state === 'finished';
            badge.classList.toggle('is-finished', finished);
            badge.textContent = finished
                ? getUIText('reading_progress_finished')
                : `${page}${total ? `/${total}` : ''}`;
        });
    }
