// node tools/check-reading-library-ui.mjs [--jsdom <本地模块目录>]
// 独立加载生产源码，默认无需浏览器、网络或 npm 依赖。可选的布局检查复用项目离线页面。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = file => fs.readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
const css = read('styles/library.css');
const modules = ['gm-compat', 'reader-policy', 'config-foundation', 'dom-utils', 'settings-navbar',
    'reader-progress', 'page-bookmarks', 'preview-modal', 'reading-mode', 'reading-library-ui'];
const source = modules.map(name => read('modules/' + name + '.js')).join('\n');
const progressKey = 'nh_reading_mode_progress_v1';
const hideKey = 'nh_library_hide_covers_v1';

function sandbox(asyncGM, store = new Map()) {
    const requests = [];
    const warnings = [];
    const errors = [];
    let rejectKey;
    const get = (key, fallback) => store.get(key) ?? fallback;
    const set = (key, value) => {
        if (key === rejectKey) return false;
        store.set(key, value);
    };
    class Element extends EventTarget {
        constructor(tag) {
            super();
            this.tag = tag;
            this.className = this.value = '';
            this.children = [];
            this.dataset = {};
            this.attrs = {};
            this.style = {};
            this.classList = {
                add: name => { this.className += ' ' + name; },
                remove: name => { this.className = this.className.replace(name, ''); }
            };
        }
        setAttribute(k, v) { this.attrs[k] = String(v); }
        removeAttribute(k) { delete this.attrs[k]; }
        set href(value) { this.attrs.href = value; }
        get href() { return new URL(this.attrs.href, document.head.querySelector('base')?.attrs.href ?? location.href).href; }
        set src(value) { if (!value.startsWith('data:image/')) requests.push(value); }
        append(...nodes) { for (const node of nodes) this.appendChild(node); }
        appendChild(node) { node.remove(); this.children.push(node); node.parent = this; }
        replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
        remove() {
            if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this);
            this.parent = null;
        }
        get isConnected() { return this === document || !!this.parent?.isConnected; }
        contains(node) { return node === this || this.children.some(n => n.contains(node)); }
        matches(sel) {
            if (sel.startsWith('dialog[open]')) return this.tag === 'dialog' && this.open;
            if (sel.startsWith('.')) return this.className.split(' ').includes(sel.slice(1));
            return sel === '#' + this.id || sel === this.tag;
        }
        closest(sel) { return this.matches(sel) ? this : this.parent?.closest(sel); }
        querySelectorAll(sel) {
            return this.children.flatMap(n => [...(n.matches(sel) ? [n] : []), ...n.querySelectorAll(sel)]);
        }
        querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
        focus() { document.activeElement = this; }
        showModal() { this.open = true; }
        close() {
            if (!this.open) return;
            this.open = false;
            queueMicrotask(() => this.dispatchEvent(new Event('close')));
        }
        click() {
            assert(!this.disabled && this.isConnected);
            this.focus();
            return this.onclick({ target: this });
        }
    }
    const document = new Element('html');
    document.documentElement = document;
    document.head = new Element('head');
    document.body = new Element('body');
    document.append(document.head, document.body);
    document.createElement = tag => new Element(tag);
    document.getElementById = id => document.querySelector('#' + id);
    const location = new URL('https://offline.invalid/');
    location.assign = url => { location.assigned = url; };
    const window = Object.assign(new EventTarget(), { scrollTo() {}, scrollX: 0, scrollY: 0, location });
    const context = vm.createContext({
        document, window, location, URL, libraryCss: css, AbortController, requestAnimationFrame: fn => fn(),
        console: { ...console, warn: (...args) => warnings.push(args), error: (...args) => errors.push(args) },
        Styles: { ensureFeatureStyles() {} }, CDN: { ensure() {} }, GalleryMeta: {}, crypto,
        setTimeout(fn, delay, ...args) {
            const timer = setTimeout(fn, delay, ...args);
            return delay ? timer.unref() : timer;
        }, clearTimeout,
        getCurrentGalleryIdFromLocation: () => '',
        fetch: url => requests.push(url), GM_xmlhttpRequest: details => requests.push(details.url),
        ...asyncGM ? { GM: { getValue: async (...a) => get(...a), setValue: async (...a) => set(...a) } }
            : { GM_getValue: get, GM_setValue: set }
    });
    const api = vm.runInContext(source + '\n({ReadingLibraryUI, ReadingLibrary, ReadingModeStorage, ' +
        'ReadingMode, PageBookmarks, OverlayScrollLock, GMCompat, Config, SettingsUIDict})', context);
    return { ...api, context, document, window, location, store, requests, warnings, errors, reject: key => { rejectKey = key; } };
}

