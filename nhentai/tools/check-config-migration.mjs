import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const location = new URL('https://local.invalid/user/settings#profile,blacklist');
const storage = new Map();
const requests = [];
const context = vm.createContext({
    window: { location, innerWidth: 1200, addEventListener() {} },
    location, URL, URLSearchParams, Node: { TEXT_NODE: 3 }, document: { cookie: '' },
    GM_getValue: (key, value) => storage.get(key) ?? value,
    GM_setValue: (key, value) => storage.set(key, value),
    fetch: async endpoint => {
        requests.push(endpoint);
        if (endpoint === '/api/v2/blacklist') {
            return { ok: true, json: async () => [{ id: 17, type: 'artist', name: 'A B', slug: 'a-b' }] };
        }
        return { status: 429, ok: false, json: async () => ({ detail: 'slow down' }) };
    }
});
for (const name of ['gm-compat', 'reader-policy', 'config-foundation', 'settings-modal', 'dom-utils', 'detail-blacklist',
    'user-settings-blacklist', 'content-translation', 'infinite-scroll']) {
    const filename = `src/modules/${name}.js`;
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
}
const { Config, filter, translate, scroll } = vm.runInContext(`({
    Config, filter: UserSettingsBlacklistFilter, translate: runContentTranslation, scroll: InfiniteScroll
})`, context);
for (const [raw, mode] of [
    [{}, 'click'],
    [{ enableHoverPreview: false, enablePopupHoverPreview: true }, 'off'],
    [{ enableHoverPreview: true }, 'inline'],
    [{ enablePopupHoverPreview: true }, 'hover'],
    [{ previewMode: 'hover', enableHoverPreview: false }, 'hover'],
    [{ previewMode: 'unknown', enablePopupHoverPreview: false }, 'inline']
]) {
    storage.set('user_settings', JSON.stringify(raw));
    Config.load();
    assert.equal(Config.get('previewMode'), mode);
    assert.equal(Config.get('enableHoverPreview'), ['hover', 'inline'].includes(mode));
    assert.equal(Config.get('enablePopupHoverPreview'), mode === 'hover');
}
assert.equal(Config.normalize({ popupHoverPreviewWidth: 51 }).popupHoverPreviewImageScalePercent, 150);
assert.equal(Config.normalize({ popupHoverPreviewWidth: 510 }).popupHoverPreviewImageScalePercent, 125);
assert.equal(Config.normalize({ popupHoverPreviewWidth: 510, popupHoverPreviewImageScalePercent: 88 }).popupHoverPreviewImageScalePercent, 88);
Config.set('previewMode', 'click');
Config.setMany({ enableHoverPreview: false, enablePopupHoverPreview: false });
assert.equal(Config.get('previewMode'), 'click');
Config.setMany({ enableHoverPreview: true, enablePopupHoverPreview: true });
assert.equal(Config.get('previewMode'), 'hover');
Config.set('translationMode', 'clean');
assert.equal(Config.get('disableAutoDbUpdate'), true);

const {exportableSettings,pickImportedSettings} = vm.runInContext('({exportableSettings,pickImportedSettings})',context);
for (const [input, expected] of [[undefined,null],[null,null],['',null],[' ',null],[-7,0],[0,0],[15,15],[18,15]]) {
    assert.equal(Config.normalize({readingModePreloadAhead:input}).readingModePreloadAhead,expected);
}
const originalSettings = Config.settings;
for (const [i,background] of ['dark','black','warm','gray'].entries()) {
    const patch = {readingModeBackground:background,readingModePreloadAhead:[null,0,1,15][i],
        readingModeImageConcurrency:[0,1,4,6][i],readingModeShowCornerPage:i%2===1,readingModeScrollStepPercent:40+i*20};
    Config.setMany({...patch,apiKey:'test-only'});
    const backup=JSON.parse(JSON.stringify(exportableSettings()));
    assert.ok(!('apiKey' in backup));
    Config.setMany({readingModePreloadAhead:7,readingModeBackground:'dark',readingModeImageConcurrency:2,
        readingModeShowCornerPage:false,readingModeScrollStepPercent:90});
    Config.setMany(pickImportedSettings(backup));
    Config.load();
    for (const [key,value] of Object.entries(patch)) assert.equal(Config.get(key),value);
}
assert.ok(!('readingModePreloadAhead' in pickImportedSettings({readingModePreloadAhead:''})));
Config.setMany(pickImportedSettings({readingModePreloadAhead:99,readingModeImageConcurrency:-1,readingModeScrollStepPercent:41}));
assert.deepEqual([Config.get('readingModePreloadAhead'),Config.get('readingModeImageConcurrency'),Config.get('readingModeScrollStepPercent')],[15,0,40]);
Config.settings = originalSettings;
Config.save();

