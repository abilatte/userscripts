import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';

// 用可手动完成的 Image 和定时器精确控制请求次序，所有地址只作为标识符。
const images = [];
const timers = new Set();
let mobile = false;
class FakeImage {
    set src(value) {
        this.url = value;
        images.push(this);
    }
    removeAttribute(key) {
        assert.equal(key, 'src');
        this.cancelled = true;
    }
}
function element() {
    const classes = new Set();
    return {
        dataset: {}, children: [], style: {},
        classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name),
            toggle(name,on) { if (on) classes.add(name); else classes.delete(name); } },
        appendChild(item) { this.children.push(item); },
        remove() { this.removed = true; }
    };
}
class History {
    state = { app: 17 };
    pushState(state) { this.state = state; this.pushed = true; }
    replaceState(state) { this.state = state; this.replaced = true; }
    back() { this.wentBack = true; }
}
const context = vm.createContext({
    window: { matchMedia: () => ({ matches: mobile }), addEventListener() {}, removeEventListener() {} },
    document: { createElement: element }, Image: FakeImage,
    queueMicrotask, History, history: new History(), location: { href: 'local' }, crypto: { randomUUID },
    buildImageCandidateUrls: path => [path + '/0', path + '/1'],
    Config: { get: () => null },
    getUIText: key => key, queryAll: () => [],
    IntersectionObserver: class { disconnect() {} },
    setTimeout(callback, ms) {
        assert.equal(ms, 25000);
        timers.add(callback);
        return callback;
    },
    clearTimeout: timer => timers.delete(timer)
});
for (const name of ['image-loader', 'reader-policy', 'reader-images', 'reader-view', 'reading-mode']) {
    const filename = `src/modules/${name}.js`;
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
}
const { ImageLoader: loader, ReaderImages, ReaderView, ReadingMode: reader } =
    vm.runInContext('({ImageLoader, ReaderImages, ReaderView, ReadingMode})', context);

for (mobile of [false, true]) {
    const cap = mobile ? 2 : 4;
    images.length = 0;
    const slots = Array.from({ length: cap }, (_, i) => loader.subscribe('slot' + i));
    const queued = ['preload', 'nearby', 'jump', 'current'].map(name => loader.subscribe(name, name));
    assert.equal(images.length, cap);
    assert.equal(loader.snapshot().queued, 4);
    for (const name of ['current', 'jump', 'nearby', 'preload']) {
        images.at(-1).onload();
        assert.equal(images.at(-1).url, name + '/0');
        assert.equal(loader.snapshot().active, cap);
    }
    for (const task of [...slots, ...queued]) task.cancel();
    assert.equal(loader.snapshot().active, 0);
    assert.equal(timers.size, 0);
}
const preview = loader.subscribe(['page/0', 'page/1'], 'preload');
const first = images.at(-1);
const reading = loader.subscribe('page', 'current');
assert.equal(loader.snapshot().subscribers, 2);
assert.equal(loader.snapshot().active, 1);
preview.cancel();
preview.cancel();
assert.equal(await preview.promise, null);
assert.ok(!first.cancelled);
first.onerror();
assert.equal(images.at(-1).url, 'page/1');
images.at(-1).onload();
assert.equal(await reading.promise, 'page/1');
const timeout = loader.subscribe('late');
[...timers][0]();
assert.equal(images.at(-1).url, 'late/1');
images.at(-1).onerror();
assert.equal(await timeout.promise, null);
const retry = loader.subscribe('late');
assert.equal(images.at(-1).url, 'late/0');
retry.cancel();
assert.ok(images.at(-1).cancelled);
assert.equal(timers.size, 0);

for (mobile of [false,true]) {
    const cap = mobile ? 2 : 4;
    loader.setReaderLimit(1);
    const readers = Array.from({length:7},(_,i)=>loader.subscribe('reader'+i,'nearby',true));
    const previews = Array.from({length:5},(_,i)=>loader.subscribe('preview'+i,'current'));
    for (let n=1;n<=6;n++) {
        loader.setReaderLimit(n);
        assert.equal(loader.snapshot().readerActive,n);
        assert.equal(loader.snapshot().active,n+cap);
        assert.equal(loader.snapshot().limit,cap);
    }
    loader.setReaderLimit(1);
    assert.equal(loader.snapshot().readerActive,6);
    readers[0].cancel();
    await Promise.resolve();
    assert.equal(loader.snapshot().readerActive,5);
    const closing = Object.assign(Object.create(ReaderImages.prototype), {
        events:{abort(){}}, pending:new Map(readers.entries())
    });
    closing.dispose();
    assert.equal(loader.snapshot().readerLimit,cap);
    assert.equal(loader.snapshot().active,cap);
    previews.forEach(request=>request.cancel());
    assert.equal(timers.size,0);
}