for (const asyncGM of [false, true]) {
    const env = sandbox(asyncGM);
    const { ReadingLibraryUI: ui, ReadingLibrary: db, ReadingModeStorage: progress, ReadingMode: mode,
        OverlayScrollLock: lock, GMCompat: gm, SettingsUIDict: { zh, en }, document, location, store } = env;
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
    for (const key of Object.keys(zh).filter(key => key.startsWith('library_'))) {
        assert(en[key] && zh[key]);
        const fields = v => v.match(/\{\w+\}/g)?.sort() || [];
        assert.deepEqual(fields(zh[key]), fields(en[key]));
    }
    env.Config.settings.settingsLanguage = asyncGM ? 'en' : 'zh';
    env.Config.settings.enableReadingMode = true;
    const dict = asyncGM ? en : zh;
    const trigger = document.createElement('button');
    document.body.append(trigger);
    const base = document.createElement('base');
    base.href = 'https://other.invalid/subdir/';
    document.head.append(base);
    const now = Date.now();
    store.set(progressKey, JSON.stringify({
        101: { page: 126, total: 432, updatedAt: now - 120000 },
        102: { page: 7, total: 7, updatedAt: now - 180000 },
        103: { page: 2, updatedAt: now - 240000 }
    }));
    await gm.init();
    const saved = await ui.recordOpen({ galleryId: 101, title: 'Coast <img>', thumbnail: 'https://offline.invalid/cover.jpg',
        pages: Array(432), tagIds: [29963, 4] });
    assert.equal(saved.total, 432);
    assert.deepEqual([...saved.languageIds], ['29963']);
    assert(!('pages' in saved));
    assert.equal(await ui.toggleReadLater(104, { title: 'Later' }), true);
    assert.equal(await ui.toggleReadLater(102), true);
    const $ = name => document.querySelector('.nh-library-' + name);
    const id = name => document.getElementById('nh-library-' + name);
    const counts = () => document.querySelectorAll('.nh-library-count').map(n => +n.textContent);
    const ids = () => document.querySelectorAll('.nh-library-card').map(n => n.dataset.galleryId);
    const search = value => { $('search').value = value; $('search').oninput(); };
    const checkClosed = () => {
        assert(!ui.isOpen() && !lock.isLocked() && !id('overlay'));
        assert.equal(document.activeElement, trigger);
    };

    const bookmarks = env.PageBookmarks;
    store.set('nh_page_bookmarks_v1', JSON.stringify({101:{pages:[3,7], updatedAt:1}}));
    await bookmarks.init();
    await ui.open(undefined, trigger);
    assert(ui.isOpen() && lock.isLocked());
    assert.equal(id('style').textContent, css);
    assert.deepEqual(counts(), [2, 2, 1]);
    assert.deepEqual(ids(), ['101', '103']);
    const card = $('card'), readButton = $('read');
    assert.equal($('bookmarks').textContent, '★ 2');
    assert.equal($('bookmarks').attrs['aria-label'], dict.library_bookmarks.replace('{count}', 2));
    readButton.focus();
    assert.ok((await bookmarks.toggle(101, 7, 432)).ok);
    assert.equal($('bookmarks').textContent, '★ 1');
    assert.equal(document.activeElement, readButton);
    search('#103');
    assert(!$('bookmarks'));
    assert.ok((await bookmarks.toggle(101, 3, 432)).ok);
    search('');
    assert.equal($('card'), card);
    assert(!$('bookmarks'));
    ui.close();
    assert.ok((await bookmarks.toggle(101, 9, 432)).ok);
    assert(!card.querySelector('.nh-library-bookmarks'), '关闭后旧卡片不再更新');
    await ui.open(undefined, trigger);
    assert.equal($('bookmarks').textContent, '★ 1');
    console.log('[PASS] 阅读中心书签数量、隐藏卡片更新、焦点保留、关闭后退订和重开 / ' + (asyncGM ? 'GM4' : '同步 GM'));

    // 走真实 openGallery，而非只模拟一个 false。详情页 open 也要透传相同结果。
    const buildOverlay = mode.buildOverlay;
    mode.buildOverlay = () => { throw Error('fixture overlay failure'); };
    const failures = [
        ['continue', '101', dict.library_action_continue, async () => ({ pages: [] })],
        ['later', '104', dict.library_action_start, async () => null],
        ['finished', '102', dict.library_action_reopen, async () => { throw Error('fixture metadata failure'); }],
        ['finished', '102', dict.library_action_reopen, async () => ({ pages: [{}] })]
    ];
    for (const [tab, galleryId, label, get] of failures) {
        env.context.GalleryMeta.get = get;
        await ui.open(tab, trigger);
        search('#' + galleryId);
        const read = $('read');
        assert.equal(read.textContent, label);
        const opening = read.click();
        assert.equal(read.textContent, dict.preview_loading);
        await opening;
        assert.ok(ui.isOpen() && lock.isLocked() && read.isConnected);
        assert.equal(location.assigned, undefined);
        assert.equal(read.textContent, label);
        assert.ok(!mode.pendingOpen && !mode.isOpen() && !mode.sessionId);
        assert.equal(document.querySelectorAll('.nh-toast-error').at(-1).textContent, dict.reading_mode_open_failed);
        search('');
        ui.close();
        checkClosed();
        env.context.getCurrentGalleryIdFromLocation = () => galleryId;
        assert.equal(await mode.open(), false);
        assert.ok(!mode.pendingOpen && !mode.isOpen() && !mode.sessionId && !lock.isLocked());
        env.context.getCurrentGalleryIdFromLocation = () => '';
    }
    assert.deepEqual(env.errors.map(args => args[1].message), ['fixture metadata failure', 'fixture metadata failure',
        'fixture overlay failure', 'fixture overlay failure']);
    mode.buildOverlay = buildOverlay;
    console.log('[PASS] 空页、元数据缺失或异常、挂载失败返回 false，保持阅读中心与三种原按钮文案 / ' + (asyncGM ? 'GM4' : '同步 GM'));
    for (const tab of ['later', 'readLater']) {
        await ui.open(tab);
        assert.deepEqual(ids().sort(), ['102', '104']);
    }
    await ui.open('continue');
    assert.deepEqual(ids(), ['101', '103']);
    assert.equal($('pages').textContent, '126 / 432 · 29%');
    assert.equal($('title').textContent, 'Coast <img>');
    assert.equal($('title').href, 'https://offline.invalid/g/101/');
    assert.equal($('cover').href, 'https://offline.invalid/g/101/');
    assert($('time').textContent);
    const firstCard = $('card');
    search('COAst');
    assert.deepEqual(ids(), ['101']);
    assert.equal($('card'), firstCard);
    search('#103');
    assert.deepEqual(ids(), ['103']);
    assert.equal($('title').textContent, '#103');
    search('no matches');
    assert.equal($('empty').textContent, dict.library_no_match);
    search('');
    await $('mark').click();
    assert.equal(await db.isReadLater(101), true);
    assert.deepEqual(counts(), [2, 3, 1]);
    assert.equal($('toast').textContent, dict.library_added);
    id('tab-later').click();
    assert.deepEqual(ids().sort(), ['101', '102', '104']);
    search('104');
    await $('mark').click();
    assert.equal(await db.isReadLater(104), false);
    search('');
    id('tab-finished').click();
    assert.deepEqual(ids(), ['102']);
    await $('hide').click();
    assert.equal(store.get(hideKey), true);
    assert(!$('cover'));
    await $('pause').click();
    assert(await db.isPaused());
    assert.equal(await ui.recordOpen({ galleryId: 105 }), null);
    assert.equal(await db.get(105), null);
    assert.equal($('pause').textContent, dict.library_resume);
    id('overlay').onkeydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
    checkClosed();

    await ui.open('continue', trigger);
    assert(!$('cover'));
    assert.equal(document.querySelectorAll('#nh-library-style').length, 1);
    await $('hide').click();
    assert($('cover'));
    await $('pause').click();
    assert.equal(await db.isPaused(), false);
    await ui.toggleReadLater(103, { title: 'Delete me' });
    search('103');
    await $('remove').click();
    assert.equal(progress.get(103), null);
    assert.equal(await db.get(103), null);
    search('');
    $('clear').click();
    assert(!$('confirm').hidden && progress.get(101));
    $('cancel').click();
    assert($('confirm').hidden && progress.get(101));
    $('clear').click();
    assert.equal($('scope').value, 'current');
    await $('accept').click();
    assert.deepEqual(counts(), [0, 2, 1]);
    assert(!progress.get(101) && progress.get(102) && await db.isReadLater(101));
    id('tab-later').click();
    $('clear').click();
    await $('accept').click();
    assert.deepEqual(counts(), [0, 0, 1]);
    assert(progress.get(102));
    id('tab-finished').click();
    let call;
    mode.openGallery = async options => { assert(lock.isLocked()); call = options; return true; };
    await $('read').click();
    assert.equal(call.galleryId, '102');
    assert.equal(call.source, 'library');
    assert.equal(call.returnFocus, trigger);
    checkClosed();
    mode.openGallery = async () => undefined;
    await ui.open('finished', trigger);
    await $('read').click();
    assert.equal(location.assigned, 'https://offline.invalid/g/102/');
    checkClosed();
    location.assigned = null;
    env.Config.settings.enableReadingMode = false;
    await ui.open('finished', trigger);
    await $('read').click();
    assert.equal(location.assigned, 'https://offline.invalid/g/102/');
    checkClosed();

    await ui.open('finished', trigger);
    env.reject(progressKey);
    await $('remove').click();
    assert(progress.get(102) && env.warnings.length);
    assert.equal($('toast').textContent, dict.storage_write_failed);
    env.reject(null);
    await ui.toggleReadLater(106, { title: 'Next' });
    $('clear').click();
    $('scope').value = 'all';
    $('scope').onchange();
    assert.equal($('question').textContent, dict.library_confirm_all);
    assert(progress.get(102) && await db.isReadLater(106));
    await $('accept').click();
    assert.deepEqual(counts(), [0, 0, 0]);
    assert.equal((await db.getAll()).length, 0);
    assert.equal(Object.keys(progress.readAll()).length, 0);
    id('overlay').onclick({ target: id('overlay') });
    checkClosed();
    const opening = ui.open('continue', trigger);
    $('close').click();
    await opening;
    checkClosed();
    const inline = 'data:image/png;base64,iVBORw0KGgo=';
    await ui.toggleReadLater(108, { thumbnail: inline });
    await ui.open('later', trigger);
    assert.equal($('cover').children[0].tag, 'img');
    await $('hide').click();
    assert(!$('cover') && !document.querySelector('img'));
    ui.close();
    checkClosed();
    assert.deepEqual(env.requests, []);
    console.log('[PASS] 中英文对等、页签、搜索、封面、跨域 <base> 下同源链接、暂停、稍后阅读、删除、清空、写入失败、阅读器与锁焦点 / ' +
        (asyncGM ? 'GM4' : '同步 GM'));
}