context.DB = { data: { tag: {}, artist: { 'a b': '作者甲' } }, findKeyBySlug: () => null };
await filter.loadBlacklistMeta();
function makeRow(nested) {
    const text = { nodeType: 3, data: 'A B' };
    const label = { dataset: {}, childNodes: [text], get textContent() { return text.data; } };
    const action = { onclick: () => 'native' };
    const chip = nested ? { dataset: {} } : label;
    chip.querySelector = sel => nested && sel.includes('.name') ? label : null;
    const row = {
        action, dataset: {}, querySelector: sel => sel === '.tagchip' ? chip : null,
        classList: { toggle(key, hidden) { assert.equal(key, 'nh-helper-hidden'); row.hidden = hidden; } }
    };
    chip.closest = () => row;
    return { row, chip, text };
}
const rows = [makeRow(true), makeRow(false)];
const section = {
    querySelectorAll(sel) {
        if (sel === '.tag-list .bl-row') return rows.map(item => item.row);
        if (sel === '.bl-row .tagchip') return rows.map(item => item.chip);
        return [];
    },
    querySelector: sel => sel === '.tag-list' ? {} : null
};
translate(section);
translate(section);
for (const { row, text } of rows) {
    assert.equal(text.data, '作者甲');
    assert.equal(row.action.onclick(), 'native');
    assert.equal(filter.resolveChipType(row), 'artist');
}
const legacy = { dataset: {}, querySelector: sel => sel === 'a[href]' ? { getAttribute: () => '/group/test/' } : null };
assert.equal(filter.resolveChipType(legacy), 'group');
assert.equal(filter.getRows({ querySelectorAll: sel => sel === '.tag-list .tag' ? [legacy] : [] })[0], legacy);
assert.equal(filter.resolveChipType({ dataset: { tagId: '17' } }), 'artist');
assert.equal(filter.resolveChipType({ dataset: { slug: 'a-b' } }), 'artist');
const count = {};
filter.ensureFilterBar = () => ({ querySelectorAll: () => [{ dataset: { filterType: 'artist' }, querySelector: () => count }] });
filter.ensureEmptyState = () => ({ classList: { toggle() {} } });
filter.activeType = 'group';
filter.apply(section);
assert.equal(count.textContent, '2');
assert.ok(rows.every(({ row }) => row.hidden));

const gridParent = {};
context.document.getElementById = () => ({
    querySelector: sel => sel === ':scope > div.container > .gallery-grid' ? { parentElement: gridParent } : null
});
assert.equal(scroll.getContentRoot(), gridParent);
assert.equal(await scroll.fetchNextPageViaApi('/users/123/favorites?page=2'), null);
assert.equal(await scroll.fetchNextPageViaApi('/user/favorites/other?page=2'), null);
scroll.nextUrl = '/user/favorites/?q=a%20b&sort=date&page=2';
let failure;
scroll.handleLoadError = error => { failure = error; };
await scroll.loadNextPage();
assert.equal(failure?.status, 429);
assert.deepEqual(requests, ['/api/v2/blacklist', '/api/v2/favorites?q=a%20b&sort=date&page=2']);
console.log('[PASS] 配置迁移、黑名单新旧 DOM、收藏分页与 429 禁止回退');

