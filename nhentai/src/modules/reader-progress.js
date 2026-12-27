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
        return (typeof value === 'string' || typeof value === 'number')
            && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
    }

    // GM4 的 getValue 可能仍是预演值。只等待相关键，重读期间又有编辑则重新取快照。
    async function committedReadingValue(key, pending) {
        let latest;
        do {
            latest = pending();
            await latest;
            await GMCompat.refreshValues([key]);
        } while (latest !== pending());
        const raw = GMCompat.getValue(key);
        if (GMCompat.hasReadError(key)) throw new Error('Reading storage unavailable');
        return raw;
    }

    // 只给阅读中心刷新使用。GM4 每次 refreshValues 都会唤醒监听器，比较原值避免刷新自身。
    function readingRemoteUpdates(key) {
        const listeners = new Set();
        let lastRaw, refreshing, watching = false;
        function currentValue() {
            const raw = GMCompat.getValue(key);
            // 旧版对象值在每次 GM4 读取时可能都是新的副本。
            return raw && typeof raw === 'object' ? JSON.stringify(raw) : raw;
        }
        function publish() {
            if (!listeners.size) return;
            const raw = currentValue();
            if (GMCompat.hasReadError(key) || raw === lastRaw) return refreshing;
            lastRaw = raw;
            refreshing = Promise.all([...listeners].map(async listener => {
                try { await listener(); } catch (error) { console.warn('[nHentai Pro] Reading refresh failed', error); }
            }));
            return refreshing;
        }
        return {
            subscribe(listener) {
                // 进度键已有角标监听器，复用它，不能覆盖 GMCompat 的单键回调。
                if (key === READING_LIBRARY_KEY && !watching) {
                    GMCompat.watchValues([key], publish);
                    watching = true;
                }
                if (!listeners.size) lastRaw = currentValue();
                listeners.add(listener);
                return () => {
                    listeners.delete(listener);
                    if (!listeners.size) lastRaw = refreshing = undefined;
                };
            },
            publish
        };
    }

    const progressUpdates = readingRemoteUpdates(READING_MODE_PROGRESS_KEY);
    const ReadingModeStorage = {
        lastSave: null,
        subscribe: progressUpdates.subscribe,

        async readSyncSnapshot() {
            const raw = await committedReadingValue(READING_MODE_PROGRESS_KEY, () => this.pending);
            return { _meta: { floor: 0 }, ...this.trim(this.parse(raw, true)) };
        },

        async applyRemoteSync(data, { check, refreshBefore } = {}) {
            const next = this.trim(this.parse(data, true));
            if (!next._meta?.floor) delete next._meta;
            this.pending = GMCompat.updateValue(READING_MODE_PROGRESS_KEY, raw => {
                const current = this.parse(raw, true);
                if (check?.({ _meta: { floor: 0 }, ...current }) === false) return;
                if (JSON.stringify(current) !== JSON.stringify(next)) return JSON.stringify(next);
            }, { origin: 'remote', refreshBefore });
            if (!await this.pending) throw new Error('Reading progress write failed');
            await progressUpdates.publish();
        },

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
            if (includeDeleted && validReadingTimestamp(data._meta?.floor)) all._meta = { floor: data._meta.floor };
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
            // close 会再次提交当前页。hasChangedPage 在首次翻页后一直为真，
            // 因而还要比较本会话上次提交的页码，不能用远端页码的大小判断回读。
            const active = typeof ReadingMode !== 'undefined' && ReadingMode.sessionId
                && String(ReadingMode.currentGalleryId) === id;
            const actionAt = active ? (ReadingMode.hasChangedPage ? ReadingMode.lastPageChangeAt : ReadingMode.openedAt) : null;
            const next = this.normalize({ ...record, updatedAt: record?.updatedAt ?? actionAt ?? Date.now() });
            if (!next) return 0;
            const sessionId = active ? ReadingMode.sessionId : null;
            const save = { sessionId, id, page: next.page, actionAt: record.updatedAt ?? actionAt };
            if (active) preserveExisting ||= !ReadingMode.hasChangedPage;
            else if (record.updatedAt == null) preserveExisting ||= this.get(id)?.page === next.page;
            return this.merge({ [id]: next }, preserveExisting, save);
        },

        // 墓碑只供写事务使用，单独限量，不占用在读作品名额，也不进入导出。
        trim(all) {
            const entries = Object.entries(all);
            const recent = field => entries.filter(([, item]) => item[field] != null)
                .sort((a, b) => b[1][field] - a[1][field]);
            const deleted = recent('deletedAt');
            const kept = Object.fromEntries([...recent('updatedAt').slice(0, READING_RECORD_LIMIT),
                ...deleted.slice(0, READING_RECORD_LIMIT)]);
            // 按时间倒序，首个淘汰项就是本次淘汰的最大删除时间。旧数据没有下界，仍接受时间 0。
            const evicted = deleted[READING_RECORD_LIMIT];
            if (evicted) kept._meta = { ...all._meta, floor: Math.max(all._meta?.floor ?? 0, evicted[1].deletedAt) };
            else if (all._meta) kept._meta = all._meta;
            return kept;
        },

        // 单条和全清沿用 ID 接口，分组清空传入确认时的快照，只返回最终事务实际删除的版本。
        async erase(targets = null, tab = null, { origin } = {}) {
            const expected = tab === 'finished' ? 'finished' : 'reading';
            let removed;
            this.pending = GMCompat.updateValue(READING_MODE_PROGRESS_KEY, (raw, replay) => {
                const all = this.parse(raw, true);
                const now = Date.now();
                const before = JSON.stringify(all);
                const previous = removed;
                removed = new Map();
                let changed = false;
                for (const target of targets ?? Object.keys(all)) {
                    const id = tab ? target.id : target;
                    if (!validReadingId(id)) continue;
                    const latest = all[id];
                    if (latest?.deletedAt != null) {
                        if (replay && previous.get(id) === latest.deletedAt) removed.set(id, latest.deletedAt);
                        continue;
                    }
                    if (tab && (!latest || latest.updatedAt !== target.updatedAt
                        || latest.page !== target.page || latest.total !== target.total
                        || this.getReadingState(latest) !== expected)) continue;
                    const deletedAt = Math.max(now, (latest?.updatedAt ?? 0) + 1);
                    all[id] = { deletedAt };
                    removed.set(id, deletedAt);
                    changed = true;
                }
                if (changed) {
                    const after = JSON.stringify(this.trim(all));
                    if (before !== after) return after;
                    removed.clear();
                }
            });
            if (!await this.pending) throw new Error('Reading progress write failed');
            if (removed.size && origin !== 'remote' && typeof notifyGitHubSyncChange === 'function') {
                notifyGitHubSyncChange('reading');
            }
            return removed;
        },

        // 只提交本次阅读或导入的记录，避免把旧缓存中已淘汰的作品带回来。
        merge(records, preserveExisting = false, save = null, { origin } = {}) {
            if (!records || typeof records !== 'object' || Array.isArray(records)) return 0;
            const incoming = this.parse(records);
            if (!Object.keys(incoming).length) return 0;
            let merged = 0, changed = false;
            const result = GMCompat.updateValue(READING_MODE_PROGRESS_KEY, (raw, replay) => {
                const all = this.parse(raw, true);
                const before = JSON.stringify(all);
                const floor = all._meta?.floor;
                // 上一次保存可能仍在排队。到实际提交时才知道是否需要重试。
                const repeated = save?.sessionId && this.lastSave?.sessionId === save.sessionId
                    && this.lastSave.id === save.id && this.lastSave.page === save.page
                    && this.lastSave.actionAt === save.actionAt;
                merged = 0;
                for (const [galleryId, record] of Object.entries(incoming)) {
                    const existing = all[galleryId];
                    // 未翻页时 updatedAt 是打开时间。下界只拦截此前的会话，之后新开的单页作品也要记为已读。
                    if (repeated || (preserveExisting && existing)) continue;
                    if ((floor != null && record.updatedAt <= floor) || existing?.deletedAt >= record.updatedAt
                        || existing?.updatedAt > record.updatedAt) continue;
                    if (replay && existing?.updatedAt === record.updatedAt && existing.page === record.page
                        && existing.total === record.total) continue;
                    all[galleryId] = record;
                    merged++;
                }
                const after = merged ? JSON.stringify(this.trim(all)) : before;
                if (!replay || after !== before) changed = after !== before;
                return changed && merged ? after : undefined;
            }, { optimistic: true, keepInMemory: true });
            this.pending = result;
            const committed = ok => {
                if (!ok) return;
                if (save) this.lastSave = save;
                if (changed && origin !== 'remote' && typeof notifyGitHubSyncChange === 'function') {
                    notifyGitHubSyncChange('reading');
                }
            };
            if (typeof result?.then === 'function') result.then(committed);
            else committed(result);
            return merged;
        }
    };

    // watchValues 统一处理两种 GM 监听器及 focus / visibilitychange 兜底。
    // 阅读中的远端变更只更新缓存，不移动正在看的页面。
    GMCompat.watchValues([READING_MODE_PROGRESS_KEY], () => {
        void progressUpdates.publish();
        if (typeof ReadingMode === 'undefined' || typeof getGalleryNodes !== 'function' || ReadingMode.isOpen()) return;
        ReadingMode.updateEntryButtonText();
        applyReadingProgressBadges(document);
    });

    // 独立于页码进度的阅读库。公开方法均可 await，GM4 首次读取不依赖启动预读。
    // 摘要与稍后阅读分别按 lastOpenedAt / readLaterAt 合并，取消标记也保留时间。
    const ReadingLibrary = (() => {
        const key = READING_LIBRARY_KEY;
        const updates = readingRemoteUpdates(key);
        let loading, pending;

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
                title: typeof input.title === 'string' ? input.title.trim().slice(0, 512).trimEnd() : '',
                thumbnail: typeof input.thumbnail === 'string' ? input.thumbnail.trim().slice(0, 2048) : '',
                total,
                languageIds: [...new Set(languageIds.map(readingNumber)
                    .filter(id => Number.isSafeInteger(id) && id > 0).map(String))].slice(0, 32),
                lastOpenedAt,
                readLater: input.readLater === true,
                readLaterAt
            };
        }

        function combine(entries, input, floor = 0) {
            const next = normalize(input);
            if (!next) return false;
            const current = entries[next.galleryId];
            if (!current) {
                next.readLaterAt = Math.max(next.readLaterAt, floor);
                entries[next.galleryId] = next;
                return true;
            }
            const newer = next.lastOpenedAt >= current.lastOpenedAt;
            const marked = next.readLaterAt > current.readLaterAt
                || (next.readLaterAt === current.readLaterAt && current.readLater && !next.readLater);
            if (!newer && !marked) return false;
            const summary = newer ? next : current;
            const flag = marked ? next : current;
            const thumbnail = summary.thumbnail || (newer ? current : next).thumbnail;
            entries[next.galleryId] = { ...summary, thumbnail, readLater: flag.readLater, readLaterAt: flag.readLaterAt };
            return true;
        }

        function parse(raw) {
            const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
            const entries = {}, deleted = {};
            for (const record of Object.values(data?.entries ?? {})) combine(entries, record);
            for (const [id, record] of Object.entries(data?.deleted ?? {})) {
                if (!validReadingId(id) || !validReadingTimestamp(record?.deletedAt) || entries[id]) continue;
                deleted[id] = { deletedAt: record.deletedAt };
            }
            const floor = validReadingTimestamp(data?._meta?.floor) ? data._meta.floor : 0;
            return { paused: data?.paused === true, entries, deleted, _meta: { floor } };
        }

        const activity = item => Math.max(item.lastOpenedAt, item.readLaterAt);
        function nextTime(previous) {
            const now = Date.now();
            return Math.min(now + 86400000, Math.max(now, previous + 1));
        }

        function recent(state) {
            return Object.values(state.entries).sort((a, b) => activity(b) - activity(a)).slice(0, READING_RECORD_LIMIT);
        }

        function forget(state, id) {
            state.deleted[id] = { deletedAt: nextTime(activity(state.entries[id])) };
            delete state.entries[id];
        }

        function trim(state) {
            for (const id of Object.keys(state.entries)) delete state.deleted[id];
            state.entries = Object.fromEntries(recent(state).map(item => [item.galleryId, item]));
            const deleted = Object.entries(state.deleted).sort((a, b) => b[1].deletedAt - a[1].deletedAt);
            const evicted = deleted[READING_RECORD_LIMIT];
            if (evicted) {
                state._meta.floor = Math.max(state._meta.floor, evicted[1].deletedAt);
                state.deleted = Object.fromEntries(deleted.slice(0, READING_RECORD_LIMIT));
            }
            return state;
        }

        function syncSnapshot({ entries, deleted, _meta }) {
            const summaries = Object.values(entries).sort((a, b) => Number(a.galleryId) - Number(b.galleryId))
                .map(({ thumbnail, ...item }) => [item.galleryId, item]);
            return { entries: Object.fromEntries(summaries), deleted, _meta };
        }

        async function readSyncSnapshot() {
            return syncSnapshot(trim(parse(await committedReadingValue(key, () => pending))));
        }

        async function applyRemoteSync(data, { check, refreshBefore } = {}) {
            await update(state => {
                if (check?.(syncSnapshot(state)) === false) return;
                const next = parse(data);
                for (const [id, record] of Object.entries(next.entries)) {
                    record.thumbnail = state.entries[id]?.thumbnail ?? '';
                }
                state.entries = next.entries;
                state.deleted = next.deleted;
                state._meta = next._meta;
                return true;
            }, { origin: 'remote', refreshBefore });
            await updates.publish();
        }

        async function read() {
            // 一次渲染的多次并发查询共享读取，下一次读取可见无监听器管理器上的跨页更改。
            loading ??= GMCompat.refreshValues([key]).finally(() => { loading = null; });
            await loading;
            const raw = GMCompat.getValue(key);
            if (GMCompat.hasReadError(key)) throw new Error('Reading library read failed');
            return parse(raw);
        }

        async function update(edit, options = {}) {
            let result, changed = false;
            pending = GMCompat.updateValue(key, (raw, replay) => {
                const state = parse(raw);
                const before = JSON.stringify(syncSnapshot(state));
                result = edit(state, replay);
                if (!replay) changed = false;
                if (result === undefined) return;
                trim(state);
                changed ||= before !== JSON.stringify(syncSnapshot(state));
                return JSON.stringify(state);
            }, options);
            if (!await pending) throw new Error('Reading library write failed');
            if (changed && options.origin !== 'remote' && typeof notifyGitHubSyncChange === 'function') {
                notifyGitHubSyncChange('reading');
            }
            return result;
        }

        return {
            readSyncSnapshot, applyRemoteSync, subscribe: updates.subscribe,
            async getAll() {
                return recent(await read());
            },
            async get(galleryId) {
                if (!validReadingId(galleryId)) return null;
                return (await read()).entries[galleryId] || null;
            },
            async upsert(summary) {
                const lastOpenedAt = summary?.lastOpenedAt ?? Date.now();
                return await update(({ entries, deleted, _meta, paused }) => {
                    if (paused) return;
                    const current = entries[summary?.galleryId];
                    const item = { ...current, ...summary, lastOpenedAt };
                    const cutoff = Math.max(deleted[item.galleryId]?.deletedAt ?? 0, _meta.floor);
                    if (!current && cutoff && item.lastOpenedAt <= cutoff) {
                        if (summary?.lastOpenedAt != null) return;
                        item.lastOpenedAt = nextTime(cutoff);
                    }
                    // 重新打开只更新摘要，旧摘要附带的标记不能越过删除时间。
                    if (!current && cutoff && (item.readLaterAt ?? 0) <= cutoff) item.readLater = false;
                    if (combine(entries, item, cutoff)) return entries[item.galleryId];
                }) ?? null;
            },
            async remove(galleryId) {
                if (!validReadingId(galleryId)) return false;
                return await update(state => {
                    if (!Object.hasOwn(state.entries, galleryId)) return;
                    forget(state, galleryId);
                    return true;
                }) ?? false;
            },
            async clearTab(snapshots, tab) {
                if (!['continue', 'finished', 'later'].includes(tab)) return;
                const removed = tab === 'later' ? null : await ReadingModeStorage.erase(snapshots, tab);
                if (removed && !removed.size) return;
                return update(state => {
                    // 两个键分开提交。等待阅读库写入期间可能又有翻页，摘要仅随本次墓碑删除。
                    let progress;
                    if (removed) {
                        const raw = GMCompat.getValue(READING_MODE_PROGRESS_KEY);
                        if (GMCompat.hasReadError(READING_MODE_PROGRESS_KEY)) throw new Error('Reading progress read failed');
                        progress = ReadingModeStorage.parse(raw, true);
                    }
                    let changed = false;
                    for (const { id, lastOpenedAt, readLaterAt } of snapshots) {
                        if (!validReadingId(id)) continue;
                        const item = state.entries[id];
                        if (!item) continue;
                        if (tab === 'later') {
                            if (!item.readLater || item.readLaterAt !== readLaterAt) continue;
                            item.readLater = false;
                            item.readLaterAt = nextTime(item.readLaterAt);
                        } else {
                            if (!removed.has(id) || progress[id]?.deletedAt !== removed.get(id)
                                || item.readLater || item.lastOpenedAt !== lastOpenedAt) continue;
                            forget(state, id);
                        }
                        changed = true;
                    }
                    return changed || undefined;
                }, { refreshBefore: removed ? [READING_MODE_PROGRESS_KEY] : [] });
            },
            clear() {
                return update(state => {
                    for (const id of Object.keys(state.entries)) forget(state, id);
                    return true;
                });
            },
            async merge(records) {
                if (!records || typeof records !== 'object') return 0;
                return await update(({ entries, deleted, _meta }) => {
                    let count = 0;
                    for (const record of Object.values(records)) {
                        const cutoff = Math.max(deleted[record?.galleryId]?.deletedAt ?? 0, _meta.floor);
                        if (combine(entries, record, cutoff)) count++;
                    }
                    return count || undefined;
                }) ?? 0;
            },
            async getReadLater() {
                return recent(await read()).filter(item => item.readLater).sort((a, b) => b.readLaterAt - a.readLaterAt);
            },
            async toggleReadLater(galleryId, summary = {}) {
                if (!validReadingId(galleryId)) return null;
                let change, applied;
                return await update(({ entries, deleted, _meta }, replay) => {
                    const current = entries[galleryId];
                    // 两次写前读取可以重新决定切换方向，写后重放只能补回同一次操作。
                    const previous = Math.max(current?.readLaterAt ?? 0, deleted[galleryId]?.deletedAt ?? 0, _meta.floor);
                    if (!replay) change = {
                        readLater: !current?.readLater,
                        readLaterAt: nextTime(previous)
                    };
                    if (replay && previous >= change.readLaterAt) {
                        applied = current?.readLater;
                        return;
                    }
                    const item = normalize({
                        ...summary, ...current, galleryId, ...change,
                        thumbnail: current?.thumbnail || summary.thumbnail,
                        lastOpenedAt: current?.lastOpenedAt ?? 0
                    });
                    if (!item) return;
                    entries[galleryId] = item;
                    return item.readLater;
                }) ?? applied ?? null;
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
