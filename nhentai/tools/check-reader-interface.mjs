import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';

// 无需网络或真实 GM 存储，读取与构建相同的模块。
const store = new Map();
const context = vm.createContext({
    window: { addEventListener() {} },
    GM_getValue: (key, fallback) => store.get(key) ?? fallback,
    GM_setValue: (key, value) => store.set(key, value)
});
for (const module of ['gm-compat', 'reader-policy', 'config-foundation', 'reader-progress', 'settings-modal', 'dom-utils']) {
    const file = `src/modules/${module}.js`;
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
}
const { Config, ReadingModeStorage, findReadingPage } =
    vm.runInContext('({Config, ReadingModeStorage, findReadingPage})', context);

function load(raw, migrated = false) {
    store.clear();
    store.set('user_settings', JSON.stringify(raw));
    if (migrated) store.set('nh_reading_mode_layout_preset_v2', true);
    Config.load();
    return Config.settings;
}

assert.equal(load({ readingModeImageMaxWidth: 680 }).readingModeImageScalePercent, 50);
assert.equal(load({ readingModeImageScalePercent: 125 }).readingModeImageScalePercent, 125);
assert.equal(load({ readingModeImageMaxWidth: 1120, readingModeImageGap: 18 }).readingModeImageGap, 10);
assert.equal(load({ readingModeImageGap: 18 }, true).readingModeImageGap, 18);
assert.equal(load({ readingModeImageGap: 0 }).readingModeImageGap, 0);
assert.equal(load({ readingModeImageScalePercent: 999 }).readingModeImageScalePercent, 160);
assert.equal(load({ readingModeAutoScrollSpeed: -1 }).readingModeAutoScrollSpeed, 10);
assert.equal(load(null).readingModeFitMode, 'width');
assert.equal(load({ settingsLanguage: 'en' }).settingsLanguage, 'en');

const { readingPreloadCount, nearbyReadingOffsets, exportableSettings, pickImportedSettings } =
    vm.runInContext('({readingPreloadCount, nearbyReadingOffsets, exportableSettings, pickImportedSettings})', context);
for (const [raw, expected] of [[undefined,null],[null,null],['',null],['  ',null],[false,null],['bad',null],
    [-1,0],['0',0],[0,0],[1,1],[14.6,15],[15,15],[99,15]]) {
    const value = load({readingModePreloadAhead: raw}).readingModePreloadAhead;
    assert.equal(value, expected);
    for (const mobile of [false,true]) {
        const count = expected ?? (mobile ? 2 : 3);
        assert.equal(readingPreloadCount(mobile,value),count);
        const offsets = [...nearbyReadingOffsets(mobile,value)];
        assert.deepEqual(offsets.filter(n=>n>=0),Array.from({length:count+1},(_,i)=>i));
        assert.equal(offsets.includes(-1),count>0);
    }
    assert.equal(pickImportedSettings(JSON.parse(JSON.stringify(exportableSettings()))).readingModePreloadAhead,expected);
}
for (const [raw, expected] of [[0,40],[40,40],[42,40],[43,45],[97,95],[100,100],[101,100],['',90],[null,90]]) {
    assert.equal(load({readingModeScrollStepPercent: raw}).readingModeScrollStepPercent,expected);
}
for (const [raw, expected] of [[-1,0],[0,0],['',0],[null,0],['2',2],[6,6],[7,6]]) {
    assert.equal(load({readingModeImageConcurrency:raw}).readingModeImageConcurrency,expected);
}
assert.equal(load({readingModeBackground:'__proto__'}).readingModeBackground,'dark');
assert.equal(load({readingModeShowCornerPage:'true'}).readingModeShowCornerPage,false);

const key = 'nh_reading_mode_progress_v1';
store.set(key, JSON.stringify({ 123: { page: 7, total: 9, updatedAt: 10 } }));
assert.equal(ReadingModeStorage.get('123').page, 7);
assert.equal(ReadingModeStorage.merge({ 123: { page: 1, updatedAt: 2 } }), 0);
assert.equal(ReadingModeStorage.merge({ 123: { page: 8, updatedAt: 11 } }), 1);
assert.equal(ReadingModeStorage.merge({ 124: { page: 1.5 } }), 0);
assert.equal(ReadingModeStorage.get('123').page, 8);
assert.equal(ReadingModeStorage.merge(Object.fromEntries(Array.from({ length: 210 },
    (_, i) => [1000 + i, { page: 2, updatedAt: i + 100 }]))), 210);
assert.equal(Object.keys(ReadingModeStorage.readAll()).length, 200);
assert.equal(ReadingModeStorage.get('123'), null);

const pages = [
    { offsetTop: 0, offsetHeight: 1500 },
    { offsetTop: 1510, offsetHeight: 200 },
    { offsetTop: 1720, offsetHeight: 900 }
];
for (const [position, page] of [[0, 1], [1050, 1], [1460, 2], [1510, 2], [1650, 3], [1820, 3]]) {
    assert.equal(findReadingPage(pages, position, 800, 2620), page);
}
assert.equal(findReadingPage(pages.slice(0, 1), 0, 900, 900), 1);

const readerSource = ['reader-policy', 'reader-view', 'reader-images', 'reading-mode']
    .map(name => fs.readFileSync('src/modules/' + name + '.js', 'utf8')).join('\n');

function queryDialogs(dialogs, selector, supportsModal = true) {
    if (selector === 'dialog:modal' && !supportsModal) throw new SyntaxError('unsupported :modal');
    const selectors = selector.split(/,\s*/);
    return dialogs.filter(dialog => (dialog.ariaModal && selectors.includes('[aria-modal="true"]'))
        || (dialog.open && (selectors.includes('dialog[open]') || (dialog.modal && selectors.includes('dialog:modal'))
            || selectors.includes('#' + dialog.id + '[open]'))));
}