// 故意让旧请求晚于路由、清理和新种子返回。
for (const name of ['core-cache', 'gallery-normalize', 'gallery-meta-core', 'gallery-meta-resolver']) {
    vm.runInContext(fs.readFileSync('src/modules/' + name + '.js', 'utf8'), context);
}
const { valid, normalize, store, resolver } = vm.runInContext(`({
    valid: isCompleteMeta, normalize: normalizeGalleryMeta, store: GalleryMetaStore, resolver: PageMetaResolver
})`, context);
const rawMeta = { id: 23, media_id: '100', num_pages: 1, images: { pages: [{ t: 'j' }] } };
const meta = normalize(rawMeta);
assert.ok(valid(meta, '23'));
assert.ok(!valid(meta, '24'));
assert.ok(!valid(normalize({ ...rawMeta, num_pages: 3 })));
assert.ok(!valid(normalize({ ...rawMeta, pages: [{}] })));
assert.ok(!valid(normalize({ ...rawMeta, pages: [{ path: ' ' }] })));
location.pathname = '/search/';
location.search = '?q=first';
const signature = resolver.getContext().signature;
const generation = resolver.generation;
resolver.storeEntries(signature, [rawMeta]);
assert.equal(resolver.storeEntries(signature, [], generation), null);
location.search = '?q=second';
assert.equal(resolver.storeEntries(signature, [], resolver.generation), null);
assert.equal(resolver.activeEntry.byId.size, 1);

let writes = 0;
let connect;
store.dbPromise = new Promise(resolve => { connect = resolve; });
context.indexedDB = {
    deleteDatabase() {
        const req = {};
        queueMicrotask(() => req.onsuccess());
        return req;
    }
};
const write = store.put('23', meta);
const clearing = store.clear();
connect({ close() {}, transaction() { writes++; } });
assert.equal(await clearing, true);
await write;
assert.equal(writes, 0);
context.indexedDB.deleteDatabase = () => { throw new Error('blocked'); };
assert.equal(await store.clear(), false);

const timers = new Map();
const revoked = [];
const sandbox = vm.createContext({
    Blob, document: {}, console: { warn() {} },
    URL: { createObjectURL: () => 'blob:local', revokeObjectURL: url => revoked.push(url) },
    Worker: class { postMessage() {} terminate() { this.closed = true; } },
    indexedDB: { open: () => ({}) },
    setTimeout(fn, ms) { timers.set(ms, fn); return ms; },
    clearTimeout(id) { timers.delete(id); }
});
vm.runInContext(fs.readFileSync('src/modules/db.js', 'utf8'), sandbox);
const { DB, helper } = vm.runInContext('({DB, helper: IDB_Helper})', sandbox);
const opening = helper.open();
timers.get(3000)();
assert.equal(await opening, null);
await helper.set('db_meta', { sourceProvider: 'legacy' });
const now = Date.now();
let probes = 0;
DB.fetchReleaseSha = async () => { probes++; return ''; };
await Promise.all([DB.probePrimary(now), DB.probePrimary(now)]);
await DB.probePrimary(now + 86399999);
assert.equal(probes, 1);
await DB.probePrimary(now + 86400000);
assert.equal(probes, 2);
DB.data = { tag: {} };
DB.ensureWorker();
timers.get(15000)();
assert.equal(DB.worker, null);
DB.ensureWorker();
DB.worker.onmessage({ data: { type: 'initReady' } });
const pending = DB.search('term');
DB.worker.onerror();
assert.equal((await pending).length, 0);
assert.equal(DB.pendingSearches.size, 0);
assert.equal(timers.size, 0);
assert.deepEqual(revoked, ['blob:local', 'blob:local']);
console.log('[PASS] 完整元数据、代次和清理竞态、内存降级、24 小时探测与 Worker 失败释放');

// 只装载观察器定义，不运行整页启动逻辑。
const observers = vm.createContext({
    Node: class {}, document: { contains: () => true },
    MutationObserver: class { constructor(callback) { this.fire = callback; } },
    clearTimeout() {}, setTimeout(callback) { observers.flush = callback; return 1; },
    GALLERY_SELECTORS: { coverLink: 'a.cover', gallery: '.gallery' },
    resetSingleGalleryEnhancementState() {},
    runUITranslation() {}, runContentTranslation() {}, ReadingMode: { refresh() {} },
    refreshGalleryEnhancements(nodes) { observers.refreshed = nodes; }
});
const bootstrap = fs.readFileSync('src/modules/bootstrap.js', 'utf8');
vm.runInContext(bootstrap.slice(0, bootstrap.indexOf('    function initDynamicObservers')), observers);
const gallery = new observers.Node();
gallery.matches = () => false;
const leaf = { matches: () => true, parentElement: gallery };
observers.processObservedNodes([leaf, leaf]);
assert.equal(observers.refreshed.length, 1);
const observer = observers.createContentObserver();
const managed = { closest: sel => sel.includes('.nh-tag-blacklist-btn') };
observer.fire([{ target: managed, type: 'childList', addedNodes: [{}] }]);
assert.equal(observers.flush, undefined);
const cover = { closest: sel => sel === '.gallery' ? gallery : null, matches: sel => sel === 'a.cover' };
observer.fire([{ target: cover, type: 'attributes', attributeName: 'href' }]);
observers.refreshed = null;
observers.flush();
assert.equal(observers.refreshed[0], gallery);
const nav = observers.createNavbarObserver();
observers.flush = null;
nav.fire([{ target: managed, addedNodes: [gallery], removedNodes: [] }]);
assert.equal(observers.flush, null);
console.log('[PASS] 观察器过滤、父节点去重和单画廊刷新');

