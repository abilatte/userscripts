    const UserSettingsBlacklistFilter = {
        activeType: 'all',
        pendingLoad: null,
        readySection: null,
        pathTypeCache: new Map(),
        nameTypeCache: new Map(),
        idTypeCache: new Map(),

        getSection(context = document) {
            const root = context.matches?.('.acc-page') ? context : queryOne(context, '.acc-page');
            if (!root) return null;
            return queryAll(root, '.acc-body').find(section => {
                return queryOne(section, '.bl-search') && queryOne(section, '.tag-list');
            }) || null;
        },

        getFilterItems() {
            return [
                { key: 'all', label: getUIText('blacklist_filter_all') },
                { key: 'tag', label: getUIText('blacklist_filter_tag') },
                { key: 'artist', label: getUIText('blacklist_filter_artist') },
                { key: 'character', label: getUIText('blacklist_filter_character') },
                { key: 'parody', label: getUIText('blacklist_filter_parody') },
                { key: 'group', label: getUIText('blacklist_filter_group') },
                { key: 'language', label: getUIText('blacklist_filter_language') },
                { key: 'category', label: getUIText('blacklist_filter_category') }
            ];
        },

        normalizeType(type = '') {
            const value = String(type || '').trim().toLowerCase();
            const map = {
                all: 'all',
                tag: 'tag',
                tags: 'tag',
                artist: 'artist',
                artists: 'artist',
                character: 'character',
                characters: 'character',
                parody: 'parody',
                parodies: 'parody',
                group: 'group',
                groups: 'group',
                language: 'language',
                languages: 'language',
                category: 'category',
                categories: 'category',
                全部: 'all',
                标签: 'tag',
                作者: 'artist',
                角色: 'character',
                原作: 'parody',
                社团: 'group',
                语言: 'language',
                分类: 'category'
            };
            return map[value] || '';
        },

        normalizeNameKey(name = '') {
            return String(name || '').replace(/\s+/g, ' ').trim().toLowerCase();
        },

        detectTypeFromHref(href = '') {
            const normalized = normalizeTagUrlPath(href);
            if (normalized.includes('/artist/')) return 'artist';
            if (normalized.includes('/character/')) return 'character';
            if (normalized.includes('/parody/')) return 'parody';
            if (normalized.includes('/group/')) return 'group';
            if (normalized.includes('/language/')) return 'language';
            if (normalized.includes('/category/')) return 'category';
            if (normalized.includes('/tag/')) return 'tag';
            return '';
        },

        cacheEntry(tag) {
            const normalizedType = this.normalizeType(tag?.type);
            if (!normalizedType) return;
            if (tag.id) this.idTypeCache.set(String(tag.id), normalizedType);
            if (tag.url) this.pathTypeCache.set(normalizeTagUrlPath(tag.url), normalizedType);
            for (const key of [tag.name, tag.slug, tag.slug?.replace(/-/g, ' ')]) {
                const name = this.normalizeNameKey(key);
                if (name) this.nameTypeCache.set(name, normalizedType);
            }
        },

        async loadBlacklistMeta() {
            const session = currentPageSession();
            if (!session.loggedIn || session.conflict || session.accountMismatch) return null;
            if (this.pendingLoad) return this.pendingLoad;
            const request = verifyPageSessionOwner(session)
                .then(async ownerId => {
                    // assertAccountOwner 同时检查页面代次和本次验主结果。
                    const check = () => assertAccountOwner(session, ownerId);
                    const data = await requestNhentaiApiJson(API_ENDPOINTS.blacklist, {
                        method: 'GET', cache: 'no-store', beforeFetch: check
                    });
                    check();
                    const entries = [data, data?.result, data?.tags].find(Array.isArray);
                    if (!entries) return null;
                    entries.forEach(tag => this.cacheEntry(tag));
                    return true;
                })
                .catch(error => {
                    if (error.status === 401) expirePageSession(session);
                    return null;
                })
                .finally(() => {
                    if (this.pendingLoad === request) this.pendingLoad = null;
                });
            this.pendingLoad = request;
            return request;
        },

        getRows(section) {
            const rows = queryAll(section, '.tag-list .bl-row');
            return rows.length ? rows : queryAll(section, '.tag-list .tag');
        },

        resolveChipType(row) {
            if (!row) return '';
            const chip = queryOne(row, '.tagchip') || row;
            const name = queryOne(chip, '.name, .tag-name, .tag-name-struck') || chip;
            const link = queryOne(row, 'a[href]');
            const href = link?.getAttribute('href') || '';
            const id = chip.dataset.tagId || row.dataset.tagId || chip.dataset.id || row.dataset.id;
            const slug = chip.dataset.slug || row.dataset.slug;
            const raw = name.dataset.nhBlacklistRaw || (name.dataset.nhTranslated && name.title) || name.textContent;
            return this.idTypeCache.get(id)
                || (href && this.pathTypeCache.get(normalizeTagUrlPath(href)))
                || this.nameTypeCache.get(this.normalizeNameKey(slug))
                || this.nameTypeCache.get(this.normalizeNameKey(raw))
                || (href && this.detectTypeFromHref(href))
                || this.normalizeType(queryOne(row, '.tag-type-badge')?.textContent);
        },

        ensureFilterBar(section) {
            const searchBox = queryOne(section, '.bl-search');
            if (!searchBox) return null;

            let bar = queryOne(section, '.nh-blacklist-filter-bar');
            if (!bar) {
                bar = document.createElement('div');
                bar.className = 'nh-blacklist-filter-bar';
                searchBox.insertAdjacentElement('afterend', bar);
            }

            if (!bar.dataset.bound) {
                bar.addEventListener('click', event => {
                    const button = event.target.closest('.nh-blacklist-filter-btn');
                    if (!button) return;
                    this.activeType = button.dataset.filterType || 'all';
                    this.apply(section);
                });
                bar.dataset.bound = 'true';
            }

            bar.innerHTML = this.getFilterItems().map(item => {
                const activeClass = item.key === this.activeType ? ' is-active' : '';
                return `<button type="button" class="nh-blacklist-filter-btn${activeClass}" data-filter-type="${item.key}">${item.label}<span class="nh-blacklist-filter-count">0</span></button>`;
            }).join('');
            return bar;
        },

        ensureEmptyState(section) {
            let empty = queryOne(section, '.nh-blacklist-filter-empty');
            if (!empty) {
                empty = document.createElement('p');
                empty.className = 'nh-blacklist-filter-empty nh-helper-hidden';
                const tagList = queryOne(section, '.tag-list');
                if (tagList) {
                    tagList.insertAdjacentElement('afterend', empty);
                }
            }
            if (empty) {
                empty.textContent = getUIText('blacklist_filter_empty');
            }
            return empty;
        },

        apply(section = this.getSection(document)) {
            if (!section) return;
            if (!Config.get('enableUserSettingsBlacklistFilter')) {
                this.getRows(section).forEach(chip => chip.classList.remove('nh-helper-hidden'));
                queryAll(section, '.nh-blacklist-filter-bar, .nh-blacklist-filter-empty').forEach(node => node.remove());
                return;
            }

            const bar = this.ensureFilterBar(section);
            const tagList = queryOne(section, '.tag-list');
            const empty = this.ensureEmptyState(section);
            if (!tagList || !empty || !bar) return;

            let visibleCount = 0;
            const typeCounts = {
                all: 0,
                tag: 0,
                artist: 0,
                character: 0,
                parody: 0,
                group: 0,
                language: 0,
                category: 0
            };
            this.getRows(section).forEach(chip => {
                const type = this.resolveChipType(chip);
                typeCounts.all += 1;
                if (type && typeCounts[type] !== undefined) {
                    typeCounts[type] += 1;
                }
                const shouldShow = this.activeType === 'all' || type === this.activeType;
                chip.classList.toggle('nh-helper-hidden', !shouldShow);
                if (shouldShow) visibleCount += 1;
            });

            queryAll(bar, '.nh-blacklist-filter-btn').forEach(button => {
                const type = button.dataset.filterType || 'all';
                const countNode = queryOne(button, '.nh-blacklist-filter-count');
                if (countNode) {
                    countNode.textContent = String(typeCounts[type] || 0);
                }
            });
            empty.classList.toggle('nh-helper-hidden', visibleCount > 0 || this.activeType === 'all');
        },

        async init(context = document) {
            if (!window.location.href.includes('/user/settings')) return;
            const section = this.getSection(context);
            if (!section) return;
            if (!Config.get('enableUserSettingsBlacklistFilter')) return this.apply(section);
            const session = currentPageSession();
            this.ensureFilterBar(section);
            if (section !== this.readySection) delete section.dataset.nhBlacklistReady;
            if (!section.dataset.nhBlacklistReady) {
                const loaded = await this.loadBlacklistMeta();
                if (session !== currentPageSession() || !section.isConnected
                    || !window.location.pathname.startsWith('/user/settings')) return;
                if (loaded && !session.conflict && !session.accountMismatch) {
                    this.readySection = section;
                    section.dataset.nhBlacklistReady = '1';
                }
            }
            this.apply(section);
            runContentTranslation(section);
        },

        teardown(context = document) {
            const section = this.getSection(context);
            if (!section) return;
            if (section === this.readySection) this.readySection = null;
            delete section.dataset.nhBlacklistReady;
            this.getRows(section).forEach(chip => chip.classList.remove('nh-helper-hidden'));
            queryAll(section, '.nh-blacklist-filter-bar, .nh-blacklist-filter-empty').forEach(node => node.remove());
        }
    };

    sessionListeners.add(() => {
        const filter = UserSettingsBlacklistFilter;
        filter.pendingLoad = null;
        filter.idTypeCache.clear();
        filter.pathTypeCache.clear();
        filter.nameTypeCache.clear();
        if (filter.readySection) delete filter.readySection.dataset.nhBlacklistReady;
        filter.readySection = null;
    });
