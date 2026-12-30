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
for (const method of ['get', 'refresh', 'snapshot', 'readCachedCover', 'getRateLimitBackoffMs', 'getRateLimitRemainingMs', 'noteRateLimit', 'pruneDetached']) {
    if (new RegExp(`\\n\\s{8}(?:async )?${method}\\(`).test(publicModule)) {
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
const origin = 'https://nhentai.net';
const detail = id => ({ id, media_id: '88', num_pages: 1, pages: [{ path: '88/1.jpg' }] });

function createRuntime(overrides = {}) {
    const requests = [];
    const scope = vm.createContext({
        location: new URL('https://nhentai.net/g/1/'), URL, URLSearchParams, AbortController,
        document: {}, window: new EventTarget(), setTimeout, clearTimeout,
        IntersectionObserver: class {
            constructor(fn) { this.fire = entries => fn(entries, this); }
            observed = new Set();
            observe(el) { this.observed.add(el); }
            unobserve(el) { this.observed.delete(el); }
            disconnect() { this.observed.clear(); }
        },
        GALLERY_SELECTORS: { coverLink: 'a.cover', gallery: '.gallery' },
        GALLERY_STATE_CLASSES: { hidden: 'nh-helper-hidden', blacklisted: 'nh-site-blacklisted' },
        getSettingsLanguage: () => 'zh', getUIText: key => key === 'infinite_limited' ? '429 {seconds}' : key,
        getComputedStyle: () => ({ position: 'relative' }),
        console: { warn() {}, error: console.error },
        Config: { get: key => key === 'previewMode' ? 'inline' : undefined, async refreshCredentials() {} },
        API_ENDPOINTS: { galleryV2: id => '/api/v2/galleries/' + id, legacyGallery: id => '/api/gallery/' + id,
            popularGalleries: '/api/v2/galleries/popular' },
        async fetch(url) {
            requests.push(url);
            return Response.json(/\/galleries\/\d+$/.test(url) ? detail(url.split('/').at(-1)) : []);
        },
        ...overrides
    });
    scope.window.location = scope.location;
    for (const name of ['core-cache.js', 'dom-utils.js', 'nhentai-bridge.js', 'cdn-utils.js', 'gallery-normalize.js',
        'detail-blacklist.js', 'gallery-runtime-bridge.js', 'infinite-scroll.js', ...expectedOrder]) {
        const filename = 'src/modules/' + name;
        vm.runInContext(read(filename), scope, { filename });
    }
    if (overrides.requestNhentaiApiJson) scope.requestNhentaiApiJson = overrides.requestNhentaiApiJson;
    const api = vm.runInContext(`({
        meta: GalleryMeta, store: GalleryMetaStore, queue: RequestQueue, resolver: PageMetaResolver,
        prefetch: PrefetchManager, transport: GalleryMetaTransport, normalize: normalizeGalleryMeta,
        remember: rememberGalleryListEntries, loadPageCount, list: galleryListMetaCache, sync: syncGalleryNodeMetaState,
        scroll: InfiniteScroll, site: SiteBlacklist, pageObserver, pageObservedGalleries,
        initPrefetch: PrefetchManager.init.bind(PrefetchManager), isVisibleGallery: PrefetchManager.isVisibleGallery
    })`, scope);
    api.prefetch.init = api.prefetch.scheduleScan = () => {};
    api.prefetch.getGalleryId = node => node.id;
    api.prefetch.isVisibleGallery = () => true;
    api.queue.minInterval = 0;
    return { ...api, requests, location: scope.location, scope };
}

{
    const { meta, scope, resolver, requests, location } = createRuntime();
    location.href = origin + '/?page=2';
    const endpoint = '/api/v2/galleries?page=2';
    const session = scope.currentPageSession();
    meta.rememberListResponse(endpoint, [detail(101)], 8, session);
    const result = await resolver.fetchPageEntries(resolver.getContext(), session);
    assert.equal(result.entries[0].id, 101);
    assert.equal(result.numPages, 8);
    assert.equal(requests.length, 0);
    meta.rememberListResponse('/api/v2/favorites?page=2', [detail(202)], 1, session);
    assert.equal(resolver.recentPages.size, 1);
    resolver.recentPages.get(endpoint).fetchedAt = 0;
    await resolver.fetchPageEntries(resolver.getContext(), session);
    assert.equal(requests.length, 1);
    meta.rememberListResponse(endpoint, [detail(101)], 8, session);
    session.invalidated = 'changed';
    await resolver.fetchPageEntries(resolver.getContext(), scope.currentPageSession());
    assert.equal(requests.length, 2);
    pass('公开分页结果供元数据读取复用，限同一会话和有效期，不复用私人收藏');
}

{
    const { scope, location, requests } = createRuntime();
    const { CDN, normalizeBlockCover: cover, normalizeBlockThumbnail: thumbnail } =
        vm.runInContext('({ CDN, normalizeBlockCover, normalizeBlockThumbnail })', scope);
    CDN.thumbServers.push('https://covers.nhentai.net');
    const hosts = ['', origin, 'https://t2.nhentai.net', 'https://i.nhentai.net', 'https://covers.nhentai.net'];
    for (const host of hosts) {
        for (const path of ['/api/v2/galleries/123', '/api/gallery/123', '/api/gallery/123.jpg',
            '/%61pi/123.gif', '/g/22/1.png', '/user/favorites.jpg', '/users/1/avatar.webp',
            '/login', '/logout.jpg', '/logout/avatar.jpeg', '/API%2fgallery/1.avif', '/covers/../api/1.jpg',
            '/covers/123', '/covers/thumb.svg', '/other?file=cover.png', '/bad%xx.jpg']) {
            assert.equal(cover(host + path), '', host + path);
        }
        for (const ext of ['jpg', 'JPEG', 'png', 'WEBP', 'gif', 'avif']) {
            const path = '/galleries/123/thumb.' + ext;
            assert.equal(cover(host + path + '?sig=private#top'), (host || origin) + path);
        }
    }
    assert.equal(thumbnail('galleries/123/thumb.png'), 'https://t1.nhentai.net/galleries/123/thumb.png');
    assert.equal(thumbnail('api/gallery/123.jpg'), '');
    assert.equal(thumbnail('\ngalleries/123/thumb.jpg'), '');
    location.pathname = '/';
    assert.equal(cover('covers/33.jpg'), origin + '/covers/33.jpg');
    assert.equal(cover('api/v2/galleries/33.png'), '');
    assert.deepEqual(requests, []);
    pass('同源、相对和受信 CDN 封面均只接受图片路径，排除接口、账户、详情及编码路由');
}

{
    let enabled = true;
    const { meta, remember, normalize, store, scope, location, requests } = createRuntime({
        Config: { get: key => key === 'enableMetaPersistentCache' ? enabled : undefined }
    });
    const cover = 'https://t2.nhentai.net/galleries/88/thumb.jpg';
    const record = { savedAt: Date.now(), meta: normalize({ ...detail(77), thumbnail: cover + '?signature=x#part' }) };
    const memory = vm.runInContext('cache', scope);
    memory.set('77', normalize({ ...detail(77), english_title: 'Sky' }));
    memory.set('78', normalize(detail(78)));
    remember([{ id:77, thumbnail:cover + '?token=test' }]);
    const before = meta.snapshot();
    const snap = meta.snapshot(77);
    assert.deepEqual({ ...snap }, { id:'77', title:'Sky', cover });
    snap.title = 'changed';
    assert.equal(meta.snapshot('77').title, 'Sky');
    assert.deepEqual([...memory.cache.keys()], ['77', '78']);
    assert.equal(meta.snapshot(79), null);
    assert.ok(Object.isFrozen(before) && Object.isFrozen(before.queue) && Object.isFrozen(before.prefetch));
    const reads = [];
    // 保留真实的只读事务、作品 ID、完整性和过期判断，仅替代 IndexedDB 驱动。
    store.open = async () => ({
        transaction(name, mode) {
            reads.push([name, mode]);
            return { objectStore: () => ({ get(id) {
                const request = { result: id === '77' ? record : null };
                queueMicrotask(() => request.onsuccess());
                return request;
            } }) };
        }
    });
    for (const id of [undefined, null, 0, '077', [77], '9007199254740992']) {
        assert.equal(meta.snapshot(id), null);
        assert.equal(await meta.readCachedCover(id), '');
    }
    enabled = false;
    assert.equal(await meta.readCachedCover(77), '');
    assert.equal(reads.length, 0);
    enabled = true;
    assert.equal(await meta.readCachedCover('77'), cover);
    assert.deepEqual(reads, [[store.storeName, 'readonly']]);
    assert.equal(await meta.readCachedCover(78), '');
    record.savedAt -= store.ttlMs;
    assert.equal(await meta.readCachedCover(77), '');
    record.savedAt = Date.now();
    record.meta.galleryId = 78;
    assert.equal(await meta.readCachedCover(77), '');
    record.meta.galleryId = 77;
    record.meta.thumbnail = 'https://untrusted.invalid/cover.png';
    assert.equal(await meta.readCachedCover(77), '');
    record.meta.thumbnail = '/api/gallery/77.jpg';
    assert.equal(await meta.readCachedCover(77), '');
    record.meta.thumbnail = '/covers/updated.webp';
    assert.equal(await meta.readCachedCover(77), origin + '/covers/updated.webp');
    enabled = false;
    assert.equal(await meta.readCachedCover(77), '', '成功命中过也不能绕过缓存开关');
    enabled = true;
    record.savedAt -= store.ttlMs;
    assert.equal(await meta.readCachedCover(77), '', '已命中的记录过期后不可复用');
    assert.deepEqual(meta.snapshot(), before);
    for (const invalidate of [() => { store.generation++; }, () => { enabled = false; },
        () => { location.pathname = '/user/favorites'; }]) {
        enabled = true;
        const pending = Promise.withResolvers();
        store.get = () => pending.promise;
        const result = meta.readCachedCover(77);
        invalidate();
        pending.resolve({ thumbnail:cover });
        assert.equal(await result, '');
    }
    assert.deepEqual(requests, []);
    pass('单本快照合并标题与封面且不改变 LRU，封面只读遵守开关、有效期、ID、清库及路由切换，零 API 请求');
}

{
    const { remember, list, resolver, normalize, sync, scope } = createRuntime();
    const nhBlacklistGen = String(scope.currentPageSession().generation);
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
    assert.deepEqual(gallery.dataset, { nhTagIds: '12 13', nhBlacklisted: 'true', nhBlacklistGen });
    remember([{ id: 77, tag_ids: [], tags: [{ id: 99 }] }]);
    assert.deepEqual([...list.get('77').tag_ids], []);
    sync(gallery);
    assert.deepEqual(gallery.dataset, { nhBlacklisted: 'true', nhBlacklistGen });
    resolver.storeInlineEntries([{ id: 77, blacklisted: false }]);
    sync(gallery);
    assert.deepEqual(gallery.dataset, {});
    pass('缺失字段在原始和已归一化列表中均保留标签及屏蔽证据，显式 [] / false 分别清除');
}

function pageCard(id) {
    const badges = [], classes = new Set();
    const cover = { dataset: {}, getAttribute: () => '/g/' + id + '/',
        querySelector: () => badges[0], appendChild: badge => badges.push(badge) };
    return { id, isConnected: true, badges, dataset: {}, querySelector: () => cover,
        classList: { contains: name => classes.has(name), toggle: (name, on) => on ? classes.add(name) : classes.delete(name) },
        contains: node => node === cover, addEventListener() {}, removeEventListener() {} };
}

const viewportConfig = {
    get: key => key === 'previewMode' ? 'inline' : ['showPageNumbers', 'enableFullBlacklistHide'].includes(key),
    async refreshCredentials() {}
};

function observeCards(prefetch, cards) {
    prefetch.observedGalleries = cards.slice();
    cards.forEach((card, index) => {
        prefetch.observedIndexes.set(card, index);
        prefetch.activeGalleries.add(card);
        prefetch.observer?.observe(card);
    });
}

{
    const { resolver, prefetch, loadPageCount, list, scope, store, location, requests } = createRuntime({
        Config: { ...viewportConfig, get: key => key === 'apiKey' ? 'wrong-key' : viewportConfig.get(key) }
    });
    location.pathname = '/user/favorites/';
    scope.window.nhentai_data_v1 = { user: { id: 7 } };
    let notifications = 0;
    scope.observeGalleryListEntries(() => { notifications++; });
    scope.fetch = async (url, options) => {
        requests.push([url, options.method, options.headers.Authorization]);
        return Response.json({ id: 8 });
    };
    store.get = async () => null;
    const card = pageCard('77');
    observeCards(prefetch, [card]);
    await Promise.all([resolver.prewarm(['77']), resolver.resolve('77', { allowPartial: true }),
        prefetch.dispatchPrefetch(), loadPageCount(card)]);
    await resolver.ensureContextEntries(['78']);
    await tick();
    assert.deepEqual(requests, [[origin + '/api/v2/user', 'GET', 'Key wrong-key']]);
    assert.equal(list.size, 0);
    assert.equal(resolver.activeEntry, null);
    assert.equal(notifications, 0);
    assert.deepEqual(card.badges, []);
    pass('私人收藏 Resolver、角标与预热共用身份守卫，Key 错配仅查一次身份，零列表、详情、缓存及卡片通知');
}

for (const failure of ['conflict', 'accountMismatch', 'privateFavoritesBlocked']) {
    const cards = [pageCard('77'), pageCard('78')];
    const { scope, location, list, site, sync, meta, requests } = createRuntime({
        Config: viewportConfig,
        document: { documentElement: { classList: { toggle() {} } },
            querySelectorAll: selector => selector === '.gallery' ? cards : [] }
    });
    location.pathname = failure === 'conflict' ? '/user/favorites' : '/user/favorites/';
    scope.document.cookie = 'access_token=fixture';
    const data = scope.window.nhentai_data_v1 = { user: { id: 7 }, page: 'favorites' };
    if (failure === 'conflict') scope.window._n_app = { user: { id: 8 } };
    else {
        scope.fetch = async url => {
            requests.push(url);
            if (failure === 'privateFavoritesBlocked') throw new Error('offline');
            return Response.json({ id: 8 });
        };
        await assert.rejects(scope.verifyPrivateFavoritesAccess(scope.currentPageSession()));
    }
    assert.ok(scope.currentPageSession()[failure]);
    let notifications = 0;
    scope.observeGalleryListEntries(() => { notifications++; });
    data.galleries = [{ ...detail(77), tag_ids: [5], blacklisted: true }];
    data.gallery = { related: [{ ...detail(78), tag_ids: [9], blacklisted: true }] };
    meta.refresh();
    site.apply();
    for (const card of cards) {
        assert.equal(scope.getGalleryNodeListMeta(card), null);
        assert.equal(sync(card), null);
        assert.deepEqual(card.dataset, {});
        assert.ok(!card.classList.contains('nh-site-blacklisted'));
    }
    assert.equal(notifications, 0);
    assert.equal(list.size, 0);
    assert.deepEqual(requests, failure === 'conflict' ? [] : [origin + '/api/v2/user']);
    location.pathname = '/users/7/favorites/';
    site.apply();
    assert.equal(list.size, 2);
    assert.ok(cards.every(card => card.dataset.nhBlacklisted === 'true'));
    pass('私人收藏 ' + failure + ' 后迟到的列表和 related 均不写缓存、DOM 或触发通知，公开页仍可用');
}

for (const failure of ['conflict', '503', 'offline']) {
    const { scope, location, requests, prefetch, loadPageCount, list, meta, resolver, store, queue, normalize } =
        createRuntime({ Config: { ...viewportConfig, get: key => key === 'enableMetaPersistentCache' || viewportConfig.get(key) } });
    location.pathname = '/user/favorites';
    scope.document.cookie = 'access_token=fixture-7';
    scope.window.nhentai_data_v1 = { user: { id: 7 } };
    if (failure === 'conflict') scope.window._n_app = { user: { id: 8 } };
    const writes = [], reads = [], enqueued = [];
    store.get = async id => { reads.push(id); return id === '77' ? normalize(detail(id)) : null; };
    store.put = async id => { writes.push(id); };
    const enqueue = queue.enqueue.bind(queue);
    queue.enqueue = (...args) => { enqueued.push(args[0]); return enqueue(...args); };
    scope.fetch = async url => {
        requests.push(url);
        if (failure === 'offline') throw new Error('offline');
        return new Response(null, { status: 503 });
    };
    const cards = ['77', '78'].map(pageCard);
    observeCards(prefetch, cards);
    await Promise.all([prefetch.dispatchPrefetch(), ...cards.map(loadPageCount), resolver.prewarm(['77', '78'])]);
    // 前一轮失败后的冷却期间，第二批卡片同样不能把空结果当作列表缺项。
    await Promise.all([prefetch.dispatchPrefetch(), loadPageCount(pageCard('79'))]);
    await tick();
    assert.ok(scope.currentPageSession().privateFavoritesBlocked);
    assert.ok(store.isEnabled(), '启用持久缓存，确保由私人收藏守卫阻止读取');
    assert.equal(list.size, 0);
    list.set('77', normalize({ ...detail(77), thumbnail:'https://t1.nhentai.net/77.jpg' }));
    assert.equal(meta.snapshot(77), null);
    assert.equal(await meta.readCachedCover(77), '');
    list.cache.delete('77');
    meta.refresh(scope.document, { page: 'favorites', galleries: [detail(77)], gallery: detail(78) });
    assert.deepEqual(requests, failure === 'conflict' ? [] : [origin + '/api/v2/user']);
    assert.deepEqual([enqueued, reads, writes], [[], [], []]);
    assert.equal(meta.snapshot().queue.cacheSize + list.size, 0);
    assert.equal(meta.snapshot().prefetch.prefetchScheduled, 0);
    assert.equal(resolver.activeEntry, null);
    assert.ok(cards.every(card => !card.badges.length && !card.querySelector().dataset.pageProcessed));
    pass('私人收藏 ' + failure + ' 期间封面、角标和预热均零详情入队、零 IDB 读写、零缓存');
}

{
    const { scope, location, resolver, loadPageCount, meta, requests, store } = createRuntime({
        Config: viewportConfig, document: { createElement: () => ({}) }
    });
    location.pathname = '/user/favorites/';
    scope.window.nhentai_data_v1 = { user: { id: 7 }, page: 'favorites', galleries: [{ id: 77 }] };
    scope.document.cookie = 'access_token=fixture-7';
    meta.refresh();
    scope.fetch = async url => {
        requests.push(url);
        if (requests.length === 1) return new Response(null, { status: 503 });
        return Response.json(url.endsWith('/user') ? { id: 7 } : { result: [detail(77)] });
    };
    store.get = assert.fail;
    const card = pageCard('77');
    await loadPageCount(card);
    assert.deepEqual(requests, [origin + '/api/v2/user']);
    assert.equal(meta.snapshot().queue.cacheSize, 0);
    resolver.failedAt -= resolver.failureCooldownMs;
    await loadPageCount(card);
    assert.deepEqual(requests, [origin + '/api/v2/user', origin + '/api/v2/user', origin + '/api/v2/favorites?page=1']);
    assert.equal(card.badges[0].textContent, '1P');
    pass('私人收藏有残缺 Bridge 种子也须验主，503 后冷却到期可重新核实并从列表恢复角标');
}

{
    const { scope, location, requests, loadPageCount, store, meta } = createRuntime({ Config: viewportConfig });
    location.pathname = '/user/favorites/';
    scope.window.nhentai_data_v1 = { user: { id: 7 } };
    const late = Promise.withResolvers();
    let verified = false, writes = 0;
    store.get = async () => null;
    store.put = async () => { writes++; };
    scope.fetch = async url => {
        requests.push(url);
        if (url.endsWith('/user')) {
            if (verified) throw new Error('offline');
            verified = true;
            return Response.json({ id: 7 });
        }
        if (url.includes('/favorites?')) return Response.json({ result: [] });
        return late.promise;
    };
    const card = pageCard('78');
    const pending = loadPageCount(card);
    await tick();
    assert.equal(requests.at(-1), origin + '/api/v2/galleries/78');
    await assert.rejects(scope.verifyPrivateFavoritesAccess(scope.currentPageSession()), /offline/);
    late.resolve(Response.json(detail(78)));
    await pending;
    assert.equal(meta.snapshot().queue.cacheSize + writes + card.badges.length, 0);
    pass('私人列表验主成功允许缺项补查，在途期间再次验主失败则丢弃详情响应');
}

{
    const { resolver, location, scope, requests, list } = createRuntime();
    location.pathname = '/user/favorites/';
    scope.window.nhentai_data_v1 = { user: { id: 7 } };
    scope.document.cookie = 'access_token=old';
    let refreshes = 0;
    scope.Config.refreshCredentials = async () => {
        if (++refreshes === 2) scope.document.cookie = 'access_token=new';
    };
    scope.fetch = async url => {
        requests.push(url);
        return Response.json({ id: 7 });
    };
    await resolver.prewarm(['77']);
    assert.deepEqual(requests, [origin + '/api/v2/user']);
    assert.equal(list.size, 0);
    assert.equal(resolver.activeEntry, null);
    pass('私人收藏补查在实际发送前发现 Cookie 切换即中止');
}

for (const kind of ['home', 'search', 'namespace', 'favorites', 'popular']) {
    const { scope, location, resolver, site, list, requests, remember } = createRuntime({
        Config: viewportConfig, GALLERY_STATE_CLASSES: { blacklisted: 'nh-site-blacklisted' }
    });
    location.pathname = { search: '/search/', namespace: '/tag/sky/', favorites: '/user/favorites/' }[kind] || '/';
    const login = id => {
        scope.document.cookie = 'access_token=token-' + id;
        scope.window.nhentai_data_v1 = { user: { id }, page: 'tagDetail', tag: { id: 123, type: 'tag', slug: 'sky' } };
    };
    login(7);
    scope.currentPageSession();
    const old = Promise.withResolvers(), fresh = Promise.withResolvers();
    scope.fetch = async (url, { headers }) => {
        const id = headers.Authorization === 'User token-7' ? 7 : 8;
        if (url === origin + '/api/v2/user') return Response.json({ id });
        requests.push([url, id]);
        return id === 7 ? old.promise : fresh.promise;
    };
    const oldBridgeEntry = { id: 90, num_pages: 9, tag_ids: [2], blacklisted: false };
    resolver.storeInlineEntries([oldBridgeEntry]);
    assert.equal(resolver.getListMeta('90').blacklisted, false);
    const start = () => kind === 'popular' ? resolver.ensurePopularEntries() : resolver.ensureContextEntries(['77']);
    const staleRequest = start();
    await tick();
    assert.equal(requests.length, 1);
    login(8);
    const newRequest = start();
    await tick();
    assert.equal(list.get('90').blacklisted, undefined);
    assert.equal(resolver.getListMeta('90').blacklisted, undefined);
    remember([oldBridgeEntry]);
    assert.equal(list.get('90').blacklisted, undefined, '同一 bridge 对象不可重新带回旧账号 false');
    assert.deepEqual(requests.map(([, id]) => id), [7, 8]);
    const card = pageCard('77');
    remember([{ id: 77, blacklisted: true }]);
    site.applyToGallery(card);
    assert.ok(card.classList.contains('nh-site-blacklisted'));
    let notifications = 0;
    scope.observeGalleryListEntries(() => { notifications++; site.applyToGallery(card); });
    old.resolve(Response.json({ result: [{ ...detail(77), blacklisted: false }, detail(78)] }));
    assert.equal(await staleRequest, null);
    assert.equal(notifications, 0);
    assert.equal(list.has('78'), false);
    assert.equal(resolver.activeEntry, null);
    assert.equal(resolver.popularFetchedAt, 0);
    assert.equal(list.get('77').blacklisted, true);
    site.applyToGallery(card);
    assert.ok(card.classList.contains('nh-site-blacklisted'));
    const shared = start();
    await tick();
    assert.equal(requests.length, 2, '旧请求 finally 不得清掉新会话的单飞');
    fresh.resolve(Response.json({ result: [{ id: 77, tag_ids: [2], num_pages: 7, blacklisted: true }] }));
    await Promise.all([newRequest, shared]);
    assert.equal(notifications, 1);
    assert.equal(list.get('77').total, 7);
    assert.ok(card.classList.contains('nh-site-blacklisted'));
    scope.document.cookie = '';
    delete scope.window.nhentai_data_v1.user;
    scope.currentPageSession();
    assert.equal(list.get('77').blacklisted, undefined);
    assert.equal(resolver.activeEntry, null);
    assert.equal(resolver.popularFetchedAt, 0);
    pass(kind + ' 切号隔离在途、缓存和通知，旧 false 无法解除 nh-site-blacklisted，登出清理账号状态');
}

for (const transition of ['switch', 'logout']) {
    const cards = ['77', '78', '79', '80', '81'].map(pageCard);
    const [blocked, byTag, unblocked, direct, fresh] = cards;
    const { scope, site, remember, sync } = createRuntime({
        Config: viewportConfig,
        document: { documentElement: { classList: { toggle() {} } },
            querySelectorAll: selector => selector === '.gallery' ? cards.filter(card => card.isConnected) : [] }
    });
    scope.document.cookie = 'access_token=old';
    scope.window.nhentai_data_v1 = { user: { id: 7 } };
    site.scheduleSync = () => {};
    const previous = scope.bindSiteBlacklist();
    site.replaceTagSet(new Set([5]));
    remember([{ id: 77, blacklisted: true }, { id: 78, tag_ids: [5] },
        { id: 79, tag_ids: [9], blacklisted: true }, { id: 80, blacklisted: true }, { id: 81, blacklisted: true }]);
    site.apply();
    site.applyToGallery(unblocked, true);
    assert.equal(blocked.dataset.nhBlacklisted, 'true');
    assert.equal(byTag.dataset.nhBlacklisted, undefined);
    assert.ok(byTag.classList.contains('nh-site-blacklisted'));
    assert.equal(unblocked.dataset.nhUnblacklisted, '1');
    cards.forEach(card => { card.isConnected = false; });
    scope.document.cookie = transition === 'switch' ? 'access_token=new' : '';
    scope.window.nhentai_data_v1 = transition === 'switch' ? { user: { id: 8 } } : {};
    const current = scope.currentPageSession();
    assert.ok(current.generation > previous.generation);
    assert.equal(blocked.dataset.nhBlacklisted, 'true', '脱离文档的卡片不会被切号监听器扫描到');
    for (const card of cards) assert.equal(card.dataset.nhBlacklistGen, String(previous.generation));
    delete direct.dataset.nhBlacklistGen; // 模拟没有代次标记的遗留卡片。
    direct.querySelector = () => null;
    assert.equal(sync(direct), null);
    assert.deepEqual(direct.dataset, {});
    assert.ok(!direct.classList.contains('nh-site-blacklisted'));
    if (transition === 'switch') remember([{ id: 81, blacklisted: true }]);
    cards.forEach(card => { card.isConnected = true; });
    site.apply();
    for (const card of [blocked, byTag, unblocked, direct]) {
        assert.equal(card.dataset.nhBlacklisted, undefined);
        assert.equal(card.dataset.nhUnblacklisted, undefined);
        assert.equal(card.dataset.nhBlacklistGen, undefined);
        assert.ok(!card.classList.contains('nh-site-blacklisted'));
    }
    assert.equal(fresh.classList.contains('nh-site-blacklisted'), transition === 'switch');
    assert.equal(fresh.dataset.nhBlacklistGen, transition === 'switch' ? String(current.generation) : undefined);
    assert.equal(byTag.dataset.nhTagIds, '5');
    pass(transition + ' 期间离线的卡片重新挂载先清旧代次，含解除标记、纯样式、无 ID 和新账号重新屏蔽');
}

for (const kind of ['list', 'detail']) {
    const card = pageCard('77');
    const timers = new Map();
    const { scope, location, meta, list, site, remember } = createRuntime({
        Config: viewportConfig,
        document: { querySelectorAll: selector => selector === '.gallery' ? [card] : [] },
        setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
        clearTimeout(fn) { timers.delete(fn); },
        ReadingMode: { mountGalleryDetail() {}, refresh() {} },
        resetTagTranslationState() {}, runUITranslation() {}
    });
    const oldEntry = { id: 77, tag_ids: [2], blacklisted: false };
    const data = (id, entry) => ({ user: { id }, ...(kind === 'list'
        ? { page: 'homepage', galleries: [entry] }
        : { page: 'galleryDetail', gallery: { id: 1, related: [entry] } }) });
    location.pathname = kind === 'list' ? '/' : '/g/1/';
    scope.window.nhentai_data_v1 = data(7, oldEntry);
    scope.document.cookie = 'access_token=fixture-7';
    const oldGen = scope.currentPageSession().generation;
    remember([{ id: 77, tag_ids: [2], blacklisted: true }]);
    site.applyToGallery(card);
    card.dataset.nhUnblacklisted = '1';
    assert.ok(card.classList.contains('nh-site-blacklisted'));
    const bootstrap = read('src/modules/bootstrap.js');
    vm.runInContext(bootstrap.slice(bootstrap.indexOf('    function isUserscriptPageName'),
        bootstrap.indexOf('    const Bootstrap =')), scope);
    let refreshes = 0;
    scope.refreshDetailQuickBlacklistButtons = () => {};
    scope.refreshGalleryEnhancements = (context, { metaData }) => {
        refreshes++;
        meta.refresh(context, metaData);
        site.applyToGallery(card);
    };
    await vm.runInContext('PageScopedMounts.init()', scope);
    const runDebounce = () => {
        const pending = [...timers].filter(([, ms]) => ms === 80);
        assert.equal(pending.length, 1);
        timers.delete(pending[0][0]);
        pending[0][0]();
    };
    scope.document.cookie = 'access_token=fixture-8';
    scope.window.nhentai_data_v1 = data(8, { id: 77, blacklisted: true });
    scope.currentPageSession();
    assert.deepEqual(card.dataset, { nhTagIds: '2' });
    assert.ok(!card.classList.contains('nh-site-blacklisted'));
    meta.refresh();
    site.applyToGallery(card);
    runDebounce();
    assert.equal(refreshes, 0);
    assert.equal(scope.normalizeGalleryMeta({ id: 77, blacklisted: false }, oldGen).blacklisted, undefined);
    remember([oldEntry]);
    site.applyToGallery(card);
    assert.equal(list.get('77').blacklisted, true);
    assert.equal(card.dataset.nhBlacklisted, 'true');
    assert.ok(card.classList.contains('nh-site-blacklisted'));
    scope.window.nhentai_data_v1 = data(8, { id: 77, blacklisted: false });
    scope.window.dispatchEvent(new Event('nhentai:update'));
    runDebounce();
    assert.equal(refreshes, 1);
    assert.equal(list.get('77').blacklisted, false);
    assert.ok(!card.classList.contains('nh-site-blacklisted'));
    remember([{ id: 77, blacklisted: true }]);
    site.applyToGallery(card);
    scope.document.cookie = '';
    delete scope.window.nhentai_data_v1.user;
    scope.currentPageSession();
    assert.deepEqual(card.dataset, { nhTagIds: '2' });
    assert.ok(!card.classList.contains('nh-site-blacklisted'));
    pass(kind + ' Bridge 80ms 前切号，旧回调与复用对象均不能覆盖新屏蔽，切号和登出清理 DOM');
}

{
    const { store, scope, meta, normalize } = createRuntime();
    store.get = async id => id === '77' ? normalize({ ...detail(77), blacklisted: false }) : null;
    let saved;
    store.put = async (_, data) => { saved = data; };
    scope.fetch = async () => Response.json({ ...detail(78), blacklisted: true });
    assert.equal((await meta.get('77')).blacklisted, undefined);
    assert.equal((await meta.get('78')).blacklisted, true);
    assert.ok(saved && !Object.hasOwn(saved, 'blacklisted'));
    scope.document.cookie = 'access_token=changed';
    assert.equal((await meta.get('78')).blacklisted, undefined);
    pass('详情在 IDB 读写两端剥离账号屏蔽字段，内存缓存切号后只复用公共信息');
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

function scrollRuntime() {
    const clock = { now: Date.now() };
    const timers = new Map();
    const runtime = createRuntime({
        Config: { ...viewportConfig },
        Date: class extends Date { static now() { return clock.now; } },
        setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
        clearTimeout(fn) { timers.delete(fn); },
        document: { createElement: () => ({}) }
    });
    const { scope, scroll, store, location } = runtime;
    location.pathname = '/';
    scope.window.innerHeight = 800;
    const sentinel = { classList: { add() {}, remove() {} }, isConnected: true,
        getBoundingClientRect: () => ({ top: 300 }) };
    const root = {};
    Object.assign(scroll, {
        nextUrl: origin + '/?page=2', sentinel, inputIntentSinceInit: true,
        hasReadingOverlay: () => false, getContentRoot: () => root
    });
    store.get = async () => null;
    return { ...runtime, clock, timers, sentinel };
}

for (const source of ['home', 'tag', 'identity', 'favorites', 'html']) {
    const { scope, scroll, requests } = scrollRuntime();
    const gate = Promise.withResolvers();
    let paused = false, refreshes = 0;
    scope.GalleryFilters = { isPassiveNetworkPaused: () => paused };
    scope.Config.refreshCredentials = () => ++refreshes === (source === 'favorites' ? 2 : 1) ? gate.promise : Promise.resolve();
    if (source === 'tag') scroll.nextUrl = origin + '/tag/sky/?page=2';
    if (source === 'html') scroll.nextUrl = origin + '/list/?page=2';
    if (['identity', 'favorites'].includes(source)) {
        scroll.nextUrl = origin + '/user/favorites/?page=2';
        scope.document.cookie = 'access_token=fixture-7';
        scope.window.nhentai_data_v1 = { user: { id: 7 } };
    }
    scope.fetch = async url => {
        requests.push(url);
        return url.endsWith('/user') ? Response.json({ id: 7 }) : new Response(null, { status: 403 });
    };
    const pending = scroll.loadNextPage();
    if (source !== 'html') {
        await tick();
        assert.equal(refreshes, source === 'favorites' ? 2 : 1);
    }
    paused = true;
    gate.resolve();
    await pending;
    await scroll.loadNextPage();
    assert.deepEqual(requests, source === 'favorites' ? [origin + '/api/v2/user'] : []);
    assert.equal(scroll.status, 'idle');
    assert.equal(scroll.pendingRequestToken, '');
    assert.equal(scroll.consecutiveErrors + scroll.loadedUrls.size, 0);
    const next = scroll.nextUrl;
    await scroll.loadNextPage({ manual: true });
    assert.equal(scroll.failureStatus, 403, '手动加载仍可发送请求');
    assert.equal(requests.includes(next), source === 'html');
    pass(source + ' 自动分页等待期间触发筛选，发送前停止且不回退 HTML，手动加载可用');
}

for (const source of ['pagination', 'list', 'popular', 'detail']) {
    const { scope, scroll, requests, resolver, queue, meta, timers, clock } = scrollRuntime();
    const headers = new Headers({ 'Retry-After': '30' });
    let error, reads = 0;
    const handleError = scroll.handleLoadError.bind(scroll);
    scroll.handleLoadError = e => { error = e; handleError(e); };
    scope.fetch = async url => {
        requests.push(url);
        return { status: 429, ok: false, headers, json() { reads++; return new Promise(() => {}); } };
    };
    const pending = {
        pagination: () => scroll.loadNextPage(), list: () => resolver.ensureContextEntries(),
        popular: () => resolver.ensurePopularEntries(), detail: () => queue.enqueue('77')
    }[source]();
    await tick();
    assert.equal(meta.snapshot().queue.fetch429, 1, '收到响应头即计数');
    assert.equal(meta.getRateLimitRemainingMs(), 30000);
    clock.now += 15000;
    for (const [fn, ms] of timers) if (ms === 15000) fn();
    await pending;
    assert.equal(reads, 0, '429 不等待可能永不完成的 JSON');
    assert.equal(meta.getRateLimitRemainingMs(), 15000);
    assert.equal(meta.snapshot().queue.fetch429, 1);
    if (source === 'pagination') {
        assert.equal(scroll.failureStatus, 429);
        assert.equal(error.status, 429);
        assert.equal(error.headers, headers);
    }
    await scroll.loadNextPage({ manual: true });
    assert.equal(requests.length, 1);
    assert.ok(requests[0].startsWith(origin + '/api/v2/'));
    pass(source + ' 429 响应体永不完成时按响应头立即共享冷却，超时点后仍只计一次且零回退');
}

for (const source of ['home', 'popular', 'detail']) {
    const { resolver, scope, scroll, sentinel, meta, requests, clock, timers, queue } = scrollRuntime();
    scope.fetch = async url => {
        requests.push(url);
        return requests.length === 1
            ? new Response(null, { status: 429, headers: { 'Retry-After': '4' } })
            : new Response(null, { status: 403 });
    };
    if (source === 'home') await resolver.ensureContextEntries();
    if (source === 'popular') await resolver.ensurePopularEntries();
    if (source === 'detail') await queue.enqueue('99');
    assert.equal(meta.getRateLimitRemainingMs(), 4000);
    scroll.checkSentinelVisibility();
    assert.equal(sentinel.textContent, '429 4');
    assert.ok(sentinel.disabled);
    const retry = scroll.retryTimer;
    assert.equal(timers.get(retry), 1000);
    clock.now += 1000;
    retry();
    assert.equal(sentinel.textContent, '429 3');
    clock.now += 2999;
    await scroll.handleSentinelClick();
    await scroll.loadNextPage({ manual: true });
    assert.equal(requests.length, 1);
    assert.equal(meta.snapshot().queue.fetch429, 1, '等待已有冷却不得重复计入 429');
    clock.now++;
    await scroll.handleSentinelClick();
    assert.deepEqual(requests.slice(1), [origin + '/api/v2/galleries?page=2']);
    assert.equal(scroll.failureStatus, 403);
    pass(source + ' 的 429 阻止分页可见性检查、手动加载和点击重试，哨兵倒计时到期恢复');
}

for (const html of [false, true]) {
    const { scope, scroll, resolver, meta, requests, loadPageCount, store, normalize, prefetch, clock } = scrollRuntime();
    if (html) scroll.nextUrl = origin + '/list/?page=2';
    scope.fetch = async url => {
        requests.push(url);
        return new Response(null, { status: 429, headers: html ? {} : { 'RateLimit-Reset': '7' } });
    };
    await scroll.loadNextPage();
    const delay = html ? 5000 : 7000;
    assert.equal(scroll.retryNotBefore, clock.now + delay);
    assert.equal(meta.getRateLimitRemainingMs(), delay);
    assert.equal(meta.snapshot().queue.fetch429, 1);
    meta.noteRateLimit(new Headers({ 'Retry-After': '99' }), 403);
    assert.equal(meta.getRateLimitRemainingMs(), delay);
    const card = pageCard('33');
    observeCards(prefetch, [card]);
    store.get = async id => normalize(detail(id));
    await Promise.all([resolver.ensureContextEntries(), resolver.ensurePopularEntries(), resolver.prewarm(['33']),
        prefetch.dispatchPrefetch(), loadPageCount(card), meta.get('33')]);
    assert.equal(card.badges[0].textContent, '1P');
    assert.equal(requests.length, 1);
    assert.equal(meta.snapshot().queue.pageListFetch, 0);
    clock.now += delay - 1;
    assert.equal(meta.getRateLimitRemainingMs(), 1);
    await scroll.loadNextPage({ manual: true });
    assert.equal(requests.length, 1);
    clock.now++;
    scope.fetch = async url => { requests.push(url); return Response.json([]); };
    await resolver.ensurePopularEntries();
    assert.equal(requests[1], origin + '/api/v2/galleries/popular');
    pass((html ? 'HTML' : 'API') + ' 分页 429 反向冷却列表、热门、角标与预热，期间可复用 IDB');
}

{
    const { scope, scroll, meta, requests, sentinel } = scrollRuntime();
    const credentials = Promise.withResolvers();
    scope.Config.refreshCredentials = () => credentials.promise;
    const pending = scroll.loadNextPage();
    meta.noteRateLimit(new Headers({ 'Retry-After': '901' }));
    meta.noteRateLimit(new Headers({ 'Retry-After': '2' }));
    credentials.resolve();
    await pending;
    assert.deepEqual(requests, []);
    assert.equal(sentinel.textContent, '429 901');
    assert.equal(meta.snapshot().queue.fetch429, 2);
    pass('分页等待凭据时若共享冷却推进，发送前拦截且不回退 HTML，短冷却不能缩短原截止时间');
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
    assert.deepEqual(requests, [origin + '/api/v2/galleries/70']);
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
    assert.deepEqual(requests, [origin + '/api/v2/galleries/74']);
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

{
    const cards = [pageCard('1'), pageCard('2')];
    const { meta, scope, prefetch, pageObserver, pageObservedGalleries, initPrefetch, isVisibleGallery } = createRuntime({
        Config: viewportConfig, document: { querySelectorAll: selector => selector === '.gallery' ? cards : [] }
    });
    prefetch.isVisibleGallery = isVisibleGallery;
    initPrefetch();
    cards[0].classList.toggle('nh-helper-hidden', true);
    meta.refresh(scope.document, {});
    prefetch.syncObservedGalleries();
    assert.ok(pageObserver.observed.has(cards[0]) && pageObservedGalleries.has(cards[0]));
    assert.ok(!prefetch.observer.observed.has(cards[0]) && !prefetch.observedIndexes.has(cards[0]));
    assert.equal(prefetch.pendingAppends.size + prefetch.deferredPageCounts.size, 0);
    cards[0].isConnected = false;
    meta.pruneDetached();
    assert.deepEqual([...pageObserver.observed], [cards[1]]);
    assert.deepEqual([...pageObservedGalleries], [cards[1]]);
    assert.deepEqual([...prefetch.observer.observed], [cards[1]]);
    prefetch.teardown();
    assert.equal(pageObserver.observed.size + pageObservedGalleries.size, 0);
    pass('隐藏卡片仅注册 pageObserver，纯删除时 pruneDetached 完全卸载并保留存活卡片');
}

for (const trigger of ['pruneDetached', 'prefetchObserver', 'pageObserver']) {
    const { prefetch, meta, pageObserver, pageObservedGalleries, initPrefetch } = createRuntime();
    initPrefetch();
    const cards = Array.from({ length: 100 }, (_, i) => pageCard(String(i + 1)));
    observeCards(prefetch, cards);
    for (const card of cards) {
        pageObserver.observe(card);
        prefetch.deferredPageCounts.add(card);
        prefetch.pendingAppends.add(card);
        card.isConnected = false;
    }
    const entries = [{ isIntersecting: false, target: cards[99] }];
    if (trigger === 'pruneDetached') meta.pruneDetached();
    if (trigger === 'prefetchObserver') prefetch.observer.fire(entries);
    if (trigger === 'pageObserver') pageObserver.fire(entries);
    assert.equal(prefetch.observedIndexes.size, 0);
    assert.equal(prefetch.observedGalleries.length, 0);
    assert.equal(prefetch.activeGalleries.size, 0);
    assert.equal(prefetch.pendingAppends.size, 0);
    assert.equal(prefetch.deferredPageCounts.size, 0);
    assert.equal(pageObservedGalleries.size, 0);
    assert.equal(pageObserver.observed.size + prefetch.observer.observed.size, 0);
    prefetch.teardown();
    pass(trigger + ' 在纯删除 100 节点后立即清空视口索引、观察器与待处理集合');
}

{
    let paused = true;
    const { scope, location, requests, initPrefetch, prefetch, pageObserver, loadPageCount, meta, store, normalize, resolver } =
        createRuntime({ Config: viewportConfig, document: { createElement: () => ({}) },
            GalleryFilters: { isPassiveNetworkPaused: () => paused } });
    location.pathname = '/';
    initPrefetch();
    const cards = ['31', '32', '33'].map(pageCard);
    observeCards(prefetch, cards);
    const reads = [];
    resolver.storeInlineEntries([{ id: 31, num_pages: 12, tag_ids: [1] }]);
    store.get = async id => { reads.push(id); return id === '32' ? normalize(detail(id)) : null; };
    scope.fetch = async url => {
        requests.push(url);
        return Response.json({ result: [{ id: 33, num_pages: 23, tag_ids: [2] }] });
    };
    await Promise.all([prefetch.dispatchPrefetch(), ...cards.map(loadPageCount)]);
    await tick();
    assert.deepEqual(reads, ['32', '33']);
    assert.deepEqual(requests, []);
    assert.equal(meta.snapshot().queue.pageListFetch, 0);
    assert.equal(meta.snapshot().prefetch.prefetchScheduled, 0);
    assert.deepEqual(cards.map(card => card.badges[0]?.textContent), ['12P', '1P', undefined]);
    assert.ok(prefetch.deferredPageCounts.has(cards[2]));
    assert.equal(cards[2].querySelector().dataset.pageProcessed, undefined);
    paused = false;
    await prefetch.dispatchPrefetch();
    assert.ok(pageObserver.observed.has(cards[2]));
    pageObserver.fire([{ target: cards[2], isIntersecting: true }]);
    await tick();
    assert.equal(cards[2].badges[0].textContent, '23P');
    assert.deepEqual(requests, [origin + '/api/v2/galleries?page=1']);
    prefetch.teardown();
    pass('筛选暂停时角标和视口预热仅命中内存或 IDB，未命中零远程请求，解除暂停后重扫补齐');
}

for (const source of ['list', 'detail']) {
    let paused = false;
    const gate = Promise.withResolvers();
    const { location, requests, loadPageCount, store, prefetch } = createRuntime({
        Config: { ...viewportConfig, refreshCredentials: () => gate.promise },
        GalleryFilters: { isPassiveNetworkPaused: () => paused }
    });
    if (source === 'list') location.pathname = '/';
    store.get = async () => null;
    const card = pageCard('37');
    const pending = loadPageCount(card);
    await tick();
    paused = true;
    gate.resolve();
    await pending;
    assert.deepEqual(requests, []);
    assert.ok(prefetch.deferredPageCounts.has(card));
    pass(source + ' 等待凭据期间筛选暂停，已排队的被动请求仍在发送前停止');
}

{
    let paused = false;
    const gate = Promise.withResolvers();
    const { meta, queue, requests, store } = createRuntime({
        Config: { ...viewportConfig, refreshCredentials: () => gate.promise },
        GalleryFilters: { isPassiveNetworkPaused: () => paused }
    });
    store.get = async () => null;
    store.put = async () => {};
    const active = queue.enqueue('61');
    await tick();
    assert.equal(meta.snapshot().queue.inFlight, 1);
    const pending = queue.enqueue('62');
    await tick();
    queue.prioritize('62');
    paused = true;
    const click = meta.get('61', { priority: 'interactive' });
    gate.resolve();
    assert.equal(await active, await click);
    assert.equal((await click).total, 1);
    assert.equal(await pending, null);
    assert.deepEqual(requests, [origin + '/api/v2/galleries/61']);
    pass('筛选暂停只阻止被动请求，悬停提优仍受限，主动打开可接管同一在途请求');
}

{
    const errors = [];
    const { meta, store, scope, requests } = createRuntime({
        document: { baseURI: 'https://evil.invalid/base/' },
        console: { error: (...args) => errors.push(args), warn() {} }
    });
    store.get = async () => null;
    store.put = async () => {};
    scope.fetch = async (url, { mode }) => {
        requests.push([url, mode]);
        return url.includes('/v2/') ? new Response(null, { status: 404 }) : Response.json(detail(91));
    };
    assert.equal((await meta.get('91')).total, 1);
    scope.API_ENDPOINTS.galleryV2 = () => '//evil.invalid/api/v2/galleries/92';
    assert.equal(await meta.get('92'), null);
    assert.equal(errors.length, 1);
    assert.match(errors[0][1].message, /same-origin/);
    assert.deepEqual(requests, [[origin + '/api/v2/galleries/91', 'same-origin'], [origin + '/api/gallery/91', 'same-origin']]);
    pass('跨源 base 下详情 v2 和 legacy 均使用同源绝对 URL，显式跨源端点零请求');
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
    assert.deepEqual(requests, [origin + '/api/v2/galleries/75', origin + '/api/gallery/75']);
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
    assert.deepEqual(requests, [origin + '/api/v2/galleries/10']);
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
    assert.deepEqual(requests, [origin + '/api/v2/galleries/22']);
    meta.refresh({}, { galleries: Array.from({ length: 501 }, (_, i) => detail(i + 1000)) });
    assert.equal((await meta.get('1000')).galleryId, 1000, '详情 LRU 淘汰后仍复用完整列表记录');
    assert.deepEqual(requests, [origin + '/api/v2/galleries/22']);
    meta.refresh({}, { galleries: [{ id: 25, num_pages: 0, tags: [] }] });
    await Promise.all([resolver.prewarm(['21', '25']), resolver.prewarm(['25'])]);
    assert.deepEqual(requests, [origin + '/api/v2/galleries/22', origin + '/api/v2/galleries?page=3']);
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
