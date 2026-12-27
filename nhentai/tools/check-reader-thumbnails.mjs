import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const source = name => fs.readFileSync('src/modules/' + name + '.js', 'utf8');
const modules = ['gm-compat', 'reader-policy', 'reader-progress', 'page-bookmarks', 'reader-view', 'reader-thumbnails', 'reading-mode'];
const bookmarkKey = 'nh_page_bookmarks_v1';
const pages = Array.from({ length: 500 }, (_, i) => ({
    path: 'full/' + (i + 1), thumbnail: 'thumb/' + (i + 1), width: 800, height: 1000
}));
pages[249].thumbnail = '';
pages[250].thumbnail = pages[250].path;
const meta = { galleryId: '42', title: '500 pages', pages };

// 无第三方依赖。只模拟布局、事件和外部服务，使用实际的阅读器、视图和缩略图模块。
function fixture(mobile, gm4 = false) {
    const requests = [], saves = [], opens = [], warnings = [], locks = new Set();
    const timers = new Set();
    const values = new Map(), listeners = new Map();
    const storage = {
        getValue: (key, fallback) => values.get(key) ?? fallback,
        setValue: (key, value) => values.set(key, value),
        addValueChangeListener(key, fn) {
            assert.ok(!listeners.has(key), '每个键只注册一个监听器');
            listeners.set(key, fn);
        }
    };
    const grants = gm4 ? { GM: {
        getValue: async (...args) => storage.getValue(...args),
        setValue: async (...args) => storage.setValue(...args),
        addValueChangeListener: async (...args) => storage.addValueChangeListener(...args)
    } } : {
        GM_getValue: (...args) => storage.getValue(...args),
        GM_setValue: (...args) => storage.setValue(...args),
        GM_addValueChangeListener: (...args) => storage.addValueChangeListener(...args)
    };
    const remote = snapshot => {
        const before = values.get(bookmarkKey);
        const next = JSON.stringify(snapshot);
        values.set(bookmarkKey, next);
        return listeners.get(bookmarkKey)(bookmarkKey, before, next, true);
    };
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
        ...grants,
        window: Object.assign(new Element(), { matchMedia: () => Object.assign(new Element(), { matches: mobile }) }),
        document, URL, getUIText: key => key,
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
        Styles: { ensureFeatureStyles() {} }, CDN: { ensure() {} }, GalleryMeta: { get: async () => meta },
        crypto, history: new Proxy({}, { get: () => assert.fail('jump must not access History') }),
        location: { href: 'https://offline.invalid/search/', origin: 'https://offline.invalid' },
        isGalleryDetailRoute: () => false, getCurrentGalleryIdFromLocation: () => '',
        getGalleryNodes: () => [], applyReadingProgressBadges() {}
    });
    vm.runInContext(source('dom-utils'), env);
    Object.assign(env, { queryOne, showToast: assert.fail });
    Object.assign(vm.runInContext('OverlayScrollLock', env), {
        acquire: key => locks.add(key), release: key => locks.delete(key), ensurePosition() {}
    });
    // 无 Web Locks 的 GM4 事务会跨一个宏任务复核写入，不能用静止的阅读器计时器。
    if (gm4) Object.assign(env, { setTimeout, clearTimeout });
    for (const name of modules) vm.runInContext(source(name), env, { filename: name + '.js' });
    const { mode, bookmarks, progress } = vm.runInContext('({ mode: ReadingMode, bookmarks: PageBookmarks, progress: ReadingModeStorage })', env);
    progress.set = (id, record) => saves.push([id, record.page]);
    env.ReadingLibraryUI = { recordOpen(data) { assert.ok(mode.isOpen()); opens.push(data); } };
    return { env, mode, opens, warnings, locks, requests, saves, timers, bookmarks, values, storage, remote, listeners };
}

const entry = { source: 'library', galleryId: 42, startPage: 250 };
const escape = mode => mode.handleKeydown({ key: 'Escape', preventDefault() {} });
const tick = () => new Promise(resolve => setImmediate(resolve));
const record = (updatedAt, ...pages) => ({ pages, updatedAt });
const sequence = (length, start = 1) => Array.from({ length }, (_, i) => start + i);