for (const asyncGM of [false, true]) {
    const env = sandbox(asyncGM);
    const { ReadingLibraryUI: ui, ReadingLibrary: db, ReadingModeStorage: progress,
        OverlayScrollLock: lock, GMCompat: gm, document, store } = env;
    const other = sandbox(asyncGM, store);
    const trigger = document.createElement('button');
    document.body.append(trigger);
    const overlay = () => document.getElementById('nh-library-overlay');
    const click = name => document.querySelector('.nh-library-' + name).click();
    const ids = () => document.querySelectorAll('.nh-library-card').map(node => node.dataset.galleryId).sort();
    store.set(progressKey, JSON.stringify({
        10: { page: 1, total: 1 }, 11: { page: 1, total: 2 }, 12: { page: 2, total: 0 },
        13: { page: 3, total: 4 }, 14: { page: 2, total: 2 }
    }));
    await gm.init();
    await db.merge([10, 11, 12, 13, 14].map(galleryId => ({ galleryId, total: 2, title: 'Book ' + galleryId })));
    await db.toggleReadLater(13);
    await ui.open('continue', trigger);
    assert.deepEqual(ids(), ['12', '13'], '第一页未读，未知总页数不从旧摘要推断读完');
    click('clear');
    await other.ReadingLibrary.toggleReadLater(12);
    await other.ReadingLibrary.toggleReadLater(13);
    await click('accept');
    assert.deepEqual(ids(), []);
    assert.equal(await db.isReadLater(12), true);
    assert.equal(await db.get(13), null, '以最新取消标记为准');
    assert.equal(progress.get(12), null);
    assert(JSON.parse(store.get(progressKey))[12].deletedAt);

    await ui.open('finished');
    assert.deepEqual(ids(), ['10', '14']);
    click('clear');
    await other.ReadingLibrary.toggleReadLater(10);
    await other.ReadingLibrary.toggleReadLater(99);
    await click('accept');
    assert.equal(await db.get(14), null);
    assert.equal(progress.get(10), null);
    assert.equal(progress.get(11).page, 1);
    await ui.open('later');
    assert.deepEqual(ids(), ['10', '12', '99']);
    click('clear');
    await other.ReadingLibrary.remove(99);
    await other.ReadingLibrary.upsert({ galleryId: 12, title: 'Remote' });
    await click('accept');
    assert.equal(await db.get(99), null, '清空稍后阅读时不重建别页已删除的条目');
    assert.equal((await db.get(12)).title, 'Remote');
    assert.equal(await db.isReadLater(12), false);
    assert.deepEqual(ids(), []);

    const closed = overlay();
    closed.close();
    await Promise.resolve();
    assert(!ui.isOpen() && !lock.isLocked() && !overlay());
    assert.equal(document.activeElement, trigger);
    await ui.open('later', trigger);
    const old = overlay();
    old.close();
    // 浏览器尚未派发旧 close 事件时立即重开。
    await ui.open('finished', trigger);
    assert.notEqual(overlay(), old);
    assert(ui.isOpen() && lock.isLocked());
    ui.close();
    await ui.open('continue', trigger);
    assert(ui.isOpen() && lock.isLocked());
    overlay().close();
    await Promise.resolve();
    assert(!ui.isOpen() && !lock.isLocked() && !overlay());
    assert.deepEqual(env.requests, []);
    console.log('[PASS] 1/1 与未读分组、跨页标记复核、原生关闭及迟到事件隔离 / ' + (asyncGM ? 'GM4' : '同步 GM'));
}

