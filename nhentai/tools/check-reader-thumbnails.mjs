import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const source = name => fs.readFileSync('src/modules/' + name + '.js', 'utf8');
const modules = ['reader-policy', 'reader-view', 'reader-thumbnails', 'reading-mode'];
const pages = Array.from({ length: 500 }, (_, i) => ({
    path: 'full/' + (i + 1), thumbnail: 'thumb/' + (i + 1), width: 800, height: 1000
}));
pages[249].thumbnail = '';
pages[250].thumbnail = pages[250].path;
const meta = { galleryId: '42', title: '500 pages', pages };

// 无第三方依赖。只模拟布局、事件和外部服务，使用实际的阅读器、视图和缩略图模块。
function fixture(mobile) {
    const requests = [], saves = [], opens = [], warnings = [], locks = new Set();
    const timers = new Set();
    class Element {
        constructor() {
            const classes = new Set();
            this.classList = {
                add: name => classes.add(name), remove: name => classes.delete(name),
                contains: name => classes.has(name),
                toggle: (name, on) => on ? classes.add(name) : classes.delete(name)
            };
            this.children = [];
            this.nodes = new Map();
            this.listeners = {};
            this.dataset = {};
            this.style = { setProperty() {}, removeProperty() {} };
            this.hidden = true;
            this.scrollTop = 0;
            this.clientWidth = mobile ? 360 : 630;
            this.clientHeight = mobile ? 426 : 624;
            this.scrollHeight = 500000;
        }
        set src(url) { requests.push({ image: this, url }); this.url = url; }
        setAttribute(key, value) { this[key] = value; }
        removeAttribute(key) { if (key === 'src') this.url = null; }
        getBoundingClientRect() { return { top: 0, height: this.clientHeight }; }
        querySelectorAll() { return []; }
        matches() { return false; }
        closest(selector) { return selector === '.' + this.className ? this : null; }
        focus() { document.activeElement = this; }
        scrollTo({ top }) { this.scrollTop = top; }
        contains(node) { return this.children.includes(node); }
        setPointerCapture() {}
        prepend(node) { this.insertBefore(node, this.children[0]); }
        appendChild(node) { this.insertBefore(node); }
        insertBefore(node, next) {
            this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, node);
            node.parentElement = this;
        }
        replaceChildren() { this.children = []; }
        remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(n => n !== this); }
        addEventListener(name, fn) { (this.listeners[name] ??= []).push(fn); }
        removeEventListener(name, fn) { this.listeners[name] = this.listeners[name]?.filter(f => f !== fn); }
        fire(name, target = this, props = {}) {
            for (const fn of this.listeners[name] || []) {
                fn({ target, type: name, stopPropagation() {}, preventDefault() {}, ...props });
            }
        }
    }
    const document = Object.assign(new Element(), {
        createElement: () => new Element(), documentElement: new Element(), body: new Element(),
        activeElement: new Element(), getElementById: () => null
    });
    const queryOne = (root, selector) => {
        if (!root) return null;
        if (!root.nodes.has(selector)) {
            const node = new Element();
            root.nodes.set(selector, node);
            node.parentElement = root;
        }
        return root.nodes.get(selector);
    };
    const env = vm.createContext({
        window: Object.assign(new Element(), { matchMedia: () => Object.assign(new Element(), { matches: mobile }) }),
        document, URL, queryOne, queryAll: (root, selector) => root.querySelectorAll(selector), getUIText: key => key,
        console: { warn: (...args) => warnings.push(args), error: console.error },
        ImageLoader: { mobile: () => mobile, setReaderLimit() {} },
        ReaderImages: class {
            constructor(meta, view) {
                view.pagesRoot.children = meta.pages.map((_, i) => ({
                    offsetHeight: 1000, offsetTop: i * 1000, dataset: { pageNumber: String(i + 1) }
                }));
            }
            setupLazyObserver() {} primeNearbyImages() {} setPaused() {} updatePreload() {} pumpRetries() {} dispose() {}
        },
        buildThumbCandidateUrls(key) {
            if (key === 'thumb/252') throw Error('CDN unavailable');
            if (key === 'thumb/253') return [];
            return ['/' + key];
        },
        buildImageCandidateUrls: assert.fail, resolvePreviewImageUrl: assert.fail,
        requestAnimationFrame: () => 1, cancelAnimationFrame() {},
        setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
        ResizeObserver: class { observe() {} disconnect() {} }, CloseWatcher: class { destroy() {} },
        READING_MODE_BASE_WIDTH: 1360, Config: { get: key => key === 'settingsLanguage' && mobile ? 'en' : undefined, flush() {} },
        ReadingModeStorage: { get: () => null, set: (id, record) => saves.push([id, record.page]) },
        OverlayScrollLock: { acquire: key => locks.add(key), release: key => locks.delete(key), ensurePosition() {} },
        Styles: { ensureFeatureStyles() {} }, CDN: { ensure() {} }, GalleryMeta: { get: async () => meta },
        crypto, history: new Proxy({}, { get: () => assert.fail('jump must not access History') }),
        location: { href: 'https://offline.invalid/search/', origin: 'https://offline.invalid' },
        isGalleryDetailRoute: () => false, getCurrentGalleryIdFromLocation: () => '',
        getGalleryNodes: () => [], applyReadingProgressBadges() {}, showToast: assert.fail
    });
    for (const name of modules) vm.runInContext(source(name), env, { filename: name + '.js' });
    const mode = vm.runInContext('ReadingMode', env);
    env.ReadingLibraryUI = { recordOpen(data) { assert.ok(mode.isOpen()); opens.push(data); } };
    return { env, mode, opens, warnings, locks, requests, saves, timers };
}