{
    const lines = fs.readFileSync('nhentai Pro.md', 'utf8').split(/\r?\n/);
    assert.ok(lines.some(line => /底栏.*书签图标.*`B`.*当前页书签/.test(line)));
    assert.ok(lines.some(line => /`G`.*打开.*缩略图抽屉.*顶部.*筛选按钮.*全部.*书签.*失败/.test(line)));
    console.log('[PASS] 阅读说明区分底栏书签按钮、G 打开抽屉和顶部筛选按钮');
}

{
    const { bookmarks, values, env } = fixture(false);
    const toasts = [];
    env.showToast = text => { toasts.push(text); };
    await bookmarks.init();
    for (const [id, page, total] of [[0, 1, 5], ['01', 1, 5], ['__proto__', 2, 5], [true, 1, 5],
        [1, false, 5], [1, 0, 5], [1, 1.5, 5], [1, 6, 5], [1, 1, Infinity], [1, 1, [1]]]) {
        assert.equal((await bookmarks.toggle(id, page, total)).ok, false);
    }
    assert.equal((await bookmarks.clearGallery('')).ok, false);
    for (const bad of [null, undefined, 'broken', 'null', [], 5, { bad: record(1, 2) },
        { 42: record(-1, 2) }, { 42: record(Date.now() + 172800000, 2) }, { 42: { pages: '1', updatedAt: 1 } }]) {
        assert.deepEqual(structuredClone(await bookmarks.importSnapshot(bad)), { ok: false, mergedCount: 0 });
    }
    assert.ok(!values.has(bookmarkKey));
    const incoming = { 42: record(10, 9, 2, '3', 3, 0, -2, 1.5, true, [1], null, 2 ** 53),
        43: record(12, 5), 44: record(-1, 2), bad: record(15, 1) };
    assert.deepEqual(structuredClone(await bookmarks.importSnapshot(JSON.stringify(incoming))), { ok: true, mergedCount: 2 });
    const snapshot = bookmarks.exportSnapshot();
    assert.deepEqual(structuredClone(snapshot), { 42: record(10, 2, 3, 9), 43: record(12, 5) });
    snapshot[42].pages.push(8);
    bookmarks.getPages(42).pop();
    assert.deepEqual([...bookmarks.getPages('42')], [2, 3, 9]);
    assert.equal((await bookmarks.importSnapshot({ 42: record(9, 4), 43: record(12, 5) })).mergedCount, 0);
    assert.equal((await bookmarks.importSnapshot({ 42: record(10, 1, 2), 43: record(13, 6) })).mergedCount, 2);
    assert.deepEqual([...bookmarks.getPages(42)], [1, 2, 3, 9]);
    assert.deepEqual([...bookmarks.getPages(43)], [5, 6]);
    const backup = bookmarks.exportSnapshot();
    assert.ok((await bookmarks.clearGallery(42)).ok);
    assert.equal(bookmarks.count(42), 0);
    assert.equal((await bookmarks.importSnapshot(backup)).mergedCount, 0);
    assert.deepEqual(Object.keys(bookmarks.exportSnapshot()), ['43']);
    assert.ok((await bookmarks.clearAll()).ok);
    assert.equal((await bookmarks.importSnapshot(backup)).mergedCount, 0);
    assert.deepEqual(Object.keys(bookmarks.exportSnapshot()), []);
    assert.deepEqual(structuredClone(await bookmarks.toggle('42', 9, 10)), { ok: true, bookmarked: true, pages: [9] });
    const beforeRemove = bookmarks.exportSnapshot();
    assert.deepEqual(structuredClone(await bookmarks.toggle(42, 9, 10)), { ok: true, bookmarked: false, pages: [] });
    assert.equal((await bookmarks.importSnapshot(beforeRemove)).mergedCount, 0, '最后一页取消后不复活');
    for (const page of sequence(50, 11).reverse()) assert.ok((await bookmarks.toggle(42, page, 60)).ok);
    assert.equal((await bookmarks.toggle(42, 1, 60)).ok, false);
    assert.deepEqual(toasts, ['每本最多添加 50 个书签']);
    assert.deepEqual([...bookmarks.getPages(42)], sequence(50, 11));
    assert.equal((await bookmarks.toggle(42, 25, 60)).bookmarked, false);
    const newer = bookmarks.exportSnapshot()[42].updatedAt + 1;
    await bookmarks.importSnapshot({ 42: record(newer, ...sequence(100)) });
    assert.deepEqual([...bookmarks.getPages(42)], [1, ...sequence(50, 11).filter(n => n !== 25)]);
    console.log('[PASS] 书签校验、快照隔离、按时间合并去重、清除墓碑和单本 50 页上限');
}