for (const asyncGM of [false, true]) {
    const { ReadingLibraryUI: ui, ReadingModeStorage: progress, ReadingMode: mode,
        GMCompat: gm, document, store, warnings } = sandbox(asyncGM);
    await gm.init();
    const old = Date.now() - 1000;
    progress.set(201, { page: 1, total: 1, updatedAt: old });
    assert.ok(await gm.flush());
    Object.assign(mode, { sessionId: 'old', source: 'detail', currentGalleryId: '201', openedAt: old,
        hasChangedPage: false, currentPage: 1, totalPages: 1 });
    // 同一批删除的时间相同，按数字 ID 顺序保留前 200 条，最后一本只剩删除下界。
    await progress.erase(Array.from({ length: 201 }, (_, i) => i + 1));
    const snapshot = JSON.parse(store.get(progressKey));
    const floor = snapshot._meta.floor;
    assert(floor > old);
    assert.equal(Object.values(snapshot).filter(item => item.deletedAt).length, 200);
    assert(!snapshot[201]);
    mode.persistProgress();
    assert.ok(await gm.flush());
    assert.deepEqual(JSON.parse(store.get(progressKey)), snapshot, '旧会话未翻页退出不能复活已淘汰的进度');

    Object.assign(mode, { sessionId: 'new', currentGalleryId: '888', openedAt: floor + 1 });
    mode.persistProgress();
    assert.ok(await gm.flush());
    const record = { page: 1, total: 1, updatedAt: floor + 1 };
    assert.deepEqual(JSON.parse(store.get(progressKey)), { ...snapshot, 888: record });
    assert.equal(progress.getReadingState(progress.get(888)), 'finished');
    await ui.open('finished');
    assert.deepEqual(document.querySelectorAll('.nh-library-card').map(node => node.dataset.galleryId), ['888']);
    ui.close();
    assert.deepEqual(warnings, []);
    console.log('[PASS] 201 条删除后旧会话退出不复活，新作品 888 未翻页保存 1/1 并显示在已读分组 / '
        + (asyncGM ? 'GM4' : '同步 GM'));
}