// 通过真实打开、翻页、定时保存和退出路径提交给 ReadingModeStorage，仅替换视图和时钟。
{
    let now = 900, timer;
    const submissions = [];
    const save = ReadingModeStorage.set;
    ReadingModeStorage.set = function (id, record, preserve) {
        submissions.push({ id, ...record, preserve });
        return save.call(this, id, record, preserve);
    };
    const root = { classList: { remove() {} }, contains: () => true };
    const children = Array.from({ length: 10 }, (_, i) => ({
        offsetTop: i * 500, offsetHeight: 500, dataset: { pageNumber: String(i + 1) }
    }));
    Object.assign(context, {
        Date: { now: () => now }, crypto, location: { href: '/g/42/' }, window: new EventTarget(),
        document: Object.assign(new EventTarget(), { body: root, documentElement: root, getElementById: () => null }),
        getCurrentGalleryIdFromLocation: () => '42', queryAll: () => [], getGalleryNodes: () => [],
        Styles: { ensureFeatureStyles() {} }, CDN: { ensure() {} }, GalleryMeta: { get: () => ({ pages: children }) },
        ResizeObserver: class { observe() {} disconnect() {} },
        setTimeout(callback, ms) {
            assert.equal(ms, 120);
            timer = { callback, due: now + ms };
            return timer;
        },
        clearTimeout(id) { if (timer === id) timer = null; },
        console, getUIText: key => key, showToast: assert.fail
    });
    Object.assign(vm.runInContext('OverlayScrollLock', context), { acquire() {}, ensurePosition() {}, release() {} });
    const mode = vm.runInContext(fs.readFileSync('src/modules/reading-mode.js', 'utf8') + '\nReadingMode', context);
    Object.assign(mode, {
        buildOverlay() {
            this.view = {
                overlay: { remove() {}, contains: () => false }, adjustmentsNode: { hidden: true },
                pagesRoot: { children }, updateActiveScrollbarItem() {},
                scrollContainer: { clientHeight: 400, scrollHeight: 5000, scrollTo({ top }) { this.scrollTop = top; } }
            };
            this.images = { setupLazyObserver() {}, primeNearbyImages() {}, dispose() {} };
        },
        updateEntryButtonText() {}, updateStatus() {}, updateScrollbarThumb() {}, showTools() {}
    });
    store.set(key, JSON.stringify({ 42: { page: 4, total: 10, updatedAt: 800 } }));
    assert.equal(await mode.open(), true);
    assert.equal(mode.currentPage, 4);
    assert.equal(timer, null);
    now = 1000;
    mode.scrollContainer.scrollTop = children[4].offsetTop;
    mode.syncCurrentPage();
    assert.equal(mode.currentPage, 5);
    assert.equal(timer.due, 1120);
    now = 1080;
    const deleted = JSON.stringify({ 42: { deletedAt: now } });
    store.set(key, deleted); // 另一标签页已经删除。
    now = timer.due;
    timer.callback();
    assert.deepEqual(submissions, [{ id: '42', page: 5, total: 10, updatedAt: 1000, preserve: false }]);
    assert.equal(store.get(key), deleted);
    now = 1200;
    mode.scrollToPage(5);
    mode.close();
    assert.deepEqual(submissions[1], submissions[0], '同页定位、退出都不能刷新翻页时刻');
    assert.equal(store.get(key), deleted);
    assert.equal(timer, null);
    console.log('[PASS] 4→5 翻页于 1000，1080 删除，1120 防抖保存及退出均保留墓碑');

    now = 1300;
    const entry = { galleryId: '43', source: 'library', startPage: 7 };
    assert.equal(await mode.openGallery(entry), true);
    assert.equal(mode.openedAt, 1300);
    assert.equal(mode.lastPageChangeAt, mode.openedAt);
    // 单条墓碑已被后续删除挤出时，存储层需要用打开时间与删除下界比较。
    now = 1400;
    await ReadingModeStorage.erase(['43']);
    now = 1500;
    await ReadingModeStorage.erase(Array.from({ length: 201 }, (_, i) => String(1000 + i)));
    now = 2000;
    mode.close();
    assert.deepEqual(submissions.at(-1), { id: '43', page: 7, total: 10, updatedAt: 1300, preserve: true });
    assert.equal(await mode.openGallery(entry), true);
    now = 2100;
    mode.scrollToPage(8);
    assert.equal(mode.lastPageChangeAt, now);
    now = 2200;
    mode.scrollToPage(7);
    now = 2300;
    mode.close();
    assert.deepEqual(submissions.at(-1), { id: '43', page: 7, total: 10, updatedAt: 2200, preserve: false });
    ReadingModeStorage.set = save;
    console.log('[PASS] 未翻页退出保留打开时刻，跳回起始页使用最后一次真实翻页时刻');

    const host = { id: 'host', open: true, modal: false };
    let dialogs = [host];
    context.queryAll = (_, selector) => queryDialogs(dialogs, selector);
    context.document.getElementById = id => dialogs.find(dialog => dialog.id === id);
    mode.getFitMode = () => 'height';
    const keydown = key => {
        const event = Object.assign(new Event('keydown', { cancelable: true }), { key });
        context.document.dispatchEvent(event);
        return event.defaultPrevented;
    };
    assert.equal(await mode.open(), true, '宿主非模态 dialog 不应阻止打开');
    assert.ok(keydown('ArrowRight'));
    assert.equal(mode.currentPage, 2);
    host.modal = true;
    assert.ok(!keydown('Escape') && mode.isOpen());
    host.modal = false;
    assert.ok(keydown('Escape') && !mode.isOpen());
    host.modal = true;
    assert.equal(await mode.open(), false);
    assert.ok(!mode.isOpen() && !mode.pendingOpen);
    console.log('[PASS] 宿主非模态 dialog 允许打开、翻页和 Esc 退出，真正的模态 dialog 优先');

    context.PreviewModal = { isSessionCurrent: () => true };
    for (const [source, id] of [['library', 'nh-library-overlay'], ['preview', 'nh-preview-modal']]) {
        const launch = { id, open: true, modal: true };
        const options = { ...entry, source };
        for (const blockers of [[launch, host], [launch, { id: 'nh-settings-modal', ariaModal: true }], [{ ...launch }]]) {
            dialogs = [launch];
            const opening = mode.openGallery(options);
            dialogs = blockers;
            assert.equal(await opening, false);
            assert.ok(!mode.isOpen() && !mode.pendingOpen && !mode.sessionId);
        }
        dialogs = [launch];
        assert.equal(await mode.openGallery(options), true);
        assert.ok(!keydown('Escape') && mode.isOpen());
        dialogs = [];
        assert.ok(keydown('Escape') && !mode.isOpen());
    }
    console.log('[PASS] 灯箱和阅读中心仅放行原交接节点，新增模态弹窗或同 ID 替换均中止打开');

    vm.runInContext(fs.readFileSync('src/modules/detail-blacklist.js', 'utf8'), context);
    context.queryOne = () => null;
    const setLocation = path => {
        context.window.location = context.location = new URL(path, 'https://offline.invalid');
    };
    const navigate = path => {
        setLocation(path);
        mode.refresh();
    };
    const openGallery = mode.openGallery.bind(mode);
    const attempts = [];
    mode.openGallery = options => {
        const result = openGallery(options);
        attempts.push(result);
        return result;
    };
    load({ enableReadingMode: false, readingModeAutoEnter: true });
    navigate('/g/100/');
    Config.set('enableReadingMode', true);
    mode.refresh();
    for (const path of ['/', '/g/111/1/', '/search/?q=test', '/user/favorites', '/user/settings']) navigate(path);
    assert.equal(attempts.length, 0);
    store.set(key, JSON.stringify({ 111: { page: 4, total: 10, updatedAt: now } }));
    navigate('/g/111/');
    mode.mountGalleryDetail();
    assert.equal(await attempts[0], true);
    assert.equal(mode.currentPage, 4);
    assert.ok(keydown('Escape'));
    navigate('/g/111/?view=tags#comments');
    mode.refresh();
    assert.equal(attempts.length, 1);
    navigate('/g/222/');
    assert.equal(await attempts[1], true);
    navigate('/g/111/');
    assert.equal(await attempts[2], true);
    mode.close();
    navigate('/');
    navigate('/g/111/');
    assert.equal(await attempts[3], true);
    setLocation('/g/111/1/');
    mode.unmountGalleryDetail();
    assert.ok(!mode.isOpen() && !mode.detailVisit);
    console.log('[PASS] 自动进入仅限详情，恢复进度，同页只触发一次，换本和返回时重新进入');

    const nonModal = { open: true, modal: false };
    const ariaHidden = { ...nonModal, ariaHidden: 'true',
        closest(selector) { return selector.includes('[aria-hidden="true"]') ? this : null; } };
    for (const blocker of [host, nonModal, ariaHidden, { ariaModal: true }, ...['nh-settings-overlay', 'nh-library-overlay',
        'nh-preview-modal', 'nh-shortcuts-modal'].map(id => ({ id, open: true }))]) {
        navigate('/');
        dialogs = [blocker];
        navigate('/g/111/');
        dialogs = [];
        mode.refresh();
        mode.unmountGalleryDetail();
        assert.equal(attempts.length, 4, '弹窗阻止本次自动进入 ' + JSON.stringify(blocker));
    }
    navigate('/');
    const lock = vm.runInContext('OverlayScrollLock', context);
    lock.isLocked = () => true;
    navigate('/g/111/');
    lock.isLocked = () => false;
    mode.refresh();
    assert.equal(attempts.length, 4);
    console.log('[PASS] 设置、阅读中心、灯箱、快捷键、宿主模态框和独立滚动锁均阻止本次自动进入');

    context.window.getComputedStyle = node => node.style;
    for (const hidden of [{ hidden: true }, { style: { display: 'none' } }, { style: { visibility: 'hidden' } },
        { style: { visibility: 'collapse' } }, { parentElement: { hidden: true } },
        { parentElement: { style: { display: 'none' } } }]) {
        dialogs = [{ ...nonModal, ...hidden }];
        assert.equal(mode.canAutoEnter(), true, '隐藏的非模态 dialog 不应阻止自动进入');
    }
    dialogs = [{ ...ariaHidden, ariaModal: true }];
    assert.equal(mode.hasBlockingModalAboveReader(), false, '手动打开仍沿用 ARIA 模态框规则');
    assert.equal(mode.canAutoEnter(), false, 'aria-hidden 不会隐藏屏幕上可见的 dialog');
    dialogs = [];
    console.log('[PASS] 可见 dialog 即使 aria-hidden 也阻止自动进入，视觉隐藏和手动打开规则不变');

    const pending = [];
    context.GalleryMeta.get = () => new Promise(resolve => pending.push(resolve));
    const start = async path => {
        navigate(path);
        await Promise.resolve();
        assert.equal(pending.length, 1);
        return pending.shift();
    };
    const stale = await start('/g/333/');
    navigate('/');
    const fresh = await start('/g/333/');
    stale({ pages: children });
    assert.equal(await attempts[4], false);
    assert.ok(!mode.overlay && mode.pendingOpen);
    lock.isLocked = () => true;
    fresh({ pages: children });
    assert.equal(await attempts[5], false);
    lock.isLocked = () => false;
    mode.refresh();
    assert.ok(!mode.overlay && !mode.pendingOpen);
    assert.equal(attempts.length, 6);
    console.log('[PASS] 快速往返不接管旧请求，加载期间新增的滚动锁阻止自动打开');

    let failures = 0;
    context.showToast = message => {
        assert.equal(message, 'reading_mode_open_failed');
        failures++;
    };
    const fail = await start('/g/404/');
    mode.refresh();
    fail(null);
    assert.equal(await attempts[6], false);
    mode.refresh();
    mode.mountGalleryDetail();
    assert.equal(attempts.length, 7);
    assert.equal(failures, 1);
    assert.ok(!mode.pendingOpen && !mode.overlay);
    console.log('[PASS] 详情元数据缺失只提示一次，重绘与重复挂载不重试');

    const finish = await start('/g/555/');
    dialogs = [nonModal];
    finish({ pages: children });
    assert.equal(await attempts[7], false);
    dialogs = [];
    mode.refresh();
    assert.equal(attempts.length, 8);
    assert.ok(!mode.pendingOpen && !mode.overlay);
    console.log('[PASS] 加载期间出现非模态 dialog 中止自动进入，关闭后不重试');

    const resolveGallery = await start('/g/222/');
    const opening = mode.pendingOpen;
    assert.equal(opening.galleryId, '222');
    mode.unmountGalleryDetail();
    mode.mountGalleryDetail();
    assert.equal(mode.pendingOpen, opening, '同页重挂载应保留原请求');
    resolveGallery({ pages: children });
    assert.equal(await attempts[8], true);
    assert.equal(mode.currentGalleryId, '222');
    assert.ok(mode.isOpen() && !mode.pendingOpen);
    const active = mode.overlay;
    mode.unmountGalleryDetail();
    assert.equal(mode.overlay, active, '同页卸载不应关闭正在阅读的作品');
    assert.deepEqual(getEventListeners(context.document, 'keydown'), [mode.keydownHandler]);
    assert.deepEqual(getEventListeners(context.window, 'popstate'), [mode.popstateHandler]);
    assert.equal(attempts.length, 9);
    assert.equal(pending.length, 0);
    setLocation('/g/333/');
    mode.unmountGalleryDetail();
    assert.ok(!mode.overlay && !mode.detailVisit);
    assert.equal(getEventListeners(context.document, 'keydown').length, 0);
    assert.equal(getEventListeners(context.window, 'popstate').length, 0);
    console.log('[PASS] 同页重挂载保留元数据请求，只打开一次，阅读中同页卸载保留会话，换本立即关闭');

    for (const path of ['/', '/g/333/', '/g/222/1/']) {
        const resolveOld = await start('/g/222/');
        const oldAttempt = attempts.at(-1);
        setLocation(path);
        mode.unmountGalleryDetail();
        assert.ok(!mode.pendingOpen && !mode.detailVisit, path);
        resolveOld({ pages: children });
        assert.equal(await oldAttempt, false);
        assert.ok(!mode.overlay);
    }
    console.log('[PASS] 离开详情到首页、其他作品或单页时，卸载立即取消加载并丢弃迟到结果');

    let confirmations = 0;
    context.getSettingsLanguage = () => 'zh';
    context.window.confirm = () => { confirmations++; return false; };
    context.GalleryBlocklist = { has: id => id === '901' };
    context.SiteBlacklist = { tagSet: new Set([42]), async ensureSynced() {} };
    for (const [id, tags] of [[901, []], [902, [{id:42}]]]) {
        const resolve = await start('/g/' + id + '/');
        resolve({ pages: children, tags });
        assert.equal(await attempts.at(-1), false);
        assert.ok(!mode.overlay && !mode.pendingOpen);
    }
    assert.equal(confirmations, 2);
    console.log('[PASS] 单本隐藏和账号屏蔽均在自动进入前请求确认，取消保留详情页');
}

