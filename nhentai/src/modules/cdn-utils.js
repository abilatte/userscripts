    // ===== 3.4 CDN 与图片候选地址 =====
    const CDN = {
        imageServers: ['https://i1.nhentai.net', 'https://i2.nhentai.net', 'https://i3.nhentai.net', 'https://i4.nhentai.net'],
        thumbServers: ['https://t1.nhentai.net', 'https://t2.nhentai.net', 'https://t3.nhentai.net', 'https://t4.nhentai.net'],
        loadPromise: null,
        ensure(timeoutMs = 5000) {
            if (this.loadPromise) return this.loadPromise;
            if (NhentaiUserscriptBridge.syncCdnFromPageData()) {
                this.loadPromise = Promise.resolve(this.imageServers);
                return this.loadPromise;
            }
            this.loadPromise = requestNhentaiApiJson(API_ENDPOINTS.cdnConfig, { timeoutMs })
                .then(data => {
                    if (!data || typeof data !== 'object') throw new Error('Invalid CDN response');
                    if (Array.isArray(data.image_servers) && data.image_servers.length) {
                        this.imageServers = data.image_servers;
                    }
                    if (Array.isArray(data.thumb_servers) && data.thumb_servers.length) {
                        this.thumbServers = data.thumb_servers;
                    }
                    return this.imageServers;
                })
                .catch(err => {
                    this.loadPromise = null;
                    console.warn('[nHentai Pro] Failed to load CDN config, fallback to default image server:', err);
                    return this.imageServers;
                });
            return this.loadPromise;
        }
    };

    // 元数据、页面 CDN 接口和封面属性都可能给出完整 URL。用当前页解析，绝不依赖 <base>。
    function trustedImageUrl(candidate) {
        if (typeof candidate !== 'string' || /[\\\x00-\x1f\x7f-\x9f]/.test(candidate)) return '';
        const value = candidate.trim();
        if (!value || value.startsWith('//')) return '';
        if (/^[a-z][a-z\d+.-]*:/i.test(value)) {
            const authority = value.match(/^https?:\/\/([^/?#]+)/i)?.[1];
            if (!authority || authority.includes('@') || authority.endsWith(':')) return '';
        }
        try {
            const url = new URL(value, location.href);
            if (!/^https?:$/.test(url.protocol) || url.username || url.password) return '';
            if (url.origin === location.origin) return url.href;
            if (url.protocol !== 'https:' || url.port) return '';
            if (/^[it]\d*\.nhentai\.net$/.test(url.hostname)) return url.href;
            // 页面也能提供 CDN 列表，不能据此信任任意第三方域名。
            if (!url.hostname.endsWith('.nhentai.net')) return '';
            const configured = server => typeof server === 'string' && server.replace(/\/+$/, '') === url.origin;
            return CDN.thumbServers.some(configured) || CDN.imageServers.some(configured) ? url.href : '';
        } catch {
            return '';
        }
    }

    // 备份只保存图片地址本身。页面加载用的签名参数不应进入本地记录。
    function normalizeBlockCover(raw) {
        if (typeof raw !== 'string' || raw.length > 2048 || /^[?#]/.test(raw.trim())) return '';
        const trusted = trustedImageUrl(raw);
        if (!trusted) return '';
        const url = new URL(trusted);
        if (url.port || !/\.(?:jpe?g|png|webp|gif|avif)$/i.test(url.pathname)) return '';
        // 同源和 CDN 都只允许图片路径。检查解码后的路由，拒绝编码分隔符和二次编码。
        if (/%(?:2f|5c|25)/i.test(url.pathname)) return '';
        let path;
        try { path = decodeURIComponent(url.pathname); } catch { return ''; }
        if (/[\x00-\x1f\x7f-\x9f]/.test(path)
            || /^\/+(?:api|g|users?|login|logout|register|account|settings|favorites|search)(?:[/.;?#]|$)/i.test(path)) return '';
        url.search = '';
        url.hash = '';
        return url.href.length <= 2048 ? url.href : '';
    }

    // 列表和详情的 thumbnail 可能是相对于缩略图 CDN 的路径。仅生成候选，不加载 CDN 配置或图片。
    function normalizeBlockThumbnail(raw) {
        if (typeof raw !== 'string' || raw.length > 2048) return '';
        if (/^(?:[a-z][a-z\d+.-]*:|[/?#])/i.test(raw.trim())) return normalizeBlockCover(raw);
        // CDN 相对路径从站根解析，不能让详情页的 /g/<id>/ 前缀影响图片校验。
        if (!trustedImageUrl(raw)) return '';
        const direct = normalizeBlockCover('/' + raw.trim());
        if (!direct) return '';
        const path = raw.trim().split(/[?#]/, 1)[0];
        let candidates;
        try {
            candidates = buildThumbCandidateUrls(path);
        } catch {
            // 页面提供的 CDN 方法抛错时仍可使用已校验的同源路径。
            return direct;
        }
        for (const candidate of candidates) {
            const cover = normalizeBlockCover(candidate);
            if (cover) return cover;
        }
        return direct;
    }

    function blockCoverFromImage(image) {
        if (!image || image.closest?.('.nh-light-stage')) return '';
        return normalizeBlockCover(image.getAttribute?.('data-src') ?? image.dataset?.src)
            || normalizeBlockCover(image.currentSrc)
            || normalizeBlockCover(image.getAttribute?.('src') ?? image.src);
    }

    const PREFERRED_IMAGE_SERVERS = [
        'https://i.nhentai.net',
        'https://i1.nhentai.net',
        'https://i2.nhentai.net',
        'https://i3.nhentai.net',
        'https://i4.nhentai.net'
    ];

    function buildCdnCandidateUrls(path, thumbnail) {
        // 先排除伪装成路径的站外 URL，再逐项校验页面接口及配置生成的候选。
        const direct = trustedImageUrl(path);
        if (!direct) return [];
        path = path.trim();
        if (/^https?:/i.test(path)) return [direct];

        const servers = thumbnail ? CDN.thumbServers : CDN.imageServers;
        const urls = new Set();
        const attempts = Math.max(3, servers.length || 4);
        for (let attempt = 0; attempt < attempts; attempt += 1) {
            urls.add(thumbnail ? NhentaiUserscriptBridge.getThumbUrl(path, attempt)
                : NhentaiUserscriptBridge.getImageUrl(path, attempt));
        }
        const suffix = '/' + path.replace(/^\/+/, '');
        const fallback = thumbnail ? ['https://t1.nhentai.net'] : PREFERRED_IMAGE_SERVERS;
        for (const server of [...servers, ...fallback]) {
            if (typeof server !== 'string' || !/^https?:\/\//i.test(server)) continue;
            urls.add(server.replace(/\/+$/, '') + suffix);
        }
        return [...new Set([...urls].map(trustedImageUrl).filter(Boolean))];
    }

    function buildImageCandidateUrls(path = '') {
        return buildCdnCandidateUrls(path, false);
    }

    function buildThumbCandidateUrls(path = '') {
        return buildCdnCandidateUrls(path, true);
    }