const view = Object.assign(Object.create(ReaderView.prototype), {
    scrollbarTrack: element(), scrollbarItems: new Map(), pageStates: new Map(), totalPages: 501
});
view.syncScrollbarItems();
assert.equal(view.scrollbarItems.size, 0);
view.updateScrollbarItem(2, 'error');
mobile = false;
view.syncScrollbarItems();
assert.equal(view.scrollbarItems.size, 100);
for (let page = 1; page <= 501; page++) {
    const item = view.segmentFor(page);
    assert.ok(Number(item.dataset.pageNumber) <= page && Number(item.dataset.lastPage) >= page);
}
view.updateActiveScrollbarItem(4);
assert.ok(view.segmentFor(1).classList.contains('is-active'));
assert.equal(view.segmentFor(4).dataset.state, 'error');
for (let i = 1; i <= 5; i++) view.updateScrollbarItem(i, 'loaded');
assert.equal(view.segmentFor(2).dataset.state, 'loaded');
// 501 页不能整除 100，最后一段有 6 页。气泡只报告当前页。
assert.equal(view.segmentFor(501).style.flexGrow, '6');
const edge = Object.create(reader);
edge.view = view;
edge.totalPages = 501;
view.scrollbarRoot = element();
view.scrollbarTrack.clientHeight = 1002;
view.scrollbarTrack.getBoundingClientRect = () => ({top: 20, height: 1002});
view.scrollbarPopper = element();
view.scrollbarPopper.style.setProperty = (key, value) => { view.scrollbarPopper.style[key] = value; };
view.scrollbarThumb = element();
view.scrollContainer = { scrollHeight:100200, clientHeight:2000, scrollTop:0 };
view.pagesRoot = { children:Array.from({length:501},(_,i)=>({
    offsetTop:i*200, offsetHeight:200, dataset:{pageNumber:String(i+1)}
})) };
edge.updateStatus = () => dragEvents.push(edge.currentPage);
edge.scheduleSaveProgress = () => {};
for (const scrollTop of [0,10,20]) {
    view.scrollContainer.scrollTop = scrollTop;
    edge.updateScrollbarThumb();
    assert.equal(view.scrollbarThumb.style.height,'20px');
    assert.equal(view.scrollbarThumb.style.transform,'translateY('+(scrollTop/100)+'px)');
    assert.equal(edge.currentPage,1);
}
view.scrollContainer.scrollTop = 0;
const bubble = view.scrollbarPopper;
const hovering = () => view.scrollbarRoot.classList.contains('is-hovering');
edge.pointAtScrollbar(621);
assert.equal(hovering(),false);
edge.pointAtScrollbar(21);
assert.ok(hovering());
assert.equal(bubble.textContent,'1 / 501');
assert.equal(bubble.style['--nh-reading-scrollbar-popper-y'], '0px');
view.scrollContainer.scrollTop = 98200;
edge.currentPage = 501;
edge.updateScrollbarThumb();
assert.equal(hovering(),false);
edge.pointAtScrollbar(1021);
assert.ok(hovering());
assert.equal(bubble.style['--nh-reading-scrollbar-popper-y'], '974px');
assert.equal(bubble.textContent,'501 / 501');
view.updateScrollbarItem(501, 'loading');
view.updateScrollbarItem(501, 'error');
view.updateScrollbarItem(500, 'loading');
assert.equal(view.segmentFor(500).dataset.state, 'error');
assert.equal(bubble.textContent,'501 / 501');
view.updateScrollbarItem(501, 'loaded');
assert.equal(view.segmentFor(500).dataset.state, 'loading');
view.updateScrollbarItem(500, 'loaded');
assert.equal(view.segmentFor(500).dataset.state, 'wait');
assert.equal(bubble.dataset.state,undefined);
const dragEvents = [];
edge.pauseImages = () => dragEvents.push('pause');
edge.resumeImages = () => dragEvents.push('resume');
view.scrollbarRoot.setPointerCapture = id => dragEvents.push('capture '+id);
const pointer = {pointerId: 8, button: 0, isPrimary: true, clientY: 21, preventDefault(){}, stopPropagation(){}};
edge.handleScrollbarPointerDown(pointer);
edge.handleScrollbarPointerMove({...pointer,clientY: 621.5});
assert.ok(Math.abs(view.scrollContainer.scrollTop-59150)<1e-8);
assert.equal(bubble.textContent,'297 / 501');
assert.ok(Math.abs(parseFloat(bubble.style['--nh-reading-scrollbar-popper-y'])-587.5)<1e-8);
edge.finishScrollbarPointer({...pointer,type:'pointercancel',pointerId: 9});
assert.ok(edge.isDraggingScrollbar);
edge.finishScrollbarPointer({...pointer,type:'lostpointercapture'});
assert.deepEqual(dragEvents, ['capture 8','pause',1,297,'resume']);
assert.equal(view.pointerY,null);
assert.equal(hovering(),false);
assert.ok(!edge.isDraggingScrollbar);
assert.equal(view.grabOffset,null);
view.scrollContainer.scrollHeight = 2000;
edge.updateScrollbarThumb();
assert.equal(view.scrollbarThumb.style.height,'1002px');
assert.equal(view.scrollbarThumb.style.transform,'translateY(0px)');
console.log('[PASS] 连续位移、滑块命中、静止指针、纯页码、拖动及捕获丢失恢复');
mobile = true;
view.syncScrollbarItems();
mobile = false;
view.totalPages = 50;
view.syncScrollbarItems();
assert.equal(view.scrollbarItems.size, 50);