const entry = { source: 'library', galleryId: 42, startPage: 250 };
const escape = mode => mode.handleKeydown({ key: 'Escape', preventDefault() {} });
{
    const { mode, env, requests } = fixture(false);
    const rejected = [
        'https://example.org/a', 'https://t1.nhentai.net.example.org/a', 'https://t123nhentai.net/a',
        'http://t1.nhentai.net/a', 'https://t1.nhentai.net:8443/a', 'https://t1.nhentai.net@example.org/a',
        'https://example.org@t2.nhentai.net/a', 'https://i1.nhentai.net/a', 'https://unknown.nhentai.net/a',
        '//example.org/a', '/\\example.org/a', 'javascript:alert(1)', 'data:image/gif;base64,AA==',
        'blob:https://offline.invalid/id', 'https://[', 'https://example.org:bad', null, {}
    ];
    env.CDN.thumbServers = ['https://thumbs.nhentai.net/', 'https://example.org'];
    const valid = ['https://t.nhentai.net/1', 'https://t12.nhentai.net/2', 'https://thumbs.nhentai.net/3',
        '/thumb/4', 'thumb/5'];
    env.buildThumbCandidateUrls = path => {
        const n = Number(path.split('/')[1]);
        return n <= valid.length ? [...rejected, valid[n - 1]] : rejected;
    };
    assert.equal(await mode.openGallery({ ...entry, startPage: 1 }), true);
    mode.openThumbnails();
    const panel = mode.view.thumbnails;
    while (panel.running.size) [...panel.running][0].image.onload();
    assert.deepEqual(requests.map(r => r.url).sort(), valid.map(value => new URL(value, env.location.href).href).sort());
    assert.ok(panel.cards.get(6).done && !panel.cards.get(6).image);
    mode.close();
    console.log('[PASS] 逐项校验缩略图候选，仅同源相对地址、HTTPS 缩略图主机和站内配置源写入 img.src');
}

{
    for (const source of ['detail', 'preview', 'library']) {
        const { mode, env, opens, locks } = fixture(false);
        const options = { ...entry, source, previewSessionId: 'current' };
        env.getCurrentGalleryIdFromLocation = () => '42';
        env.PreviewModal = { isSessionCurrent: id => id === 'current' };
        const launch = source === 'detail' ? [] : [{
            id: source === 'preview' ? 'nh-preview-modal' : 'nh-library-overlay', open: true
        }];
        let dialogs = launch, settings;
        env.document.getElementById = id => id === 'nh-settings-overlay' ? settings : dialogs.find(node => node.id === id);
        env.document.querySelectorAll = selector => selector === 'dialog:modal' || selector.includes('dialog[open]') ? dialogs : [];
        for (const blocker of ['settings', 'nh-library-overlay', 'nh-preview-modal', 'blacklist', 'replacement']) {
            const pending = Promise.withResolvers();
            let started = false;
            env.GalleryMeta.get = () => { started = true; return pending.promise; };
            const opening = mode.openGallery(options);
            await Promise.resolve();
            assert.ok(started && mode.pendingOpen);
            if (blocker === 'settings') settings = {};
            else if (blocker === 'replacement') dialogs = [{ id: launch[0]?.id, open: true }];
            else dialogs = [...launch, { id: blocker, open: true }];
            pending.resolve(meta);
            assert.equal(await opening, false);
            assert.ok(!mode.isOpen() && !mode.pendingOpen && !mode.sessionId && !locks.size && !opens.length);
            dialogs = launch;
            settings = null;
        }
        env.GalleryMeta.get = async () => meta;
        assert.equal(await mode.openGallery(options), true);
        dialogs = [];
        mode.close();
        assert.equal(locks.size, 0);
    }
    console.log('[PASS] 元数据等待期间弹窗抢占或同 ID 节点替换中止挂载，详情、灯箱和阅读中心正常交接');
}