{
    const frames = [];
    const saved = [];
    const makeNode = () => ({ dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} } });
    const { ReaderView, mode } = vm.runInNewContext(readerSource + '\n({ReaderView, mode: ReadingMode})', {
        document: { createElement: makeNode }, window: { matchMedia: () => ({ matches: false }) },
        requestAnimationFrame: fn => frames.push(fn), cancelAnimationFrame() {},
        ReadingModeStorage: { set: (id, record) => saved.push([id, record.page, record.total]) }
    });
    let reads = 0;
    const heights = Array(500).fill(300);
    heights[0] = 1100;
    heights[499] = 95;
    const children = heights.map((_, i) => ({
        get offsetHeight() { reads++; return heights[i]; },
        dataset: { pageNumber: String(i + 1) }
    }));
    const view = Object.assign(Object.create(ReaderView.prototype), {
        totalPages: 500, pagesRoot: { children }, scrollbarItems: new Map(), pageStates: new Map(),
        scrollbarTrack: { appendChild() {}, clientHeight: 600 }, scrollbarThumb: makeNode(),
        scrollbarRoot: makeNode(), scrollContainer: { clientHeight: 800, scrollHeight: 151000, scrollTop: 0 }
    });
    mode.view = view;
    view.syncScrollbarItems();
    assert.equal(view.scrollbarItems.size, 100);
    assert.equal(view.segmentFor(1).style.flexGrow, '2300');
    assert.equal(view.segmentFor(6).style.flexGrow, '1500');
    assert.equal(view.segmentFor(500).style.flexGrow, '1295');
    const initialReads = reads;
    for (let page = 1; page <= 500; page++) {
        view.updateScrollbarItem(page, 'loaded');
        view.updateActiveScrollbarItem(page);
        view.scrollContainer.scrollTop += 300;
        mode.updateScrollbarThumb();
    }
    assert.equal(reads, initialReads, '滚动和图片状态变化不重新测量高度');
    heights[0] = 100;
    view.measureScrollbarItems();
    assert.equal(view.segmentFor(1).style.flexGrow, '1300');
    heights.fill(0);
    view.measureScrollbarItems();
    assert.equal(view.segmentFor(1).style.flexGrow, '5');
    view.updateScrollbarItem(2, 'evicted');
    assert.equal(view.segmentFor(1).dataset.state, 'loaded');
    view.updateScrollbarItem(1, 'error');
    view.updateScrollbarItem(3, 'loading');
    assert.equal(view.segmentFor(1).dataset.state, 'error');
    console.log('[PASS] 500 页按实际高度分组、无布局回退、滚动不重测、回收保留浅灰且失败优先');

    // 短尾页在正文底部仍应该算作最后一页，收尾区再高也不影响阅读进度。
    const last = [
        { offsetTop: 0, offsetHeight: 1000 },
        { offsetTop: 1010, offsetHeight: 1200 },
        { offsetTop: 2220, offsetHeight: 100 }
    ].map((figure, i) => ({ ...figure, dataset: { pageNumber: String(i + 1), loadState: 'loaded' } }));
    view.pagesRoot = { children: last, offsetHeight: 2320 };
    const scroller = view.scrollContainer = { scrollTop: 1520, clientHeight: 800, scrollHeight: 2720 };
    Object.assign(mode, {
        currentGalleryId: '42', totalPages: 3, currentPage: 2, images: { primeNearbyImages() {} },
        updateStatus() {}, scheduleSaveProgress() {}, hideTools() {}, updateAutoScrollButton() {},
        getAutoScrollSpeed: () => 200
    });
    assert.equal(findReadingPage(last, 1520, 800, scroller.scrollHeight), 2, '对照含收尾区的错误边界');
    for (const top of [1520, 1600, 1920]) {
        scroller.scrollTop = top;
        mode.syncCurrentPage();
        assert.equal(mode.currentPage, 3);
        mode.persistProgress();
        assert.deepEqual(saved.at(-1), ['42', 3, 3]);
    }
    scroller.scrollTop = 1500;
    mode.syncCurrentPage();
    assert.equal(mode.currentPage, 2);
    mode.startAutoScroll();
    const frame = time => frames.shift()(time);
    frame(10);
    for (const [time, state] of [[100, 'wait'], [200, 'evicted'], [5000, 'loading']]) {
        last[1].dataset.loadState = state;
        frame(time);
        assert.equal(scroller.scrollTop, 1500);
        assert.ok(mode.autoScrolling);
    }
    last[1].dataset.loadState = 'loaded';
    frame(5020);
    assert.equal(scroller.scrollTop, 1504);
    frame(5120);
    assert.equal(scroller.scrollTop, 1520);
    assert.ok(!mode.autoScrolling && !frames.length);
    mode.syncCurrentPage();
    assert.equal(mode.currentPage, 3);
    console.log('[PASS] 短尾页定位、收尾区内保存、自动滚动等图后平滑恢复并停在正文底部');

    // 竖屏下最后一张短横页仅在屏幕底部，保存的负偏移在横屏中会跨越多页。
    const mixed = Array.from({ length: 500 }, (_, i) => ({
        offsetTop: i * 300, offsetHeight: i === 499 ? 100 : 300, dataset: { pageNumber: String(i + 1) }
    }));
    view.pagesRoot = { children: mixed, offsetHeight: 149800 };
    view.showJumpBack = () => {};
    view.totalPages = mode.totalPages = mode.currentPage = 500;
    Object.assign(scroller, { scrollTop: 149000, scrollHeight: 150050, scrollTo({ top }) { this.scrollTop = top; } });
    mode.jumpToPage(100);
    assert.equal(mode.jumpStack[0].ratioWithinPage, -7);
    scroller.clientHeight = 390;
    mixed[499].offsetHeight = 95;
    view.pagesRoot.offsetHeight = 149795;
    scroller.scrollHeight = 150045;
    assert.equal(findReadingPage(mixed, 149700 - 7 * 95, 390, 149795), 498);
    mode.returnFromJump();
    assert.equal(scroller.scrollTop, 149405);
    assert.equal(findReadingPage(mixed, scroller.scrollTop, 390, 149795), 500);
    mode.layoutScrollTop = null;
    mode.syncCurrentPage();
    assert.equal(mode.currentPage, 500);
    scroller.scrollTop = mixed[199].offsetTop - 100;
    mode.jumpToPage(350);
    mode.returnFromJump();
    assert.equal(scroller.scrollTop, mixed[199].offsetTop - 100, '仍在页码范围内的负偏移应精确恢复');
    console.log('[PASS] 横竖屏切换后按新视口恢复 500 页尾页、保留有效的页内偏移');
}