{
    const { bookmarks } = fixture(false);
    const many = Object.fromEntries(sequence(205).map(id => [id, record(206 - id, 2)]));
    assert.equal((await bookmarks.importSnapshot(many)).mergedCount, 200);
    assert.ok(bookmarks.has(200, 2) && !bookmarks.has(201, 2));
    await bookmarks.toggle(200, 4, 10);
    await bookmarks.toggle(300, 6, 10);
    assert.equal(Object.keys(bookmarks.exportSnapshot()).length, 200);
    assert.ok(bookmarks.has(200, 4) && bookmarks.has(300, 6) && !bookmarks.count(199));
    console.log('[PASS] 按更新时间保留 200 本，翻新旧记录后淘汰正确');
}

for (const gm4 of [false, true]) {
    const { bookmarks, env, values, storage } = fixture(false, gm4);
    env.showToast = () => {};
    let writes = 0;
    const write = storage.setValue;
    storage.setValue = (key, value) => {
        if (key === bookmarkKey) writes++;
        return write(key, value);
    };
    values.set(bookmarkKey, '{"42":{"pages":[]} }');
    assert.equal(await bookmarks.init(), false);
    assert.throws(() => bookmarks.exportSnapshot(), /unavailable/);
    values.set(bookmarkKey, JSON.stringify({ 42: record(1, 7) }));
    assert.ok(await bookmarks.refresh());
    for (const bad of [null, false, 'bad', [], { bad: record(1, 3) }, { 42: null }, { _meta: { floor: -1 } },
        { 42: { deletedAt: 'bad' } }, { 42: record(-1, 1) }, { 42: record(2) }, { 42: record(2, 1, 0) },
        { 42: record(1, 7), 43: { pages: '2', updatedAt: 3 } }]) {
        const corrupt = JSON.stringify(bad);
        values.set(bookmarkKey, corrupt);
        assert.equal(await bookmarks.refresh(), false, corrupt);
        assert.throws(() => bookmarks.exportSnapshot(), /unavailable/);
        assert.equal((await bookmarks.toggle(42, 3, 10)).ok, false);
        assert.equal(values.get(bookmarkKey), corrupt);
        assert.deepEqual([...bookmarks.getPages(42)], [7]);
    }
    assert.equal((await bookmarks.clearAll()).ok, false);
    assert.equal((await bookmarks.importSnapshot({ 99: record(3, 1) })).ok, false);
    assert.equal(writes, 0);
    for (const valid of [{}, { _meta: { floor: 3 }, 42: { deletedAt: 4 } }]) {
        values.set(bookmarkKey, JSON.stringify(valid));
        assert.ok(await bookmarks.refresh());
        assert.deepEqual(structuredClone(bookmarks.exportSnapshot()), {});
    }
    assert.ok((await bookmarks.toggle(42, 3, 10)).ok);
    console.log('[PASS]', gm4 ? 'GM4' : 'GM', '主键记录损坏时禁止导出和覆盖，正常空表、墓碑和恢复后写入可用');
}