for (const mobile of [false, true]) {
    const { mode, env, opens, locks, requests, timers, saves } = fixture(mobile);
    let disposed = 0;
    const favorite = env.document.createElement('button');
    favorite.dispose = () => disposed++;
    env.FavoriteService = { mountButton(id, options) {
        assert.equal(id, '42');
        assert.equal(options.compact, true);
        return favorite;
    } };
    assert.equal(await mode.openGallery(entry), true);
    const { view } = mode;
    assert.deepEqual(view.favoriteMount.children, [favorite]);
    const panel = view.thumbnails;
    mode.refresh();
    mode.unmountGalleryDetail();
    assert.ok(mode.isOpen() && locks.has('reader'));
    assert.deepEqual(opens, [meta]);
    view.scrollContainer.scrollTop += 375;
    view.updateScrollbarItem(249, 'error');
    view.updateScrollbarItem(250, 'loading');
    view.thumbnailsButton.fire('click');
    assert.equal(requests.length, 0, '前台正文加载时让步');
    assert.ok(panel.cards.get(249).button.classList.contains('is-error'));
    assert.match(panel.cards.get(249).button['aria-label'], mobile ? /failed/ : /失败/);
    view.updateScrollbarItem(249, 'loaded');
    assert.ok(!panel.cards.get(249).button.classList.contains('is-error'));
    const peak = mobile ? 20 : 40;
    const checkWindow = () => {
        assert.ok(panel.grid.children.length > 0 && panel.grid.children.length <= peak);
        assert.equal(panel.grid.children.length, panel.cards.size);
        assert.ok(panel.grid.children.reduce((n, node) => n + node.children.length - 1, 0) <= peak);
        const first = Math.floor(panel.scroller.scrollTop / panel.stride);
        const end = Math.ceil((panel.scroller.scrollTop + panel.height) / panel.stride);
        for (const page of panel.cards.keys()) {
            const row = Math.floor((page - 1) / panel.columns);
            assert.ok(row >= first - 1 && row <= end);
        }
    };
    checkWindow();
    assert.equal(parseInt(panel.grid.style.height), Math.ceil(500 / panel.columns) * panel.stride);
    assert.equal(panel.cards.get(250).button['aria-current'], 'page');
    const top = Math.floor(249 / panel.columns) * panel.stride - panel.scroller.scrollTop;
    assert.ok(top >= 0 && top + panel.stride <= panel.height);
    const limit = mobile ? 2 : 4;
    view.updateScrollbarItem(250, 'loaded');
    assert.equal(requests.length, limit);
    const stale = requests[0].image.onload;
    view.updateScrollbarItem(250, 'loading');
    assert.ok(requests.every(({ image }) => !image.url));
    view.updateScrollbarItem(250, 'loaded');
    stale();
    assert.equal(panel.running.size, limit);
    const failed = [...panel.running][0];
    failed.image.onerror();
    assert.equal(failed.button.children.length, 1);
    assert.equal(failed.button.children[0].textContent, String(failed.page));
    const timeout = [...panel.running][0];
    timeout.timer();
    assert.ok(!timeout.image && timeout.done && !timers.has(timeout.timer));
    while (panel.running.size) {
        assert.ok(panel.running.size <= limit);
        [...panel.running][0].image.onload();
    }
    for (const page of [250, 251, 252, 253]) assert.ok(!panel.cards.get(page).image);
    assert.ok(requests.every(({ url, image }) => url.startsWith('https://offline.invalid/thumb/')
        && image.fetchPriority === 'low'));
    checkWindow();
    // 手机初始视口恰好覆盖整行。先露出下一行，再在同一窗口内移动一像素。
    panel.scroller.scrollTop++;
    panel.scroller.fire('scroll');
    checkWindow();
    while (panel.running.size) [...panel.running][0].image.onload();
    const beforeScroll = requests.length;
    const current = panel.cards.get(250);
    panel.scroller.scrollTop++;
    panel.scroller.fire('scroll');
    assert.equal(panel.cards.get(250), current);
    assert.equal(requests.length, beforeScroll);
    for (const page of [1, 108, 110, 109, 380]) {
        panel.centerOn(page);
        checkWindow();
        assert.ok(panel.cards.has(page));
        assert.deepEqual(panel.grid.children.map(card => Number(card.dataset.page)), [...panel.cards.keys()].sort((a, b) => a - b));
        assert.ok(requests.filter(({ image }) => image.url && image.onload).length <= limit);
    }
    if (mobile) {
        Object.assign(panel.scroller, { clientWidth: 600, clientHeight: 242 });
        panel.layout();
        checkWindow();
        assert.ok(panel.cards.has(380) && panel.columns === 4);
    }
    assert.equal(mode.currentPage, 250);
    assert.equal(view.scrollContainer.scrollTop, 249375);
    assert.ok(!mode.hasChangedPage && !saves.length && !mode.saveTimer);
    const late = [...panel.running][0].image.onerror;
    const count = requests.length;
    panel.panel.fire('click', panel.cards.get(380).button);
    assert.ok(!panel.isOpen && !panel.running.size && !panel.queue.length && !panel.grid.children.length);
    late();
    panel.scroller.fire('scroll');
    assert.ok(requests.every(({ image }) => !image.url) && count === requests.length);
    assert.equal(mode.currentPage, 380);
    assert.equal(mode.jumpStack.length, 1);
    assert.equal(mode.jumpStack[0].ratioWithinPage, 0.375);
    assert.equal(view.returnButton.textContent, mobile ? 'Back to page 250' : '返回第 250 页');
    view.pagesRoot.children[249].offsetHeight = 1200;
    view.returnButton.fire('click');
    assert.equal(view.scrollContainer.scrollTop, 249450);
    assert.equal(mode.currentPage, 250);
    assert.ok(!mode.jumpStack.length && view.jumpBack.inert);
    console.log('[PASS]', mobile ? 'mobile' : 'desktop', '500 页窗口、当前页、红标、低优先级并发、失败占位、关闭取消、按新高度返回');

    const input = (target, value, type = 'change') => {
        target.valueAsNumber = value;
        target.value = String(value);
        view.toolRoot.fire(type, target);
    };
    input(view.seekNode, 300, 'input');
    assert.equal(mode.currentPage, 250);
    input(view.seekNode, 300);
    input(view.toolPageInputNode, 320);
    input(view.toolPageInputNode, 321);
    assert.deepEqual(Array.from(mode.jumpStack, pos => pos.page), [250, 300]);
    if (!mobile) {
        const pointer = { pointerId: 1, isPrimary: true, button: 0, clientY: 50 };
        const bar = view.scrollbarRoot;
        bar.fire('pointerdown', bar, pointer);
        bar.fire('pointermove', bar, { ...pointer, clientY: 160 });
        bar.fire('pointerup', bar, { ...pointer, clientY: 190 });
        assert.deepEqual(Array.from(mode.jumpStack, pos => pos.page), [250, 300, 321]);
        view.returnButton.fire('click');
        assert.equal(mode.currentPage, 321);
        bar.fire('pointerdown', bar, pointer);
        bar.fire('pointercancel', bar, pointer);
        assert.equal(mode.jumpStack.length, 2);
    }
    for (const page of [300, 250]) {
        view.returnButton.fire('click');
        assert.equal(mode.currentPage, page);
    }
    for (let n = 1; n <= 12; n++) mode.jumpToPage(n * 10);
    assert.equal(mode.jumpStack.length, 10);
    assert.equal(mode.jumpStack[0].page, 20);
    mode.updateCurrentPageByFigure(view.pagesRoot.children[122]);
    assert.ok(view.jumpBack.inert);
    mode.jumpToPage(10);
    view.dismissReturnButton.fire('click');
    assert.ok(!mode.jumpStack.length && view.jumpBack.inert);
    mode.jumpToPage(200);
    mode.setAdjustmentsVisible(true);
    mode.openThumbnails();
    mode.handleKeydown({ key: 'End', preventDefault() {} });
    assert.ok(panel.cards.has(500) && mode.currentPage === 200);
    const closeLayer = () => mobile ? mode.closeWatcher.onclose() : escape(mode);
    closeLayer();
    assert.ok(mode.isOpen() && !panel.isOpen && !view.adjustmentsNode.hidden);
    closeLayer();
    assert.ok(mode.isOpen() && view.adjustmentsNode.hidden);
    assert.equal(disposed, 0);
    closeLayer();
    assert.ok(!mode.isOpen() && !locks.size && !mode.jumpStack.length && !timers.size);
    mode.close();
    assert.equal(disposed, 1);
    console.log('[PASS]', mobile ? 'CloseWatcher' : 'Esc', '分层关闭、滑块/输入框/状态条、取消、连续返回、十条上限、淡出和退出清理');
}

