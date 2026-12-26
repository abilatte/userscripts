import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const rootDir = process.cwd();
const modulesDir = path.join(rootDir, 'src/modules');
const failures = [];

function fail(message) {
    failures.push(message);
    console.log(`[FAIL] ${message}`);
}

function pass(message) {
    console.log(`[PASS] ${message}`);
}

function read(relativePath) {
    return fs.readFileSync(path.join(rootDir, relativePath), 'utf8');
}

const internalFiles = new Set([
    'gallery-meta-core.js',
    'gallery-meta-transport.js',
    'gallery-meta-queue-policy.js',
    'gallery-meta-resolver.js',
    'gallery-meta-request-queue.js',
    'gallery-meta-viewport.js',
    'gallery-meta.js'
]);
const forbiddenSymbols = [
    'PageMetaResolver',
    'RequestQueue',
    'PrefetchManager',
    'getCompleteMeta',
    'runPageNumberDisplay',
    'GalleryMetaTransport',
    'GalleryMetaQueuePolicy'
];

for (const entry of fs.readdirSync(modulesDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.js') || internalFiles.has(entry.name)) continue;
    const source = fs.readFileSync(path.join(modulesDir, entry.name), 'utf8');
    for (const symbol of forbiddenSymbols) {
        if (new RegExp(`\\b${symbol}\\b`).test(source)) {
            fail(`${entry.name} 越过 GalleryMeta seam 引用了 ${symbol}`);
        }
    }
    if (entry.name !== 'core-cache.js' && /\bcache\.(?:get|set|has)\s*\(/.test(source)) {
        fail(`${entry.name} 直接访问画廊元数据 cache`);
    }
}

if (!failures.length) {
    pass('外部调用方未访问 GalleryMeta 内部 implementation');
}

const publicModule = read('src/modules/gallery-meta.js');
for (const method of ['get', 'refresh', 'snapshot', 'getRateLimitBackoffMs']) {
    if (new RegExp(`\\n\\s{8}${method}\\(`).test(publicModule)) {
        pass(`GalleryMeta.${method} interface 存在`);
    } else {
        fail(`缺少 GalleryMeta.${method} interface`);
    }
}

const buildScript = read('build-userscript.mjs');
const expectedOrder = [
    'gallery-meta-core.js',
    'gallery-meta-transport.js',
    'gallery-meta-queue-policy.js',
    'gallery-meta-resolver.js',
    'gallery-meta-request-queue.js',
    'gallery-meta-viewport.js',
    'gallery-meta.js'
];
let previousIndex = -1;
for (const fileName of expectedOrder) {
    const index = buildScript.indexOf(fileName);
    if (index < 0) {
        fail(`构建脚本缺少 ${fileName}`);
    } else if (index <= previousIndex) {
        fail(`构建顺序错误：${fileName}`);
    } else {
        previousIndex = index;
    }
}
if (!buildScript.includes('page-meta.js')) {
    pass('构建脚本已移除旧 page-meta.js');
} else {
    fail('构建脚本仍引用旧 page-meta.js');
}

const requestQueue = read('src/modules/gallery-meta-request-queue.js');
for (const endpoint of ['API_ENDPOINTS.galleryV2', 'API_ENDPOINTS.legacyGallery']) {
    if (requestQueue.includes(endpoint)) {
        pass(`详情请求由统一 queue 使用 ${endpoint}`);
    } else {
        fail(`统一 queue 缺少 ${endpoint}`);
    }
}

const tick = () => new Promise(resolve => setImmediate(resolve));
const detail = id => ({ id, media_id: '88', num_pages: 1, pages: [{ path: '88/1.jpg' }] });

function createRuntime(overrides = {}) {
    const requests = [];
    const scope = vm.createContext({
        location: new URL('https://nhentai.net/g/1/'), URL, URLSearchParams, AbortController,
        document: {}, window: {}, IntersectionObserver: class { unobserve() {} }, setTimeout, clearTimeout,
        GALLERY_SELECTORS: { coverLink: 'a.cover' }, queryAll: () => [],
        getComputedStyle: () => ({ position: 'relative' }),
        console: { warn() {}, error: console.error },
        Config: { get: key => key === 'previewMode' ? 'inline' : undefined, async refreshCredentials() {} },
        API_ENDPOINTS: { galleryV2: id => '/api/v2/galleries/' + id, legacyGallery: id => '/api/gallery/' + id,
            popularGalleries: '/api/v2/galleries/popular' },
        buildNhentaiApiHeaders: () => ({}),
        async fetch(url) {
            requests.push(url);
            return { ok: true, json: async () => detail(url.split('/').at(-1)) };
        },
        async requestNhentaiApiJson(url) { requests.push(url); return []; },
        ...overrides
    });
    for (const name of ['core-cache.js', 'gallery-normalize.js', 'nhentai-bridge.js', ...expectedOrder]) {
        const filename = 'src/modules/' + name;
        vm.runInContext(read(filename), scope, { filename });
    }
    const api = vm.runInContext(`({
        meta: GalleryMeta, store: GalleryMetaStore, queue: RequestQueue, resolver: PageMetaResolver,
        prefetch: PrefetchManager, transport: GalleryMetaTransport, normalize: normalizeGalleryMeta,
        remember: rememberGalleryListEntries, loadPageCount, list: galleryListMetaCache, sync: syncGalleryNodeMetaState
    })`, scope);
    api.prefetch.init = api.prefetch.scheduleScan = () => {};
    api.prefetch.getGalleryId = node => node.id;
    api.prefetch.isVisibleGallery = () => true;
    api.queue.minInterval = 0;
    return { ...api, requests, location: scope.location, scope };
}

{
    const { remember, list, resolver, normalize, sync } = createRuntime();
    const gallery = { dataset: {}, querySelector: () => ({ getAttribute: () => '/g/77/' }) };
    const missing = normalize({ id: 77, num_pages: 4 });
    assert.equal(missing.tag_ids, undefined);
    assert.equal(missing.blacklisted, undefined);
    remember([{ id: 77, tag_ids: [12, 13], blacklisted: true }]);
    resolver.storeInlineEntries([{ id: 77, num_pages: 4 }]);
    resolver.storeInlineEntries([{ id: 77, tags: [{ type: 'artist', name: 'Unknown ID' }] }]);
    remember([missing, { id: 77, tag_ids: undefined, blacklisted: undefined }]);
    assert.deepEqual([...list.get('77').tagIds], [12, 13]);
    sync(gallery);
    assert.deepEqual(gallery.dataset, { nhTagIds: '12 13', nhBlacklisted: 'true' });
    remember([{ id: 77, tag_ids: [], tags: [{ id: 99 }] }]);
    assert.deepEqual([...list.get('77').tag_ids], []);
    sync(gallery);
    assert.deepEqual(gallery.dataset, { nhBlacklisted: 'true' });
    resolver.storeInlineEntries([{ id: 77, blacklisted: false }]);
    sync(gallery);
    assert.deepEqual(gallery.dataset, {});
    pass('缺失字段在原始和已归一化列表中均保留标签及屏蔽证据，显式 [] / false 分别清除');
}

function pageCard(id) {
    const badges = [];
    const cover = { dataset: {}, getAttribute: () => '/g/' + id + '/',
        querySelector: () => badges[0], appendChild: badge => badges.push(badge) };
    return { id, isConnected: true, badges, querySelector: () => cover,
        contains: node => node === cover, addEventListener() {}, removeEventListener() {} };
}

{
    const { queue, resolver, meta, loadPageCount, requests, location, store, normalize, prefetch } = createRuntime({
        document: { createElement: () => ({}) }, Config: { get: key => key === 'previewMode' ? 'inline' : true }
    });
    location.pathname = '/';
    const reads = [];
    store.get = async id => { reads.push(id); return normalize(detail(id)); };
    queue.handleRateLimitedResponse({ headers: new Headers({ 'Retry-After': '40' }) });
    const card = pageCard('31');
    prefetch.observedGalleries = [card, pageCard('32')];
    prefetch.observedGalleries.forEach((node, i) => prefetch.observedIndexes.set(node, i));
    prefetch.activeGalleries.add(card);
    resolver.storeInlineEntries([{ id: 33, num_pages: 10, tag_ids: [] }]);
    await Promise.all([resolver.ensureContextEntries(['31']), resolver.ensurePopularEntries(),
        prefetch.dispatchPrefetch(), loadPageCount(card), resolver.prewarm(['31', '33']), meta.get('31')]);
    await loadPageCount({ ...pageCard('34'), isConnected: false });
    assert.deepEqual(reads, ['31', '32']);
    assert.deepEqual(requests, []);
    assert.equal(card.badges[0].textContent, '1P');
    assert.equal(meta.snapshot().queue.pageListFetch, 0);
    assert.equal(queue.storeReads.size, 0);
    pass('冷却期间角标、预热、热门、详情共享本地结果，首页列表和热门请求均为零');
}

for (const source of ['popular', 'home']) {
    const attempts = [];
    const { resolver, queue, transport, location, meta } = createRuntime({
        async requestNhentaiApiJson(url) {
            attempts.push(url);
            throw Object.assign(new Error('rate limited'), { status: 429,
                headers: new Headers(source === 'popular' ? { 'RateLimit-Reset': '11' } : {}) });
        }
    });
    location.pathname = '/';
    const now = Date.now();
    transport.now = () => now;
    if (source === 'popular') await resolver.ensurePopularEntries();
    else await resolver.resolve('45', { allowPartial: true });
    assert.equal(queue.rateLimitedUntil, now + (source === 'popular' ? 11000 : 5000));
    await Promise.all([resolver.ensureContextEntries(), resolver.ensurePopularEntries(),
        resolver.resolve('99', { allowPartial: true }), resolver.prewarm(['98'])]);
    assert.deepEqual(attempts, [source === 'popular' ? '/api/v2/galleries/popular' : '/api/v2/galleries?page=1']);
    assert.equal(meta.snapshot().queue.fetch429, 1);
    pass(source + ' 返回 429 推进公共冷却，缺响应头时仍有退避且禁止互相绕行');
}

{
    const gate = Promise.withResolvers();
    const waiting = [], sent = [];
    const { resolver, queue, location } = createRuntime({
        async requestNhentaiApiJson(url, options) {
            waiting.push(url);
            await gate.promise;
            options.beforeFetch();
            sent.push(url);
            return [];
        }
    });
    location.pathname = '/';
    const pending = Promise.all([resolver.ensureContextEntries(), resolver.ensurePopularEntries()]);
    assert.deepEqual(waiting, ['/api/v2/galleries?page=1', '/api/v2/galleries/popular']);
    queue.handleRateLimitedResponse({ headers: new Headers({ 'Retry-After': '3' }) });
    gate.resolve();
    await pending;
    assert.deepEqual(sent, []);
    pass('等待凭据期间发生 429，列表和热门均在实际发送前重新核验');
}

{
    const { resolver, queue, transport, meta, requests, store, location } = createRuntime();
    let now = Date.now();
    transport.now = () => now;
    const delays = [];
    transport.sleep = async ms => {
        delays.push(ms);
        now += ms;
        if (delays.length === 1) queue.handleRateLimitedResponse({ headers: new Headers({ 'Retry-After': '2' }) });
    };
    store.get = async () => null;
    queue.handleRateLimitedResponse({ headers: new Headers({ 'Retry-After': '1' }) });
    location.pathname = '/';
    await resolver.prewarm(['70']);
    await meta.get('70');
    assert.deepEqual(delays, [1000, 2000]);
    assert.deepEqual(requests, ['/api/v2/galleries/70']);
    pass('详情队列睡眠期间冷却延长，唤醒后再次检查截止时间');
}

{
    const { resolver, store, location, loadPageCount, normalize, requests, scope, meta } = createRuntime({
        document: { createElement: () => ({}) },
        Config: { get: () => true, async refreshCredentials() {} }
    });
    location.pathname = '/';
    const ids = ['71', '72', '73', '74'];
    const partial = ids.map((id, i) => ({ id, num_pages: [undefined, 0, -1, 1.5][i], tag_ids: [6] }));
    resolver.storeEntries(resolver.getContext().signature, partial);
    scope.window.nhentai_data_v1 = { gallery: partial[0] };
    const reads = [];
    store.get = async id => {
        reads.push(id);
        return id === '74' ? null : normalize(detail(id));
    };
    store.put = async () => {};
    for (const id of ids) {
        const card = pageCard(id);
        await loadPageCount(card);
        assert.equal(card.badges[0]?.textContent, '1P');
    }
    assert.deepEqual(reads, ids);
    assert.deepEqual(requests, ['/api/v2/galleries/74']);
    const signature = resolver.getContext().signature;
    resolver.storeEntries(signature, Array.from({ length: 501 }, (_, i) => detail(i + 100)));
    const { byId } = resolver.activeEntry;
    assert.equal(byId.size, 500);
    assert.ok(!byId.has('100'));
    resolver.getStoredMeta(resolver.activeEntry, '101');
    resolver.rememberResolvedMeta('999', normalize(detail('999')));
    assert.equal(byId.size, 500);
    assert.ok(byId.has('101') && !byId.has('102') && byId.has('999'));
    assert.equal(meta.snapshot().queue.cacheSize, 500);
    pass('无效部分页数继续查 IDB 或详情，活动页初始写入和详情补录均遵守 500 项 LRU');
}

{
    const { prefetch } = createRuntime();
    const seen = [], removed = [];
    prefetch.observer = { observe: node => seen.push(node.id), unobserve: node => removed.push(node.id) };
    const old = [pageCard('1'), pageCard('2'), pageCard('3')];
    prefetch.observedGalleries = old.slice();
    old.forEach((node, i) => {
        prefetch.observedIndexes.set(node, i);
        prefetch.activeGalleries.add(node);
    });
    old[1].isConnected = false;
    prefetch.needsFullSync = false;
    prefetch.pendingAppends.add(pageCard('4'));
    prefetch.syncObservedGalleries();
    assert.deepEqual(removed, ['2']);
    assert.deepEqual(seen, ['4']);
    assert.deepEqual(prefetch.observedGalleries.map(g => g.id), ['1', '3', '4']);
    assert.ok(!prefetch.activeGalleries.has(old[1]) && !prefetch.observedIndexes.has(old[1]));
    prefetch.observedGalleries.forEach((g, i) => assert.equal(prefetch.observedIndexes.get(g), i));
    pass('增量预取释放脱离 DOM 的节点并压紧索引，存活节点不重复注册');
}

for (const capacity of [1, 2]) {
    const { queue, meta, transport, store } = createRuntime();
    const requests = [], waits = [];
    let now = Date.now();
    transport.now = () => now;
    transport.sleep = async ms => { waits.push(ms); now += ms; };
    transport.fetch = async url => {
        requests.push(url);
        if (url.includes('/v2/')) return { status: 404 };
        return Response.json(detail(75));
    };
    store.get = async () => null;
    store.put = async () => {};
    queue.maxRequestsPerWindow = capacity;
    assert.equal((await meta.get('75')).total, 1);
    assert.deepEqual(requests, ['/api/v2/galleries/75', '/api/gallery/75']);
    assert.deepEqual(waits, capacity === 1 ? [queue.requestWindowMs + 10] : []);
    assert.equal(queue.recentRequests.length, capacity);
}
pass('v2 404 后 legacy 单独计入窗口，额度耗尽先等窗口释放');

{
    const { meta, queue, store, normalize, transport, requests, location } = createRuntime();
    const sleep = Promise.withResolvers();
    let now = Date.now();
    transport.now = () => now;
    transport.sleep = async ms => { await sleep.promise; now += ms; };
    const reads = [];
    store.dbPromise = Promise.resolve({ transaction: () => ({ objectStore: () => ({
        get(id) {
            reads.push(id);
            const request = {};
            if (id === '20') request.result = { savedAt: now, meta: normalize(detail(id)) };
            queueMicrotask(() => request.onsuccess());
            return request;
        }
    }) }) });
    queue.handleRateLimitedResponse({ headers: new Headers({ 'Retry-After': '60' }) });
    location.pathname = '/';
    const miss = meta.get('10');
    await tick();
    assert.ok(queue.processing && queue.rateLimitedUntil > now);
    const hit = meta.get('20');
    assert.equal(meta.get('20', { priority: 'interactive' }), hit);
    assert.equal(queue.enqueue('20'), hit);
    let result;
    hit.then(value => { result = value; });
    await tick();
    assert.equal(result?.galleryId, '20', '冷却未结束时持久缓存已返回');
    assert.equal(await meta.get('20'), result);
    assert.deepEqual(reads, ['10', '20']);
    assert.deepEqual(requests, []);
    assert.equal(meta.snapshot().queue.queueLength, 1);
    assert.equal(meta.snapshot().queue.recentRequestCount, 0);
    assert.equal(meta.snapshot().queue.storeHit, 1);
    sleep.resolve();
    assert.equal((await miss).galleryId, '10');
    assert.deepEqual(requests, ['/api/v2/galleries/10']);
    pass('429 休眠期间先查 IDB，预取和交互共享查询，命中不发列表或详情请求');
}

{
    const { meta, queue, prefetch, transport, store, requests } = createRuntime();
    const sleep = Promise.withResolvers();
    let now = Date.now();
    transport.now = () => now;
    transport.sleep = async ms => { await sleep.promise; now += ms; };
    queue.rateLimitedUntil = now + 60000;
    queue.maxQueueSize = 3;
    store.get = async () => null;
    prefetch.activeGalleries.add({ id: '11' });
    const near = queue.enqueue('11');
    const far = queue.enqueue('12');
    const click = queue.enqueue('13');
    await tick();
    assert.equal(meta.get('13', { priority: 'interactive' }), click);
    const added = queue.enqueue('14');
    assert.equal(meta.get('14', { priority: 'interactive' }), added);
    await tick();
    assert.deepEqual(Array.from(queue.queue, item => item.id), ['14', '13', '11']);
    assert.equal(await far, null);
    assert.ok(!queue.queuedMap.has('12'));
    sleep.resolve();
    assert.deepEqual((await Promise.all([near, click, added])).map(item => item.galleryId), ['11', '13', '14']);
    assert.deepEqual(requests.map(url => url.split('/').at(-1)), ['14', '13', '11']);
    pass('查询中及已入队的预取可提升为交互任务，溢出释放远端任务且不占网络额度');
}

{
    const { meta, store, resolver, requests, prefetch, location, remember } = createRuntime();
    store.get = async () => null;
    location.pathname = '/';
    location.search = '?page=3';
    const galleries = [
        { id: 21, num_pages: 3, tags: [{ id: 9 }] },
        { id: 22, num_pages: 5, tag_ids: [3] },
        { id: 23, num_pages: 6, tags: [] }
    ];
    meta.refresh({}, { galleries });
    remember([{ id: 24, num_pages: 7, tag_ids: [5] }]);
    prefetch.observedGalleries = ['21','22','23','24'].map(id => ({ id }));
    prefetch.observedGalleries.forEach((node, i) => prefetch.observedIndexes.set(node, i));
    prefetch.activeGalleries.add(prefetch.observedGalleries[0]);
    await prefetch.dispatchPrefetch();
    assert.equal(meta.snapshot().prefetch.prefetchScheduled, 0);
    assert.equal((await resolver.resolve('21', { allowPartial: true })).total, 3);
    assert.deepEqual(requests, []);
    const full = await meta.get('22');
    assert.equal(full.pages[0].path, '88/1.jpg');
    assert.deepEqual(requests, ['/api/v2/galleries/22']);
    meta.refresh({}, { galleries: Array.from({ length: 501 }, (_, i) => detail(i + 1000)) });
    assert.equal((await meta.get('1000')).galleryId, 1000, '详情 LRU 淘汰后仍复用完整列表记录');
    assert.deepEqual(requests, ['/api/v2/galleries/22']);
    meta.refresh({}, { galleries: [{ id: 25, num_pages: 0, tags: [] }] });
    await Promise.all([resolver.prewarm(['21', '25']), resolver.prewarm(['25'])]);
    assert.deepEqual(requests, ['/api/v2/galleries/22', '/api/v2/galleries?page=3']);
    pass('无限滚动复用页数与标签，详情单独补全，缺失列表数据仍按页去重');
}

{
    const timers = new Map();
    const { store, normalize } = createRuntime({
        setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
        clearTimeout: fn => timers.delete(fn),
        IDBKeyRange: { upperBound: value => value }
    });
    const rows = new Map([['expired', 0]]);
    const emit = (request, result) => queueMicrotask(() => request.onsuccess({ target: { result } }));
    const records = {
        put(record) { rows.set(record.id, record.savedAt); },
        count() { const request = {}; emit(request, rows.size); return request; },
        index: () => ({
            openCursor(upper = Infinity) {
                const request = {};
                const sorted = [...rows].filter(([, ts]) => ts <= upper).sort((a,b) => a[1] - b[1]);
                function next() {
                    const row = sorted.shift();
                    emit(request, row && { delete: () => rows.delete(row[0]), continue: next });
                }
                next();
                return request;
            }
        })
    };
    store.dbPromise = Promise.resolve({
        transaction() {
            const tx = { objectStore: () => records };
            queueMicrotask(() => tx.oncomplete?.());
            return tx;
        }
    });
    const write = async id => store.put(String(id), normalize(detail(id)));
    const runPrune = async () => {
        assert.equal(timers.size, 1);
        const [[fn, delay]] = timers;
        assert.equal(delay, store.pruneDelayMs);
        timers.delete(fn);
        fn();
        await tick();
    };
    for (let i = 1; i <= 1500; i++) await write(i);
    await runPrune();
    assert.equal(rows.size, 1500);
    assert.ok(!rows.has('expired') && rows.has('1'));
    for (let i = 1501; i < 1600; i++) await write(i);
    assert.equal(timers.size, 0);
    await write(1600);
    await runPrune();
    assert.equal(rows.size, 1500);
    assert.ok(!rows.has('100') && rows.has('101') && rows.has('1600'));
    pass('持久缓存首次和后续 100 次成功写入后延迟清理，过期项不会导致多删');
}

if (failures.length) {
    console.log(`\n[SUMMARY] ${failures.length} 项检查失败`);
    process.exit(1);
}

console.log('\n[SUMMARY] GalleryMeta interface 检查通过');