for (const asyncGM of [false, true]) for (const marked of [false, true]) {
    const version = { page: 7, total: 500, updatedAt: 100 };
    const ids = [11, 12, 13, 14, 15, 16, 17];
    const store = new Map([[progressKey, JSON.stringify(Object.fromEntries(ids.map(id => [id, version])))]]);
    const a = sandbox(asyncGM, store), b = sandbox(asyncGM, store);
    const { ReadingLibraryUI: ui, ReadingLibrary: db, ReadingModeStorage: progress, document } = a;
    const click = name => document.querySelector('.nh-library-' + name).click();
    const visible = () => document.querySelectorAll('.nh-library-card').map(node => node.dataset.galleryId).sort();
    await Promise.all([a.GMCompat.init(), b.GMCompat.init()]);
    await db.merge(ids.map(galleryId => ({ galleryId, title: 'Book ' + galleryId, lastOpenedAt: 20 })));
    if (marked) await db.toggleReadLater(11);
    await ui.open('continue');
    assert.deepEqual(visible(), ids.map(String));
    click('clear');
    const move = (id, page, updatedAt, total = 500) =>
        b.ReadingModeStorage.set(id, { page, total, updatedAt });
    move(11, 500, 200);
    move(13, 7, 201); // 仍在同组但版本更新。
    move(14, 500, 100); // 同一毫秒内读完。
    move(15, 8, 100);
    move(17, 7, 100, 501);
    move(18, 8, 202);
    assert.ok(await b.GMCompat.flush());
    await b.ReadingLibrary.upsert({ galleryId: 16, title: 'Reopened', lastOpenedAt: 200 });
    if (marked) {
        // 另一窗口返回时会重新渲染列表，确认框的候选和版本必须保持不变。
        a.window.dispatchEvent(new Event('focus'));
        await new Promise(resolve => setImmediate(resolve));
        assert(visible().includes('18'));
        assert(!document.querySelector('.nh-library-confirm').hidden);
    }
    await click('accept');
    assert.deepEqual(visible(), ['13', '15', '17', '18']);
    assert.deepEqual({ ...progress.get(11) }, { page: 500, total: 500, updatedAt: 200 });
    assert.equal((await db.get(11)).title, 'Book 11');
    assert.equal(await db.isReadLater(11), marked);
    assert.equal(progress.get(12), null);
    assert.equal(await db.get(12), null);
    assert.equal(progress.get(16), null);
    assert.equal((await db.get(16)).title, 'Reopened');
    for (const id of [13, 14, 15, 17]) assert.equal((await db.get(id)).title, 'Book ' + id);
    document.getElementById('nh-library-tab-finished').click();
    assert.deepEqual(visible(), ['11', '14']);
    click('clear');
    move(11, 10, 300);
    assert.ok(await b.GMCompat.flush());
    await click('accept');
    assert.deepEqual(visible(), []);
    assert.equal(progress.get(11).page, 10);
    assert.equal((await db.get(11)).title, 'Book 11');
    assert.equal(await db.get(14), null);
    if (marked) {
        document.getElementById('nh-library-tab-later').click();
        click('clear');
        await b.ReadingLibrary.toggleReadLater(11);
        await b.ReadingLibrary.toggleReadLater(11);
        await click('accept');
        assert.deepEqual(visible(), ['11'], '取消后重新添加的稍后阅读不属于原快照');
        assert.equal(progress.get(11).page, 10);
    }
    ui.close();
    assert.deepEqual(a.warnings, []);
    console.log('[PASS] 清空快照保护 7/500 → 500/500、回读、同毫秒变更及重新打开的摘要 / '
        + (asyncGM ? 'GM4' : '同步 GM') + (marked ? ' + 稍后阅读' : ' + 无标记'));
}