{
    const { mode, env, opens, warnings, locks } = fixture(false);
    assert.equal(await mode.openGallery({ galleryId: 42 }), undefined);
    const pending = [];
    env.GalleryMeta.get = () => new Promise(resolve => pending.push(resolve));
    const first = mode.openGallery(entry);
    await Promise.resolve();
    const second = mode.openGallery({ ...entry, galleryId: 43 });
    await Promise.resolve();
    const third = mode.openGallery(entry);
    await Promise.resolve();
    pending[0](meta);
    pending[1](meta);
    await Promise.all([first, second]);
    assert.ok(mode.pendingOpen && !mode.isOpen() && !opens.length);
    env.location.href += '?next';
    pending[2](meta);
    assert.equal(await third, undefined);
    assert.ok(!mode.pendingOpen && !locks.size && !opens.length);
    env.GalleryMeta.get = async () => meta;
    env.getCurrentGalleryIdFromLocation = () => '99';
    env.isGalleryDetailRoute = () => true;
    for (const hook of [undefined, () => { throw Error('sync'); }, async () => { throw Error('async'); }]) {
        if (hook) env.ReadingLibraryUI = { recordOpen: hook };
        else delete env.ReadingLibraryUI;
        assert.equal(await mode.openGallery(entry), true);
        mode.refresh();
        assert.ok(mode.isOpen());
        mode.openThumbnails();
        const panel = mode.view.thumbnails;
        mode.close();
        assert.ok(!locks.size && !panel.running.size);
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(warnings.length, 2);
    console.log('[PASS] library 列表/跨详情、A→B→A 与路线校验、挂载后记录、缺失/同步抛错/异步拒绝隔离');
}

const require = createRequire(import.meta.url);
const domSource = () => ['dom-utils', 'settings-navbar', 'reader-images', ...modules].map(source).join('\n') +
    '\nwindow.mode = ReadingMode;';
function installFixture(data) {
    const pixel = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
    Object.assign(window, {
        Config: { get() {}, flush() {} }, READING_MODE_BASE_WIDTH: 1360, LANG_IDS: {},
        Styles: { ensureFeatureStyles() {} }, CDN: { ensure() {} },
        GalleryMeta: { get: async () => data }, ReadingModeStorage: { get() {}, set() {} },
        getGalleryNodes: () => [], applyReadingProgressBadges() {}, isGalleryDetailRoute: () => false,
        ImageLoader: { mobile: () => innerWidth <= 900, setReaderLimit() {}, setReaderPaused() {},
            subscribe: () => ({ promise: Promise.resolve(pixel), cancel() {}, promote() {} }) },
        buildThumbCandidateUrls: key => ['/' + key]
    });
}

// 可选 --dom <本地 happy-dom 路径>：挂载真实模板，模拟布局与原图加载完成事件。
const domFlag = process.argv.indexOf('--dom');
if (domFlag !== -1) {
    const { Window } = await import(pathToFileURL(require.resolve(path.resolve(process.argv[domFlag + 1]))));
    for (const width of [1440, 390]) {
        const win = new Window({ width, height: 844, url: 'https://offline.invalid/search/',
            settings: { enableImageFileLoading: false, disableJavaScriptFileLoading: true } });
        try {
            const doc = win.document;
            // happy-dom 21 将逗号分隔的媒体查询当作同时满足。分别求值后按标准取并集。
            const matchMedia = win.matchMedia.bind(win);
            win.matchMedia = query => Object.assign(new win.EventTarget(), {
                matches: query.split(',').some(part => matchMedia(part.trim()).matches)
            });
            const style = doc.createElement('style');
            style.textContent = fs.readFileSync('src/styles/reader.css', 'utf8');
            doc.head.appendChild(style);
            const $ = selector => doc.querySelector(selector);
            const key = key => doc.activeElement.dispatchEvent(new win.KeyboardEvent('keydown',
                { key, bubbles: true, cancelable: true }));
            win.eval('(' + installFixture + ')(' + JSON.stringify(meta) + ');\n' + domSource());
            const mode = win.mode;
            assert.equal(await mode.openGallery(entry), true);
            const { view } = mode;
            assert.ok($(width === 390 ? '.nh-reading-adjustments .nh-reading-favorite' : '.nh-reading-topbar .nh-reading-favorite'));
            assert.ok(view.extraActions.contains(view.favoriteMount));
            assert.equal(win.getComputedStyle(view.thumbnails.panel).display, 'none');
            Object.defineProperty(view.pagesRoot, 'offsetHeight', { value: 500000 });
            for (const [i, figure] of [...view.pagesRoot.children].entries()) {
                Object.defineProperties(figure, { offsetTop: { value: i * 1000 }, offsetHeight: { value: 1000 } });
            }
            for (const img of doc.querySelectorAll('.nh-reading-page img[src]')) img.dispatchEvent(new win.Event('load'));
            Object.defineProperties(view.thumbnails.scroller, {
                clientWidth: { value: width === 390 ? 360 : 630 }, clientHeight: { value: width === 390 ? 426 : 624 }
            });
            mode.scrollContainer.scrollTop = 249375;
            $('.nh-reading-adjust').click();
            $('.nh-reading-thumbnails').click();
            assert.equal(doc.activeElement, $('.nh-reading-thumb-card[aria-current]'));
            assert.equal(win.getComputedStyle(view.thumbnails.panel).display, 'grid');
            assert.equal(win.getComputedStyle(view.thumbnails.grid).display, 'grid');
            key('Escape');
            assert.ok($('#nh-reading-thumbnails').hidden && !view.adjustmentsNode.hidden);
            key('Escape');
            assert.ok(view.adjustmentsNode.hidden && mode.isOpen());
            $('.nh-reading-thumbnails').click();
            key('End');
            assert.equal(doc.activeElement.dataset.page, '500');
            assert.equal(mode.currentPage, 250);
            assert.equal(mode.scrollContainer.scrollTop, 249375);
            assert.ok(doc.querySelectorAll('.nh-reading-thumb-card').length <= (width === 390 ? 20 : 40));
            $('.nh-reading-thumb-card[data-page="500"] span').click();
            assert.ok($('#nh-reading-thumbnails').hidden && mode.currentPage === 500);
            assert.equal($('.nh-reading-return').textContent, '返回第 250 页');
            $('.nh-reading-return').click();
            assert.equal(mode.scrollContainer.scrollTop, 249375);
            key('Escape');
            assert.ok(!$('#nh-reading-overlay'));
            console.log('[PASS] happy-dom', width, '真实模板、扩展槽、焦点、按键和点击事件');
        } finally {
            await win.happyDOM.close();
        }
    }
}

// 可选 --browser：沿用项目本机 Playwright/Chrome，无网络、无需构建、不保存截图或用户数据。
if (process.argv.includes('--browser')) {
    const cache = path.join(process.env.LOCALAPPDATA || '.', 'npm-cache/_npx');
    const packages = [process.env.PLAYWRIGHT_CORE, 'playwright-core',
        ...fs.existsSync(cache) ? fs.readdirSync(cache).map(id => path.join(cache, id, 'node_modules/playwright-core')) : []];
    const pw = packages.find(name => {
        if (!name) return false;
        try { return !!require.resolve(name); } catch { return false; }
    });
    assert.ok(pw, 'Set PLAYWRIGHT_CORE to a local playwright-core installation');
    const browser = await require(pw).chromium.launch({
        executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
        args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking']
    });
    try {
        const page = await browser.newPage({ offline: true, serviceWorkers: 'block' });
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.origin !== 'https://offline.invalid') return route.abort();
            if (url.pathname.startsWith('/thumb/')) return route.fulfill({ contentType: 'image/gif',
                body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64') });
            return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><title>Offline</title>' });
        });
        await page.goto('https://offline.invalid/search/');
        await page.addStyleTag({ content: ':root { --nh-font-family: sans-serif; --nh-cinema-bar: #222 }' +
            fs.readFileSync('src/styles/reader.css', 'utf8') });
        await page.evaluate(installFixture, meta);
        await page.addScriptTag({ content: domSource() });
        assert.ok(await page.evaluate(opts => window.mode.openGallery(opts), entry));
        for (const [width, height] of [[1440, 900], [721, 900], [390, 844], [320, 640], [844, 390], [568, 320]]) {
            await page.setViewportSize({ width, height });
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const dims = await page.evaluate(() => {
                const mode = window.mode;
                mode.showTools();
                const dock = document.querySelector('.nh-reading-dock');
                const nav = document.querySelector('.nh-reading-navigation');
                return {
                    fits: [nav, dock, mode.view.actions].every(el => el.scrollWidth <= el.clientWidth + 1),
                    height: dock.offsetHeight, seek: mode.view.seekNode.offsetWidth,
                    extra: mode.view.extraActions.contains(mode.view.favoriteMount),
                    rows: nav.getBoundingClientRect().bottom <= mode.view.actions.getBoundingClientRect().top ? 2 : 1
                };
            });
            assert.ok(dims.fits && dims.extra && dims.seek > 50, JSON.stringify({ width, height, dims }));
            assert.equal(dims.rows, width <= 720 && height > 460 ? 2 : 1);
            if (height <= 460) assert.equal(dims.height, 52);
            await page.locator('.nh-reading-thumbnails').click();
            const panel = page.locator('#nh-reading-thumbnails');
            await panel.locator('img:not([hidden])').first().waitFor();
            const result = await page.evaluate(() => {
                const view = window.mode.view;
                const { grid, scroller } = view.thumbnails;
                const current = grid.querySelector('[aria-current]');
                const box = current.getBoundingClientRect();
                const visible = scroller.getBoundingClientRect();
                view.updateScrollbarItem(250, 'error');
                const red = getComputedStyle(current, '::after').backgroundColor;
                view.updateScrollbarItem(250, 'loaded');
                return { red, page: current.dataset.page, cells: grid.childElementCount,
                    visible: box.top >= visible.top && box.bottom <= visible.bottom,
                    height: scroller.scrollHeight, focus: document.activeElement === current };
            });
            assert.equal(result.page, '250');
            assert.equal(result.red, 'rgb(255, 64, 64)');
            assert.ok(result.visible && result.focus && result.cells <= (dims.rows === 2 || height <= 460 ? 20 : 40),
                JSON.stringify(result));
            await page.keyboard.press('Escape');
            assert.ok(await panel.isHidden() && await page.locator('#nh-reading-overlay').isVisible());
            console.log('[PASS] Chrome', width + 'x' + height, dims.rows, '行', dims.height, 'px', result.cells, '格');
        }
        await page.evaluate(async () => {
            const mode = window.mode;
            mode.scrollContainer.scrollTop += 80;
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            mode.showTools();
        });
        const before = await page.evaluate(() => window.mode.scrollContainer.scrollTop);
        await page.locator('.nh-reading-thumbnails').click();
        await page.keyboard.press('End');
        const last = page.locator('.nh-reading-thumb-card[data-page="500"]');
        await last.waitFor();
        assert.equal(await page.evaluate(() => window.mode.scrollContainer.scrollTop), before);
        await last.click();
        assert.equal(await page.evaluate(() => window.mode.currentPage), 500);
        await page.locator('.nh-reading-return').click();
        assert.equal(await page.evaluate(() => window.mode.scrollContainer.scrollTop), before);
        await page.evaluate(() => window.mode.close());
        assert.deepEqual(errors, []);
        console.log('[PASS] Chrome 实际点击跳页、滚动隔离、像素位置恢复和关闭清理');
    } finally {
        await browser.close();
    }
}