for (const gm4 of [false, true]) {
    const { bookmarks, env, values, storage, listeners, remote } = fixture(false, gm4);
    const changes = [], errors = [];
    env.showToast = (message, options) => { errors.push([message, options?.type]); };
    values.set(bookmarkKey, JSON.stringify({ 42: record(1, 9) }));
    await Promise.all([bookmarks.init(), bookmarks.init()]);
    assert.ok(bookmarks.has('42', 9));
    const unsubscribe = bookmarks.subscribe(() => changes.push([...bookmarks.getPages(42)]));
    await remote({ 42: record(2, 3, 7) });
    assert.deepEqual(changes.at(-1), [3, 7]);
    await listeners.get(bookmarkKey)(bookmarkKey, '', JSON.stringify({ 42: record(1, 9) }), true);
    assert.deepEqual([...bookmarks.getPages(42)], [3, 7], '迟到通知不可回退缓存');
    await remote({ 42: { deletedAt: 3 } });
    assert.equal(bookmarks.count(42), 0);
    values.set(bookmarkKey, JSON.stringify({ 42: record(4, 2, 7) }));
    await bookmarks.refresh();
    assert.deepEqual(changes.at(-1), [2, 7]);
    const writes = [bookmarks.toggle(42, 4, 10), bookmarks.toggle(42, 6, 10)];
    assert.deepEqual([...bookmarks.getPages(42)], [2, 4, 6, 7], '排队期间即时显示');
    assert.ok((await Promise.all(writes)).every(result => result.ok));
    assert.deepEqual(JSON.parse(values.get(bookmarkKey))[42].pages, [2, 4, 6, 7]);
    const saved = values.get(bookmarkKey);
    const write = storage.setValue;
    storage.setValue = (key, value) => {
        if (key !== bookmarkKey) return write(key, value);
        if (gm4) throw Error('GM4 rejected');
        return false;
    };
    const failed = bookmarks.toggle(42, 7, 10);
    if (gm4) assert.ok(!bookmarks.has(42, 7), 'GM4 先预演撤销');
    assert.deepEqual(structuredClone(await failed), { ok: false, bookmarked: true, pages: [2, 4, 6, 7] });
    assert.ok(!(await bookmarks.clearGallery(42)).ok && !(await bookmarks.clearAll()).ok);
    assert.deepEqual(structuredClone(await bookmarks.importSnapshot({ 55: record(5, 3) })), { ok: false, mergedCount: 0 });
    assert.equal(values.get(bookmarkKey), saved);
    assert.deepEqual(structuredClone(bookmarks.exportSnapshot()), JSON.parse(saved));
    assert.deepEqual(errors, Array(4).fill(['storage_write_failed', 'error']));
    unsubscribe();
    const count = changes.length;
    await remote({ 42: record(6, 5) });
    assert.equal(changes.length, count);
    assert.ok(bookmarks.has(42, 5));
    console.log('[PASS]', gm4 ? 'GM4' : 'GM', '跨标签重读、排队合并、拒写回滚与取消订阅');
}

{
    const { bookmarks, storage, values, remote } = fixture(false);
    await bookmarks.init();
    await remote({ 42: record(1, 9) });
    const read = storage.getValue;
    let reads = 0;
    storage.getValue = (key, fallback) => {
        if (key === bookmarkKey && ++reads === 2) {
            values.set(key, JSON.stringify({ 42: { deletedAt: Date.now() + 1000 } }));
        }
        return read(key, fallback);
    };
    const removed = await bookmarks.toggle(42, 9, 10);
    assert.ok(!removed.bookmarked && !bookmarks.count(42), '写前复核遇到更新的删除，不能把取消变成添加');
    const write = storage.setValue;
    storage.setValue = (key, value) => {
        const next = JSON.parse(value);
        next[42].pages.push(8);
        return write(key, JSON.stringify(next));
    };
    const added = await bookmarks.toggle(42, 3, 10);
    assert.ok(added.ok && added.bookmarked);
    assert.deepEqual([...bookmarks.getPages(42)], [3, 8], '写后重放保留另一页的变更且不重复切换');
    console.log('[PASS] 写前删除与写后合并冲突');
}