const requested = [];
const children = Array.from({ length: 500 }, (_, index) => ({
    querySelector: () => index + 1
}));
const session = Object.assign(Object.create(ReaderImages.prototype), {
    pagesRoot: { children }, scrollContainer: {}, loadImage: page => { if (page) requested.push(page); }
});
reader.view = { pagesRoot: session.pagesRoot, scrollContainer: session.scrollContainer };
reader.images = session;
reader.isOpen = () => true;
reader.syncCurrentPage = () => {};
reader.beginScrollbarDrag(5);
for (let i = 1; i <= 500; i++) {
    reader.currentPage = i;
    session.primeNearbyImages(i - 1);
}
assert.equal(requested.length, 0);
reader.endScrollbarDrag(5);
assert.deepEqual(requested, [500, 499]);
requested.length = 0;
session.primeNearbyImages(50);
assert.deepEqual(requested, [51, 52, 50, 53, 54]);
mobile = true;
requested.length = 0;
session.primeNearbyImages(50);
assert.deepEqual(requested, [51, 52, 50, 53]);

for (const n of [0,1,15]) {
    context.Config.get = () => n;
    requested.length = 0;
    session.primeNearbyImages(50);
    assert.deepEqual(requested,n ? [51,52,50,...Array.from({length:n-1},(_,i)=>53+i)] : [51]);
}
context.Config.get = key => key==='readingModeScrollStepPercent' ? 55 : 'width';
context.isEditableKeyTarget = () => false;
reader.scrollContainer.clientHeight = 800;
const steps = [];
reader.scrollContainer.scrollBy = ({top})=>steps.push(top);
reader.hideTools = () => {};
for (const [key,shiftKey] of [[' '],[' ',true],['PageDown'],['PageUp'],['ArrowDown'],['ArrowUp']]) {
    reader.handleKeydown({key,shiftKey,target:{},preventDefault(){}});
}
assert.deepEqual(steps,[440,-440,440,-440,440,-440]);

reader.currentPage = 1;
reader.applyOverlayPreferences = () => {};
reader.resumeImages = () => {};
Object.assign(reader.scrollContainer, { scrollLeft: 12, scrollTop: 34, clientWidth: 200, clientHeight: 200 });
for (const [width, height] of [[0, 100], [100, 0]]) {
    children[0].getBoundingClientRect = () => ({ width, height, left: 0, top: 0 });
    reader.changeLayout(() => {});
    assert.equal(reader.scrollContainer.scrollTop, 34);
    assert.equal(reader.scrollContainer.scrollLeft, 12);
}
let size = 100;
children[1].getBoundingClientRect = () => ({ width: size, height: size, left: 0, top: 0 });
reader.pagesRoot.contains = () => true;
context.document.elementFromPoint = () => ({ closest: () => children[1] });
reader.changeLayout(() => { size = 200; }, 30, 40);
assert.equal(reader.scrollContainer.scrollTop, 74);
assert.equal(reader.scrollContainer.scrollLeft, 42);