// 可选 --jsdom <本地模块目录>，离线挂载源码验证 DOM 结构、焦点和点击，不依赖打包产物。
const domFlag = process.argv.indexOf('--jsdom');
if (domFlag !== -1) {
    const { JSDOM } = createRequire(import.meta.url)(path.resolve(process.argv[domFlag + 1]));
    const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://offline.invalid/search/?q=test' });
    const { window } = dom;
    const { document } = window;
    const actions = [];
    const requests = new Map();
    let lang = 'zh';
    let detail = false;
    const env = {
        window, document, URL, getUIText: key => key, Config: { get: () => lang },
        AbortController: window.AbortController, setTimeout, clearTimeout,
        ImageLoader: {
            snapshot: () => ({ readerLimit: 2 }), setReaderLimit() {},
            subscribe(path) {
                const { promise, resolve } = Promise.withResolvers();
                requests.set(path, resolve);
                return { promise, cancel: () => resolve(null) };
            }
        },
        queryOne: (root, selector) => root.querySelector(selector),
        queryAll: (root, selector) => Array.from(root.querySelectorAll(selector)),
        isGalleryDetailRoute: () => detail, getCurrentGalleryIdFromLocation: () => detail ? '42' : '',
        location: { origin: window.location.origin, assign: url => actions.push(url) }
    };
    window.matchMedia = () => Object.assign(new window.EventTarget(), { matches: false });
    const mode = vm.runInNewContext(readerSource + '\nReadingMode', env);
    Object.assign(mode, {
        totalPages: 3, currentGalleryId: '42', scheduleToolsAutoHide() {}, applyOverlayPreferences() {},
        scrollToPage: n => actions.push(n), close: opts => actions.push(opts.fromNavigation)
    });
    mode.buildOverlay({ title: 'Test', pages: [1, 2, 3].map(n => ({ path: 'p' + n, width: 800, height: 1000 })) });
    const { view, images } = mode;
    mode.showTools();
    assert.equal(view.pagesRoot.nextElementSibling, view.endNode);
    assert.equal(view.endNode.parentElement, view.scrollContainer);
    assert.equal(view.endNode.querySelector('strong').textContent, '已读完');
    assert.ok(view.endFailures.hidden && view.failureButton.hidden && view.failurePanel.hidden);
    const figures = [...view.pagesRoot.children];
    const img = n => figures[n - 1].querySelector('img');
    const click = (action, root = view.overlay) => root.querySelector('[data-reader-action="' + action + '"]').click();
    for (const n of [3, 1, 2]) images.setImageState(img(n), 'error');
    assert.equal(view.failureButton.textContent, '3 页失败');
    assert.ok(!view.endFailures.hidden && !view.failureButton.hidden);
    assert.deepEqual([...view.failureList.children].map(row => row.dataset.page), ['1', '2', '3']);
    click('failures');
    assert.ok(!view.failurePanel.hidden && view.failurePanel.contains(document.activeElement));
    mode.requestClose();
    assert.ok(view.failurePanel.hidden && document.activeElement === view.failureButton);
    click('failures');
    click('retry', view.failureRows.get(2));
    assert.equal(img(2).dataset.loadState, 'loading');
    click('locate', view.failureRows.get(3));
    assert.equal(actions.pop(), 3);
    assert.equal(document.activeElement, figures[2].querySelector('.nh-reading-retry'));
    lang = 'en';
    click('retry-all', view.endNode);
    assert.ok(images.batch);
    assert.equal(view.failureButton.textContent, '3 failed');
    assert.ok(view.failureRows.get(1).querySelector('[data-reader-action="retry"]').disabled);
    assert.ok(view.retryButtons.every(button => button.textContent === 'Cancel retries'));
    mode.showTools();
    click('failures');
    click('retry-all', view.failurePanel);
    assert.ok(!images.batch);
    assert.equal(img(1).dataset.loadState, 'error');
    assert.equal(img(2).dataset.loadState, 'loading');
    figures[0].querySelector('.nh-reading-retry').click();
    click('retry', view.failureRows.get(3));
    for (const n of [1, 2, 3]) {
        requests.get('p' + n)('p' + n);
        await Promise.resolve();
        img(n).dispatchEvent(new window.Event('load'));
    }
    assert.equal(images.failures.size, 0);
    assert.ok(view.failureButton.hidden && view.endFailures.hidden && view.failurePanel.hidden);
    assert.equal(view.failureList.childElementCount, 0);
    assert.equal(view.pagesRoot.childElementCount, 3);
    for (const action of ['restart', 'list', 'detail', 'exit']) click(action);
    assert.deepEqual(actions, [1, false, true, '/g/42/', false]);
    detail = true;
    click('detail');
    click('list');
    assert.deepEqual(actions.slice(-3), [false, true, '/']);
    for (const [referrer, expected] of [
        ['https://example.org/search/', '/'], ['https://offline.invalid/g/1/', '/'],
        ['https://offline.invalid/search/?q=test', 'https://offline.invalid/search/?q=test']
    ]) {
        Object.defineProperty(document, 'referrer', { configurable: true, value: referrer });
        click('list');
        assert.equal(actions.at(-1), expected);
    }
    images.dispose();
    mode.unbindToolLayout();
    window.close();
    console.log('[PASS] 离线 DOM 验证浮层开关、焦点、双语、定位、单页/全部重试、取消及四个尾页操作');
}

