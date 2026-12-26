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
        location: new URL('https://nhentai.net/g/1/'), URLSearchParams, AbortController,
        document: {}, window: {}, IntersectionObserver: class {}, setTimeout, clearTimeout,
        console: { warn() {}, error: console.error },
        Config: { get: key => key === 'previewMode' ? 'inline' : undefined, async refreshCredentials() {} },
        API_ENDPOINTS: { galleryV2: id => '/api/v2/galleries/' + id, legacyGallery: id => '/api/gallery/' + id },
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
        remember: rememberGalleryListEntries
    })`, scope);
    api.prefetch.init = api.prefetch.scheduleScan = () => {};
    api.prefetch.getGalleryId = node => node.id;
    api.prefetch.isVisibleGallery = () => true;
    api.queue.minInterval = 0;
    return { ...api, requests, location: scope.location };
}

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
    transport.sleep = () => sleep.promise;
    queue.rateLimitedUntil = Date.now() + 60000;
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
