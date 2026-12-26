import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';

// 用可手动完成的 Image 和定时器精确控制请求次序，所有地址只作为标识符。
const images = [];
const timers = new Set();
const trims = new Set();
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
    document: { createElement: element, getElementById: () => null }, Image: FakeImage,
    queueMicrotask, History, history: new History(), location: { href: 'local' }, crypto: { randomUUID },
    buildImageCandidateUrls: path => [path + '/0', path + '/1'],
    Config: { get: () => null },
    getUIText: key => key, queryAll: () => [],
    IntersectionObserver: class { disconnect() {} },
    setTimeout(callback, ms) {
        if (ms === 250) {
            trims.add(callback);
            return callback;
        }
        assert.equal(ms, 25000);
        timers.add(callback);
        return callback;
    },
    clearTimeout: timer => timers.delete(timer) || trims.delete(timer)
});
for (const name of ['dom-utils', 'image-loader', 'reader-policy', 'reader-images', 'reader-view', 'reading-mode']) {
    const filename = `src/modules/${name}.js`;
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
}
const { ImageLoader: loader, ReaderImages, ReaderView, ReadingMode: reader } =
    vm.runInContext('({ImageLoader, ReaderImages, ReaderView, ReadingMode})', context);

function partialSession(fields) {
    return Object.assign(Object.create(ReaderImages.prototype), {
        mountTimers: new Map(), manual: { waiting: new Set(), running: new Set() }
    }, fields);
}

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

// 共享任务只占一个槽位。原归属的最后一个订阅离开时，排队和运行中都要交接。
{
    loader.setReaderLimit(1);
    const preview = loader.subscribe('shared');
    const another = loader.subscribe('shared');
    const reader = loader.subscribe('shared', 'current', true);
    const inFlight = images.at(-1);
    preview.cancel();
    assert.equal(loader.snapshot().readerActive, 0);
    another.cancel();
    another.cancel();
    assert.equal(loader.snapshot().readerActive, 1);
    assert.equal(loader.snapshot().active, 1);
    const queued = loader.subscribe('next', 'current', true);
    assert.ok(queued.queued && !inFlight.cancelled);
    inFlight.onload();
    assert.equal(await reader.promise, 'shared/0');
    assert.equal(images.at(-1).url, 'next/0');
    const joined = loader.subscribe('next');
    queued.cancel();
    assert.equal(loader.snapshot().readerActive, 0);
    joined.cancel();

    const busy = loader.subscribe('busy', 'current', true);
    const slots = Array.from({ length: loader.snapshot().limit }, (_, i) => loader.subscribe('slot' + i));
    const owner = loader.subscribe('waiting');
    const follower = loader.subscribe('waiting', 'current', true);
    assert.ok(owner.queued && follower.queued);
    owner.cancel();
    slots[0].cancel();
    await Promise.resolve();
    assert.ok(follower.queued, '预览释放的槽位不能启动仅剩阅读器的排队任务');
    busy.cancel();
    await Promise.resolve();
    assert.ok(!follower.queued && loader.snapshot().readerActive === 1);
    follower.cancel();
    slots.forEach(slot => slot.cancel());
    loader.setReaderLimit(0);
    assert.equal(loader.snapshot().active + loader.snapshot().readerActive + timers.size, 0);
    console.log('[PASS] 预览与阅读器共享任务在排队、下载中双向交接并发槽位');
}

// 移动端预览先占两槽，P1 排队。阅读器另起 P4 后，预览退出把两个在途请求交给阅读器。
{
    mobile = true;
    images.length = 0;
    loader.setReaderLimit(1);
    const pages = ['P2', 'P3', 'P1'];
    const previews = pages.map(page => loader.subscribe(page, 'preload'));
    const readers = [...pages, 'P4'].map(page => loader.subscribe(page, 'current', true));
    previews.forEach(task => task.cancel());
    await Promise.resolve();
    const [p2, p3, p4] = images;
    assert.deepEqual(images.map(image => image.url), ['P2/0', 'P3/0', 'P4/0']);
    assert.equal(loader.snapshot().readerActive, 3);
    assert.ok(readers[2].queued);

    // P4 后入队，重试时仍要插到同优先级的 P2 和尚未下载的 P1 前面。
    for (const [image, remaining] of [[p2, 2], [p4, 1]]) {
        image.onerror();
        await Promise.resolve();
        assert.equal(images.length, 3, '交接超额期间不应启动备用源');
        assert.equal(loader.snapshot().readerActive, remaining);
        assert.equal(timers.size, remaining);
    }
    p3.onerror();
    const pending = () => images.filter(image => image.onload);
    for (const expected of ['P3/1', 'P4/1', 'P2/1', 'P1/0']) {
        assert.deepEqual(pending().map(image => image.url), [expected]);
        assert.equal(loader.snapshot().readerActive, 1);
        assert.equal(timers.size, 1);
        pending()[0].onload();
    }
    assert.deepEqual(await Promise.all(readers.map(task => task.promise)), ['P2/1', 'P3/1', 'P1/0', 'P4/1']);
    assert.equal(loader.snapshot().active + loader.snapshot().queued + timers.size, 0);
    loader.setReaderLimit(0);
    console.log('[PASS] 移动端预览交接 3 个在途主源，readerLimit=1 时备用源逐个下载');
}