// 控制时间以覆盖惯性刹停和长按边界，不依赖真实定时器的调度精度。
let now=10000;
const events=[];
const readerContext=vm.createContext({
    Date:{now:()=>now}, window:{}, document:{body:{contains:()=>true}, getElementById:()=>null},
    queryAll: () => [],
    setTimeout:(_,delay)=>{events.push(delay);return 1;}, clearTimeout(){}
});
vm.runInContext(fs.readFileSync('src/modules/dom-utils.js','utf8'), readerContext);
const reader=vm.runInContext(fs.readFileSync('src/modules/reading-mode.js','utf8')+'\nReadingMode',readerContext);
reader.view={
    overlay:{classList:{contains:()=>false}},scrollContainer:{scrollTop:0},
    adjustmentsNode:{hidden:true}
};
reader.setToolsVisible=visible=>events.push(visible);
const touch={pointerId:1,clientX:50,clientY:70,pointerType:'touch',target:{closest:()=>null}};
function tap(duration,delta=0,sinceScroll=1000) {
    reader.lastReaderScrollAt=now-sinceScroll;
    reader.handleReaderPointerDown(touch);
    now+=duration;
    reader.scrollContainer.scrollTop+=delta;
    reader.handleReaderPointerUp(touch);
}
tap(321);
tap(75,3);
tap(200,0,219);
assert.deepEqual(events,[]);
tap(320,2,220);
assert.deepEqual(events,[true,3500]);
reader.view.adjustmentsNode.hidden=false;
reader.hideTools();
assert.deepEqual(events,[true,3500]);
reader.view.adjustButtonNode={focus:()=>events.push('focus')};
reader.setAdjustmentsVisible=visible=>{reader.view.adjustmentsNode.hidden=!visible;};
reader.close=()=>events.push('close');
const escape={key:'Escape',preventDefault(){},stopImmediatePropagation(){}};
reader.handleKeydown(escape);
assert.deepEqual(events.slice(-2),['focus',3500]);
reader.handleKeydown(escape);
assert.equal(events.at(-1),'close');