{
    const { bookmarks, env, storage, remote } = fixture(false, true);
    await bookmarks.init();
    await remote({ 42: record(1, 7) });
    delete env.showToast;
    const read = storage.getValue;
    storage.getValue = (key, fallback) => {
        if (key === bookmarkKey) throw Error('temporarily unavailable');
        return read(key, fallback);
    };
    const attempts = await Promise.all([bookmarks.toggle(42, 3, 10), bookmarks.toggle(42, 4, 10)]);
    assert.ok(attempts.every(result => !result.ok));
    assert.deepEqual([...bookmarks.getPages(42)], [7], '连续读取失败不能恢复另一次尚未落盘的预演');
    storage.getValue = read;
    assert.ok(await bookmarks.refresh());
    assert.ok((await bookmarks.toggle(42, 3, 10)).ok);
    console.log('[PASS] GM4 连续读失败撤回预演与恢复后重试');
}

for (const mobile of [false, true]) {
    const { mode, env, bookmarks, remote, storage, timers } = fixture(mobile);
    const toasts = [];
    env.showToast = (message, options) => {
        const toast = env.document.createElement('div');
        toasts.push([message, options, toast]);
        return toast;
    };
    assert.ok(await mode.openGallery(entry));
    const { view } = mode;
    env.document.fullscreenElement = view.overlay;
    const checkToast = () => {
        const toast = toasts.at(-1)[2];
        assert.equal(toast, view.bookmarkToast);
        assert.equal(toast.parentElement, env.document.fullscreenElement);
        assert.equal(toast.role, 'status');
        assert.ok(toast.classList.contains('nh-reading-bookmark-toast'));
        assert.equal(view.overlay.children.filter(node => node.classList.contains('nh-reading-bookmark-toast')).length, 1);
    };
    const panel = view.thumbnails;
    const dock = view.bookmarkButton;
    const press = (key, props = {}) => {
        let consumed = false;
        env.document.fire('keydown', view.overlay, { key, preventDefault() { consumed = true; }, ...props });
        return consumed;
    };
    assert.ok(!dock.hidden && dock['aria-pressed'] === 'false');
    for (const option of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey', 'isComposing']) {
        assert.ok(!press('b', { [option]: true }));
    }
    assert.ok(!press('b', { keyCode: 229 }));
    assert.ok(!press('b', { target: { closest: selector => selector.includes('input') } }));
    assert.ok(!press('b', { target: { isContentEditable: true } }));
    env.document.getElementById = id => id === 'nh-settings-overlay' ? {} : null;
    assert.ok(!press('b'));
    env.document.getElementById = () => null;
    mode.setAdjustmentsVisible(true);
    press('b');
    mode.setAdjustmentsVisible(false);
    view.setFailuresVisible(true);
    press('b');
    view.setFailuresVisible(false);
    mode.openThumbnails();
    press('b');
    mode.closeThumbnails();
    assert.ok(press('b', { repeat: true }));
    await tick();
    assert.ok(!bookmarks.count(42) && !toasts.length);
    assert.ok(press('B'));
    await tick();
    assert.ok(bookmarks.has(42, 250) && dock['aria-pressed'] === 'true');
    assert.equal(toasts[0][0], mobile ? 'Bookmarked page 250' : '已收藏第 250 页');
    checkToast();
    if (!mobile) {
        const segment = view.segmentFor(246);
        assert.equal(segment, view.segmentFor(250));
        assert.ok(segment.classList.contains('is-bookmarked') && !view.segmentFor(251).classList.contains('is-bookmarked'));
        view.updateScrollbarItem(247, 'error');
        assert.ok(segment.classList.contains('is-error') && segment.classList.contains('is-bookmarked'));
        assert.equal(segment.dataset.state, 'error');
        view.updateScrollbarItem(247, 'loaded');
        assert.ok(!segment.classList.contains('is-error') && segment.classList.contains('is-bookmarked'));
    }
    mode.scrollToPage(251);
    assert.equal(dock['aria-pressed'], 'false');
    mode.scrollToPage(250);
    assert.equal(dock['aria-pressed'], 'true');
    dock.fire('click');
    await tick();
    assert.ok(!bookmarks.has(42, 250) && dock['aria-pressed'] === 'false');
    assert.equal(toasts[1][0], mobile ? 'Removed bookmark for page 250' : '已取消第 250 页书签');
    const write = storage.setValue;
    storage.setValue = () => false;
    press('b');
    await tick();
    storage.setValue = write;
    assert.equal(toasts.length, 3);
    assert.equal(toasts[2][1].type, 'error');
    checkToast();
    assert.equal(dock['aria-pressed'], 'false');
    await remote({ 42: record(1, ...sequence(50)) });
    await mode.toggleBookmark();
    assert.equal(toasts.length, 4);
    assert.match(toasts[3][0], /50/);
    checkToast();
    assert.equal(bookmarks.count(42), 50);
    await remote({});
    delete env.document.fullscreenElement;
    console.log('[PASS]', mobile ? 'mobile' : 'desktop', '全屏书签成功、写失败及 50 页上限均在阅读器中显示单条提示');
    console.log('[PASS]', mobile ? 'mobile' : 'desktop', 'B 键隔离、书签按钮、翻页同步、失败提示与分段红标优先');

    view.scrollContainer.scrollTop += 375;
    mode.openThumbnails();
    const select = filter => {
        panel.filters[filter].fire('click');
        assert.equal(panel.filter, filter);
        for (const [name, pill] of Object.entries(panel.filters)) assert.equal(pill['aria-pressed'], String(name === filter));
    };
    const visible = () => panel.grid.children.map(card => Number(card.dataset.page));
    assert.ok(panel.cards.has(250) && panel.filter === 'all');
    press('Tab');
    assert.equal(env.document.activeElement, panel.filters.all);
    press('Tab');
    assert.equal(env.document.activeElement, panel.filters.bookmarked);
    select('bookmarked');
    assert.ok(!panel.empty.hidden && !panel.cards.size && !panel.running.size);
    assert.equal(panel.empty.textContent, mobile ? 'No bookmarks yet' : '还没有书签');
    select('failed');
    assert.equal(panel.empty.textContent, mobile ? 'No failed pages' : '没有加载失败的页面');
    view.updateScrollbarItem(419, 'error');
    view.updateScrollbarItem(9, 'error');
    assert.deepEqual(visible(), [9, 419]);
    await remote({ 42: record(15, 419, 250, 3, 600, 419) });
    assert.equal(dock['aria-pressed'], 'true');
    assert.equal(panel.filters.bookmarked.textContent, mobile ? '★ Bookmarks (3)' : '★ 书签 (3)');
    assert.equal(panel.filters.failed.textContent, mobile ? '⚠ Failed (2)' : '⚠ 失败 (2)');
    const both = panel.cards.get(419).button;
    assert.ok(both.classList.contains('is-error') && both.classList.contains('is-bookmarked'));
    assert.match(both['aria-label'], mobile ? /failed.*Bookmarked/ : /失败.*书签/);
    if (!mobile) assert.ok(view.segmentFor(419).classList.contains('is-bookmarked'));
    view.updateScrollbarItem(9, 'loaded');
    assert.deepEqual(visible(), [419]);
    view.updateScrollbarItem(419, 'loaded');
    assert.ok(!panel.empty.hidden && !panel.cards.size);
    select('bookmarked');
    assert.deepEqual(visible(), [3, 250, 419]);
    assert.equal(panel.grid.style.height, panel.stride + 'px');
    assert.equal(panel.cards.get(250).button['aria-current'], 'page');
    select('all');
    assert.ok(panel.cards.has(249) && panel.cards.get(250).button.classList.contains('is-bookmarked'));
    select('bookmarked');
    await remote({ 42: record(16, ...sequence(50).map(n => n * 10)) });
    assert.ok(panel.cards.size < 50 && visible().every(page => page % 10 === 0));
    assert.equal(parseInt(panel.grid.style.height), Math.ceil(50 / panel.columns) * panel.stride);
    press('End');
    assert.equal(env.document.activeElement.dataset.page, '500');
    press('ArrowLeft');
    assert.equal(env.document.activeElement.dataset.page, '490');
    assert.ok(panel.empty.hidden && mode.currentPage === 250 && !mode.jumpStack.length);
    panel.panel.fire('click', panel.cards.get(490).button);
    assert.equal(mode.currentPage, 490);
    assert.ok(!panel.isOpen && panel.filter === 'all' && !view.jumpBack.inert && !panel.running.size);
    assert.equal(mode.jumpStack[0].page, 250);
    assert.equal(mode.jumpStack[0].ratioWithinPage, 0.375);
    view.returnButton.fire('click');
    assert.equal(view.scrollContainer.scrollTop, 249375);
    mode.openThumbnails();
    assert.equal(panel.filters.all['aria-pressed'], 'true');
    assert.ok(panel.cards.has(249) && panel.cards.has(250));
    view.updateScrollbarItem(251, 'error');
    select('failed');
    panel.panel.fire('click', panel.cards.get(251).button);
    assert.ok(mode.currentPage === 251 && !view.jumpBack.inert && mode.jumpStack[0].page === 250);
    assert.ok(press('Backspace'));
    assert.equal(view.scrollContainer.scrollTop, 249375);
    assert.ok(press('g') && panel.isOpen);
    select('bookmarked');
    mode.close();
    const previous = view.bookmarks;
    await remote({ 43: record(17, 16) });
    assert.equal(view.bookmarks, previous, '退出后旧视图不再接收更新');
    env.GalleryMeta.get = async id => ({ ...meta, galleryId: id });
    assert.ok(await mode.openGallery({ ...entry, galleryId: 43 }));
    mode.openThumbnails();
    assert.equal(mode.view.thumbnails.filter, 'all');
    assert.deepEqual([...mode.view.bookmarks], [16]);
    mode.close();
    assert.equal(timers.size, 0);
    console.log('[PASS]', mobile ? 'mobile' : 'desktop', '筛选、空态、跨页同步、虚拟列表键盘、真实页码跳转返回与换本清理');
}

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
    env.document.querySelectorAll = selector => selector.includes('[aria-modal="true"]')
        ? [view.overlay, panel.panel] : [];
    mode.setAdjustmentsVisible(true);
    mode.openThumbnails();
    mode.handleKeydown({ key: 'End', preventDefault() {} });
    assert.ok(panel.cards.has(500) && mode.currentPage === 200);
    const closeLayer = () => mobile ? mode.closeWatcher.onclose() : escape(mode);
    closeLayer();
    assert.ok(mode.isOpen() && !panel.isOpen && !view.adjustmentsNode.hidden);
    closeLayer();
    assert.ok(mode.isOpen() && view.adjustmentsNode.hidden);
    view.setFailuresVisible(true);
    closeLayer();
    assert.ok(mode.isOpen() && view.failurePanel.hidden);
    assert.equal(disposed, 0);
    closeLayer();
    assert.ok(!mode.isOpen() && !locks.size && !mode.jumpStack.length && !timers.size);
    mode.close();
    assert.equal(disposed, 1);
    console.log('[PASS]', mobile ? 'CloseWatcher' : 'Esc', '分层关闭、滑块/输入框/状态条、取消、连续返回、十条上限、淡出和退出清理');
}

