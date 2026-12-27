    // ===== 1. 脚本头与全局常量 =====
    // 词库主源：EhTagTranslation 官方发布的单文件 db.text.json（纯文本），sha 文件用于判断是否有更新；
    // 运行时解析为 nhentai 命名空间。旧 abilatte/nhentaiTags 仅作主源失败时的兜底镜像。
    const EHTAG_RELEASE_BASE = 'https://raw.githubusercontent.com/EhTagTranslation/DatabaseReleases/master';
    const EHTAG_RELEASE_DB_URL = `${EHTAG_RELEASE_BASE}/db.text.json`;
    const EHTAG_RELEASE_SHA_URL = `${EHTAG_RELEASE_BASE}/sha`;
    const LEGACY_TAG_REPO_BASE = 'https://raw.githubusercontent.com/abilatte/nhentaiTags/main';
    // 升版本：强制重拉词库，应用 gender 冲突合并策略。
    const DB_VERSION = 7;
    // nhentai 的 tag 无 male/female 命名空间；EhTag 同名英文条冲突时按优先级取一。
    // female 优先于 male，避免 mesugaki 等被「雄*」覆盖成错误译名。
    const EHTAG_TAG_FILE_PRIORITY = {
        female: 100,
        mixed: 80,
        other: 70,
        location: 60,
        male: 40
    };
    // release 中的 EhTag 命名空间 → nhentai 命名空间；未列出的（rows、reclass、cosplayer 等）忽略。
    const EHTAG_RELEASE_NAMESPACES = {
        artist: { ns: 'artist' },
        group: { ns: 'group' },
        character: { ns: 'character' },
        parody: { ns: 'parody' },
        language: { ns: 'language' },
        male: { ns: 'tag', priority: EHTAG_TAG_FILE_PRIORITY.male },
        location: { ns: 'tag', priority: EHTAG_TAG_FILE_PRIORITY.location },
        other: { ns: 'tag', priority: EHTAG_TAG_FILE_PRIORITY.other },
        mixed: { ns: 'tag', priority: EHTAG_TAG_FILE_PRIORITY.mixed },
        female: { ns: 'tag', priority: EHTAG_TAG_FILE_PRIORITY.female }
    };
    const LEGACY_TAG_DB_SOURCES = [
        { ns: 'artist', urls: [`${LEGACY_TAG_REPO_BASE}/Artists_all.md`] },
        { ns: 'group', urls: [`${LEGACY_TAG_REPO_BASE}/Groups_all.md`] },
        { ns: 'character', urls: [`${LEGACY_TAG_REPO_BASE}/Characters_all.md`] },
        { ns: 'parody', urls: [`${LEGACY_TAG_REPO_BASE}/Parodies_all.md`] },
        { ns: 'language', urls: [`${LEGACY_TAG_REPO_BASE}/Languages_all.md`] },
        { ns: 'tag', urls: [`${LEGACY_TAG_REPO_BASE}/Tags_all.md`] }
    ];

    const NS_PLURAL_MAP = {
        'tag': 'tags',
        'artist': 'artists',
        'group': 'groups',
        'parody': 'parodies',
        'character': 'characters',
        'language': 'languages'
    };

    const LANG_IDS = {
        ALL: '0',
        CHINESE: '29963',
        ENGLISH: '12227',
        JAPANESE: '6346'
    };

    const LANG_LABELS = {
        '29963': 'CN',
        '12227': 'EN',
        '6346': 'JP'
    };

    const API_ENDPOINTS = {
        galleryV2: (id) => `/api/v2/galleries/${id}`,
        legacyGallery: (id) => `/api/gallery/${id}`,
        popularGalleries: '/api/v2/galleries/popular',
        cdnConfig: '/api/v2/cdn',
        blacklist: '/api/v2/blacklist',
        blacklistIds: '/api/v2/blacklist/ids'
    };

    const LANG_CLASS_MAP = {
        [LANG_IDS.CHINESE]: ['lang-cn'],
        [LANG_IDS.ENGLISH]: ['lang-gb', 'lang-en'],
        [LANG_IDS.JAPANESE]: ['lang-jp']
    };

    const GALLERY_SELECTORS = {
        gallery: '.gallery',
        coverLink: 'a.cover',
        coverImage: 'a.cover img',
        listContainer: '.index-container, #favcontainer, .gallery-grid',
        pagination: '.pagination, section.pagination',
        dynamicRoot: '.gallery, a.cover, .index-container, #content',
        uninitializedGallery: '.gallery:not([data-init])'
    };

    const GALLERY_STATE_CLASSES = {
        hidden: 'nh-helper-hidden',
        blacklisted: 'nh-site-blacklisted',
        previewing: 'is-previewing'
    };

    const TOKEN_REGEX = /(-?)([a-zA-Z0-9_]+):("[^"]*"|[^"\s]+)|(-?"[^"]*"|[^"\s]+)/g;
    const EXT_MAP = { 'j': 'jpg', 'p': 'png', 'g': 'gif', 'w': 'webp' };

    // ===== 2. 配置与文案字典 =====
    const READING_MODE_LAYOUT_PRESET_V2_KEY = 'nh_reading_mode_layout_preset_v2';
    const READING_MODE_BASE_WIDTH = 1360;

    const DEFAULT_CONFIG = {
        enableTranslation: true,
        enableSuggestions: true,
        searchSuggestionMode: 'auto',
        enableQuickTags: true,
        showPageSettingsButton: true,
        showLangDropDown: true,
        showPageNumbers: true,
        previewMode: 'click',
        enableHoverPreview: false,
        enablePopupHoverPreview: false,
        popupHoverPreviewImageScalePercent: 100,
        popupHoverPreviewPosition: 'auto',
        enableReadingMode: true,
        readingModeAutoEnter: false,
        readingModeImageScalePercent: ReaderSettings.scale.initial,
        readingModeImageGap: ReaderSettings.gap.initial,
        readingModeFitMode: 'width',
        readingModeAutoScrollSpeed: ReaderSettings.speed.initial,
        readingModePreloadAhead: ReaderSettings.preload.initial,
        readingModeImageConcurrency: ReaderSettings.concurrency.initial,
        readingModeBackground: 'dark',
        readingModeShowCornerPage: false,
        readingModeScrollStepPercent: ReaderSettings.step.initial,
        enableInfiniteScroll: true,
        enableFullBlacklistHide: true,
        enableDetailQuickBlacklist: true,
        enableUserSettingsBlacklistFilter: true,
        blocklistBlurCovers: false,
        showDevPanel: false,
        enableMetaPersistentCache: true,
        disableAutoDbUpdate: true,
        apiKey: '',
        apiKeyTestStatus: '',
        apiKeyTestedAt: 0,
        githubSync: {
            enabled: false,
            repo: '',
            blocklistPath: 'nhentai/blocklist.json',
            profilePath: 'nhentai/profile.json',
            syncBlocklist: false,
            syncReading: false,
            syncBookmarks: false,
            syncAliases: false,
            syncSavedSearches: false
        },
        translationMode: 'append',
        uploadTimeDisplayMode: 'combined',
        langFilter: [],
        updateInterval: 7 * 24 * 60 * 60 * 1000,
        settingsLanguage: 'zh',
        quickTagsSettings: {
            'parodies': true,
            'characters': true,
            'tags': true,
            'artists': true,
            'groups': true,
            'languages': true,
            'pages': true
        }
    };

    function validGitHubRepo(repo) {
        return typeof repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repo)
            && repo.split('/').every(part => part !== '.' && part !== '..');
    }

    function validGitHubPath(path) {
        return typeof path === 'string' && /\.json$/i.test(path)
            && !/[\\?#\x00-\x1f\x7f\ud800-\udfff]/u.test(path) && !/^[a-z]+:/i.test(path)
            && path.split('/').every(part => part.trim() && !/^(?:\.|\.\.|\.github)$/i.test(part.trim()));
    }

    function normalizeGitHubSync(raw) {
        // 逐项取值，导入的额外字段（尤其是凭据）不能随设置保存。
        const defaults = DEFAULT_CONFIG.githubSync;
        const result = { ...defaults };
        for (const [key, fallback] of Object.entries(defaults)) {
            const value = raw?.[key];
            if (typeof fallback === 'boolean') result[key] = value === true;
            else if (typeof value === 'string') {
                const text = value.trim();
                if (key === 'repo' ? validGitHubRepo(text) : validGitHubPath(text)) result[key] = text;
            }
        }
        if (result.blocklistPath === result.profilePath) {
            result.blocklistPath = defaults.blocklistPath;
            result.profilePath = defaults.profilePath;
        }
        return result;
    }

    function normalizePreviewMode(raw) {
        if (['click', 'inline', 'hover', 'off'].includes(raw.previewMode)) return raw.previewMode;
        if (raw.enableHoverPreview === false) return 'off';
        if (raw.enablePopupHoverPreview === true) return 'hover';
        return 'enableHoverPreview' in raw || 'enablePopupHoverPreview' in raw ? 'inline' : 'click';
    }

    function normalizeLanguageFilter(raw) {
        const values = Array.isArray(raw) ? raw : [raw];
        const ids = values.filter(value => typeof value === 'string' || typeof value === 'number').map(String);
        if (ids.includes(LANG_IDS.ALL)) return [];
        return [...new Set(ids.filter(id => Object.hasOwn(LANG_LABELS, id)))];
    }

    const API_CREDENTIALS_KEY = 'nh_api_credentials_v1';
    const API_CLEARED_KEY = 'nh_api_credentials_cleared_v1';
    const API_LEGACY_KEY = 'nh_api_credentials_legacy_v1';
    const API_TEST_KEY = 'nh_api_credentials_test_v1';
    const CREDENTIAL_KEYS = [API_CREDENTIALS_KEY, API_CLEARED_KEY, API_LEGACY_KEY, API_TEST_KEY];
    const CREDENTIAL_FIELDS = ['apiKey', 'apiKeyTestStatus', 'apiKeyTestedAt'];

    function parseSettingsRecord(raw) {
        const record = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('Invalid GM record');
        return { ...record };
    }

    function credentialsOf(settings) {
        return Object.fromEntries(CREDENTIAL_FIELDS.map(key => [key, settings[key] ?? DEFAULT_CONFIG[key]]));
    }

    function parseCredentials(raw) {
        if (raw == null || raw === '') return null;
        const record = parseSettingsRecord(raw);
        if (Object.keys(record).length === 0) return null;
        if (typeof record.apiKey !== 'string') throw new Error('Invalid credentials');
        return { ...credentialsOf(record), source: record.source, updatedAt: Number(record.updatedAt) || 0 };
    }

    function parseClearedAt(raw) {
        if (raw === undefined) return 0;
        const time = Number(parseSettingsRecord(raw).clearedAt);
        if (!Number.isSafeInteger(time) || time < 0) throw new Error('Invalid credential tombstone');
        return time;
    }

    function isCleared(record, clearedAt) {
        // 没有清除记录时，仍允许首次迁移的零时间戳和旧版凭据。
        return clearedAt > 0 && (!record || record.source === 'legacy' || record.updatedAt <= clearedAt);
    }

    const Config = {
        settings: {},
        get baseline() { return this.committedSettings; },
        dirty: new Set(),
        deferredKeys: new Set(),
        credentialTime: 0,
        clearedAt: 0,
        readClearedAt() {
            const raw = GMCompat.getValue(API_CLEARED_KEY);
            if (GMCompat.hasReadError(API_CLEARED_KEY)) throw new Error('Credential tombstone unavailable');
            this.clearedAt = Math.max(this.clearedAt, parseClearedAt(raw));
            return this.clearedAt;
        },
        readCredentials() {
            const raw = GMCompat.getValue(API_CREDENTIALS_KEY);
            try {
                const clearedAt = this.readClearedAt();
                if (GMCompat.hasReadError(API_CREDENTIALS_KEY)) return { readable: false };
                let record;
                if (raw !== undefined) {
                    record = parseCredentials(raw);
                    if (!record || record.updatedAt <= clearedAt || isCleared(record, clearedAt)) {
                        return { readable: true, record: null };
                    }
                } else {
                    if (clearedAt) return { readable: true, record: null };
                    const legacy = GMCompat.getValue(API_LEGACY_KEY);
                    if (GMCompat.hasReadError(API_LEGACY_KEY)) return { readable: false };
                    if (legacy === undefined) return { readable: true, missing: true };
                    record = parseCredentials(legacy);
                }
                // 测试状态按凭据版本关联，状态损坏不影响凭据读取。
                if (record?.apiKey) {
                    try {
                        const test = parseSettingsRecord(GMCompat.getValue(API_TEST_KEY, '{}'));
                        if (test.updatedAt === record.updatedAt) {
                            record.apiKeyTestStatus = test.apiKeyTestStatus;
                            record.apiKeyTestedAt = test.apiKeyTestedAt;
                        }
                    } catch { /* 保留原状态 */ }
                }
                return { readable: true, record };
            } catch {
                return { readable: false };
            }
        },
        syncCredentials() {
            const { record, missing } = this.readCredentials();
            if (missing) return;
            this.credentialTime = Math.max(this.credentialTime, record?.updatedAt || 0, this.clearedAt);
            Object.assign(this.settings, credentialsOf(record || DEFAULT_CONFIG));
        },
        refreshCredentials() {
            return GMCompat.refreshValues(CREDENTIAL_KEYS);
        },
        notifyCredentialsChange(previousKey) {
            if (this.settings.apiKey === previousKey) return;
            this.onCredentialsChange?.();
            // 事件只表示凭据已变化，绝不向页面传递 Key。
            if (typeof Event === 'function') window.dispatchEvent?.(new Event('nhentai:credentials-change'));
        },
        refreshGitHubSettings() {
            // 同步开始前只刷新已提交的同步选项，不改动其他设置草稿。
            const raw = GMCompat.getValue('user_settings', '{}');
            if (GMCompat.hasReadError('user_settings')) throw new Error('STORAGE');
            const options = normalizeGitHubSync(parseSettingsRecord(raw).githubSync);
            if (!this.dirty.has('githubSync')) {
                this.settings.githubSync = options;
                this.baseline.githubSync = { ...options };
            }
            return options;
        },
        syncBlocklistBlur() {
            // 只同步独立保存的开关，不能用 load() 覆盖其他表单草稿或重置基线。
            if (this.blurWrite || this.dirty.has('blocklistBlurCovers')) return;
            let blur = this.baseline.blocklistBlurCovers;
            try {
                const raw = GMCompat.getValue('user_settings', '{}');
                if (!GMCompat.hasReadError('user_settings')) blur = parseSettingsRecord(raw).blocklistBlurCovers === true;
            } catch { /* 回读失败时保留最后一次成功提交的值 */ }
            this.baseline.blocklistBlurCovers = blur;
            if (this.settings.blocklistBlurCovers === blur) return;
            this.settings.blocklistBlurCovers = blur;
            this.onBlocklistBlurChange?.();
        },
        snapshot() {
            const values = { ...this.settings };
            CREDENTIAL_FIELDS.forEach(key => delete values[key]);
            return JSON.parse(JSON.stringify(values));
        },
        normalizeSettings(raw) {
            return this.normalize(parseSettingsRecord(raw));
        },
        load() {
            this.dirty.clear();
            this.deferredKeys.clear();
            let parsed;
            const { record: credentials, missing, readable } = this.readCredentials();
            this.credentialTime = Math.max(credentials?.updatedAt || 0, this.clearedAt);
            try {
                parsed = parseSettingsRecord(GMCompat.getValue('user_settings', '{}'));
            } catch {
                this.settings = this.normalize(credentialsOf(credentials || DEFAULT_CONFIG));
                this.committedSettings = this.snapshot();
                return;
            }
            // 独立记录即使已清空也优先，避免旧标签页或中断的迁移复活已删除的 Key。
            const fallback = missing ? parsed : DEFAULT_CONFIG;
            this.settings = this.normalize({ ...parsed, ...credentialsOf(credentials ?? fallback) });
            this.committedSettings = this.snapshot();
            if (GMCompat.hasReadError('user_settings')) return;
            const legacy = CREDENTIAL_FIELDS.some(key => key in parsed);
            if (legacy && !readable) return;
            if (legacy) {
                if (missing) {
                    const initial = { ...credentialsOf(this.settings), source: 'legacy', updatedAt: 0 };
                    // 无锁时即使迁移迟到，也只能写入低优先级的旧凭据。
                    GMCompat.updateValue(API_LEGACY_KEY, current => {
                        if (current !== undefined) return undefined;
                        return JSON.stringify(initial);
                    }, { refreshAfter: CREDENTIAL_KEYS });
                }
                this.save(true);
            }
            const parsedReadingModeWidth = Number(parsed.readingModeImageMaxWidth);
            const parsedReadingModeGap = Number(parsed.readingModeImageGap);
            const shouldAutoTuneReadingModeLayout =
                !GMCompat.getValue(READING_MODE_LAYOUT_PRESET_V2_KEY, false) &&
                !GMCompat.hasReadError(READING_MODE_LAYOUT_PRESET_V2_KEY) &&
                parsed.readingModeImageScalePercent == null &&
                (!Number.isFinite(parsedReadingModeWidth) || parsedReadingModeWidth === 1120) &&
                (!Number.isFinite(parsedReadingModeGap) || parsedReadingModeGap === 18);
            if (shouldAutoTuneReadingModeLayout) {
                this.setMany({
                    readingModeImageScalePercent: ReaderSettings.scale.initial,
                    readingModeImageGap: ReaderSettings.gap.initial
                });
                GMCompat.setValue(READING_MODE_LAYOUT_PRESET_V2_KEY, true);
            }
        },
        normalize(parsed) {
            const previewMode = normalizePreviewMode(parsed);
            const settings = {
                ...DEFAULT_CONFIG,
                ...parsed,
                settingsLanguage: parsed.settingsLanguage === 'en' ? 'en' : 'zh',
                githubSync: normalizeGitHubSync(parsed.githubSync),
                blocklistBlurCovers: parsed.blocklistBlurCovers === true,
                readingModeAutoEnter: parsed.readingModeAutoEnter === true,
                previewMode,
                enableHoverPreview: ['inline', 'hover'].includes(previewMode),
                enablePopupHoverPreview: previewMode === 'hover'
            };
            settings.quickTagsSettings = { ...DEFAULT_CONFIG.quickTagsSettings };
            for (const key of Object.keys(settings.quickTagsSettings)) {
                const value = parsed.quickTagsSettings?.[key];
                if (typeof value === 'boolean') settings.quickTagsSettings[key] = value;
            }
            if (!['append', 'replace', 'clean', 'original'].includes(settings.translationMode)) {
                settings.translationMode = DEFAULT_CONFIG.translationMode;
            }
            if (!['relative', 'absolute', 'combined'].includes(settings.uploadTimeDisplayMode)) {
                settings.uploadTimeDisplayMode = DEFAULT_CONFIG.uploadTimeDisplayMode;
            }
            if (!['auto', 'helper', 'off'].includes(settings.searchSuggestionMode)) {
                settings.searchSuggestionMode = DEFAULT_CONFIG.searchSuggestionMode;
            }

            // 导航会就地修改选项，避免污染默认数组，也避免重复 ID 误触发“显示全部”。
            settings.langFilter = normalizeLanguageFilter(settings.langFilter);
            if (typeof settings.enableMetaPersistentCache !== 'boolean') {
                settings.enableMetaPersistentCache = DEFAULT_CONFIG.enableMetaPersistentCache;
            }
            if (typeof settings.apiKey !== 'string') {
                settings.apiKey = '';
            }
            settings.apiKey = settings.apiKey.trim();
            if (!['success', 'failure'].includes(settings.apiKeyTestStatus)) {
                settings.apiKeyTestStatus = '';
            }
            if (!Number.isFinite(Number(settings.apiKeyTestedAt))) {
                settings.apiKeyTestedAt = 0;
            }

            if (parsed.popupHoverPreviewImageScalePercent == null || !Number.isFinite(Number(parsed.popupHoverPreviewImageScalePercent))) {
                const popupWidthRaw = Number(parsed.popupHoverPreviewWidth);
                if (Number.isFinite(popupWidthRaw) && popupWidthRaw > 0) {
                    if (popupWidthRaw > 100) {
                        const viewportWidth = Math.max(window.innerWidth || 0, 1024);
                        settings.popupHoverPreviewImageScalePercent = Math.round((popupWidthRaw / viewportWidth) / 0.34 * 100);
                    } else {
                        settings.popupHoverPreviewImageScalePercent = Math.round((popupWidthRaw / 34) * 100);
                    }
                } else {
                    settings.popupHoverPreviewImageScalePercent = 100;
                }
            }
            settings.popupHoverPreviewImageScalePercent = Math.max(60, Math.min(160, Number(settings.popupHoverPreviewImageScalePercent) || 100));
            if (!['auto', 'top', 'right', 'left'].includes(settings.popupHoverPreviewPosition)) {
                settings.popupHoverPreviewPosition = 'auto';
            }
            // 先读取原始字段，避免 DEFAULT_CONFIG 的默认比例覆盖旧版像素宽度。
            Object.assign(settings, ReaderSettings.normalize(parsed));
            return settings;
        },
        saveTimer: null,
        async save(cleanLegacy = false, keys = null, includeCredentials = false) {
            if (!keys && this.saveTimer) {
                clearTimeout(this.saveTimer);
                this.saveTimer = null;
                this.deferredKeys.clear();
            }
            // 兼容先直接改 settings 再 save()，同时冻结本次写入的数组和嵌套对象。
            const values = this.snapshot();
            for (const key of Object.keys(values)) {
                if (JSON.stringify(values[key]) !== JSON.stringify(this.baseline[key])) this.dirty.add(key);
            }
            const baseline = this.baseline;
            // 单次操作只落盘自己的字段，避免顺带提交另一次失败的导入或设置草稿。
            const patch = Object.fromEntries([...(keys ?? this.dirty)].map(key => [key, values[key]]));
            if (!cleanLegacy && !Object.keys(patch).length) return GMCompat.flush();
            const write = GMCompat.updateValue('user_settings', raw => {
                const latest = parseSettingsRecord(raw ?? '{}');
                if (CREDENTIAL_FIELDS.some(key => key in latest)) {
                    // 队列里凭据写入成功后才会更新缓存。失败时保留唯一的旧副本。
                    const { readable, record } = this.readCredentials();
                    if (!readable || (!record && !this.clearedAt)) {
                        throw new Error('Credentials migration incomplete');
                    }
                    CREDENTIAL_FIELDS.forEach(key => delete latest[key]);
                }
                return JSON.stringify({ ...latest, ...patch });
            });
            // 独立设置只按本键的写入结果提交。其他功能此前的拒写也会计入 flush，不能误回滚已保存的偏好。
            const [saved, batchSaved] = await Promise.all([write, GMCompat.flush()]);
            if (!saved || ((!keys || cleanLegacy || includeCredentials) && !batchSaved)) return false;
            if (baseline === this.baseline) {
                for (const [key, value] of Object.entries(patch)) {
                    baseline[key] = value;
                    if (JSON.stringify(this.settings[key]) === JSON.stringify(value)) this.dirty.delete(key);
                }
            }
            return true;
        },
        // 高频调整（如 Ctrl+滚轮缩放）先改内存值，停止操作后再落盘一次。
        setDeferred(key, val, delay = 400) {
            if (CREDENTIAL_FIELDS.includes(key)) return this.set(key, val);
            this.settings[key] = val;
            this.dirty.add(key);
            this.deferredKeys.add(key);
            clearTimeout(this.saveTimer);
            this.saveTimer = setTimeout(() => this.flush(), delay);
        },
        // 有待落盘的延迟写入时立即写入（离开页面、退出阅读时调用）。
        flush() {
            if (!this.saveTimer) return;
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
            const keys = this.deferredKeys;
            this.deferredKeys = new Set();
            return this.save(false, keys);
        },
        get(key) {
            if (CREDENTIAL_FIELDS.includes(key) && GMCompat.capabilities.storage === 'sync') this.syncCredentials();
            if (key === 'blocklistBlurCovers' && GMCompat.capabilities.storage === 'sync') this.syncBlocklistBlur();
            return this.settings[key];
        },
        set(key, val) {
            return this.setMany({ [key]: val });
        },
        rollbackDraft(draft) {
            // 只回滚本弹窗仍未提交的值。其他模块随后写入的值和独立凭据不受影响。
            const committed = JSON.parse(JSON.stringify(this.committedSettings));
            for (const [key, value] of draft) {
                if (!this.dirty.has(key) || JSON.stringify(this.settings[key]) !== value) continue;
                this.settings[key] = committed[key];
                this.dirty.delete(key);
                if (key === 'blocklistBlurCovers') this.onBlocklistBlurChange?.();
            }
            draft.clear();
        },
        setMany(patch, draft = null) {
            const raw = { ...this.settings, ...patch };
            if (!('previewMode' in patch) && ['enableHoverPreview', 'enablePopupHoverPreview']
                .some(key => key in patch && patch[key] !== this.settings[key])) {
                delete raw.previewMode;
            }
            const previous = this.settings;
            this.settings = this.normalize(raw);
            const keys = new Set(Object.keys(patch).filter(key => !CREDENTIAL_FIELDS.includes(key)));
            if (['previewMode', 'enableHoverPreview', 'enablePopupHoverPreview'].some(key => key in patch)) {
                keys.add('previewMode').add('enableHoverPreview').add('enablePopupHoverPreview');
            }
            keys.forEach(key => {
                this.dirty.add(key);
                draft?.set(key, JSON.stringify(this.settings[key]));
            });
            const includeCredentials = CREDENTIAL_FIELDS.some(key => key in patch);
            if (includeCredentials) this.saveCredentials(patch, previous);
            const write = this.save(false, keys, includeCredentials);
            if (keys.has('blocklistBlurCovers')) {
                // 迟到的拒写可跨越设置会话，只有最后一次操作能撤销当前开关。
                this.blurWrite = write;
                this.onBlocklistBlurChange?.();
                write.then(saved => {
                    if (this.blurWrite !== write) return;
                    this.blurWrite = null;
                    if (!saved) this.dirty.delete('blocklistBlurCovers');
                    this.syncBlocklistBlur();
                });
            }
            return write;
        },
        saveCredentials(patch, previous) {
            const replacing = 'apiKey' in patch;
            // setMany 已经替换 settings，本页同步写入的监听回调也只能看到新值。
            const previousKey = previous.apiKey;
            if (replacing && previousKey !== this.settings.apiKey) {
                if (!('apiKeyTestStatus' in patch)) this.settings.apiKeyTestStatus = '';
                if (!('apiKeyTestedAt' in patch)) this.settings.apiKeyTestedAt = 0;
            }
            const next = credentialsOf(this.settings.apiKey ? this.settings : DEFAULT_CONFIG);
            next.updatedAt = Math.max(Date.now(), this.credentialTime + 1);
            const clearing = replacing && !next.apiKey;
            const revision = this.credentialRevision = Symbol();
            let cleared = false;
            const result = !replacing ? GMCompat.updateValue(API_TEST_KEY, () => {
                const { record } = this.readCredentials();
                if (!next.apiKey || record?.apiKey !== next.apiKey) return undefined;
                return JSON.stringify({ updatedAt: record.updatedAt,
                    apiKeyTestStatus: next.apiKeyTestStatus, apiKeyTestedAt: next.apiKeyTestedAt });
            }, { refreshBefore: CREDENTIAL_KEYS }) : GMCompat.updateValue(API_CREDENTIALS_KEY, current => {
                const clearedAt = this.readClearedAt();
                const latest = parseCredentials(current);
                next.updatedAt = Math.max(next.updatedAt, clearedAt + 1);
                if (clearing) next.updatedAt = Math.max(next.updatedAt, (latest?.updatedAt || 0) + 1);
                else {
                    if (latest && !isCleared(latest, clearedAt) && (latest.updatedAt > next.updatedAt
                        || (latest.updatedAt === next.updatedAt && !latest.apiKey))) return undefined;
                    next.source = 'explicit';
                }
                return JSON.stringify(next);
            }, { refreshBefore: [API_CLEARED_KEY], optimistic: true });
            const pending = typeof result?.then === 'function';
            const reconcile = ok => {
                cleared = clearing && ok;
                if (ok || this.credentialRevision !== revision || GMCompat.capabilities.storage === 'memory') return;
                const pendingKey = this.settings.apiKey;
                Object.assign(this.settings, credentialsOf(previous));
                this.syncCredentials();
                if (pending) this.notifyCredentialsChange(pendingKey);
            };
            if (pending) result.then(reconcile);
            else reconcile(result);
            if (replacing) this.notifyCredentialsChange(previousKey);
            if (clearing) {
                // 同页串行队列在空凭据写入成功后才更新独立墓碑，迁移永远不会写这个键。
                GMCompat.updateValue(API_CLEARED_KEY, current => {
                    if (!cleared) return undefined;
                    const clearedAt = Math.max(next.updatedAt, parseClearedAt(current) + 1);
                    return JSON.stringify({ clearedAt });
                });
            }
        }
    };
    Config.settings = Config.normalize({});
    Config.committedSettings = Config.snapshot();
    GMCompat.watchValues(['user_settings'], () => Config.syncBlocklistBlur());
    GMCompat.watchValues(CREDENTIAL_KEYS, () => {
        const previousKey = Config.settings.apiKey;
        Config.syncCredentials();
        Config.notifyCredentialsChange(previousKey);
    });
    window.addEventListener('pagehide', () => Config.flush());

    const Dict = {
        Nav: {
            "Login": "登录",
            "Sign in": "登录",
            "Sign In": "登录",
            "Register": "注册",
            "Log out": "注销",
            "Log Out": "注销",
            "Profile": "个人资料",
            "Settings": "设置",
            "Favorites": "收藏",
            "New Uploads": "最新上传",
            "Popular Now": "当前热门",
            "Uploaded": "上传时间",
            "Popular": "热门",
            "Community": "社区",
            "Taxonomy": "标签分类",
            "GTS Backlog": "待审标签"
        },
        Meta: {
            "Title": "标题",
            "Artists": "作者",
            "Artist": "作者",
            "Tags": "标签",
            "Tag": "标签",
            "tags": "标签",
            "Languages": "语言",
            "Language": "语言",
            "Pages": "页数",
            "Groups": "社团",
            "Group": "社团",
            "Categories": "分类",
            "Parodies": "原作",
            "Parody": "原作",
            "Characters": "角色",
            "Character": "角色",
            "Uploaded": "上传时间",
            "Info": "介绍信息",
            "Blacklist": "黑名单",
            "Joined": "注册时间",
            "Username": "用户名",
            "Email": "邮箱",
            "Avatar": "头像",
            "avatar": "头像",
            "About": "关于",
            "Theme": "主题"
        },
        Action: {
            "Favorite": "收藏",
            "Unfavorite": "取消收藏",
            "Download": "下载",
            "Remove": "移除",
            "Confirm": "确认",
            "Save": "保存",
            "Delete Account": "删除账号",
            "Submit": "提交",
            "Cancel": "取消",
            "Sort by": "排序方式",
            "Reset": "重置",
            "Apply": "应用",
            "Show All": "显示全部",
            "Show More": "显示更多",
        "Post New Comment": "发布新评论"
        ,"No comments yet. Be the first to comment!": "还没有评论，来成为第一个评论的人吧！"
        },
        General: {
            "today": "今天",
            "week": "本周",
            "month": "本月",
            "all time": "全部时间",
            "Recent": "最新的",
            "Newest First": "最新优先",
            "Tags": "标签",
            "Artists": "作者",
            "Characters": "角色",
            "Parodies": "原作",
            "Groups": "社团",
            "A-Z": "A-Z",
            "Old Password": "旧密码",
            "New Password": "新密码",
            "Forgot password?": "忘记密码？",
            "Random": "随机",
            "Doujinshi": "同人志",
            "Manga": "漫画",
            "Artist CG": "画师CG",
            "Game CG": "游戏CG",
            "Western": "西方",
            "Non-H": "一般向",
            "Image Set": "图集",
            "Cosplay": "Cosplay",
            "Asian Porn": "亚洲色情",
            "Misc": "杂项",
            "Popular": "热门",
            "Popular:": "热门：",
            "Tag": "标签",
            "Artist": "作者",
            "Character": "角色",
            "Parody": "原作",
            "Group": "社团",
            "Language": "语言",
            "Category": "分类",
            "Black": "黑色",
            "Blue": "蓝色",
            "Light": "浅色",
            "Pending": "待定",
            "pending": "待定"
        },
        SiteUI: {
            "Username": "用户名",
            "Email": "邮箱",
            "Avatar": "头像",
            "About": "介绍",
            "Favorite Tags": "喜欢的标签",
            "Theme": "主题",
            "Old Password": "旧密码",
            "New Password": "新密码",
            "Save Settings": "保存设置",
            "Delete Account": "删除账号",
            "Light": "浅色",
            "Dark": "黑色",
            "Blue": "蓝色",
        "Username (or Email)": "用户名 (或邮箱)",
        "Username or Email": "用户名或邮箱",
        "Password": "密码",
        "Confirm Password": "确认密码",
        "Login": "登录",
        "Register": "注册",
        "Reset it": "立即重置",
        "Don't have an account?": "还没有账户？",
        "Already have an account?": "已有账号？",
        "Forgot your password?": "忘记密码了？",
        "Abandon all hope, ye who enter here": "进入此地者，请抛弃一切希望",
        "Remember me": "记住我",
            "Lost password?": "忘记密码？",
            "Download Torrent": "下载种子",
            "Show all": "显示全部",
            "More like this": "相似推荐",
            "More Like This": "相似推荐",
            "Save this search": "保存此搜索",
            "☆ Save this search": "☆ 保存此搜索",
            "★ Saved": "★ 已保存",
            "Saved searches": "已保存的搜索",
            "Recent searches": "最近搜索",
            "Search for": "搜索",
            "Search title text": "搜索标题文本",
            "Search Japanese title": "搜索日文标题",
            "Name (optional)": "名称（选填）",
            "Leave blank to use the query": "留空则使用搜索词本身",
            "You need to log in to add favorites": "登录后才能添加收藏",
            "You need to log in to download": "登录后才能下载",
            "Log in to vote": "登录后参与投票",
            "help shape this gallery's tags": "协助完善本画廊的标签",
            "You're leaving nhentai": "即将离开 nhentai",
            "Open in new tab": "在新标签页打开",
            "Are you sure you want to log out?": "真的要注销吗？",
            "No, take me back": "不，回到之前的页面",
            "No, take me back.": "不，回到之前的页面。",
            "Recent Favorites": "最近收藏",
            "Recent Comments": "最近评论",
            "View Profile": "查看资料",
            "Profile & Security": "资料与安全",
            "Change Avatar": "更换头像",
            "Change Password": "修改密码",
        "Remove avatar": "移除头像",
        "Delete my account": "删除我的账户",
        "You're about to delete your account. This cannot be undone.": "你即将删除你的账户。此操作无法撤销。",
        "Enter your password": "输入你的密码",
        "Enter your username to confirm": "输入你的用户名以确认",
        "Take me away": "带我离开这里",
            "Save": "保存",
            "Danger Zone": "危险区域",
            "Blacklist Tags": "黑名单标签",
        "API Keys": "API 密钥",
        "Key Name": "密钥名称",
        "Sessions": "会话",
            "Search tags to add...": "搜索要添加的标签...",
            "e.g. nakadashi": "例如：nakadashi",
            "e.g. My Script": "例如：我的脚本",
            "Optional — tell us about your project": "选填：介绍一下你的项目",
            "We're curious — what are you building?": "我们很好奇：你在构建什么？",
            "Create Key": "创建密钥",
            "API Documentation": "API 文档",
            "No API keys yet.": "还没有 API 密钥。",
            "Revoke": "撤销",
            "Revoke All Sessions": "撤销全部会话",
            "Current": "当前",
            "Signed in": "登录于",
            "Expires": "过期于"
        },
        // 仅用于 <label> 内文本：同一英文在表单标签与按钮中含义不同（密码表单的 "Confirm" vs 确认按钮）。
        Label: {
            "Confirm": "确认密码"
        }
    };

    const uiTranslations = {
        ...Dict.Nav,
        ...Dict.Meta,
        ...Dict.Action,
        ...Dict.General,
        ...Dict.SiteUI
    };

    function getUITranslation(text, element = null) {
        if (element?.closest?.('label') && Dict.Label[text]) return Dict.Label[text];
        return uiTranslations[text];
    }

    const mapTagHeaders = {
        'Parodies': 'parody',
        '原作': 'parody',
        'Characters': 'character',
        '角色': 'character',
        'Tags': 'tag',
        '标签': 'tag',
        'Artists': 'artist',
        '作者': 'artist',
        '艺术家': 'artist',
        'Groups': 'group',
        '社团': 'group',
        'Languages': 'language',
        '语言': 'language',
        'Categories': 'tag',
        '分类': 'tag',
        'Pages': 'pages',
        '页数': 'pages'
    };

    const mapMenu = {
        'Random': '随机',
        'Tags': '标签',
        'Artists': '作者',
        'Characters': '角色',
        'Parodies': '原作',
        'Groups': '社团',
        'Info': '关于',
        'Favorites': '收藏',
        'Log out': '注销',
        'Sign in': '登录',
        'Register': '注册',
        'Community': '社区',
        'Taxonomy': '标签分类',
        'GTS Backlog': '待审标签'
    };

    const specialTagValueTranslations = {
        'translated': '已翻译',
        'chinese': '中文',
        'english': '英文',
        'japanese': '日文',
        'doujinshi': '同人志',
        'manga': '漫画',
        'artist cg': '画师CG',
        'game cg': '游戏CG',
        'western': '西方',
        'non-h': '一般向',
        'image set': '图集',
        'cosplay': 'Cosplay',
        'asian porn': '亚洲色情',
        'misc': '杂项'
    };