readerContext.window.matchMedia = () => ({matches:true});
readerContext.Config = { get: () => 90 };
reader.view.fullscreenButtonNode = {hidden:false};
reader.toggleFullscreen = () => events.push('fullscreen');
reader.toggleAutoScroll = () => events.push('auto');
reader.getFitMode = () => 'height';
reader.scrollToPage = () => events.push('turn');
reader.scrollContainer.scrollTo = () => events.push('jump');
const press = (key, options, consumed) => {
    const actions = [];
    reader.handleKeydown({key, target:{}, ...options, preventDefault:()=>actions.push('prevent'),
        stopImmediatePropagation:()=>actions.push('stop')});
    assert.deepEqual(actions, consumed ? ['prevent','stop'] : [], key);
};
events.length = 0;
readerContext.document.getElementById = id => id === 'nh-settings-overlay' ? {} : null;
press('Escape',{},false);
press('ArrowRight',{},false);
assert.deepEqual(events, []);
readerContext.document.getElementById = () => null;
const externalDialog = {}, internalDialog = {};
reader.view.overlay.contains = node => node === internalDialog;
readerContext.queryAll = (root, selector) => {
    assert.equal(root, readerContext.document);
    assert.equal(selector, 'dialog:modal');
    return [internalDialog, externalDialog];
};
for (const key of ['Escape', 'ArrowDown', 'PageUp', 'A', 'F', 'Tab']) press(key, {}, false);
assert.deepEqual(events, []);
readerContext.queryAll = () => [internalDialog];
assert.equal(reader.hasBlockingModalAboveReader(), true, '阅读器内嵌的原生模态框也应阻止阅读按键');
reader.view.thumbnails = { panel: internalDialog, isOpen: false };
assert.equal(reader.hasBlockingModalAboveReader(), false, '仅放行阅读器自己的缩略图面板');
{
    let dialog;
    readerContext.queryAll = (_, selector) => queryDialogs([dialog], selector, false);
    for (const id of ['nh-settings-modal', 'nh-preview-modal', 'nh-reading-library', 'nh-library-overlay', 'nh-shortcuts-modal']) {
        dialog = { id, open: true };
        press('Escape', {}, false);
        press('ArrowRight', {}, false);
        assert.equal(reader.hasBlockingModalAboveReader(dialog), false, '交接只放行来源节点');
        assert.equal(reader.hasBlockingModalAboveReader({ ...dialog }), true, '同 ID 新弹窗仍须拦截');
        dialog.open = false;
        assert.equal(reader.hasBlockingModalAboveReader(), false);
    }
    dialog = { id: 'nh-settings-modal', ariaModal: true };
    for (const key of ['Escape', 'ArrowRight', 'Tab']) press(key, {}, false);
    assert.ok(reader.hasBlockingModalAboveReader(), '设置中的黑名单页签由同一个 ARIA 模态框拦截按键');
    dialog.hidden = true;
    const settings = { getClientRects: () => [1] };
    readerContext.document.getElementById = id => id === 'nh-settings-modal' ? settings : null;
    press('Escape', {}, false);
    assert.deepEqual(events, []);
    settings.hidden = true;
    dialog = { id: 'host', open: true };
    press('ArrowRight', {}, true);
    press('Escape', {}, true);
    assert.deepEqual(events, ['turn', 'close']);
    events.length = 0;
    readerContext.document.getElementById = () => null;
}
readerContext.queryAll = () => [];
console.log('[PASS] 不支持 :modal 时自有弹窗和可见设置面板优先处理 Esc，宿主非模态 dialog 不拦截');
{
    const input = { closest: s => s.includes('input') };
    const button = { closest: s => s === 'button', getClientRects: () => [1], focus() { this.focused = true; } };
    const controls = [button, input];
    reader.view.failurePanel = { hidden: true };
    for (const panel of [reader.view.failurePanel, reader.view.adjustmentsNode]) {
        panel.hidden = false;
        panel.contains = node => controls.includes(node);
        for (const key of ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','PageUp','PageDown','Home','End','a','A','F','f',' ',
            'j','k','b','g','Backspace','+','-','0','r']) {
            press(key, {}, true);
            press(key, { target: { closest: s => s === 'button' } }, true);
        }
        press(' ', { shiftKey: true }, true);
        press('Space', {}, true);
        press('Enter', {}, true);
        press('Enter', { target: button }, false);
        press(' ', { target: button }, false);
        for (const key of ['ArrowDown', 'End', 'a']) press(key, { target: input }, false);
        const dock = { closest: selector => selector.includes('input') };
        reader.view.toolPageInputNode = dock;
        assert.ok(!panel.contains(dock));
        for (const editor of [dock, { closest: selector => selector.includes('textarea') },
            { isContentEditable: true }, { closest: selector => selector.includes('plaintext-only') }]) {
            for (const key of ['0', 'Backspace', 'b', 'g', 'r', 'a', 'f', '+', '-', 'ArrowDown', 'Home', 'Enter']) {
                press(key, { target: editor }, false);
                press(key, { target: button, composedPath: () => [editor, button] }, false);
                readerContext.document.activeElement = editor;
                press(key, { target: button }, false);
                readerContext.document.activeElement = null;
            }
        }
        assert.deepEqual(events, []);
        readerContext.queryAll = (root, selector) => {
            if (root === readerContext.document) return [];
            assert.equal(root, panel);
            return [button];
        };
        press('Tab', {}, true);
        assert.ok(button.focused);
        button.focused = false;
        events.length = 0;
        readerContext.queryAll = () => [];
        panel.hidden = true;
    }
    console.log('[PASS] 两种抽屉打开时底栏页码、文本框及可编辑区域保留输入、退格和快捷键字符');
    console.log('[PASS] 失败浮层和调整抽屉隔离阅读键、保留内部编辑、按钮空格和 Tab 循环');
}
press('Escape', {isComposing:true}, false);
press('Escape', {keyCode:229}, false);
for (const key of ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End']) {
    for (const mod of ['altKey','metaKey','ctrlKey','shiftKey']) press(key,{[mod]:true},false);
}
for (const key of ['A','F','a','f']) press(key,{repeat:true},true);
reader.view.fullscreenButtonNode.hidden = true;
press('f',{repeat:true},false);
reader.view.fullscreenButtonNode.hidden = false;
assert.deepEqual(events, []);
for (const key of ['a','F','ArrowRight','Home','Escape']) press(key,{},true);
assert.deepEqual(events.filter(v=>typeof v==='string'),['auto','fullscreen','turn','jump','close']);
console.log('[PASS] 阅读快捷键避让输入法和修饰键、长按过滤、仅消费时阻断传播');
{
    const actions = [];
    readerContext.ReaderSettings = vm.runInContext('ReaderSettings', context);
    reader.currentPage = 10;
    reader.scrollContainer.clientHeight = 500;
    reader.scrollContainer.scrollBy = ({ top }) => actions.push(top);
    reader.scrollToPage = page => actions.push(page);
    for (const fit of ['height', 'width']) {
        reader.getFitMode = () => fit;
        for (const key of ['ArrowUp', 'ArrowDown', 'j', 'k', ' ']) press(key, {}, true);
        assert.deepEqual(actions.splice(0), fit === 'height' ? [9, 11, 11, 9, 11] : [-450, 450, 450, -450, 450]);
    }
    reader.view.bookmarkButton = { hidden: false };
    reader.openThumbnails = () => actions.push('grid');
    reader.toggleBookmark = () => actions.push('bookmark');
    reader.returnFromJump = () => actions.push('return');
    reader.getImageScalePercent = () => 120;
    reader.setImageScalePercent = scale => actions.push(scale);
    reader.showTools = () => {};
    reader.stopAutoScroll = () => {};
    reader.images = { failures: new Map(), retryAll: () => actions.push('retry') };
    press('Backspace', {}, false);
    press('r', {}, false);
    reader.jumpStack.push({page:1});
    reader.images.failures.set(3, {});
    const modal = { style: {} }, button = { parentElement: modal };
    readerContext.window.getComputedStyle = node => node.style;
    readerContext.document.activeElement = button;
    reader.overlay.contains = node => node.parentElement === reader.overlay || node === internalDialog;
    for (const supported of [true, false]) {
        readerContext.queryAll = (_, selector) => {
            if (selector === 'dialog:modal' && !supported) throw new SyntaxError('unsupported :modal');
            return selector.includes('[aria-modal="true"]') ? [reader.overlay, modal] : [];
        };
        for (const [host, id] of [[null, 'external'], [reader.overlay, 'external'],
            [reader.overlay, 'nh-settings-modal'], [reader.overlay, 'nh-shortcuts-modal']]) {
            readerContext.document.fullscreenElement = host;
            modal.parentElement = host;
            modal.id = id;
            for (const key of ['b','r','g','Backspace','a','f','+','0','ArrowDown','Escape']) {
                press(key, { target: button }, false);
            }
        }
        for (const style of [{ display: 'none' }, { visibility: 'hidden' }, { opacity: '0' }]) {
            modal.style = style;
            assert.equal(reader.hasBlockingModalAboveReader(), false);
        }
        modal.style = {};
    }
    modal.hidden = true;
    assert.equal(reader.hasBlockingModalAboveReader(), false);
    delete readerContext.document.fullscreenElement;
    readerContext.document.activeElement = null;
    readerContext.queryAll = () => [];
    assert.deepEqual(actions, []);
    console.log('[PASS] 全屏阅读器内嵌 ARIA 弹窗聚焦按钮时，B/R/G/Backspace 和 Esc 均交给弹窗');
    console.log('[PASS] 非原生模态框的按钮聚焦时隔离阅读键，隐藏后恢复，兼容不支持 :modal 的环境');
    for (const key of ['g','b','Backspace','r','j','k','+','-','0']) {
        for (const modifier of ['ctrlKey','metaKey','altKey','isComposing','defaultPrevented']) {
            press(key, {[modifier]:true}, false);
        }
        press(key, {target:{isContentEditable:true}}, false);
    }
    for (const key of ['g','b','Backspace','r']) {
        press(key, {repeat:true}, true);
        press(key, {}, true);
    }
    reader.images.batch = {};
    press('r', {}, true);
    press('+', {shiftKey:true}, true);
    press('-', {}, true);
    press('0', {}, true);
    assert.deepEqual(actions, ['grid','bookmark','return','retry',125,115,100]);
    console.log('[PASS] 总览中的阅读按键逐项触发对应动作，适高翻页、适宽滚动、缩放重置和批量重试防重复');
}
const bindings=new Map();
const target=()=>({
    addEventListener(name,handler){bindings.set(name,handler);},
    removeEventListener(name,handler){assert.equal(bindings.get(name),handler);bindings.delete(name);}
});
readerContext.window.visualViewport={...target(),height:500,offsetTop:30};
readerContext.document.activeElement={matches:()=>true};
let offset;
Object.assign(reader.view,{
    compact:{...target(),matches:true},toolRoot:{...target(),contains:()=>true},
    overlay:{getBoundingClientRect:()=>({bottom:844}),style:{
        setProperty:(_,value)=>{offset=value;},removeProperty:()=>{offset=null;}
    }},
    syncToolLayout(){}
});
reader.bindToolLayout();
assert.equal(offset,'314px');
readerContext.window.visualViewport.offsetTop=50;
bindings.get('scroll')();
assert.equal(offset,'294px');
readerContext.window.visualViewport.height=800;
bindings.get('resize')();
assert.equal(offset,'0px');
bindings.get('focusout')();
assert.equal(offset,null);
reader.unbindToolLayout();
assert.equal(bindings.size,0);
console.log('[PASS] 轻触、刹停、长按、分层退出、键盘避让和监听清理');
console.log('[PASS] 阅读设置迁移、进度合并、容量上限与横竖页定位');

