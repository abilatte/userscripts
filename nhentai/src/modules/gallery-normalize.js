    // ===== 3.5 画廊元数据归一化与列表辅助 =====
    const galleryListMetaCache = new LRUCache(1500);
    // bridge 在切号后可能再次交出同一批旧对象。只复用公共字段，不重新认领屏蔽标记。
    const galleryBlacklistGenerations = new WeakMap();

    function galleryBlacklistFlag(entry, sessionGeneration) {
        if (typeof entry?.blacklisted !== 'boolean') return undefined;
        const generation = (pageSession || currentPageSession()).generation;
        const received = sessionGeneration ?? generation;
        if (!galleryBlacklistGenerations.has(entry)) galleryBlacklistGenerations.set(entry, received);
        return received === generation && galleryBlacklistGenerations.get(entry) === generation ? entry.blacklisted : undefined;
    }

    // 除了防抖回调，其他刷新入口也会重新读取 bridge 中的同一批对象。
    function captureGalleryBlacklistGeneration(data, sessionGeneration) {
        galleryBlacklistFlag(data?.gallery, sessionGeneration);
        for (const entries of [data?.galleries, data?.gallery?.related]) {
            if (Array.isArray(entries)) entries.forEach(entry => galleryBlacklistFlag(entry, sessionGeneration));
        }
    }

    function normalizeGalleryTagIds(data) {
        const source = Array.isArray(data?.tag_ids) ? data.tag_ids
            : Array.isArray(data?.tags) ? data.tags.map(tag => tag?.id || tag?.tag_id) : null;
        if (!source) return undefined;
        const ids = Array.from(new Set(
            source
                .map(tagId => Number(tagId))
                .filter(tagId => Number.isSafeInteger(tagId) && tagId > 0)
        ));
        return source.length && !ids.length ? undefined : ids;
    }

    function normalizeGalleryMeta(data, sessionGeneration) {
        const mediaId = data.media_id || null;
        const rawPages = Array.isArray(data.pages)
            ? data.pages
            : (Array.isArray(data.images?.pages) ? data.images.pages : []);
        const pages = rawPages.map((page, index) => {
            if (page && typeof page.path === 'string') {
                return {
                    number: Number(page.number) || (index + 1),
                    path: page.path,
                    width: Number(page.width) || 0,
                    height: Number(page.height) || 0,
                    thumbnail: page.thumbnail || '',
                    thumbnailWidth: Number(page.thumbnail_width) || 0,
                    thumbnailHeight: Number(page.thumbnail_height) || 0
                };
            }

            // 旧版有效类型码可推导路径，缺少路径和类型时不能补造 jpg。
            const ext = Object.hasOwn(EXT_MAP, page?.t) && EXT_MAP[page.t];
            if (!ext) return { number: index + 1, path: '' };
            return {
                number: index + 1,
                path: mediaId ? `galleries/${mediaId}/${index + 1}.${ext}` : '',
                width: Number(page?.w || page?.width) || 0,
                height: Number(page?.h || page?.height) || 0,
                thumbnail: mediaId ? `galleries/${mediaId}/${index + 1}t.${ext}` : '',
                thumbnailWidth: Number(page?.tw || page?.thumbnail_width) || 0,
                thumbnailHeight: Number(page?.th || page?.thumbnail_height) || 0
            };
        }).filter(Boolean);

        const tagIds = normalizeGalleryTagIds(data);
        const thumbnail = typeof data.thumbnail === 'string'
            ? data.thumbnail
            : (data.thumbnail?.path || data.cover?.path || '');
        return {
            galleryId: data.id || null,
            mediaId,
            pages,
            total: Number(data.num_pages ?? data.total_pages ?? pages.length),
            tag_ids: tagIds,
            tagIds,
            blacklisted: galleryBlacklistFlag(data, sessionGeneration),
            tags: Array.isArray(data.tags) ? data.tags : [],
            thumbnail,
            thumbnailWidth: Number(data.thumbnail_width || data.thumbnail?.width || data.cover?.width) || 0,
            thumbnailHeight: Number(data.thumbnail_height || data.thumbnail?.height || data.cover?.height) || 0,
            englishTitle: data.english_title || data.title?.english || '',
            japaneseTitle: data.japanese_title || data.title?.japanese || '',
            title: data.title?.english || data.title?.japanese || data.title?.pretty || data.english_title || data.japanese_title || ''
        };
    }

    function rememberGalleryListEntries(entries = []) {
        if (!Array.isArray(entries)) return [];
        const normalizedList = [];
        entries.forEach(entry => {
            const id = String(entry?.id || entry?.galleryId || '');
            if (!id) return;
            const meta = entry.galleryId ? { ...entry, blacklisted: galleryBlacklistFlag(entry) } : normalizeGalleryMeta(entry);
            const previous = galleryListMetaCache.get(id);
            // 缺失仅代表这次没有返回，显式的 [] / false 才能清除已有证据。
            if (!Array.isArray(meta.tag_ids)) meta.tag_ids = previous?.tag_ids;
            meta.tagIds = meta.tag_ids;
            if (typeof meta.blacklisted !== 'boolean') meta.blacklisted = previous?.blacklisted;
            galleryListMetaCache.set(id, meta);
            normalizedList.push(meta);
        });
        return normalizedList;
    }

    function getSameOriginUrl(href, base = location.origin) {
        if (typeof href !== 'string' || !href.trim()) return null;
        try {
            const url = new URL(href, base);
            return /^https?:$/.test(url.protocol) && url.origin === location.origin
                && !url.username && !url.password ? url : null;
        } catch {
            return null;
        }
    }

    function getGalleryNodeId(gallery) {
        if (!gallery) return '';
        const cover = gallery.querySelector?.(GALLERY_SELECTORS.coverLink);
        const href = cover?.getAttribute?.('href') ?? cover?.href ?? '';
        const match = getSameOriginUrl(href)?.pathname.match(/^\/g\/([1-9]\d*)\/$/);
        return match && Number.isSafeInteger(Number(match[1])) ? match[1] : '';
    }

    function isPrivateFavoritesPath(pathname = location.pathname) {
        return /^\/user\/favorites\/?$/.test(pathname);
    }

    function isPrivateFavoritesAccessBlocked(session) {
        return !session.loggedIn || session.conflict || session.accountMismatch || session.expired || session.privateFavoritesBlocked;
    }

    function getGalleryNodeListMeta(gallery, session = currentPageSession()) {
        // 卡片刷新也会独立回读 Bridge，必须在缓存命中和补种列表之前检查私人页面。
        if (isPrivateFavoritesPath() && isPrivateFavoritesAccessBlocked(session)) return null;
        const id = getGalleryNodeId(gallery);
        if (!id) return null;
        const cached = galleryListMetaCache.get(id);
        if (cached) return cached;
        const data = NhentaiUserscriptBridge.getData();
        if (Array.isArray(data?.galleries) && data.galleries.length) {
            rememberGalleryListEntries(data.galleries);
        }
        if (Array.isArray(data?.gallery?.related) && data.gallery.related.length) {
            rememberGalleryListEntries(data.gallery.related);
        }
        return galleryListMetaCache.get(id) || null;
    }

    function clearGalleryBlacklistState(gallery) {
        delete gallery.dataset.nhBlacklisted;
        delete gallery.dataset.nhUnblacklisted;
        delete gallery.dataset.nhBlacklistGen;
        if (gallery.classList?.contains(GALLERY_STATE_CLASSES.blacklisted)) {
            gallery.classList.toggle(GALLERY_STATE_CLASSES.blacklisted, false);
        }
    }

    function syncGalleryNodeMetaState(gallery, session = currentPageSession()) {
        if (!gallery) return null;
        const generation = String(session.generation);
        // 切号时可能不在文档中。即使没有作品 ID 或缓存，仍须先清掉上一代的屏蔽和解除标记。
        const { dataset } = gallery;
        if (dataset.nhBlacklistGen !== generation && (dataset.nhBlacklistGen !== undefined
            || dataset.nhBlacklisted !== undefined || dataset.nhUnblacklisted !== undefined
            || gallery.classList?.contains(GALLERY_STATE_CLASSES.blacklisted))) {
            clearGalleryBlacklistState(gallery);
        }
        const meta = getGalleryNodeListMeta(gallery, session);
        if (!meta) return null;

        if (Array.isArray(meta.tag_ids) && meta.tag_ids.length) {
            gallery.dataset.nhTagIds = meta.tag_ids.join(' ');
        } else if (Array.isArray(meta.tag_ids)) {
            delete gallery.dataset.nhTagIds;
        }
        if (meta.blacklisted === true) {
            if (dataset.nhBlacklistGen !== generation) dataset.nhBlacklistGen = generation;
            if (dataset.nhBlacklisted !== 'true') dataset.nhBlacklisted = 'true';
        } else if (meta.blacklisted === false && dataset.nhBlacklisted === 'true') {
            delete dataset.nhBlacklisted;
            if (!dataset.nhUnblacklisted && !gallery.classList?.contains(GALLERY_STATE_CLASSES.blacklisted)) {
                delete dataset.nhBlacklistGen;
            }
        }
        return meta;
    }

    function resolveGalleryLanguageMatch(gallery, langIds = []) {
        if (!gallery) return true;

        const legacyTags = (gallery.getAttribute('data-tags') || '').split(/\s+/).filter(Boolean);
        const metaTags = (gallery.dataset?.nhTagIds || '').split(/\s+/).filter(Boolean);
        const tagIds = Array.from(new Set([...legacyTags, ...metaTags]));
        return langIds.some(id => {
            if (tagIds.includes(id)) return true;
            const classNames = LANG_CLASS_MAP[id] || [];
            return classNames.some(className => gallery.classList.contains(className));
        });
    }

    function resolvePreviewImageUrl(meta, pageData) {
        if (pageData?.path) {
            return buildImageCandidateUrls(pageData.path)[0] || '';
        }
        if (!meta?.mediaId || !pageData?.number) return '';
        const ext = EXT_MAP[pageData.t] || 'jpg';
        const path = `galleries/${meta.mediaId}/${pageData.number}.${ext}`;
        return buildImageCandidateUrls(path)[0] || '';
    }