reader.route = 'local';
reader.pushHistoryEntry(false);
assert.ok(context.history.pushed);
const id = reader.sessionId;
reader.pushHistoryEntry(true);
assert.ok(context.history.replaced);
assert.notEqual(reader.sessionId, id);
assert.equal(context.history.state.app, 17);
reader.bindPopstate();
let closed = false;
reader.close = options => { closed = options.fromHistory; };
reader.popstateHandler({ state: context.history.state });
assert.equal(closed, false);
reader.popstateHandler({ state: { nhReaderSessionId: id } });
assert.equal(closed, true);
reader.releaseHistoryEntry(true);
assert.ok(!context.history.wentBack);
console.log('[PASS] 图片并发、调度、订阅、超时回退与重试、滚动条分段、500 页拖动、缩放锚点和历史会话');

// 通过真实 openGallery → refresh → close 路径检查列表页会话。
const effects = [];
const integration = vm.createContext({
    window: context.window, crypto: { randomUUID }, History, history: new History(),
    location: { href: 'local/list' }, document: {
        body: { ...element(), contains: () => true }, documentElement: element(), getElementById: () => null
    },
    ResizeObserver: class {
        constructor(callback) { this.callback = callback; }
        observe() {}
        disconnect() {}
    },
    Config: { get: () => true, flush() {} }, Styles: { ensureFeatureStyles() {} },
    GalleryMeta: { get: async () => ({ pages: Array(40).fill({}) }) }, CDN: { ensure() {} },
    ReadingModeStorage: { get: () => null, set: (id, info) => effects.push([id, info.page]) },
    isGalleryDetailRoute: () => false, getGalleryNodes: () => [],
    applyReadingProgressBadges: (_, id) => effects.push(['badge', id]),
    console, showToast: assert.fail, getUIText: key => key
});
const api = vm.runInContext(fs.readFileSync('src/modules/reading-mode.js', 'utf8') + '\nReadingMode', integration);
const scroller = { clientWidth: 800, clientHeight: 600, scrollTop: 125 };
const page = { offsetTop: 100, offsetHeight: 100 };
api.buildOverlay = () => {
    api.view = { overlay: element(), scrollContainer: scroller, pagesRoot: { children: { 6: page } }, syncScrollbarItems() {} };
    api.images = { setupLazyObserver() {}, dispose() {}, updatePreload() {} };
};
const syncCurrentPage = api.syncCurrentPage;
for (const name of ['syncCurrentPage', 'bindKeydown', 'unbindKeydown', 'stopAutoScroll',
    'applyOverlayPreferences', 'updateScrollbarThumb', 'showTools', 'updateEntryButtonText']) {
    api[name] = () => {};
}
api.scrollToPage = n => { api.currentPage = n; api.rememberResizeAnchor(); };
const returnFocus = { isConnected: true, focus: () => effects.push('focus') };
await api.openGallery({ galleryId: 42, startPage: 7, source: 'preview', returnFocus, reuseHistory: true });
api.refresh();
assert.ok(api.isOpen() && integration.history.replaced);
assert.equal(api.currentPage, 7);
assert.equal(effects.length, 0);
page.offsetHeight = 200;
page.offsetTop = 200;
scroller.clientWidth = 600;
api.resizeObserver.callback([{ target: scroller }]);
assert.equal(scroller.scrollTop, 250);
api.close();
assert.deepEqual(effects, [['42', 7], 'focus', ['badge', '42']]);
assert.ok(integration.history.wentBack);
console.log('[PASS] 列表预览转阅读、指定页、重排比例、焦点和进度回写');

