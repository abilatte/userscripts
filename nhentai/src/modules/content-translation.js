    const TAG_NAME_SELECTOR = '.tag .name, a.tagchip .name';
    const tagTranslationSources = new WeakMap();
    let watchingTagAliases = false;

    function getTagElementHref(element) {
        const link = element?.closest?.('a');
        return link ? (link.getAttribute('href') || link.href || '') : '';
    }

    function getTagElementRawName(element) {
        if (!element) return '';
        return deriveTagNameFromHref(getTagElementHref(element)) || element.textContent.trim();
    }

    // 站点分类在 EhTag 中归入 tag，但用户可以为 category 单独设置别名。
    function tagAliasNamespace(dbNs, href) {
        return /\/categor(?:y|ies)\//i.test(href) ? 'category' : dbNs;
    }

    // 先按名称精确匹配；href 推导的名称会把连字符变成空格（x-ray → "x ray"），再按 slug 反查词库原名。
    function lookupTagTranslation(rawName, dbNs, href = '') {
        const aliases = typeof TagAliases !== 'undefined' ? TagAliases : null;
        const namespace = tagAliasNamespace(dbNs, href);
        const alias = aliases?.lookup(rawName, namespace);
        if (alias) return { cnName: alias, rawName };
        const enName = rawName.toLowerCase();
        if (DB.data[dbNs]?.[enName]) return { cnName: DB.data[dbNs][enName], rawName };
        if (DB.data.tag?.[enName]) return { cnName: DB.data.tag[enName], rawName };
        if (specialTagValueTranslations[enName]) return { cnName: specialTagValueTranslations[enName], rawName };

        const slug = getTagSlugFromHref(href);
        for (const ns of [dbNs, 'tag']) {
            const key = DB.findKeyBySlug(ns, slug);
            if (key) return { cnName: aliases?.lookup(key, namespace) || DB.data[ns][key], rawName: key };
        }
        return null;
    }

    function translateTagElement(element, dbNs, rawNameOverride = '') {
        if (!element || element.dataset.nhTranslated) return;
        const href = getTagElementHref(element);
        const text = element.textContent;
        let rawNameInput = String(rawNameOverride || getTagElementRawName(element)).trim();
        if (!rawNameInput) return;
        if (typeof TagAliases !== 'undefined' && TagAliases.size !== 0 && href && text.trim() !== rawNameInput
            && TagAliases.lookup(text, tagAliasNamespace(dbNs, href)) && slugifyTagName(text) === getTagSlugFromHref(href)) {
            rawNameInput = text.trim();
        }
        const match = lookupTagTranslation(rawNameInput, dbNs, href);
        if (!match) return;

        const { cnName, rawName } = match;
        if (typeof TagAliases !== 'undefined') {
            tagTranslationSources.set(element, { text, rawName, rawNameInput, namespace: tagAliasNamespace(dbNs, href) });
        }
        element.dataset.nhTranslated = "true";
        element.dataset.nhRawHref = href;
        const mode = Config.get('translationMode');

        if (mode === 'original') {
            // No title attribute set, no hover translation
        } else {
            element.title = rawName;
            if (mode === 'clean') element.textContent = cnName;
            else if (mode === 'replace') element.innerHTML = `${escapeHtml(cnName)} <span class="nh-original-tag">${escapeHtml(rawName)}</span>`;
            else element.innerHTML = `${escapeHtml(rawName)} <span class="nh-translated-tag">${escapeHtml(cnName)}</span>`;
        }
        // 记录渲染结果，用于判断节点之后是否被站点改写。
        element.dataset.nhRendered = element.textContent;
    }

    // 链接未变且文本仍是本脚本写入的内容：翻译依然有效，无需还原重译。
    function isTagTranslationCurrent(element) {
        return element.dataset.nhRawHref === getTagElementHref(element)
            && element.dataset.nhRendered === element.textContent;
    }

    function getIndexPageNamespace(pathname = window.location.pathname) {
        if (pathname.startsWith('/tags')) return 'tag';
        if (pathname.startsWith('/artists')) return 'artist';
        if (pathname.startsWith('/characters')) return 'character';
        if (pathname.startsWith('/parodies')) return 'parody';
        if (pathname.startsWith('/groups')) return 'group';
        if (pathname.startsWith('/languages')) return 'language';
        return null;
    }

    function getIndexPageHeading(namespace) {
        const headingKeyMap = {
            tag: 'Tags',
            artist: 'Artists',
            character: 'Characters',
            parody: 'Parodies',
            group: 'Groups',
            language: 'Languages'
        };
        const key = headingKeyMap[namespace];
        if (!key) return null;
        return Config.get('enableTranslation') ? (uiTranslations[key] || key) : key;
    }

    function decodeTagSlug(rawValue) {
        if (!rawValue) return '';
        return decodeURIComponent(rawValue)
            .replace(/\+/g, ' ')
            .replace(/-/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    // 与站点标签 URL 的 slug 规则对齐（同 Django slugify）：去掉非 ASCII 单词字符，空白与连字符合并为 "-"。
    function slugifyTagName(name) {
        return String(name || '')
            .normalize('NFKD')
            .toLowerCase()
            .replace(/[^\w\s-]/g, '')
            .replace(/[-\s]+/g, '-')
            .replace(/^[-_]+|[-_]+$/g, '');
    }

    function getTagSlugFromHref(href) {
        if (!href) return '';
        try {
            const parts = new URL(href, window.location.origin).pathname.split('/').filter(Boolean);
            return parts.length >= 2 ? decodeURIComponent(parts[1]).toLowerCase() : '';
        } catch (error) {
            return '';
        }
    }

    function deriveTagNameFromHref(href, fallbackNs = null) {
        if (!href) return '';
        try {
            const url = new URL(href, window.location.origin);
            const parts = url.pathname.split('/').filter(Boolean);
            if (parts.length < 2) return '';
            const namespace = detectTagNamespaceFromHref(url.pathname, fallbackNs);
            if (!namespace) return '';
            return decodeTagSlug(parts[1]);
        } catch (error) {
            return '';
        }
    }

    function restoreIndexPageState(context = document, namespace = getIndexPageNamespace()) {
        if (!namespace) return;

        const heading = getIndexPageHeading(namespace);
        queryAll(context, '#content > h1').forEach(header => {
            if (heading && header.textContent !== heading) {
                header.textContent = heading;
            }
        });

        queryAll(context, TAG_NAME_SELECTOR).forEach(element => {
            // 未改写过的节点由站点维护文本，原样保留（slug 无法还原连字符等字符）。
            if (!element.dataset.nhTranslated) return;
            // 每次 DOM 变化都会走到这里；仍然有效的翻译不再“还原再重译”。
            if (isTagTranslationCurrent(element)) return;
            if (element.title) {
                // href 未变时 title 即原文；节点被复用到其它标签时才退回按 href 推导。
                const href = getTagElementHref(element);
                const original = element.dataset.nhRawHref === href
                    ? element.title
                    : deriveTagNameFromHref(href, namespace);
                if (!original) return;
                element.textContent = original;
            }
            element.removeAttribute('data-nh-translated');
            element.removeAttribute('data-nh-raw-href');
            element.removeAttribute('data-nh-rendered');
            element.removeAttribute('title');
        });
    }

    // 只改原生文本节点，保留图标、计数及相邻按钮的事件绑定。
    function translateBlacklistChip(chip, reset = false) {
        const name = queryOne(chip, '.name') || chip;
        const node = Array.from(name.childNodes).find(child => child.nodeType === Node.TEXT_NODE && child.data.trim());
        if (!node) return;
        const saved = name.dataset;
        const raw = node.data === saved.nhBlacklistRendered ? saved.nhBlacklistRaw : node.data;
        saved.nhBlacklistRaw = raw;
        const ns = UserSettingsBlacklistFilter.resolveChipType(chip.closest('.bl-row')) || 'tag';
        const cn = !reset && lookupTagTranslation(raw.trim(), ns)?.cnName;
        const mode = Config.get('translationMode');
        let label = raw;
        if (cn && mode !== 'original') {
            label = mode === 'clean' ? cn : mode === 'replace' ? `${cn} ${raw.trim()}` : `${raw.trim()} ${cn}`;
        }
        if (node.data !== label) node.data = label;
        saved.nhBlacklistRendered = label;
    }

    function resetTagTranslationState(context = document, changed = null) {
        // 别名更新时黑名单直接用保存的原文重算，避免先还原再写入相同文本。
        if (!changed) queryAll(context, '.bl-row .tagchip').forEach(chip => translateBlacklistChip(chip, true));
        queryAll(context, `:is(${TAG_NAME_SELECTOR}, a.tag-name, span.name)[data-nh-translated]`).forEach(element => {
            const source = tagTranslationSources.get(element);
            if (changed && source && ![source.rawName, source.rawNameInput, source.text].some(text => {
                const name = text.trim().toLowerCase();
                return changed.has(name) || changed.has(source.namespace + ':' + name);
            })) return;
            const original = source && isTagTranslationCurrent(element) ? source.text : element.getAttribute('title');
            tagTranslationSources.delete(element);
            if (original) {
                element.textContent = original;
            }
            element.removeAttribute('data-nh-translated');
            element.removeAttribute('data-nh-raw-href');
            element.removeAttribute('data-nh-rendered');
            element.removeAttribute('title');
        });
    }

    function refreshTagAliases(changed) {
        if (Config.get('enableTranslation')) {
            resetTagTranslationState(document, changed);
            runContentTranslation(document, true);
        }

        // 只刷新含改动标签的预览，复用已有数据，不翻页或重载图片。
        const affected = tags => !changed || tags?.some(tag => {
            const name = String(tag.name || '').trim().toLowerCase();
            return changed.has(name) || changed.has(tagAliasNamespace(tag.type, tag.url) + ':' + name);
        });
        if (typeof previewStates !== 'undefined') {
            const stale = new Set();
            for (const state of previewStates.values()) {
                if (!state.tagsHtml || !affected(state.meta?.tags)) continue;
                state.tagsHtml = '';
                stale.add(state);
            }
            const selector = '.inline-preview-ui[data-nh-owned="1"] .tag-popup.is-loaded, .nh-preview-popup .tag-popup.is-loaded';
            for (const popup of stale.size ? queryAll(document, selector) : []) {
                const gallery = popup === previewPopupState.tagPopup ? previewPopupState.activeGallery : popup.closest('.gallery');
                const state = previewStates.get(gallery?.dataset.gid);
                if (stale.has(state)) ensurePreviewTagsLoaded(popup, state.meta, state);
            }
        }
        const lightbox = queryOne(document, '#nh-preview-modal[open]');
        const drawer = queryOne(lightbox, '#nh-light-drawer');
        // 仍在加载中的灯箱会自行按最新别名渲染。已渲染的抽屉通过公开接口复用画廊元数据。
        if (!drawer?.childElementCount || typeof PreviewModal === 'undefined') return;
        const session = PreviewModal.sessionId;
        const id = queryOne(lightbox, '.nh-light-detail')?.pathname?.match(/^\/g\/(\d+)\/?$/)?.[1];
        if (!id || !PreviewModal.isSessionCurrent(session)) return;
        void GalleryMeta.get(id).then(meta => {
            if (PreviewModal.isSessionCurrent(session) && drawer.isConnected && meta?.tags && affected(meta.tags)) {
                drawer.innerHTML = buildTagList(meta.tags);
            }
        }).catch(error => console.warn('[nHentai Pro] Preview tag refresh failed', error));
    }

    function runContentTranslation(context = document, aliasesChanged = false) {
        const aliases = typeof TagAliases !== 'undefined' ? TagAliases : null;
        if (!watchingTagAliases && aliases?.subscribe) {
            aliases.subscribe(refreshTagAliases);
            watchingTagAliases = true;
        }
        if (!Config.get('enableTranslation') || (!DB.data.tag && (!aliases || aliases.size === 0) && !aliasesChanged)) return;

        const globalNs = getIndexPageNamespace();
        if (globalNs) {
            restoreIndexPageState(context, globalNs);
        }

        const processContainer = (container) => {
            const headerText = typeof getTagContainerHeader === 'function' ? getTagContainerHeader(container) : '';
            const mappedNs = mapTagHeaders[headerText];
            const ns = /^(categories|分类)$/i.test(headerText) ? 'category'
                : (mappedNs && mappedNs !== 'pages') ? mappedNs : detectTagNamespaceFromText(headerText || container.textContent);
            container.querySelectorAll(`.tags ${TAG_NAME_SELECTOR}`).forEach(el => translateTagElement(el, ns));
        };
        if (context.classList && context.classList.contains('tag-container')) processContainer(context);
        else queryAll(context, '.tag-container').forEach(processContainer);

        const processTag = (el) => {
            if (el.dataset.nhTranslated || el.closest('.bl-row')) return;
            const link = el.closest('a');
            const href = link ? (link.getAttribute('href') || '') : '';
            const ns = detectTagNamespaceFromHref(href, globalNs);
            translateTagElement(el, ns, deriveTagNameFromHref(href, ns));
        };
        queryAll(context, TAG_NAME_SELECTOR).forEach(processTag);

        if (window.location.pathname.startsWith('/user/settings')) {
            queryAll(context, '.bl-row .tagchip').forEach(chip => translateBlacklistChip(chip));
            queryAll(context, 'a.tag-name').forEach(el => {
                const href = el.getAttribute('href') || '';
                const ns = detectTagNamespaceFromHref(href);
                if (ns) {
                    translateTagElement(el, ns, deriveTagNameFromHref(href, ns));
                }
            });
        }

        const titleSpan = queryOne(context, 'span.name');
        if (titleSpan && !titleSpan.closest('.bl-row') && !titleSpan.dataset.nhTranslated) {
            const href = getTagElementHref(titleSpan) || window.location.pathname;
            const ns = tagAliasNamespace(detectTagNamespaceFromHref(href, globalNs), href);
            if (DB.data.tag?.[titleSpan.textContent.toLowerCase()] || aliases?.lookup(titleSpan.textContent, ns)) {
                translateTagElement(titleSpan, ns);
            }
        }
    }