{
    const frames = [], classes = new Set();
    const style = {
        paddingRight: '4px', priority: 'important',
        getPropertyPriority: () => style.priority,
        setProperty(name, value, priority) {
            assert.equal(name, 'padding-right');
            this.paddingRight = value;
            this.priority = priority;
        }
    };
    const root = { clientWidth: 980, clientHeight: 600, scrollHeight: 3000, style,
        classList: { add: name => classes.add(name), remove: name => classes.delete(name) } };
    const scroller = { scrollLeft: 6, scrollTop: 81, scrollHeight: 3000 };
    const win = Object.assign(new EventTarget(), {
        innerWidth: 1000, scrollX: 12, scrollY: 780,
        scrollTo({ left, top, behavior }) {
            assert.equal(behavior, 'instant');
            this.scrollX = left;
            this.scrollY = top;
        }
    });
    const location = { href: '/list' };
    const lock = vm.runInNewContext(fs.readFileSync('src/modules/dom-utils.js','utf8')+'\nOverlayScrollLock', {
        window: win, location, document: { documentElement: root, scrollingElement: scroller },
        getComputedStyle: () => style, AbortController, requestAnimationFrame: fn => frames.push(fn)
    });
    let offset = 850;
    const anchor = { isConnected: true, getBoundingClientRect: () => ({ top: offset - win.scrollY, width: 150, height: 210 }) };
    lock.acquire('preview', { anchor });
    lock.acquire('reader');
    lock.acquire('reader');
    lock.acquire('settings');
    win.scrollX = win.scrollY = scroller.scrollLeft = scroller.scrollTop = 0;
    lock.ensurePosition();
    assert.deepEqual([win.scrollX,win.scrollY,scroller.scrollLeft,scroller.scrollTop],[12,780,6,81]);
    lock.release('preview', { restore: false });
    lock.release('reader');
    lock.release('settings');
    lock.release('settings');
    assert.ok(lock.isLocked() && classes.has('nh-scroll-locked'));
    assert.equal(style.paddingRight, '24px');
    assert.equal(frames.length, 0);
    win.scrollY = 0;
    lock.release('reader');
    assert.equal(win.scrollY, 780);
    assert.ok(!lock.isLocked() && !classes.size);
    assert.deepEqual([style.paddingRight, style.priority], ['4px','important']);
    offset += 15;
    win.scrollY = 0;
    frames.shift()();
    assert.equal(win.scrollY, 795);
    for (const hiddenAt of ['capture','review']) {
        for (const geometry of ['display-none','no-rects','zero-size']) {
            let hidden = hiddenAt === 'capture';
            const card = {
                isConnected: true,
                getClientRects: () => hidden && geometry !== 'zero-size' ? [] : [{}],
                getBoundingClientRect: () => hidden
                    ? { top: 0, width: geometry === 'no-rects' ? 150 : 0, height: 0 }
                    : { top: 120, width: 150, height: 210 }
            };
            lock.acquire('preview', { anchor: card });
            win.scrollY = 0;
            lock.release('preview');
            assert.equal(win.scrollY, 795);
            hidden = !hidden;
            win.scrollY = 35;
            frames.shift()();
            assert.equal(win.scrollY, 795, hiddenAt + ' ' + geometry);
        }
    }
    console.log('[PASS] 采集或复核时隐藏但仍连接的卡片仅恢复坐标，不按零尺寸锚点误滚动');
    lock.acquire('preview', { anchor });
    lock.release('preview');
    offset += 3000;
    frames.shift()();
    assert.equal(win.scrollY, 2400);
    root.clientWidth = win.innerWidth;
    style.setProperty = assert.fail;
    for (const type of ['wheel','touchstart','pointerdown','keydown','popstate','new lock','navigation']) {
        lock.acquire('preview', { anchor });
        lock.release('preview');
        if (type === 'new lock') {
            lock.acquire('reader');
            lock.release('reader', { restore: false });
        } else if (type === 'navigation') location.href = '/other';
        else win.dispatchEvent(new Event(type));
        const intended = win.scrollY += 50;
        frames.shift()();
        assert.equal(win.scrollY, intended, type);
    }
    lock.acquire('reader');
    location.href = '/next';
    win.scrollY = 4;
    lock.ensurePosition();
    lock.release('reader');
    assert.equal(win.scrollY, 4);
    assert.equal(frames.length, 0);
    console.log('[PASS] 多层锁、滚动条补偿、独立滚动容器、锚点漂移和主动滚动取消复核');
}