for (const asyncGM of [false, true]) {
    const store = new Map([[progressKey, '{"11":{"page":7,"total":500,"updatedAt":100}}']]);
    const a = sandbox(asyncGM, store), b = sandbox(false, store);
    const click = name => a.document.querySelector('.nh-library-' + name).click();
    await a.GMCompat.init();
    await a.ReadingLibrary.upsert({ galleryId: 11, title: 'New progress' });
    await a.ReadingLibraryUI.open('continue');
    click('clear');
    const get = store.get.bind(store);
    let moved = false;
    store.get = key => {
        if (key === 'nh_reading_library_v1' && !moved) {
            const { deletedAt } = JSON.parse(get(progressKey))[11];
            assert(deletedAt);
            moved = true;
            b.ReadingModeStorage.set(11, { page: 500, total: 500, updatedAt: deletedAt + 1 });
        }
        return get(key);
    };
    await click('accept');
    assert(moved);
    assert.equal(a.ReadingModeStorage.get(11).page, 500);
    assert.equal((await a.ReadingLibrary.get(11))?.title, 'New progress');
    assert.deepEqual(a.warnings, []);
    a.ReadingLibraryUI.close();
    console.log('[PASS] 写入墓碑后、读取摘要时发生新翻页，保留新进度对应的摘要 / ' + (asyncGM ? 'GM4' : '同步 GM'));
}