{
    const { mode, env, opens, warnings, locks } = fixture(false);
    assert.equal(await mode.openGallery({ galleryId: 42 }), false);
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
    assert.deepEqual(await Promise.all([first, second]), [false, false]);
    assert.ok(mode.pendingOpen && !mode.isOpen() && !opens.length);
    env.location.href += '?next';
    pending[2](meta);
    assert.equal(await third, false);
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
// 无浏览器时也检查真实 DOM 夹具拼接后的顶层声明。
new vm.Script(domSource(), { filename: 'reader-thumbnails.dom.js' });
function installFixture(data) {
    const pixel = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
    const values = new Map();
    Object.assign(window, {
        GM_getValue: (key, fallback) => values.get(key) ?? fallback,
        GM_setValue: (key, value) => values.set(key, value),
        Config: { get() {}, flush() {} }, READING_MODE_BASE_WIDTH: 1360, LANG_IDS: {},
        Styles: { ensureFeatureStyles() {} }, CDN: { ensure() {} },
        GalleryMeta: { get: async () => data },
        getGalleryNodes: () => [], isGalleryDetailRoute: () => false,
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
        await page.keyboard.press('b');
        await page.locator('.nh-reading-bookmark[aria-pressed="true"]').waitFor();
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
                    bookmark: nav.contains(mode.view.bookmarkButton) && mode.view.bookmarkButton.offsetHeight >= 42,
                    rows: nav.getBoundingClientRect().bottom <= mode.view.actions.getBoundingClientRect().top ? 2 : 1
                };
            });
            assert.ok(dims.fits && dims.extra && dims.bookmark && dims.seek > 50, JSON.stringify({ width, height, dims }));
            assert.equal(dims.rows, width <= 720 && height > 460 ? 2 : 1);
            assert.equal(dims.height, height <= 460 ? 52 : dims.rows === 2 ? 111 : 58);
            await page.locator('.nh-reading-thumbnails').click();
            const panel = page.locator('#nh-reading-thumbnails');
            await panel.locator('img:not([hidden])').first().waitFor();
            const result = await page.evaluate(() => {
                const view = window.mode.view;
                const { grid, scroller } = view.thumbnails;
                const current = grid.querySelector('[aria-current]');
                const box = current.getBoundingClientRect();
                const visible = scroller.getBoundingClientRect();
                const sheet = document.querySelector('.nh-reading-thumb-sheet');
                const header = document.querySelector('.nh-reading-thumb-header');
                const segment = view.segmentFor(250);
                const gold = segment && getComputedStyle(segment).boxShadow;
                view.updateScrollbarItem(250, 'error');
                const red = getComputedStyle(current, '::after').backgroundColor;
                const star = getComputedStyle(current, '::before').color;
                const rail = segment && {
                    width: view.scrollbarTrack.offsetWidth, gold,
                    error: getComputedStyle(segment).backgroundColor, shadow: getComputedStyle(segment).boxShadow
                };
                view.updateScrollbarItem(250, 'loaded');
                return { red, star, rail, page: current.dataset.page, cells: grid.childElementCount,
                    fits: header.scrollWidth <= header.clientWidth + 1 && sheet.getBoundingClientRect().top >= 0,
                    visible: box.top >= visible.top && box.bottom <= visible.bottom,
                    height: scroller.scrollHeight, focus: document.activeElement === current };
            });
            assert.equal(result.page, '250');
            assert.equal(result.red, 'rgb(255, 64, 64)');
            assert.equal(result.star, 'rgb(245, 185, 66)');
            if (width > 720 && height > 460) {
                assert.match(result.rail.gold, /245, 185, 66/);
                assert.equal(result.rail.width, 8);
                assert.equal(result.rail.error, 'rgb(239, 68, 68)');
                assert.equal(result.rail.shadow, 'none');
            }
            assert.ok(result.fits && result.visible && result.focus && result.cells <= (dims.rows === 2 || height <= 460 ? 20 : 40),
                JSON.stringify(result));
            await panel.locator('[data-filter="bookmarked"]').click();
            assert.equal(await panel.locator('.nh-reading-thumb-card').count(), 1);
            assert.equal(await panel.locator('.nh-reading-thumb-card').getAttribute('data-page'), '250');
            await panel.locator('[data-filter="failed"]').click();
            assert.ok(await panel.locator('.nh-reading-thumb-empty').isVisible());
            assert.equal(await panel.locator('.nh-reading-thumb-card').count(), 0);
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
        await page.keyboard.press('b');
        await page.locator('.nh-reading-return').click();
        assert.equal(await page.evaluate(() => window.mode.scrollContainer.scrollTop), before);
        await page.evaluate(() => window.mode.showTools());
        await page.locator('.nh-reading-thumbnails').click();
        await page.locator('[data-filter="bookmarked"]').click();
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