{
    const watchers = [];
    readerContext.CloseWatcher = class {
        constructor() { watchers.push(this); }
        destroy() { this.destroyed = true; }
    };
    for (const settings of [true, false]) {
        readerContext.document.getElementById = id => settings && id === 'nh-settings-overlay' ? {} : null;
        readerContext.queryAll = () => settings ? [] : [externalDialog];
        reader.view.overlay.contains = () => false;
        reader.bindCloseWatcher();
        const old = reader.closeWatcher;
        const before = events.length;
        old.onclose();
        assert.ok(reader.isOpen() && reader.closeWatcher && old !== reader.closeWatcher);
        assert.equal(events.length, before, '上层弹窗存在时系统关闭事件不得传到底层');
        reader.unbindCloseHandlers();
    }
    watchers.length = 0;
    readerContext.document.getElementById = () => null;
    readerContext.queryAll = () => [];
    reader.view.adjustmentsNode.hidden = false;
    reader.close = () => { reader.view = null; reader.unbindCloseHandlers(); };
    reader.bindCloseWatcher();
    const focus = reader.view.adjustButtonNode.focus;
    reader.view.adjustButtonNode.focus = () => { throw Error('injected focus failure'); };
    assert.throws(() => watchers[0].onclose(), /injected focus failure/);
    reader.view.adjustButtonNode.focus = focus;
    assert.ok(reader.view.adjustmentsNode.hidden && watchers.length === 2);
    watchers[0].onclose();
    assert.ok(reader.isOpen());
    reader.view.adjustmentsNode.hidden = false;
    watchers[1].onclose();
    assert.ok(reader.view.adjustmentsNode.hidden && watchers.length === 3);
    watchers[2].onclose();
    assert.ok(!reader.isOpen() && !reader.closeWatcher);
    reader.bindCloseWatcher();
    reader.unbindCloseHandlers();
    assert.ok(watchers[3].destroyed);
    console.log('[PASS] CloseWatcher 分层关闭、异常后重建、过期事件隔离与销毁');
}