// 与 check-reader-interface 一样可传入本地 jsdom，额外验证实际节点、事件和两种导航排列。
const domFlag = process.argv.indexOf('--jsdom');
if (domFlag !== -1) {
    const { createRequire } = await import('node:module');
    const { resolve } = await import('node:path');
    const { fixture } = await import('./check-browser-fixture.mjs');
    const { JSDOM } = createRequire(import.meta.url)(process.argv[domFlag + 1] ? resolve(process.argv[domFlag + 1]) : 'jsdom');
    for (const mobile of [false, true]) {
        const dom = new JSDOM(fixture(), { url: 'https://offline.invalid/', runScripts: 'outside-only', pretendToBeVisual: true });
        try {
            const { window: w } = dom;
            const $ = selector => w.document.querySelector(selector);
            const all = selector => [...w.document.querySelectorAll(selector)];
            const menu = $('.menu.left');
            const native = [...menu.children];
            const toggle = $('.hamburger');
            const requests = [];
            // jsdom 不排版。仅为原站菜单和汉堡开关提供矩形，布局判断使用生产逻辑。
            const rect = i => ({ width: 50, height: 44, left: mobile ? 0 : 50 * i, top: mobile ? 44 * i : 0 });
            const visible = () => !mobile || $('.collapse').classList.contains('open');
            toggle.getBoundingClientRect = () => mobile ? rect(0) : {};
            toggle.onclick = () => toggle.setAttribute('aria-expanded', $('.collapse').classList.toggle('open'));
            menu.getBoundingClientRect = () => visible() ? rect(0) : {};
            native.forEach((li, i) => { li.getBoundingClientRect = () => visible() ? rect(i) : {}; });
            const records = Array.from({ length: 200 }, (_, i) => ({
                galleryId: String(i + 101), title: i ? 'Book ' + i : '<img src=x>',
                thumbnail: 'https://offline.invalid/cover.jpg', readLater: i % 3 === 0, lastOpenedAt: Date.now() - i
            }));
            const store = new Map([
                [progressKey, JSON.stringify(Object.fromEntries(records.map(({ galleryId }, i) =>
                    [galleryId, { page: i % 4 === 3 ? 432 : 126, total: 432 }])))]
            ]);
            Object.assign(w, {
                libraryCss: css, scrollTo() {}, GM_registerMenuCommand() {},
                GM_getValue: (key, fallback) => store.get(key) ?? fallback,
                GM_setValue: (key, value) => store.set(key, value),
                fetch: url => requests.push(url), GM_xmlhttpRequest: req => requests.push(req.url)
            });
            Object.defineProperty(w.HTMLImageElement.prototype, 'src', {
                set(url) { if (!url.startsWith('data:image/')) requests.push(url); }
            });
            const api = vm.runInContext(source + '\n({ Config, ReadingLibrary, ReadingLibraryUI, updatePageSettingsButton, ' +
                'syncNavbarLayout, setupLanguageFilterUI })', dom.getInternalVMContext());
            api.Config.settings = { settingsLanguage: mobile ? 'en' : 'zh', showPageSettingsButton: true,
                showLangDropDown: true, langFilter: [] };
            await api.ReadingLibrary.merge(records);
            api.updatePageSettingsButton();
            api.setupLanguageFilterUI();
            api.updatePageSettingsButton();
            const nav = $('#nh-library-nav-btn');
            assert.equal(all('#nh-library-nav-btn').length, 1);
            assert.equal($('#nh-web-settings-btn').nextElementSibling, nav.parentNode);
            assert.equal(menu.dataset.nhNavLayout, mobile ? 'drawer' : 'inline');
            if (mobile) toggle.click();
            api.syncNavbarLayout();
            assert.equal(menu.dataset.nhNavLayout, mobile ? 'drawer' : 'inline');
            assert.deepEqual(all('.menu.left > li:not(.nh-nav-item)'), native);
            nav.click();
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(all('.nh-library-card').length, 150);
            assert.equal($('.nh-library-title').textContent, '<img src=x>');
            assert(!$('.nh-library-title img'));
            assert(!$('.nh-library-cover img[src^="http"]'));
            assert.deepEqual(all('.nh-library-count').map(el => el.textContent), ['150', '67', '50']);
            assert.equal(w.document.activeElement, $('#nh-library-tab-continue'));
            w.document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            assert.equal(all('.nh-library-card').length, 67);
            $('.nh-library-search').value = '#101';
            $('.nh-library-search').dispatchEvent(new w.Event('input'));
            assert.equal(all('.nh-library-card').length, 1);
            $('.nh-library-mark').click();
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(all('.nh-library-card').length, 0);
            assert.equal(w.document.activeElement, $('#nh-library-tab-later'));
            w.document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            assert.equal(w.document.activeElement, nav);
            assert(!api.ReadingLibraryUI.isOpen());
            await api.ReadingLibraryUI.open('continue', nav);
            const title = $('.nh-library-title');
            title.addEventListener('click', event => event.preventDefault());
            title.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
            assert(api.ReadingLibraryUI.isOpen());
            title.click();
            assert(!api.ReadingLibraryUI.isOpen());
            if (mobile) {
                assert.equal(toggle.getAttribute('aria-expanded'), 'true');
                $('.nh-lang-btn').click();
                assert($('.nh-lang-menu').classList.contains('show'));
                toggle.click();
                assert(!visible());
            }
            api.Config.settings.showPageSettingsButton = false;
            api.updatePageSettingsButton();
            assert(!$('#nh-web-settings-btn'));
            assert.equal($('#nh-library-nav-btn'), nav);
            nav.parentNode.remove();
            api.updatePageSettingsButton();
            assert.equal(all('#nh-library-nav-btn').length, 1);
            assert.equal(all('#nh-library-style').length, 1);
            assert.deepEqual(requests, []);
            console.log('[PASS] jsdom 导航挂载、200 条记录、零远程资源、键盘焦点和菜单重建 / ' + menu.dataset.nhNavLayout);
        } finally {
            dom.window.close();
        }
    }
}