// 恢复自动并发后，预览和阅读器重新共用设备上限。超时与 onerror 走同一条回退路径。
{
    mobile = true;
    images.length = 0;
    loader.setReaderLimit(2);
    const tasks = [true, true, false, false].map((reader, i) => loader.subscribe('cap' + i, 'current', reader));
    loader.setReaderLimit(0);
    [...timers][0]();
    images[2].onerror();
    assert.equal(images.length, 4);
    assert.equal(loader.snapshot().active, 2);
    assert.ok(tasks[0].queued && tasks[2].queued);
    tasks[0].cancel();
    images[1].onload();
    assert.equal(images.at(-1).url, 'cap2/1');
    assert.equal(timers.size, 2);
    tasks.forEach(task => task.cancel());
    await Promise.resolve();
    assert.equal(loader.snapshot().subscribers + timers.size, 0);
    console.log('[PASS] 恢复自动上限后，超时和失败回退共用移动端两槽，排队重试可取消');
}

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
    const closing = partialSession({
        events:{abort(){}}, pending:new Map(readers.entries())
    });
    closing.dispose();
    assert.equal(loader.snapshot().readerLimit,cap);
    assert.equal(loader.snapshot().active,cap);
    previews.forEach(request=>request.cancel());
    assert.equal(timers.size,0);
}

// 单线程慢网下，连续跳页只留最新一组排队任务，不打断在途图片。
{
    mobile = false;
    loader.setReaderLimit(1);
    const figures = Array.from({ length: 100 }, (_, index) => {
        const figure = element();
        const img = element();
        img.dataset = { path: 'img' + index, pageNumber: String(index + 1), loadState: 'wait' };
        img.closest = () => figure;
        figure.querySelector = () => img;
        return figure;
    });
    const observed = new Set();
    const session = partialSession({
        pagesRoot: { children: figures }, view: { updateScrollbarItem() {} },
        events: new AbortController(), pending: new Map(), preload: null,
        lazyObserver: { observe: img => observed.add(img), unobserve: img => observed.delete(img), disconnect() {} }
    });
    const img = index => figures[index].querySelector();
    session.primeNearbyImages(0);
    const inFlight = images.at(-1);
    session.primeNearbyImages(30, 'jump');
    session.loadImage(img(31), 'current');
    session.primeNearbyImages(65, 'jump');
    assert.equal(loader.snapshot().queued, 5);
    assert.equal(session.pending.size, 6);
    assert.ok(!inFlight.cancelled);
    for (const index of [1,2,3,29,30,31,32,33]) {
        assert.ok(observed.has(img(index)));
        assert.equal(img(index).dataset.loadState, 'wait');
        assert.equal(figures[index].dataset.loadState, 'wait');
    }
    inFlight.onload();
    assert.equal(images.at(-1).url, 'img65/0');
    await Promise.resolve();
    assert.equal(img(0).src, 'img0/0');
    assert.equal(img(30).src, undefined);
    const get = context.Config.get;
    context.Config.get = () => 0;
    session.updatePreload(65);
    assert.equal(loader.snapshot().queued, 0);
    session.loadImage(img(31), 'current');
    images.at(-1).onload();
    assert.equal(images.at(-1).url, 'img31/0');
    // 预取为 0 时仍保留部分可见页。另一页退出窗口不能撤掉共享的预览订阅。
    session.scrollContainer = { clientHeight: 150, getBoundingClientRect() { return { top: 17, bottom: 17 + this.clientHeight }; } };
    figures[32].getBoundingClientRect = () => ({ top: 117, bottom: 217 });
    figures[33].getBoundingClientRect = () => ({ top: 270, bottom: 370 });
    session.loadImage(img(32), 'current');
    session.loadImage(img(33), 'preload');
    const shared = loader.subscribe('img33', 'preload');
    session.primeNearbyImages(31);
    assert.ok(session.pending.get(img(32)).queued);
    assert.equal(img(33).dataset.loadState, 'wait');
    assert.equal(img(33).dataset.loaded, undefined);
    assert.ok(shared.queued);
    session.scrollContainer.clientHeight = 100;
    session.primeNearbyImages(31);
    assert.ok(session.pending.get(img(32)).queued, '边缘缓冲内暂不撤销');
    figures[32].getBoundingClientRect = () => ({ top: 198, bottom: 298 });
    session.primeNearbyImages(31);
    assert.equal(img(32).dataset.loadState, 'wait');
    images.at(-1).onload();
    assert.equal(images.at(-1).url, 'img33/0');
    images.at(-1).onload();
    assert.equal(await shared.promise, 'img33/0');
    assert.equal(img(33).src, undefined);
    context.Config.get = get;
    session.dispose();
    assert.equal(loader.snapshot().subscribers, 0);
    assert.equal(timers.size, 0);
    console.log('[PASS] 连续跳页撤销过期排队任务、保留在途请求、可见页可再次加载');
}

