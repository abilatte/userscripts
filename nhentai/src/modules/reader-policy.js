    // 设置面板、旧配置迁移与阅读器共用数值边界，空输入不等于零间距。
    const ReaderSettings = {
        scale: { min: 40, max: 160, initial: 100 },
        gap: { min: 0, max: 80, initial: 10 },
        speed: { min: 10, max: 600, initial: 80 },
        preload: { min: 0, max: 15, initial: null },
        concurrency: { min: 0, max: 6, initial: 0 },
        step: { min: 40, max: 100, step: 5, initial: 90 },
        backgrounds: { dark: '#0e0e10', black: '#000000', warm: '#1a1815', gray: '#222428' },

        number(name, value) {
            const { min, max, initial, step = 1 } = this[name];
            if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return initial;
            const n = Number(value);
            return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n / step) * step)) : initial;
        },

        normalize(raw) {
            const width = Number(raw.readingModeImageMaxWidth);
            const legacyScale = width > 0 ? width * 100 / READING_MODE_BASE_WIDTH : undefined;
            return {
                readingModePreloadAhead: this.number('preload', raw.readingModePreloadAhead),
                readingModeImageConcurrency: this.number('concurrency', raw.readingModeImageConcurrency),
                readingModeBackground: typeof raw.readingModeBackground === 'string' && Object.hasOwn(this.backgrounds, raw.readingModeBackground)
                    ? raw.readingModeBackground : 'dark',
                readingModeShowCornerPage: raw.readingModeShowCornerPage === true,
                readingModeScrollStepPercent: this.number('step', raw.readingModeScrollStepPercent),
                readingModeImageScalePercent: this.number('scale', raw.readingModeImageScalePercent ?? legacyScale),
                readingModeImageGap: this.number('gap', raw.readingModeImageGap),
                readingModeFitMode: raw.readingModeFitMode === 'height' ? 'height' : 'width',
                readingModeAutoScrollSpeed: this.number('speed', raw.readingModeAutoScrollSpeed)
            };
        }
    };

    function readingPreloadCount(mobile, value) {
        return ReaderSettings.number('preload', value) ?? (mobile ? 2 : 3);
    }

    function nearbyReadingOffsets(mobile, value) {
        const count = readingPreloadCount(mobile, value);
        if (!count) return [0];
        const offsets = [0, 1, -1];
        for (let i = 2; i <= count; i++) offsets.push(i);
        return offsets;
    }

    // 只读取二分查找涉及的页面位置，长卷轴无需逐页扫描。
    function findReadingPage(pages, scrollTop, clientHeight, scrollHeight) {
        if (scrollTop <= 0 || pages.length <= 1) return 1;
        if (scrollTop + clientHeight >= scrollHeight - 1) return pages.length;
        let low = 0;
        let high = pages.length - 1;
        while (low < high) {
            const mid = Math.ceil((low + high) / 2);
            const advance = Math.min(clientHeight / 3, pages[mid - 1].offsetHeight / 2);
            if (pages[mid].offsetTop <= scrollTop + advance) low = mid;
            else high = mid - 1;
        }
        return low + 1;
    }