// 用可控矩形模拟导航切换，验证尺寸和属性回调不依赖文本指纹变化。
const frames = [];
const watchers = [];
class Watcher {
    targets = new Set();
    constructor(callback) { this.fire = callback; watchers.push(this); }
    observe(node) { this.targets.add(node); }
    disconnect() { this.targets.clear(); }
}
function makeNavbar() {
    const item = (left, top, height = 44) => ({
        rect: { left, top, width: 60, height },
        getBoundingClientRect() { return this.rect; },
        matches: () => true, closest: () => null
    });
    const toggle = { ...item(0,0), getAttribute: () => 'drawer' };
    const own = { ...item(0,0), matches: () => false };
    const first = item(0,44), second = item(60,44);
    const left = {
        ...item(0,0), children:[own, item(0,0,0), first, second], dataset:{},
        textContent:'相同菜单', querySelector: () => null, closest: () => root
    };
    const drawer = { closest: () => null, contains: node => node === left };
    const root = {
        nodeType:1, isConnected:true, matches: () => true, closest: () => null,
        querySelector: () => left,
        querySelectorAll: selector => selector.includes('.collapse,') ? [toggle,drawer] : [toggle]
    };
    return {root, left, second, toggle, drawer};
}
let bar = makeNavbar();
let refreshes = 0;
Object.assign(observers, {
    LANG_IDS: vm.runInContext('LANG_IDS', context),
    getComputedStyle: node => ({visibility:'visible', flexDirection:node.direction || 'row'}),
    ResizeObserver:Watcher, MutationObserver:Watcher,
    requestAnimationFrame(fn) { return frames.push(fn); },
    setupSearchUI() {}, refreshNavbarUI() { refreshes++; }
});
observers.document.querySelector = () => bar.root;
observers.document.getElementById = id => id === 'drawer' ? bar.drawer : null;
vm.runInContext(fs.readFileSync('src/modules/settings-navbar.js','utf8'), observers);
const changes = observers.createNavbarObserver();
const [resize, attributes] = watchers;
observers.flush();
assert.deepEqual([...resize.targets], [bar.root,bar.left]);
assert.deepEqual([...attributes.targets], [bar.toggle,bar.drawer]);
frames.shift()();
assert.equal(bar.left.dataset.nhNavLayout,'inline'); // 原站几何优先于可见开关
bar.second.rect = {left:1,top:88,width:60,height:44};
resize.fire();
attributes.fire();
assert.equal(frames.length,1);
frames.shift()();
assert.equal(bar.left.dataset.nhNavLayout,'drawer');
bar.left.rect.height = 0;
bar.toggle.rect.height = 0;
assert.equal(observers.detectNavbarLayout(bar.left),'drawer');
const old = bar;
bar = makeNavbar();
bar.left.rect.height = 0;
old.root.isConnected = false;
changes.fire([{target:{},addedNodes:[bar.root],removedNodes:[old.root]}]);
observers.flush();
frames.shift()();
assert.equal(refreshes,2);
assert.deepEqual([...resize.targets],[bar.root,bar.left]);
assert.deepEqual([...attributes.targets],[bar.toggle,bar.drawer]);
assert.equal(bar.left.dataset.nhNavLayout,'drawer');
bar.left.rect.height = 44;
bar.left.children = [];
bar.toggle.rect.height = 0;
bar.left.direction = 'column';
assert.equal(observers.detectNavbarLayout(bar.left),'drawer');
bar.left.direction = 'row';
attributes.fire();
frames.shift()();
assert.equal(bar.left.dataset.nhNavLayout,'inline');
console.log('[PASS] 导航几何优先、收起状态、帧合并、同内容节点替换与观察器重绑');
