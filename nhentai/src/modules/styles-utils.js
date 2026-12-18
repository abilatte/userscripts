    // ===== 3.6 标签命名空间辅助与样式注入 =====
    function detectTagNamespaceFromText(text = '') {
        const normalizedText = String(text).toLowerCase();
        if (normalizedText.includes('parodies') || normalizedText.includes('原作')) return 'parody';
        if (normalizedText.includes('characters') || normalizedText.includes('角色')) return 'character';
        if (normalizedText.includes('artists') || normalizedText.includes('作者')) return 'artist';
        if (normalizedText.includes('groups') || normalizedText.includes('社团')) return 'group';
        if (normalizedText.includes('languages') || normalizedText.includes('语言')) return 'language';
        return 'tag';
    }

    function detectTagNamespaceFromHref(href = '', fallbackNs = null) {
        if (fallbackNs && !href.includes('/g/')) return fallbackNs;
        if (href.includes('/artist/') || href.includes('/artists/')) return 'artist';
        if (href.includes('/character/') || href.includes('/characters/')) return 'character';
        if (href.includes('/parody/') || href.includes('/parodies/')) return 'parody';
        if (href.includes('/group/') || href.includes('/groups/')) return 'group';
        if (href.includes('/language/') || href.includes('/languages/')) return 'language';
        if (href.includes('/category/') || href.includes('/categories/')) return 'tag';
        if (href.includes('/tag/') || href.includes('/tags/')) return 'tag';
        return fallbackNs || 'tag';
    }

    // 由构建清单显式绑定样式，选择器改名不会影响模块边界。
    const Styles = {
        featureCss: { readingMode: readerCss, preview: previewCss, diagnostics: diagnosticsCss },
        styleElements: new Map(),
        appendStyleText(key, cssText) {
            if (!cssText || this.styleElements.has(key)) return;
            const styleEl = document.createElement('style');
            styleEl.dataset.nhStyleKey = key;
            styleEl.textContent = cssText;
            document.head.appendChild(styleEl);
            this.styleElements.set(key, styleEl);
        },
        ensureFeatureStyles(featureName) {
            this.appendStyleText(`feature-${featureName}`, this.featureCss[featureName]);
        },
        inject() {
            this.appendStyleText('critical-base', baseCss);
        }
    };