const saved = { page: 23, total: 40, updatedAt: 12 };
integration.ReadingModeStorage.get = () => saved;
integration.ReadingModeStorage.set = (_, record) => Object.assign(saved, record);
integration.setTimeout = setTimeout;
integration.clearTimeout = clearTimeout;
api.scrollToPage = reader.scrollToPage;
vm.runInContext(fs.readFileSync('src/modules/reader-policy.js', 'utf8'), integration);
api.syncCurrentPage = syncCurrentPage;
api.scheduleScrollbarThumbUpdate = () => {};
scroller.scrollHeight = 8000;
api.updateStatus = () => {};
scroller.scrollTo = ({top}) => { scroller.scrollTop = top; };
const setup = api.buildOverlay;
api.buildOverlay = () => {
    setup();
    api.view.updateActiveScrollbarItem = () => {};
    api.images.primeNearbyImages = () => {};
    api.view.pagesRoot.children = Array.from({length:40}, (_,i) => ({
        offsetTop:i*200,offsetHeight:200,dataset:{pageNumber:String(i+1)}
    }));
};
for (const startPage of [1, 7]) {
    integration.history.state = { site: 'kept', nhPreviewSessionId: 'preview' };
    await api.openGallery({ galleryId: 42, startPage, source: 'preview', reuseHistory: true });
    assert.equal(api.initialPage, startPage);
    const effectCount = effects.length;
    scroller.scrollTop += 1;
    api.handleReaderScroll();
    api.syncCurrentPage();
    assert.equal(api.currentPage, startPage);
    assert.equal(api.hasChangedPage, false);
    assert.equal(integration.history.state.site, 'kept');
    assert.ok(!integration.history.state.nhPreviewSessionId && integration.history.state.nhReaderSessionId);
    api.persistProgress();
    api.close();
    assert.equal(effects.length, effectCount);
    assert.deepEqual(saved, { page: 23, total: 40, updatedAt: 12 });
}
for (const previous of [23, 7, null]) {
    let record = previous ? { page: previous, total: 40 } : null;
    integration.ReadingModeStorage.get = () => record;
    integration.ReadingModeStorage.set = (_, value) => { record = value; };
    await api.openGallery({galleryId:42, startPage:7, source:'preview'});
    assert.equal(api.hasChangedPage, false);
    if (previous === 23) {
        scroller.scrollTop += 200;
        api.handleReaderScroll();
        api.syncCurrentPage();
    } else {
        api.scrollToPage(8);
        await new Promise(resolve => setTimeout(resolve, 160));
        assert.equal(record.page, 8);
    }
    assert.equal(api.currentPage, 8);
    assert.equal(api.hasChangedPage, true);
    api.scrollToPage(7);
    assert.equal(api.hasChangedPage, true);
    const count = effects.length;
    api.close();
    assert.equal(record.page, 7);
    assert.deepEqual(effects.slice(count), [['badge','42']]);
}
integration.ReadingModeStorage.get = () => saved;
integration.ReadingModeStorage.set = (_, record) => Object.assign(saved, record);
await api.openGallery({ galleryId: 42, startPage: 1, source: 'preview' });
api.scrollToPage(2);
assert.notEqual(api.currentPage, api.initialPage);
api.close();
assert.equal(saved.page, 2);
assert.deepEqual(effects.at(-1), ['badge', '42']);
let fresh;
integration.ReadingModeStorage.get = () => fresh;
integration.ReadingModeStorage.set = (_, record) => { fresh=record; };
const beforeFresh = effects.length;
await api.openGallery({galleryId:43,startPage:1,source:'preview'});
api.close();
assert.equal(fresh,undefined);
assert.equal(effects.length,beforeFresh);
await api.openGallery({galleryId:43,startPage:2,source:'preview'});
api.persistProgress();
api.close();
assert.equal(fresh.page,2);
assert.deepEqual(effects.at(-1),['badge','43']);
console.log('[PASS] 轻滚 1px 保留 23/40，原进度 23、7 或无记录时翻页 7→8→7 均保存 7 并更新角标');

{
    let signal;
    const env = vm.createContext({
        AbortController, setTimeout, clearTimeout, URL, console: { warn() {} },
        window: { location: { origin: 'https://local.invalid' } }, document: { cookie: '' },
        NhentaiUserscriptBridge: { syncCdnFromPageData: () => false },
        Config: { get: () => '' }, API_ENDPOINTS: { cdnConfig: '/api/v2/cdn' },
        fetch(_, init) { signal = init.signal; return new Promise(() => {}); }
    });
    for (const name of ['detail-blacklist','cdn-utils']) {
        vm.runInContext(fs.readFileSync('src/modules/' + name + '.js','utf8'), env);
    }
    const cdn = vm.runInContext('CDN', env);
    const first = cdn.ensure(10);
    assert.equal(first, cdn.ensure());
    assert.equal((await first)[0], 'https://i1.nhentai.net');
    assert.ok(signal.aborted);
    assert.equal(cdn.loadPromise, null);
    env.fetch = async () => ({ ok: true, json: async () => ({ image_servers: ['https://local.invalid'] }) });
    assert.equal((await cdn.ensure())[0], 'https://local.invalid');
    console.log('[PASS] CDN 永久挂起时终止请求、回退并允许重新探测');
}
