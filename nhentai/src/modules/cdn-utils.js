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
        if (typeof candidate !== 'string' || /[\\\x00-\x1f]/.test(candidate)) return '';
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