// 用真实订阅和 DOM 两阶段加载。这里的 src 持有数独立于内部回收集合。
{
    const original = { ...context };
    let preload = null;
    function node(tag) {
        return Object.assign(element(), {
            tag, naturalWidth: 700, naturalHeight: 950,
            listeners: {},
            addEventListener(type, listener, options) { this.listeners[type] = { listener, options }; },
            appendChild(child) { this.children.push(child); child.parent = this; },
            remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); },
            closest: function () { return this.parent; },
            matches() { return tag === 'img'; },
            hasAttribute(name) { return Object.hasOwn(this, name); },
            removeAttribute(name) { delete this[name]; },
            querySelector(selector) {
                return this.children.find(child => child.tag === selector || child.className?.includes(selector.slice(1)));
            }
        });
    }
    Object.assign(context, {
        AbortController, document: { createElement: node },
        Config: { get: key => key === 'readingModePreloadAhead' ? preload : 'zh' },
        queryOne: (root, selector) => root.querySelector(selector),
        queryAll: root => root.children.map(figure => figure.querySelector('img')),
        IntersectionObserver: class {
            observed = new Set();
            constructor(callback) { this.callback = callback; }
            observe(img) { this.observed.add(img); }
            unobserve(img) { this.observed.delete(img); }
            disconnect() { this.observed.clear(); }
            enter(img) { this.callback([{ target: img, isIntersecting: true, intersectionRatio: 1 }], this); }
        }
    });
    function open(size) {
        images.length = 0;
        const view = Object.assign(Object.create(ReaderView.prototype), {
            pagesRoot: node('div'), scrollContainer: { clientHeight: 90, scrollTop: 0,
                getBoundingClientRect() { return { top: 32.25, bottom: 32.25 + this.clientHeight }; } },
            scrollbarItems: new Map(), pageStates: new Map(), totalPages: size, scrollbarTrack: element(),
            updateFailures(failures, retrying) { this.status = [failures.size, retrying]; }
        });
        const pages = Array.from({ length: size }, (_, i) => ({
            path: 'p' + (i + 1), width: i ? 800 : 0, height: i ? 1000 : 0
        }));
        const session = new ReaderImages({ pages }, view);
        const figures = view.pagesRoot.children;
        figures.forEach((figure, i) => Object.assign(figure, {
            offsetTop: i * 100, offsetHeight: 100,
            getBoundingClientRect() {
                const top = 32.25 + this.offsetTop - view.scrollContainer.scrollTop;
                return { top, bottom: top + this.offsetHeight };
            }
        }));
        const img = n => figures[n - 1].querySelector('img');
        const jump = n => {
            view.scrollContainer.scrollTop = (n - 1) * 100;
            session.primeNearbyImages(n - 1);
        };
        view.syncScrollbarItems();
        session.setupLazyObserver();
        const finish = async (n, ok = true, mount = true) => {
            const active = url => images.find(image => image.onload && image.url === url);
            const attempt = active('p' + n + '/0');
            assert.ok(attempt, 'active page ' + n);
            if (ok) attempt.onload();
            else {
                attempt.onerror();
                active('p' + n + '/1').onerror();
            }
            await Promise.resolve();
            if (ok && mount) session.handleImageLoad({ target: img(n) });
        };
        const drain = async () => {
            while (session.pending.size) {
                const next = images.find(image => image.onload);
                assert.ok(next);
                await finish(Number(next.url.slice(1, -2)));
            }
        };
        return { view, session, figures, img, jump, finish, drain };
    }
    for (mobile of [false, true]) {
        preload = null;
        const { view, session, figures, img, jump, finish, drain } = open(500);
        const held = () => figures.filter(figure => figure.querySelector('img').hasAttribute('src')).length;
        let peak = 0;
        for (let page = 1; page <= 500; page++) {
            jump(page);
            await drain();
            peak = Math.max(peak, held());
            assert.equal(img(page).dataset.loadState, 'loaded');
            assert.ok(img(page).src);
        }
        assert.equal(images.length, 500);
        assert.ok(peak <= (mobile ? 10 : 20));
        assert.equal(held(), mobile ? 6 : 11);
        assert.equal(held(), session.retention.resident.size);
        assert.equal(figures[0].style.aspectRatio, '700/950');
        assert.equal(figures[1].style.aspectRatio, '800/1000');
        assert.equal(img(1).style.aspectRatio, figures[0].style.aspectRatio);
        assert.equal(img(1).src, undefined);
        assert.equal(view.pageStates.get(1), 'evicted');
        if (!mobile) assert.equal(view.segmentFor(1).dataset.state, 'evicted');
        assert.ok(session.lazyObserver.observed.has(img(1)));
        session.handleImageError({ target: img(1) });
        assert.equal(figures[0].dataset.loadState, 'evicted');
        const observer = session.lazyObserver;
        session.setPaused(true);
        jump(1);
        observer.enter(img(1));
        assert.equal(observer.observed.size, 0);
        assert.ok(img(500).src && !session.pending.size);
        session.setPaused(false);
        assert.ok(session.lazyObserver.observed.has(img(1)));
        session.lazyObserver.enter(img(1));
        session.handleImageError({ target: img(1) }); // 旧事件不能污染新订阅
        assert.equal(img(1).dataset.loadState, 'loading');
        await finish(1);
        assert.equal(trims.size, 1);
        jump(1);
        await drain();
        assert.equal(trims.size, 0);
        assert.equal(img(1).src, 'p1/0');
        assert.equal(view.pageStates.get(1), 'loaded');
        assert.equal(session.failures.size, 0);
        assert.equal(img(500).dataset.loadState, 'evicted');
        preload = 15;
        jump(250);
        await drain();
        for (let page = 249; page <= 265; page++) assert.ok(img(page).src);
        jump(248);
        await drain();
        assert.ok(img(265).src, '保留预取末端两页缓冲');
        preload = 0;
        session.updatePreload(247);
        assert.equal(img(265).dataset.loadState, 'evicted');
        session.loadImage(img(1));
        await finish(1);
        assert.equal(trims.size, 1);
        [...trims][0]();
        assert.equal(img(1).dataset.loadState, 'evicted');
        for (let page = 2; page <= 32; page++) {
            session.loadImage(img(page));
            await finish(page);
            assert.ok(held() <= (mobile ? 10 : 20), '远处快速完成的请求不无限积累');
        }
        assert.equal(trims.size, 1);
        const lastObserver = session.lazyObserver;
        session.dispose();
        lastObserver.enter(img(1));
        assert.equal(lastObserver.observed.size + timers.size + trims.size + loader.snapshot().subscribers, 0);
        console.log('[PASS] 500 页顺读、反向重载、比例占位、预取缓冲和关闭清理', mobile ? 'mobile' : 'desktop', { peak });
    }

    mobile = false;
    preload = 0;
    {
        const { session, figures, img, jump, finish } = open(500);
        jump(250);
        await finish(250);
        const observer = session.lazyObserver;
        for (const [page, top] of [[1, 122.125], [500, -67.625]]) {
            const figure = figures[page - 1];
            figure.getBoundingClientRect = () => ({ top, bottom: top + 100 });
            observer.enter(img(page));
            await finish(page);
            assert.equal(trims.size, 1);
            [...trims][0]();
            assert.ok(img(page).src && !observer.observed.has(img(page)), '只露出 0.125px 也不回收或重新观察');
            for (const distance of [79.75, 80.25]) {
                const edge = page === 1 ? 122.25 + distance : 32.25 - 100 - distance;
                figure.getBoundingClientRect = () => ({ top: edge, bottom: edge + 100 });
                session.retention.trim();
                assert.equal(observer.observed.has(img(page)), distance > 80);
                assert.equal(img(page).dataset.loadState, distance > 80 ? 'evicted' : 'loaded');
            }
        }
        assert.equal(images.length, 3);
        session.dispose();
        console.log('[PASS] IO 上下边缘亚像素相交、250ms 回收和 80px 缓冲不循环重载');
    }

    {
        const { session, figures, img, view, finish } = open(6);
        const fire = (type, n) => {
            const { listener, options } = view.pagesRoot.listeners[type];
            assert.ok(options.capture && !options.signal.aborted);
            listener({ target: img(n) });
        };
        loader.setReaderLimit(1);
        for (const n of [1, 2, 3]) session.setImageState(img(n), 'error');
        session.retryAll();
        await finish(1, true, false);
        const timeout = [...timers][0];
        session.retryFigure(figures[2]);
        session.retryFigure(figures[2]);
        assert.equal(images.length, 1, '单页点击不能抢占等待 DOM 的并发槽');
        timeout();
        assert.ok(!img(1).src && session.failures.has(1));
        assert.equal(images.at(-1).url, 'p3/0');
        await finish(3, true, false);
        session.setImageState(img(4), 'error');
        session.retryFigure(figures[3]);
        assert.equal(images.length, 2, '快照之外的手动重试也受限');
        fire('error', 3);
        await finish(4, true, false);
        fire('load', 4);
        await finish(2, true, false);
        [...timers][0]();
        assert.deepEqual(view.status, [3, false]);
        assert.equal(session.batch, null);
        assert.equal(session.mountTimers.size + timers.size, 0);
        session.retryFigure(figures[0]);
        await finish(1, true, false);
        timeout();
        assert.equal(img(1).dataset.loadState, 'loading', '旧超时不能覆盖新一轮挂载');
        fire('load', 1);
        session.retryAll();
        await finish(2, true, false);
        session.dispose();
        assert.equal(timers.size + loader.snapshot().subscribers, 0);
        console.log('[PASS] 捕获 load/error、DOM 超时补位和收尾、手动重试限流、过期回调与关闭清理');
    }

    // 对齐 Chrome 夹具的 1440×900、放大 5%、每七页一张横页。模拟整数鼠标坐标和真实排队订阅。
    {
        preload = 3;
        const { session, view, figures, img, finish } = open(500);
        let top = 0;
        figures.forEach((figure, i) => {
            const height = 1428 * ((i + 1) % 7 ? 7 / 5 : 5 / 7);
            Object.assign(figure, { offsetTop: Math.round(top), offsetHeight: Math.round(height) });
            top += height + 10;
        });
        view.pagesRoot.offsetHeight = Math.round(top - 10);
        const scroller = Object.assign(view.scrollContainer, { clientHeight: 900, scrollHeight: view.pagesRoot.offsetHeight + 250 });
        Object.assign(view.scrollbarTrack, { clientHeight: 880, getBoundingClientRect: () => ({ top: 10, height: 880 }) });
        Object.assign(view, {
            scrollbarRoot: Object.assign(element(), { setPointerCapture() {}, matches: () => true }),
            scrollbarThumb: element(), scrollbarPopper: { style: { setProperty() {} } }, showJumpBack() {}
        });
        const mode = Object.assign(Object.create(reader), {
            view, images: session, totalPages: 500, isOpen: () => true, jumpStack: [],
            scheduleSaveProgress() {}, updateStatus() {}
        });
        const max = view.pagesRoot.offsetHeight - scroller.clientHeight;
        const y = (n, range = max) => Math.round(20 + 860 *
            (figures[n - 1].offsetTop + figures[n - 1].offsetHeight / 2 - 300) / range);
        assert.equal(mode.scrollbarGeometry().max, max);
        assert.equal(y(203, scroller.scrollHeight - scroller.clientHeight), 368);
        assert.equal(y(203), 369);
        const pointer = { button: 0, pointerId: 7, pointerType: 'mouse', isPrimary: true,
            preventDefault() {}, stopPropagation() {} };
        const down = () => mode.handleScrollbarPointerDown({ ...pointer, clientY: y(102) });
        const up = n => mode.finishScrollbarPointer({ ...pointer, type: 'pointerup', clientY: y(n) });
        down();
        up(102);
        assert.equal(mode.currentPage, 102);
        assert.equal(loader.snapshot().queued, 1);
        const before = images.length;
        down();
        // 一张在途图失败、一张完成，既不能启动备用源，也不能让排队的旧窗口补位。
        images.find(image => image.url === 'p102/0').onerror();
        await finish(101);
        assert.ok(!img(101).src && !session.mountTimers.size, '拖动期间在途成功的图片也不挂载');
        for (let i = 1; i <= 18; i++) {
            mode.handleScrollbarPointerMove({ ...pointer, clientY: Math.round(y(102) + (y(203) - y(102)) * i / 18) });
            mode.syncCurrentPage();
            scroller.scrollHeight += 20;
        }
        assert.equal(mode.currentPage, 203);
        assert.equal(view.scrollbarPopper.textContent, '203 / 500');
        assert.ok(mode.isDraggingScrollbar && session.paused && view.scrollbarRoot.classList.contains('is-hovering'));
        assert.equal(images.length, before);
        up(203);
        await Promise.resolve();
        assert.equal(mode.jumpStack.at(-1).page, 102);
        assert.equal(img(101).dataset.loadState, 'wait', '松手时丢弃已经离开窗口的待挂载图片');
        assert.equal(images[before].url, 'p203/0');
        assert.ok(images.slice(before).every(image => /^p20[2-6]\//.test(image.url)));
        mode.beginScrollbarDrag(8);
        await finish(203, true, false);
        assert.ok(!img(203).src);
        mode.endScrollbarDrag(8);
        assert.equal(img(203).src, 'p203/0', '仍在原窗口的待挂载图片复用下载结果');
        session.handleImageLoad({ target: img(203) });
        session.dispose();
        assert.equal(timers.size + loader.snapshot().subscribers, 0);
        console.log('[PASS] fixed edge drag no intermediate loads · 102 → 203、收尾区变化、排队与回退冻结、松手加载');
    }

    preload = 0;
    loader.setReaderLimit(2);
    const { session, figures, img, view, jump, finish } = open(10);
    for (const n of [1, 2, 3, 4, 5]) {
        jump(n);
        await finish(n, false);
    }
    assert.deepEqual(view.status, [5, false]);
    const button = figures[4].querySelector('.nh-reading-retry');
    assert.equal(button.type, 'button');
    assert.match(button.textContent, /第 5 页/);
    session.retryAll();
    session.retryAll();
    assert.deepEqual(images.slice(-2).map(image => image.url), ['p5/0', 'p1/0']);
    assert.deepEqual(view.status, [5, true]);
    assert.equal(loader.snapshot().readerActive, 2);
    assert.equal(loader.snapshot().queued, 0);
    await finish(1, true, false);
    assert.equal(session.pending.size, 1, '等待 DOM 图片完成才补位');
    session.handleImageError({ target: img(1) });
    assert.equal(images.at(-1).url, 'p2/0');
    loader.setReaderLimit(1);
    await finish(5);
    assert.equal(session.pending.size, 1);
    assert.equal(view.status[0], 4);
    jump(2);
    images.find(image => image.onload && image.url === 'p2/0').onerror();
    session.setPaused(true);
    images.find(image => image.onload && image.url === 'p2/1').onerror();
    await Promise.resolve();
    assert.equal(loader.snapshot().readerActive, 0, '拖动中不补发下一张');
    assert.ok(session.batch);
    session.setPaused(false);
    jump(4);
    assert.equal(images.at(-1).url, 'p4/0', '换页后优先补发新视口的失败页');
    await finish(4, false);
    await finish(3, false);
    assert.deepEqual(view.status, [4, false]);
    assert.equal(session.batch, null);
    assert.equal(loader.snapshot().subscribers, 0);
    assert.equal(images.filter(image => image.url === 'p3/0').length, 2);
    session.retryFigure(figures[2]);
    await finish(3);
    assert.ok(!figures[2].querySelector('.nh-reading-retry'));
    assert.deepEqual(view.status, [3, false]);
    loader.setReaderLimit(2);
    jump(2);
    session.retryAll();
    await finish(2, true, false);
    const active = images.at(-1);
    session.cancelRetries();
    await Promise.resolve();
    assert.ok(active.cancelled);
    session.handleImageLoad({ target: img(2) });
    assert.equal(figures[1].dataset.loadState, 'error');
    assert.deepEqual(view.status, [3, false]);
    assert.equal(loader.snapshot().subscribers + timers.size, 0);
    session.retryAll();
    session.dispose();
    await Promise.resolve();
    assert.equal(loader.snapshot().subscribers + timers.size, 0);
    assert.equal(session.failures.size, 0);
    Object.assign(context, original);
    console.log('[PASS] 失败快照、可见优先、按当前并发补位、单页重试、取消与连续失败收敛');
}

// 明确从移动端开始，避免依赖上一个用例的设备状态。
mobile = true;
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
const session = partialSession({
    pagesRoot: { children }, scrollContainer: {}, pending: new Map(), loadImage: page => { if (page) requested.push(page); }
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
reader.bindPopstate();
let closed = false;
reader.close = options => { closed = options.fromNavigation; };
reader.popstateHandler({ state: { site: 'changed' } });
assert.equal(closed, false);
context.location.href = 'other';
reader.popstateHandler({ state: context.history.state });
assert.equal(closed, true);
reader.unbindCloseHandlers();
assert.equal(reader.popstateHandler, null);
console.log('[PASS] 图片并发、调度、订阅、超时回退与重试、滚动条分段、500 页拖动、缩放锚点和真实导航');

// 通过真实 openGallery → refresh → close 路径检查列表页会话。
const effects = [];
const integration = vm.createContext({
    window: { ...context.window, scrollX: 0, scrollY: 321, scrollTo({top}) { this.scrollY = top; } },
    AbortController, requestAnimationFrame: queueMicrotask, setTimeout, clearTimeout,
    PreviewModal: { sessionId: 'preview', isSessionCurrent(id) { return id === this.sessionId; } },
    crypto: { randomUUID }, History, history: new History(),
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
const lock = vm.runInContext(fs.readFileSync('src/modules/dom-utils.js', 'utf8') + '\nOverlayScrollLock', integration);
const api = vm.runInContext(fs.readFileSync('src/modules/reading-mode.js', 'utf8') + '\nReadingMode', integration);
const scroller = { clientWidth: 800, clientHeight: 600, scrollHeight: 8000, scrollTop: 125 };
const page = { offsetTop: 100, offsetHeight: 100 };
api.buildOverlay = () => {
    const children = { length: 40, 5: { offsetHeight: 40 }, 6: page, 7: { offsetTop: 400 } };
    api.view = { overlay: element(), scrollContainer: scroller, pagesRoot: { children }, syncScrollbarItems() {} };
    api.images = { setupLazyObserver() {}, dispose() {}, updatePreload() {}, setPaused(value) { this.paused = value; } };
};
const syncCurrentPage = api.syncCurrentPage;
for (const name of ['syncCurrentPage', 'bindKeydown', 'unbindKeydown', 'stopAutoScroll',
    'applyOverlayPreferences', 'updateScrollbarThumb', 'showTools', 'updateEntryButtonText']) {
    api[name] = () => {};
}
api.scrollToPage = n => { api.currentPage = n; api.rememberResizeAnchor(); };
const returnFocus = { isConnected: true, focus: () => effects.push('focus') };
const fromPreview = { galleryId: 42, source: 'preview', previewSessionId: 'preview' };
const stale = api.openGallery(fromPreview);
integration.PreviewModal.sessionId = 'replacement';
await stale;
assert.ok(!api.isOpen() && !lock.isLocked());
integration.PreviewModal.sessionId = 'preview';
lock.acquire('preview');
integration.window.scrollY = 10;
await api.openGallery({ ...fromPreview, startPage: 7, returnFocus });
assert.equal(integration.window.scrollY, 321);
lock.release('preview', { restore: false });
assert.ok(lock.isLocked());
api.refresh();
assert.ok(api.isOpen() && api.sessionId);
assert.equal(api.currentPage, 7);
assert.equal(effects.length, 0);
page.offsetHeight = 200;
page.offsetTop = 200;
scroller.clientWidth = 600;
api.resizeObserver.callback([{ target: scroller }]);
assert.equal(scroller.scrollTop, 250);
assert.ok(api.images.paused && api.dragPrimeTimer);
api.close();
assert.equal(api.dragPrimeTimer, null);
assert.deepEqual(effects, [['42', 7], 'focus', ['badge', '42']]);
assert.ok(!lock.isLocked() && !api.sessionId);
assert.ok(!integration.history.pushed && !integration.history.replaced && !integration.history.wentBack);
console.log('[PASS] 列表预览转阅读、指定页、重排比例、焦点和进度回写');

const saved = { page: 23, total: 40, updatedAt: 12 };
integration.ReadingModeStorage.get = () => saved;
integration.ReadingModeStorage.set = (_, record) => Object.assign(saved, record);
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
    await api.openGallery({ ...fromPreview, startPage });
    assert.equal(api.initialPage, startPage);
    const effectCount = effects.length;
    scroller.scrollTop += 1;
    api.handleReaderScroll();
    api.syncCurrentPage();
    assert.equal(api.currentPage, startPage);
    assert.equal(api.hasChangedPage, false);
    assert.deepEqual(integration.history.state, { app: 17 });
    api.persistProgress();
    api.close();
    assert.equal(effects.length, effectCount);
    assert.deepEqual(saved, { page: 23, total: 40, updatedAt: 12 });
}
for (const previous of [23, 7, null]) {
    let record = previous ? { page: previous, total: 40 } : null;
    integration.ReadingModeStorage.get = () => record;
    integration.ReadingModeStorage.set = (_, value) => { record = value; };
    await api.openGallery({ ...fromPreview, startPage: 7 });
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
await api.openGallery({ ...fromPreview, startPage: 1 });
api.scrollToPage(2);
assert.notEqual(api.currentPage, api.initialPage);
api.close();
assert.equal(saved.page, 2);
assert.deepEqual(effects.at(-1), ['badge', '42']);
let fresh;
integration.ReadingModeStorage.get = () => fresh;
integration.ReadingModeStorage.set = (_, record) => { fresh=record; };
const beforeFresh = effects.length;
await api.openGallery({ ...fromPreview, galleryId: 43, startPage: 1 });
api.close();
assert.equal(fresh,undefined);
assert.equal(effects.length,beforeFresh);
await api.openGallery({ ...fromPreview, galleryId: 43, startPage: 2 });
api.persistProgress();
api.close();
assert.equal(fresh.page,2);
assert.deepEqual(effects.at(-1),['badge','43']);
console.log('[PASS] 轻滚 1px 保留 23/40，原进度 23、7 或无记录时翻页 7→8→7 均保存 7 并更新角标');

const fullscreen = Promise.withResolvers();
await api.openGallery({ ...fromPreview, startPage: 2 });
integration.document.fullscreenElement = api.overlay;
integration.document.exitFullscreen = () => fullscreen.promise;
api.close();
assert.ok(lock.isLocked());
integration.window.scrollY = 0;
fullscreen.resolve();
await new Promise(resolve => setImmediate(resolve));
assert.equal(integration.window.scrollY, 321);
assert.ok(!lock.isLocked());
integration.document.fullscreenElement = null;
await api.openGallery({ ...fromPreview, startPage: 2, returnFocus });
integration.window.scrollY = 42;
integration.location.href = 'local/other';
api.refresh();
assert.ok(!api.isOpen() && !lock.isLocked());
assert.equal(integration.window.scrollY, 42);
assert.notEqual(effects.at(-1), 'focus');
assert.ok(!integration.history.pushed && !integration.history.replaced && !integration.history.wentBack);
console.log('[PASS] 过期灯箱会话、嵌套交接、异步全屏退出与导航不回滚');

// 在同一个 VM 中挂载真实灯箱，保留阅读器、滚动锁和异步交接逻辑。
{
    const errors = [], warnings = [];
    let fault, dialog, button;
    const gallery = {
        id: '42', querySelector: () => null,
        append(node) { button = node; button.isConnected = true; }
    };
    const link = { href: '/g/42/', closest: () => gallery, querySelector: () => null };
    const doc = integration.document;
    doc.body.append = node => { node.parentNode = doc.body; };
    doc.body.removeChild = node => { node.parentNode = null; };
    const control = () => ({ setAttribute() {}, append() {}, removeAttribute() {}, style: { setProperty() {} } });
    doc.createElement = tag => {
        if (tag === 'div') return control();
        if (tag === 'button') return {
            ...control(), closest: () => gallery, remove() { this.isConnected = false; },
            focus() { if (fault === 'focus') throw Error('focus failed'); }
        };
        assert.equal(tag, 'dialog');
        const controls = new Map();
        dialog = {
            ...control(),
            querySelector(selector) {
                if (!controls.has(selector)) controls.set(selector, control());
                return controls.get(selector);
            },
            showModal() { this.open = true; },
            close() {
                if (fault === 'cleanup') throw Error('close failed');
                this.open = false;
            },
            remove() {
                if (fault === 'cleanup') throw Error('remove failed');
                doc.body.removeChild(this);
            },
            addEventListener(type) {
                if (fault === 'listener' && type === 'wheel') throw Error('listener failed');
            }
        };
        if (fault === 'no dialog API') delete dialog.showModal;
        if (fault === 'no dialog API' || fault === 'no close') delete dialog.close;
        return dialog;
    };
    const meta = { pages: [{}] };
    Object.assign(integration, {
        matchMedia: () => ({ matches: false }), getGalleryNodeId: node => node?.id,
        console: { error: (_, e) => errors.push(e.message), warn: (_, e) => warnings.push(e.message) },
        buildTagList() { if (fault === 'metadata') throw Error('render failed'); return ''; },
        clampPreviewPage: n => n, buildPreviewImageCandidateUrls: () => ['image'],
        ImageLoader: { mobile: () => false, subscribe: () => ({ promise: Promise.resolve('image'), cancel() {} }) }
    });
    vm.runInContext(fs.readFileSync('src/modules/preview-session.js','utf8'), integration);
    const previewSource = fs.readFileSync('src/modules/preview-modal.js','utf8');
    const preview = vm.runInContext('(() => {\n'+previewSource+'\nreturn PreviewModal; })()', integration);
    integration.PreviewModal = preview;
    preview.mount(gallery, link, '42', new AbortController().signal);
    const ensurePosition = lock.ensurePosition;
    const launch = async () => {
        integration.GalleryMeta.get = async () => meta;
        let checks = 0;
        lock.ensurePosition = () => {
            if (fault === 'frame' && ++checks === 2) throw Error('frame failed');
            ensurePosition();
        };
        button.onclick({ stopPropagation() {} });
        await new Promise(resolve => setImmediate(resolve));
        lock.ensurePosition = ensurePosition;
    };
    const assertReleased = () => {
        assert.equal(preview.sessionId, undefined);
        assert.equal(dialog.parentNode, null);
        assert.ok(!doc.documentElement.classList.contains('nh-preview-open'));
        assert.ok(!doc.documentElement.classList.contains('nh-scroll-locked'));
        assert.equal(lock.isLocked(), false);
    };
    for (fault of ['no dialog API','listener','metadata','frame','no close','cleanup','focus']) {
        await launch();
        if (['no close','cleanup','focus'].includes(fault)) {
            assert.ok(dialog.open && lock.isLocked());
            if (fault === 'focus') assert.throws(() => preview.close(), /focus failed/);
            else preview.close();
        }
        assertReleased();
    }
    assert.match(errors[0], /showModal/);
    assert.deepEqual(errors.slice(1), ['listener failed','render failed','frame failed']);
    assert.deepEqual(warnings, ['close failed','remove failed']);
    console.log('[PASS] Dialog API 缺失、监听绑定或元数据渲染失败、关闭移除及焦点异常均释放灯箱锁');

    fault = null;
    for (const invalidation of ['reused card','removed button']) {
        await launch();
        const id = preview.sessionId;
        assert.ok(preview.isSessionCurrent(id) && !preview.isSessionCurrent('stale'));
        const pending = Promise.withResolvers();
        let requested = false;
        integration.GalleryMeta.get = () => { requested = true; return pending.promise; };
        const handoff = dialog.querySelector('.nh-light-read').onclick();
        await new Promise(resolve => setImmediate(resolve));
        assert.ok(requested && api.pendingOpen && !api.isOpen());
        if (invalidation === 'removed button') button.remove();
        else gallery.id = '43';
        assert.equal(preview.sessionId, id);
        assert.equal(preview.isSessionCurrent(id), false);
        pending.resolve(meta);
        await handoff;
        assert.ok(!api.isOpen() && !api.pendingOpen && !api.sessionId);
        assert.ok(dialog.open && lock.isLocked());
        preview.close();
        assertReleased();
        gallery.id = '42';
    }
    assert.equal(errors.length, 4);
    console.log('[PASS] GalleryMeta 在途时卡片被复用或仅移除触发按钮，阅读器均中止交接');
}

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
