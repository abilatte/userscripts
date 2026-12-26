import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const location = new URL('https://local.invalid/user/settings#profile,blacklist');
const storage = new Map();
assert.match(fs.readFileSync('nhentai Pro.md','utf8'), /快捷屏蔽.*收藏页.*取消收藏.*主动点击.*修改账号数据/);
const requests = [];
const context = vm.createContext({
    window: { location, innerWidth: 1200, scrollX: 0, scrollY: 0, scrollTo() {}, addEventListener() {} },
    requestAnimationFrame: queueMicrotask,
    location, URL, URLSearchParams, Node: { TEXT_NODE: 3 }, document: { cookie: '' },
    AbortController, setTimeout, clearTimeout, ReadingMode: { isOpen: () => false },
    history: { state: { site: 'kept' }, replaceState: assert.fail },
    GM_getValue: (key, value) => storage.get(key) ?? value,
    GM_setValue: (key, value) => storage.set(key, value),
    fetch: async endpoint => {
        requests.push(endpoint);
        if (endpoint === '/api/v2/blacklist') {
            return { ok: true, json: async () => [{ id: 17, type: 'artist', name: 'A B', slug: 'a-b' }] };
        }
        return { status: 429, ok: false, headers: new Headers({'Retry-After':'4'}), json: async () => ({ detail: 'slow down' }) };
    }
});
for (const name of ['gm-compat', 'reader-policy', 'config-foundation', 'settings-modal', 'dom-utils', 'detail-blacklist',
    'user-settings-blacklist', 'content-translation', 'gallery-meta-queue-policy', 'gallery-meta', 'infinite-scroll']) {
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
Config.setMany(pickImportedSettings({ settingsLanguage: 'zh-CN', apiKey: 'ignored' }));
Config.load();
assert.equal(Config.get('settingsLanguage'), 'zh');
assert.equal(Config.get('apiKey'), 'test-only');
assert.equal(Config.normalize({ settingsLanguage: 'constructor' }).settingsLanguage, 'zh');
// 无布局 DOM 只提供弹窗初始化和按钮事件所需节点，直接运行生产代码。
{
    const nodes = new Map();
    const node = id => {
        if (!nodes.has(id)) nodes.set(id, {
            dataset: {}, classList: { add() {}, remove() {} }, focus() {}, addEventListener() {}, remove() {},
            querySelector: node, querySelectorAll: () => []
        });
        return nodes.get(id);
    };
    const doc = context.document;
    const fetch = context.fetch;
    context.document = {
        cookie: '', documentElement: node('html'), body: { appendChild() {} }, addEventListener() {}, removeEventListener() {},
        createElement: node, getElementById: id => id === 'nh-settings-overlay' ? null : node(id)
    };
    context.fetch = async () => ({ ok: true, json: async () => ({ id: 1 }) });
    vm.runInContext(fs.readFileSync('src/modules/settings-navbar.js', 'utf8'), context);
    const {zh, en} = vm.runInContext('SettingsUIDict', context);
    assert.deepEqual(Object.keys(zh).sort(),Object.keys(en).sort());
    console.log('[PASS] SettingsUIDict 中英文对等，共 ' + Object.keys(zh).length + ' 个键');
    vm.runInContext('showSettingsModal()', context);
    const html = node('div').innerHTML;
    assert.match(html, /设置/);
    assert.match(html, /id="cfg-page-btn" checked disabled/);
    assert.ok(html.includes(zh.desc_btn_forced_no_menu));
    assert.ok(html.indexOf('id="cfg-reading-mode"') < html.indexOf('id="cfg-reading-mode-background"'));
    assert.match(html, /id="cfg-auto-db-update" (?!checked)/);
    const credentials = storage.get('nh_api_credentials_v1');
    const input = node('cfg-api-key');
    input.value = 'temporary';
    await node('nh-api-key-test').onclick();
    assert.equal(node('cfg-api-key-test-state').textContent, '测试成功');
    assert.equal(storage.get('nh_api_credentials_v1'), credentials);
    assert.equal(Config.get('apiKeyTestStatus'), '');
    input.value = '';
    await node('nh-api-key-test').onclick();
    assert.equal(storage.get('nh_api_credentials_v1'), credentials);
    assert.equal(Config.get('apiKeyTestStatus'), 'success');
    assert.ok(Config.get('apiKeyTestedAt') > 0);
    const errors = [];
    const toast = context.showToast;
    context.showToast = (_, options) => errors.push(options.type);
    storage.set = () => { throw Error('quota'); };
    location.reload = assert.fail;
    await node('nh-api-key-clear').onclick();
    assert.equal(Config.get('apiKey'), 'test-only');
    input.value = 'replacement';
    await node('nh-api-key-save').onclick();
    assert.equal(input.value, 'replacement');
    assert.equal(Config.get('apiKey'), 'test-only');
    vm.runInContext(fs.readFileSync('src/modules/reader-progress.js', 'utf8'), context);
    const file = node('nh-settings-import-file');
    file.files = [{ text: async () => JSON.stringify({ app: 'nhentai-pro', settings: { settingsLanguage: 'en' } }) }];
    await file.onchange();
    const reset = node('nh-settings-reset');
    reset.onclick();
    await reset.onclick();
    assert.deepEqual(errors, Array(4).fill('error'));
    delete storage.set;
    context.GalleryMetaStore = { clear: async () => false };
    file.files = [{ text: async () => JSON.stringify({ app: 'nhentai-pro', settings: { enableMetaPersistentCache:false } }) }];
    await file.onchange();
    assert.equal(errors.length,5);
    node('nh-settings-cancel').onclick();
    assert.equal(vm.runInContext('OverlayScrollLock.isLocked()', context), false);
    delete context.GalleryMetaStore;
    Config.load();
    const original = storage.get('user_settings');
    vm.runInContext('showSettingsModal()',context);
    node('nh-lang-switch').onclick();
    assert.match(node('div').innerHTML,/nHentai Pro Settings/);
    node('nh-settings-cancel').onclick();
    assert.equal(Config.get('settingsLanguage'),'zh');
    assert.equal(storage.get('user_settings'),original);
    vm.runInContext('showSettingsModal()',context);
    node('nh-lang-switch').onclick();
    node('cfg-auto-db-update').checked=true;
    let reloads=0;
    location.reload=()=>reloads++;
    let closed=0, attempts=0;
    node('div').remove=()=>closed++;
    storage.set=(key,value)=>{
        if (key==='user_settings' && ++attempts===1) throw Error('quota');
        return Map.prototype.set.call(storage,key,value);
    };
    const save=node('nh-settings-save');
    await save.onclick();
    assert.equal(errors.length,6);
    assert.equal(errors.at(-1),'error');
    assert.equal(storage.get('user_settings'),original);
    assert.equal(Config.baseline.settingsLanguage,'zh');
    assert.ok(Config.dirty.has('settingsLanguage') && Config.dirty.has('disableAutoDbUpdate'));
    assert.equal(Config.get('settingsLanguage'),'en');
    assert.equal(closed,0);
    assert.equal(reloads,0);
    assert.equal(save.disabled,false);
    await node('nh-settings-save').onclick();
    delete storage.set;
    assert.equal(attempts,2);
    assert.equal(closed,1);
    assert.equal(Config.dirty.size,0);
    assert.equal(Config.baseline.settingsLanguage,'en');
    console.log('[PASS] 设置落盘失败保留弹窗、原基线和待保存字段，同值重试成功才关闭');
    assert.equal(reloads,1);
    const saved=JSON.parse(storage.get('user_settings'));
    assert.equal(saved.settingsLanguage,'en');
    assert.equal(saved.disableAutoDbUpdate,false);
    console.log('[PASS] 界面语言草稿取消、保存刷新、词库后台更新反向绑定、缓存清除失败提示');
    // 按实际渲染的表单初始化控件，确保重试时表单与已提交值确实相同。
    const openSettings = (scope = context) => {
        vm.runInContext('showSettingsModal()',scope);
        const markup = node('div').innerHTML;
        const quickTags = [];
        for (const [input] of markup.matchAll(/<input\b[^>]*>/g)) {
            const id = input.match(/\bid="([^"]+)"/)?.[1];
            const checked = /\bchecked\b/.test(input);
            const value = input.match(/\bvalue="([^"]*)"/)?.[1] ?? '';
            const qtKey = input.match(/data-qt-key="([^"]+)"/)?.[1];
            if (qtKey) quickTags.push({dataset:{qtKey},checked});
            if (id) Object.assign(node(id),{checked,value});
            if (checked && input.includes('nh-preview-mode')) node(':checked').value=value;
        }
        for (const [,id,options] of markup.matchAll(/<select[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
            node(id).value=options.match(/<option value="([^"]*)" selected/)?.[1];
        }
        node('div').querySelectorAll = selector => selector==='input[data-qt-key]' ? quickTags : [];
        return markup;
    };
    const before = storage.get('user_settings');
    storage.set('user_settings',JSON.stringify({settingsLanguage:'zh',enableMetaPersistentCache:true}));
    Config.load();
    openSettings();
    node('nh-lang-switch').onclick();
    storage.set=()=>{throw Error('quota');};
    await save.onclick();
    delete storage.set;
    assert.ok(Config.dirty.has('settingsLanguage'));
    assert.equal(Config.get('settingsLanguage'),'en');
    assert.ok(await Config.set('readingModeImageGap',21));
    node('nh-settings-cancel').onclick();
    assert.equal(Config.get('settingsLanguage'),'zh');
    assert.equal(Config.get('readingModeImageGap'),21);
    assert.equal(Config.dirty.size,0);
    assert.match(openSettings(),/nHentai Pro 设置/);
    node('cfg-auto-db-update').checked=true;
    await save.onclick();
    assert.deepEqual(JSON.parse(storage.get('user_settings')),{
        settingsLanguage:'zh', enableMetaPersistentCache:true, readingModeImageGap:21, disableAutoDbUpdate:false
    });
    console.log('[PASS] 拒写后取消回滚语言草稿，重开保存其他开关保留已提交阅读器设置');

    let clears=0, writes=0;
    context.GalleryMetaStore={clear:async()=>++clears===2};
    storage.set=(key,value)=>{
        if (key==='user_settings') writes++;
        return Map.prototype.set.call(storage,key,value);
    };
    openSettings();
    const initialClosed = closed, initialErrors=errors.length;
    node('cfg-meta-cache').checked=false;
    await save.onclick();
    assert.equal(clears,1);
    assert.equal(writes,1);
    assert.equal(closed,initialClosed);
    assert.equal(errors.length,initialErrors+1);
    assert.equal(Config.committedSettings.enableMetaPersistentCache,false);
    assert.equal(Config.dirty.size,0);
    await save.onclick();
    assert.equal(clears,2);
    assert.equal(writes,1);
    assert.equal(closed,initialClosed+1);
    assert.equal(reloads,1);
    console.log('[PASS] 禁用缓存已落盘但清理失败，原值重试仅重新清理、成功才关闭');
    delete storage.set;
    {
        const writing = Promise.withResolvers(), release = Promise.withResolvers();
        const cleaning = Promise.withResolvers(), finish = Promise.withResolvers();
        let keydown;
        const disk = new Map([['user_settings', JSON.stringify({enableMetaPersistentCache:true})],
            ['nh_reading_mode_layout_preset_v2',true]]);
        const scope = vm.createContext({
            window: context.window, location, setTimeout, clearTimeout, AbortController, requestAnimationFrame: queueMicrotask,
            document: {...context.document, addEventListener(type, fn) {
                if (type === 'keydown') keydown = fn;
            }},
            GalleryMetaStore: { clear() { cleaning.resolve(); return finish.promise; } },
            GM: {
                getValue: async key => disk.get(key),
                async setValue(key, value) {
                    writing.resolve();
                    await release.promise;
                    disk.set(key,value);
                }
            }
        });
        for (const name of ['gm-compat','reader-policy','config-foundation','settings-modal','settings-navbar','dom-utils','preview-modal']) {
            vm.runInContext(fs.readFileSync('src/modules/'+name+'.js','utf8'), scope);
        }
        const {GMCompat, Config: config} = vm.runInContext('({GMCompat,Config})',scope);
        await GMCompat.init();
        config.load();
        openSettings(scope);
        const cancel = node('nh-settings-cancel'), lang = node('nh-lang-switch'), overlay = node('div');
        const count = closed;
        node('cfg-meta-cache').checked = false;
        const saving = save.onclick();
        const tryClose = () => {
            cancel.onclick();
            keydown({key:'Escape',target:overlay,preventDefault() {}});
            overlay.onclick({target:overlay});
            lang.onclick();
            assert.equal(closed,count);
            assert.ok([save,cancel,lang].every(button => button.disabled));
            assert.equal(config.get('enableMetaPersistentCache'),false);
        };
        await writing.promise;
        tryClose();
        release.resolve();
        await cleaning.promise;
        tryClose();
        finish.resolve(true);
        await saving;
        assert.equal(closed,count+1);
        assert.ok([save,cancel,lang].every(button => !button.disabled));
        assert.equal(JSON.parse(disk.get('user_settings')).enableMetaPersistentCache,false);
        assert.equal(config.baseline.enableMetaPersistentCache,false);
        assert.equal(config.get('enableMetaPersistentCache'),false);
        console.log('[PASS] GM 写入与缓存清理期间锁定关闭和语言切换，完成后三处状态一致');
    }
    delete context.GalleryMetaStore;
    storage.set('user_settings',before);
    Config.load();
    delete location.reload;
    context.showToast = toast;
    context.document = doc;
    context.fetch = fetch;
    console.log('[PASS] 非法语言导入后打开设置、临时 Key 隔离、四类保存失败提示且不刷新');
}
Config.settings = originalSettings;
Config.save();
assert.equal(JSON.parse(storage.get('user_settings')).previewMode, originalSettings.previewMode);
assert.equal(JSON.parse(storage.get('nh_api_credentials_v1')).apiKey, 'test-only');

context.DB = { data: { tag: {}, artist: { 'a b': '作者甲' } }, findKeyBySlug: () => null };
assert.equal(context.isUserLoggedIn(), false);
context.window.nhentai_data_v1 = {user:{id:42}};
assert.equal(context.isUserLoggedIn(), true);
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
context.document.getElementById = id => id !== 'content' ? null : ({
    querySelector: sel => sel === ':scope > div.container > .gallery-grid' ? { parentElement: gridParent } : null
});
assert.equal(scroll.getContentRoot(), gridParent);
assert.equal(await scroll.fetchNextPageViaApi('/users/123/favorites?page=2'), null);
assert.equal(await scroll.fetchNextPageViaApi('/user/favorites/other?page=2'), null);
scroll.nextUrl = '/user/favorites/?q=a%20b&sort=date&page=2';
const handleError = scroll.handleLoadError;
let failure;
scroll.handleLoadError = error => { failure = error; };
await scroll.loadNextPage();
assert.equal(failure?.status, 429);
assert.deepEqual(requests, ['/api/v2/blacklist', '/api/v2/favorites?q=a%20b&sort=date&page=2']);
assert.equal(failure.headers.get('Retry-After'), '4');
const sentinel = { classList: {add(){},remove(){}}, isConnected:true, getBoundingClientRect:()=>({top:200}) };
const list = Object.assign(Object.create(scroll), {handleLoadError:handleError, sentinel, status:'idle',
    loadedUrls:new Set(), lastAttemptAt:0, visibilityCheckTimers:[], nextUrlRecoveryTimers:[]});
for (const [headers,ms] of [[failure.headers,4000],[new Headers({'RateLimit-Reset':'7'}),7000]]) {
    const start = Date.now();
    list.handleLoadError({status:429,headers});
    assert.ok(list.retryNotBefore >= start+ms && list.retryNotBefore <= Date.now()+ms);
    assert.match(sentinel.textContent,/429/);
    assert.ok(sentinel.disabled);
    list.handleSentinelClick();
    assert.equal(list.status,'error');
    list.resetRetryState();
}
for (const status of [401,403,0]) {
    list.handleLoadError({status});
    assert.equal(list.manualRetryRequired,!!status);
    assert.match(sentinel.textContent,status ? /登录/ : /网络/);
    list.resetRetryState();
}
list.syncStatusByNextUrl();
const loads=[];
list.loadNextPage = opts => loads.push(opts?.manual ? 'manual' : 'auto');
context.window.innerHeight=800;
context.document.scrollingElement={scrollHeight:800};
list.checkSentinelVisibility();
list.loadedUrls=new Set([1,2,3,4,5]);
list.checkSentinelVisibility();
assert.equal(sentinel.disabled,false);
list.handleSentinelClick();
assert.deepEqual(loads,['auto','manual']);
list.inputIntentSinceInit=false;
list.ensureFallbackListener();
list.touchHandler({type:'touchstart',touches:[{clientY:100}]});
list.touchHandler({type:'touchmove',touches:[{clientY:70}]});
assert.deepEqual(loads,['auto','manual','auto']);
for (let i=0;i<5;i++) list.trackEmptyPage({querySelectorAll:()=>[{offsetParent:null}]});
assert.equal(list.pausedForEmptyPages,true);
delete list.loadNextPage;
await list.loadNextPage();
assert.equal(list.lastAttemptAt,0);
console.log('[PASS] 首屏自动补载上限、哨兵点击、触摸和五页熔断、收藏分页与限流响应头');

const scrollLock = vm.runInContext('OverlayScrollLock', context);
context.document.documentElement = { clientWidth: context.window.innerWidth, classList: { add() {}, remove() {} } };
for (const mode of ['preview', 'reader', 'settings', 'library', 'blocklist', 'route']) {
    const list = Object.create(scroll);
    let resolvePage;
    let appended = false;
    let open = false;
    const initial = location.href;
    const overlayId = { preview: 'nh-preview-modal', settings: 'nh-settings-overlay' }[mode];
    context.document.getElementById = id => open && id === overlayId ? {} : null;
    context.ReadingMode.isOpen = () => open && mode === 'reader';
    Object.assign(list, {
        status: 'idle', lastAttemptAt: 0, loadedUrls: new Set(), getContentRoot: () => gridParent,
        fetchNextPageViaApi: () => new Promise(resolve => { resolvePage = resolve; }),
        appendLoadedPage() { appended = true; }, handleLoadError: assert.fail
    });
    const loading = list.loadNextPage();
    open = true;
    if (mode === 'library' || mode === 'blocklist') scrollLock.acquire(mode);
    if (mode === 'route') location.hash = 'changed';
    const before = location.href;
    const state = context.history.state;
    resolvePage({ container: {}, entries: [] });
    await loading;
    assert.ok(appended);
    assert.equal(location.href, before);
    assert.equal(context.history.state, state);
    assert.equal(list.deferredRouteSyncFromUrl, mode === 'route' ? '' : location.pathname + location.search);
    if (mode !== 'route') {
        list.nextUrl = '/?page=3';
        list.lastAttemptAt = 0;
        list.fetchNextPageViaApi = assert.fail;
        await list.loadNextPage();
        assert.equal(list.lastAttemptAt, 0);
    }
    if (mode === 'library' || mode === 'blocklist') {
        scrollLock.release(mode, { restore: false });
        assert.equal(list.hasReadingOverlay(), false);
    }
    location.href = initial;
}
context.ReadingMode.isOpen = () => false;
console.log('[PASS] 灯箱、阅读器、设置、阅读中心和单本黑名单阻止在途分页改写路由，真实导航不记录延迟同步');
{
    // 执行真实 init/resetForList/cleanup，模拟站点替换列表和延迟挂载分页控件。
    const route = n => '/search/?q=sky' + (n === 1 ? '' : '&page=' + n);
    const url = n => 'https://local.invalid' + route(n);
    const address = new URL(url(1));
    let preview = false, appended = false, next = '';
    const subscriptions = new Set();
    let subscribed = 0, unsubscribed = 0;
    const history = { state: { site: 'kept' }, replaceState(state, _, href) {
        assert.equal(state, history.state);
        address.href = href;
    } };
    const env = vm.createContext({
        URL, history, location: address, clearTimeout,
        OverlayScrollLock: scrollLock,
        document: { getElementById: id => preview && id === 'nh-preview-modal' ? {} : null },
        ReadingMode: { isOpen: () => false },
        NhentaiUserscriptBridge: {
            onPagination(fn) {
                subscribed++;
                subscriptions.add(fn);
                return () => { unsubscribed++; subscriptions.delete(fn); };
            },
            getData: () => null, buildPageUrl: url
        }
    });
    const { pages, syncObservedUrl, isRouteRefreshSuppressed } = vm.runInContext(
        fs.readFileSync('src/modules/infinite-scroll.js', 'utf8') +
        '\n({pages:InfiniteScroll, syncObservedUrl, isRouteRefreshSuppressed})', env);
    Object.assign(pages, {
        isListPage: () => true, getContentRoot: () => gridParent,
        getTailPagination: () => null, getNextUrl: () => next, hasAppendedPageNodes: () => appended,
        removeAppendedPageNodes() { appended = false; }, clearPageMarkers() {}, ensureInitialPageMarker() {},
        ensureFallbackListener() {}, ensureSentinel() {}, scheduleNextUrlRecoveryChecks() {}, observe() {}
    });
    function append(n, blocked) {
        appended = true;
        preview = blocked;
        pages.loadedUrls.add(url(n));
        pages.lastLoadedPageUrl = url(n);
        pages.syncRouteAfterAppend(url(n), address.href);
    }
    next = url(2);
    pages.init();
    assert.equal(subscriptions.size, 1);
    const [notify] = subscriptions;
    notify({ page: 2, numPages: 5 });
    assert.equal(pages.nextUrl, url(3));
    pages.init(true);
    assert.equal(pages.nextUrl, url(2));
    next = '';
    const generation = pages.generation;
    for (const [page, blocked, synced] of [[2,true,1],[3,false,3],[4,false,4],[5,false,5],[6,false,6],[7,true,6]]) {
        append(page, blocked);
        assert.equal(pages.lastSyncedRouteUrl, route(synced));
        assert.equal(pages.deferredRouteSyncFromUrl, blocked ? route(synced) : '');
        pages.init();
        preview = false;
        pages.init();
        assert.equal(pages.generation, generation);
        assert.equal(pages.loadedUrls.size, page-1);
        assert.ok(appended);
    }
    address.href = url(7);
    pages.init();
    assert.equal(pages.deferredRouteSyncFromUrl, '');
    assert.equal(pages.generation, generation);
    address.href = url(6);
    pages.init();
    assert.equal(pages.generation, generation + 1);
    assert.equal(pages.loadedUrls.size, 0);
    assert.ok(!appended);
    assert.equal(pages.originRouteUrl, route(6));
    console.log('[PASS] 遮罩跳过首次及后续同步保留追加页，切到第 7 页再返回第 6 页重置');

    // 两次导航在下一轮 init 前完成，先前 replaceState 的抑制窗口也不能吞掉返回。
    append(7, false);
    append(8, true);
    preview = false;
    assert.equal(pages.deferredRouteSyncFromUrl, route(7));
    address.href = url(3);
    syncObservedUrl(address.href);
    address.href = url(7);
    assert.equal(isRouteRefreshSuppressed(), false);
    syncObservedUrl(address.href);
    pages.init();
    assert.equal(pages.generation, generation + 2);
    assert.equal(pages.deferredRouteSyncFromUrl, '');
    assert.ok(!appended);

    for (const latePagination of [true, false]) {
        const start = pages.generation;
        append(8, false);
        append(9, true);
        preview = false;
        appended = false;
        address.href = url(latePagination ? 8 : 7);
        next = latePagination ? '' : url(8);
        pages.init();
        assert.equal(pages.generation, start + 1);
        assert.equal(pages.loadedUrls.size, 0);
        assert.equal(pages.deferredRouteSyncFromUrl, '');
        if (latePagination) {
            next = url(9);
            pages.init();
        }
        assert.equal(pages.nextUrl, next);
        assert.ok(!pages.loadedUrls.has(next));
    }
    console.log('[PASS] 快速往返、SPA 替换列表及分页控件晚挂载均清理旧去重记录');
    assert.deepEqual([subscribed, unsubscribed, subscriptions.has(notify)], [1, 0, true]);
    pages.isListPage = () => false;
    pages.init();
    pages.cleanup();
    assert.deepEqual([subscriptions.size, unsubscribed, pages.userscriptPaginationUnsubscribe], [0, 1, null]);
    console.log('[PASS] 无限滚动首次初始化及跨页重置保留同一分页订阅，关闭只退订一次');
}
const { testKey, request } = vm.runInContext('({testKey:testConfiguredApiKey, request:requestNhentaiApiJson})',context);
const originalFetch = context.fetch;
context.fetch = async () => ({ ok: true, status: 200, json: async () => { throw SyntaxError('HTML'); } });
assert.equal((await testKey('temporary')).ok, false);
context.fetch = async () => new Response('<html>login</html>', {headers:{'Content-Type':'text/html'}});
await assert.rejects(request('/api/v2/galleries/123/favorite',{method:'DELETE'}));
context.fetch = async (_, { headers }) => ({ ok: true, json: async () => ({ auth: headers.Authorization }) });
const result = await testKey('temporary');
assert.equal(result.ok, true);
assert.equal(result.payload.auth, 'Key temporary');
for (const call of [testKey, request]) {
    let signal;
    context.fetch = async (_, init) => {
        signal = init.signal;
        return { ok: true, json: () => new Promise(() => {}) };
    };
    await assert.rejects(call('offline', { timeoutMs: 10 }), /timeout/);
    assert.ok(signal.aborted);
}
context.fetch = originalFetch;
console.log('[PASS] 覆盖层和路由切换隔离分页、API Key JSON 校验与响应体超时');
{
    const makeCard = (id, tags) => {
        const classes = new Set(['blacklisted']);
        return { id, classes, dataset: {tags,nhBlacklisted:'true'}, classList: {
            changes: 0, contains: key => classes.has(key),
            toggle(key,on) { this.changes++; if (on) classes.add(key); else classes.delete(key); }
        } };
    };
    const gallery = makeCard('101','17'), retained = makeCard('103','19'), unknown = makeCard('104','');
    const {classes} = gallery;
    const html = new Set();
    let enabled = true;
    const page = vm.createContext({
        document: {documentElement:{classList:{toggle(key,on){ if(on)html.add(key); else html.delete(key); }}},
            querySelectorAll:()=>[gallery,retained,unknown]},
        GALLERY_SELECTORS:{gallery:'.gallery'}, GALLERY_STATE_CLASSES:{blacklisted:'nh-site-blacklisted',hidden:'hidden'},
        Config:{get:()=>enabled}, syncGalleryNodeMetaState(){}, getGalleryNodeId:()=>gallery.id
    });
    vm.runInContext(fs.readFileSync('src/modules/gallery-runtime-bridge.js','utf8'),page);
    const site = vm.runInContext('SiteBlacklist',page);
    // 将实际 CSS 的隐藏选择器与节点状态一起检查。浏览器用计算样式和布局矩形进一步验证。
    const css = fs.readFileSync('src/styles/base.css','utf8');
    const hide = css.match(/html\.nh-full-blacklist-hide \.gallery\.blacklisted([^,]*)\s*,\s*\.gallery\.nh-site-blacklisted\s*\{\s*display:\s*none !important;\s*\}/);
    assert.equal(hide?.[1], ':not([data-nh-unblacklisted="1"])');
    const visible = (card=gallery) => !card.classes.has('nh-site-blacklisted') && !(html.has('nh-full-blacklist-hide')
        && card.classes.has('blacklisted') && card.dataset.nhUnblacklisted !== '1');
    site.apply();
    assert.equal(visible(),false);
    assert.ok(html.has('nh-full-blacklist-hide') && classes.has('nh-site-blacklisted'));
    page.resolveGalleryLanguageMatch = () => false;
    page.applyGalleryVisibility([gallery], ['17']);
    page.applyGalleryVisibility([gallery], ['17']);
    assert.equal(gallery.classList.changes, 2);
    assert.ok(classes.has('hidden'));
    page.applyGalleryVisibility([gallery], []);
    assert.equal(gallery.classList.changes, 3);
    assert.ok(!classes.has('hidden'));
    enabled=false;
    site.apply();
    assert.ok(!html.size && !classes.has('nh-site-blacklisted') && classes.has('blacklisted'));
    enabled=true;
    page.syncBlacklistAppOptions=()=>{};
    site.applyDiff([17,19]);
    site.applyDiff([],[17]);
    assert.deepEqual([gallery,retained,unknown].map(visible),[true,false,false]);
    assert.equal(retained.dataset.nhUnblacklisted,undefined);
    assert.equal(unknown.dataset.nhUnblacklisted,undefined);
    assert.equal(unknown.dataset.nhBlacklisted,'true');
    unknown.dataset.nhTagIds='17';
    site.apply();
    assert.ok(visible(unknown));
    delete unknown.dataset.nhTagIds;
    site.apply();
    assert.equal(visible(unknown),false);
    console.log('[PASS] 同时解除 17、保留 19、缺失标签继续隐藏，元数据补齐后重新判断');
    assert.ok(classes.has('blacklisted') && visible());
    gallery.dataset.nhBlacklisted='true';
    site.apply();
    assert.ok(!classes.has('nh-site-blacklisted'));
    assert.equal(visible(),true);
    site.applyDiff([17]);
    site.apply();
    assert.equal(gallery.dataset.nhUnblacklisted,undefined);
    assert.equal(visible(),false);
    site.applyDiff([],[17]);
    assert.equal(visible(),true);
    gallery.id='102';
    gallery.dataset.nhBlacklisted='true';
    site.apply();
    assert.ok(classes.has('nh-site-blacklisted'));
    assert.equal(gallery.dataset.nhUnblacklisted,undefined);
    const comment={dateTime:'2020-06-20',dataset:{},closest:()=>true,textContent:'original'};
    const upload={...comment,dataset:{},closest:()=>false};
    Object.assign(page,{isGalleryDetailRoute:()=>enabled,queryAll:()=>[comment,upload],escapeHtml:String});
    vm.runInContext(fs.readFileSync('src/modules/ui-translation.js','utf8'),page);
    enabled=false;
    page.translateGalleryUploadTime(page.document);
    assert.equal(upload.innerHTML,undefined);
    enabled=true;
    page.translateGalleryUploadTime(page.document);
    assert.match(upload.innerHTML,/2020/);
    assert.equal(comment.innerHTML,undefined);
    console.log('[PASS] 原站黑名单占位恢复、解除后旧标记失效、仅翻译详情上传时间');
}
{
    const messages = [];
    const toast = context.showToast;
    context.showToast = msg => messages.push(msg);
    const event = { preventDefault(){}, stopPropagation(){}, currentTarget:{dataset:{tagId:1}} };
    for (const status of [401,403,429,0]) {
        context.fetch = async () => {
            if (!status) throw Error('offline');
            return {ok:false,status,json:async()=>({})};
        };
        await context.handleQuickBlacklistToggle(event);
        assert.match(messages.at(-1),status === 429 ? /频繁/ : status ? /权限/ : /网络/);
    }
    const calls = [];
    context.document.createElement = () => ({setAttribute(){},dataset:{},style:{},classList:{add(){}},
        children:[],appendChild(el){this.children.push(el);},remove(){this.removed=true;}});
    context.buildThumbCandidateUrls = () => [];
    const make = path => scroll.buildGalleryListContainerFromEntries([{id:123}],path).children[0];
    assert.equal(make('/users/1/favorites').children.length,1);
    const gallery = make('/user/favorites/');
    const button = gallery.children[1];
    assert.match(button.className,/remove-button/);
    context.fetch = async (endpoint,init) => {
        calls.push([endpoint,init.method,init.credentials]);
        return calls.length===1 ? {ok:false,status:403,json:async()=>({})} : new Response(null,{status:204});
    };
    await Promise.all([button.onclick(event),button.onclick(event)]);
    assert.deepEqual(calls,[['/api/v2/galleries/123/favorite','DELETE','same-origin']]);
    assert.ok(!button.disabled && !gallery.removed);
    assert.match(messages.at(-1),/权限/);
    await button.onclick(event);
    assert.ok(gallery.removed);
    context.showToast = toast;
    context.fetch = originalFetch;
    console.log('[PASS] 取消收藏防重复与失败恢复、快捷屏蔽错误分类');
}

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
let workerBlob;
const sandbox = vm.createContext({
    Blob, document: {}, console: { warn() {} },
    URL: { createObjectURL: blob => { workerBlob=blob; return 'blob:local'; }, revokeObjectURL: url => revoked.push(url) },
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
DB.data = { tag: { sky:'星空', special:'__proto__', reserved:'constructor' }, artist: { north:'北方' } };
DB.rebuildCnIndex();
assert.equal(Object.getPrototypeOf(DB.cnByNs.tag),null);
assert.equal(Object.getPrototypeOf(DB.cnToItem),null);
assert.equal(DB.lookupCnItem('__proto__').value,'special');
assert.equal(DB.lookupCnItem('constructor').value,'reserved');
assert.equal(DB.lookupCnItem('星空','artist',true),null);
assert.equal(DB.lookupCnItem('星空','tag',true).value,'sky');
vm.runInContext(fs.readFileSync('src/modules/search-ui.js','utf8'),sandbox);
assert.equal(sandbox.normalizeSearchNamespace('__proto__'),'');
assert.equal(sandbox.normalizeSearchNamespace('constructor'),'');
assert.equal(sandbox.normalizeSearchNamespace('artists'),'artist');
{
    const input = {dataset:{}, isConnected:true, getAttribute(){}, addEventListener(k,fn){this[k]=fn;}};
    const form = {style:{}, children:[], classList:{remove(){},toggle(){}}, querySelector:()=>input,
        addEventListener(k,fn){this[k]=fn;},appendChild(box){this.box=box;}};
    input.parentNode=form;
    const document = {addEventListener(){}, querySelector:()=>form, querySelectorAll:()=>[],
        createElement:()=>({dataset:{},addEventListener(){},setAttribute(){},appendChild(item){this.item=item;}})};
    let run;
    Object.assign(sandbox,{document,window:{addEventListener(){}},AbortController,
        getSettingsLanguage:()=>'zh',Config:{get:key=>key==='enableSuggestions'},
        NS_PLURAL_MAP:{tag:'tags'}, TOKEN_REGEX:vm.runInContext('TOKEN_REGEX',context),
        debounce:fn=>token=>{run=()=>fn(token);}});
    sandbox.setupSearchUI();
    input.value='artist: 星空 __proto__:星空 tag:星空';
    form.submit();
    assert.equal(input.value,'artist:星空 __proto__:星空 tags:"sky"');
    const search=DB.search;
    DB.indexReady=true;
    DB.search=async()=>[{display:'sky',originalMatch:'星',finalValue:'tags:"sky"'}];
    document.activeElement=input;
    input.value='星';
    input.selectionStart=input.selectionEnd=1;
    input.input();
    await run();
    const stale=form.box.item;
    input.value='星图新字';
    input.input();
    stale.onclick({});
    assert.equal(input.value,'星图新字');
    DB.indexReady=false;
    DB.search=search;
    console.log('[PASS] 搜索旧联想不吞字、无原型索引和严格命名空间');
}
DB.ensureWorker();
{
    let reply;
    const self = { postMessage(message) { reply = message; } };
    vm.runInNewContext(await workerBlob.text(), { self });
    self.onmessage({data:{type:'init',data:DB.data}});
    const suggestions = query => {
        self.onmessage({data:{type:'search',query}});
        return Array.from(reply.results, item => item.finalValue);
    };
    for (const query of ['artist:星空','artist: 星空','-artists: 星空','artist: "星空','artist:"星空"','artist: "星空"',
        'tags:"sky" artist:星空','artist:other 星空','all:星空','constructor:星空','__proto__:星空']) {
        assert.deepEqual(suggestions(query),[],query);
    }
    assert.deepEqual(suggestions('星空'),['tags:"sky"']);
    assert.deepEqual(suggestions('artists: 北方'),['artists:"north"']);
    assert.deepEqual(suggestions('-tag:星空'),['-tags:"sky"']);
    console.log('[PASS] 执行实际 Worker，显式命名空间与冒号后空格均不跨类别');
}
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
// 首次详情页没有任何登录线索，直到黑名单重试结束后才插入右侧账号链接。
for (const hasApp of [false,true]) {
    const timers = new Map();
    let nav = null, loggedIn = false, requests = 0;
    const buttons = [];
    const link = {
        getAttribute: () => '/tag/sky/',
        insertAdjacentElement(position,button) { buttons.push(button); this.nextElementSibling=button; }
    };
    const container = {isConnected:true, querySelectorAll: selector => selector.startsWith('a.tag') ? [link] : []};
    const document = {
        querySelector: selector => selector === 'nav' ? nav : loggedIn && selector.includes('/logout') ? link : null,
        querySelectorAll: selector => selector === '#tags .tag-container' ? [container] : [],
        documentElement:{classList:{toggle(){}}}, getElementById:()=>null,
        createElement:()=>({dataset:{},classList:{toggle(){},contains:()=>true},addEventListener(){},setAttribute(){}})
    };
    const env = vm.createContext({
        document, URL, window:{location:new URL('https://local.invalid/g/101/'),
            _n_app:hasApp ? {options:{blacklisted_tags:[]}} : null},
        MutationObserver:class {constructor(fn){this.fire=fn;} disconnect(){}},
        setTimeout(fn,ms){timers.set(ms,fn);return ms;}, clearTimeout(ms){timers.delete(ms);},
        requestAnimationFrame:()=>1, NAVBAR_TOGGLE_SELECTOR:'.toggle',
        Config:{get:()=>true}, GALLERY_SELECTORS:{gallery:'.gallery'}, API_ENDPOINTS:{blacklistIds:'/ids'},
        NhentaiUserscriptBridge:{getData:()=>({})}, mapTagHeaders:{}, getUIText:key=>key,
        setupSearchUI(){}, updatePageSettingsButton(){}, setupLanguageFilterUI(){},runUITranslation(){},
        GalleryMeta:{get:async()=>({tags:[{id:17,type:'tag',url:'/tag/sky/'}]})}
    });
    for (const name of ['dom-utils','gallery-runtime-bridge','detail-blacklist']) {
        vm.runInContext(fs.readFileSync('src/modules/'+name+'.js','utf8'),env);
    }
    vm.runInContext(bootstrap.slice(0, bootstrap.indexOf('    function initDynamicObservers')),env);
    env.requestNhentaiApiJson=async()=>{requests++;return [];};
    const site=vm.runInContext('SiteBlacklist',env);
    site.maxSyncAttempts=1;
    site.init();
    const observer=env.createNavbarObserver();
    await env.refreshDetailQuickBlacklistButtons();
    await timers.get(120)();
    assert.equal(site.hasSyncedOnce,false);
    assert.equal(buttons.length,0);
    assert.equal(requests,0);
    const menu={textContent:'Home',childElementCount:1};
    nav={querySelector:()=>menu,querySelectorAll:()=>[]};
    timers.get(80)();
    timers.delete(80);
    loggedIn=true;
    observer.fire([{target:{matches:()=>true},addedNodes:[link],removedNodes:[]}]);
    timers.get(80)();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(site.hasSyncedOnce,true);
    assert.equal(requests,hasApp ? 0 : 1);
    assert.equal(buttons.length,1);
    assert.equal(buttons[0].className,'nh-tag-blacklist-btn');
    assert.equal(buttons[0].dataset.tagId,'17');
}
console.log('[PASS] 空黑名单和无应用数据两种详情页，导航晚挂载后同步并补挂快捷屏蔽');
vm.runInContext(bootstrap.slice(0, bootstrap.indexOf('    function initDynamicObservers')), observers);
let badgeContext;
Object.assign(observers,{CDN:{ensure(){}},GalleryMeta:{refresh(){}},InfiniteScroll:{init(){}},
    initPreviewUI(){},queryAll:()=>[],applyReadingProgressBadges:root=>{badgeContext=root;}});
observers.initPageMetaFeatures();
assert.equal(badgeContext,observers.document);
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
    setupSearchUI() {}, isUserLoggedIn: () => false, refreshNavbarUI() { refreshes++; }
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

// 走实际 GalleryMeta.refresh，统计追加页是否再次查询旧列表。
{
    let scans = 0, flush;
    const card = () => ({
        isConnected: true, classList: { contains: () => false },
        querySelector() { this.queries++; return {}; }, queries: 0
    });
    const old = Array.from({ length: 500 }, card);
    const doc = { galleries: [...old], hidden: true };
    const env = vm.createContext({
        document: doc, window: { addEventListener() {}, removeEventListener() {} },
        Config: { get: () => false }, GALLERY_STATE_CLASSES: {}, GALLERY_SELECTORS: {},
        PageMetaResolver: { getContext() {}, seedFromUserscriptContext() {}, rememberUserscriptCurrentGallery() {} },
        getGalleryNodes(root) {
            if (root === doc) scans++;
            return root.galleries;
        },
        debounce: fn => fn, setTimeout(fn) { flush = fn; return 1; }, clearTimeout() {},
        IntersectionObserver: class extends Watcher {
            calls = 0;
            observe(node) { this.calls++; super.observe(node); }
            unobserve(node) { this.targets.delete(node); }
        }
    });
    for (const name of ['gallery-meta-viewport', 'gallery-meta']) {
        vm.runInContext(fs.readFileSync('src/modules/' + name + '.js', 'utf8'), env);
    }
    const { GalleryMeta, prefetch } = vm.runInContext('({ GalleryMeta, prefetch: PrefetchManager })', env);
    GalleryMeta.refresh(doc, {});
    flush();
    const io = prefetch.observer;
    const more = [card(), card(), card()];
    const append = galleries => GalleryMeta.refresh({ dataset: { nhInfiniteAppended: '1' }, galleries }, {});
    doc.galleries.push(...more);
    append(more.slice(0, 2));
    append(more.slice(1));
    more[1].classList.contains = () => true;
    flush();
    assert.equal(scans, 1);
    assert.ok(old.every(gallery => gallery.queries === 1));
    assert.equal(io.calls, 502);
    assert.deepEqual([...io.targets], [...old, more[0], more[2]]);
    io.fire([more[2], more[0]].map(target => ({ target, isIntersecting: true })));
    assert.equal(prefetch.getAnchorIndex(), 500);
    doc.galleries = [more[2]];
    GalleryMeta.refresh(doc, {});
    flush();
    assert.deepEqual([...io.targets], [more[2]]);
    assert.equal(prefetch.getAnchorIndex(), 0);
    prefetch.teardown();
    assert.equal(io.targets.size, 0);
    console.log('[PASS] 关闭页数时仍增量注册预取，追加去重且不重扫 500 张旧卡，整页替换释放旧观察');
}

// 用独立的帧、展示图片事件和真实滚动锁验证灯箱。图片订阅成功和 img.onload 分开驱动。
{
    const tick = () => new Promise(resolve => setImmediate(resolve));
    const layout = [], raf = [], resize = [], images = [], starts = [];
    const controls = new Map();
    let root, enabled = true, saved = 7, lang = 'zh';
    const control = () => ({
        style: { setProperty() {} }, isConnected: true, hidden: false,
        setAttribute(key, value) { this[key] = value; },
        removeAttribute(key) { delete this[key]; },
        addEventListener(type, fn) { this[type] = fn; },
        append(node) { controls.set('.' + node.className, node); },
        focus(options) { this.focused = options?.preventScroll; },
        replaceWith(node) {
            assert.equal(controls.get('img'), this);
            controls.set('img', node);
        }
    });
    const $ = key => controls.get(key);
    const doc = {
        documentElement: { clientWidth: 1600, classList: { add() {}, remove() {} } },
        body: { append(node) { root = node; } },
        createElement(type) {
            const el = control();
            if (type === 'img') images.push(el);
            if (type !== 'dialog') return el;
            controls.clear();
            controls.set('img', { ...control(), hidden: true });
            controls.set('aside', { ...control(), hidden: true, id: 'nh-light-drawer', contains: () => false });
            controls.set('.nh-light-slider span', { ...control(), hidden: true });
            return Object.assign(el, {
                querySelector(key) {
                    if (!controls.has(key)) controls.set(key, control());
                    return $(key);
                },
                showModal() { this.open = true; }, close() { this.open = false; }, remove() {}
            });
        }
    };
    const win = {
        addEventListener() {}, innerWidth: 1600, innerHeight: 720, scrollY: 421, scrollX: 0,
        scrollTo({ top }) { this.scrollY = top; }
    };
    const meta = { pages: Array.from({ length: 9 }, (_, i) => ({ path: 'p' + (i + 1) })), total: 9 };
    const env = vm.createContext({
        document: doc, window: win, location: new URL('https://local.invalid/'), crypto,
        history: { replaceState: assert.fail, pushState: assert.fail, back: assert.fail },
        AbortController, matchMedia: () => ({ matches: false }), setTimeout, clearTimeout,
        requestAnimationFrame(fn) { return raf.push(fn); },
        ResizeObserver: class {
            targets = new Set();
            constructor(fn) { this.fire = fn; resize.push(this); }
            observe(node) { this.targets.add(node); }
            unobserve(node) { assert.ok(this.targets.delete(node)); }
        },
        getUIText: key => key, getSettingsLanguage: () => lang, getGalleryNodeId: g => g.id,
        Config: { get: () => 'inline' }, GalleryMeta: { get: async () => meta },
        buildImageCandidateUrls: path => [path], Styles: { ensureFeatureStyles() {} },
        ImageLoader: { mobile: () => false, subscribe: ([url]) => ({ promise: Promise.resolve(url), cancel() {} }) },
        ReadingModeStorage: { get(id) { assert.equal(id, '1'); return { page: saved }; } },
        ReadingMode: {
            isEnabled: () => enabled, isOpen: () => false,
            async openGallery(request) { starts.push(request); return false; }
        },
        console: { error: assert.fail, warn: assert.fail }
    });
    for (const name of ['dom-utils','preview-session','preview-seek','preview-modal','preview']) {
        const filename = 'src/modules/' + name + '.js';
        vm.runInContext(fs.readFileSync(filename, 'utf8'), env, { filename });
    }
    const { modal, lock } = vm.runInContext('({ modal: PreviewModal, lock: OverlayScrollLock })', env);
    const state = env.getPreviewState('1');
    const popup = control();
    env.applyPopupFrameSize(popup, state);
    const placeholder = popup.style.width;
    env.applyPopupFrameSize(popup, state, { pages: [{ width: 0, height: 1 }] });
    assert.deepEqual([state.popupFrameWidth, state.popupFrameHeight, state.popupFrameRatio], [null, null, null]);
    env.applyPopupFrameSize(popup, state, { pages: [{ width: 1600, height: 900 }] });
    assert.deepEqual([state.popupFrameWidth, state.popupFrameHeight], [1600, 900]);
    assert.equal(state.popupFrameRatio, 1600 / 900);
    assert.notEqual(popup.style.width, placeholder);
    console.log('[PASS] 悬停占位和无效尺寸不污染缓存，元数据到达后按横图重算');

    function mount(id) {
        const controller = new AbortController();
        const rect = bottom => () => { layout.push('read'); return { bottom, right: 160, width: 160, top: 50 }; };
        const img = { getBoundingClientRect: rect(200) };
        const remove = id === '1' ? { getBoundingClientRect: rect(50) } : null;
        const gallery = {
            isConnected: true, id, getBoundingClientRect: rect(216),
            querySelector: key => key === '.remove-button' ? remove : null,
            append(btn) {
                this.button = btn;
                btn.closest = () => this;
                btn.style = new Proxy({}, {
                    set(target, key, value) { layout.push('write'); target[key] = value; return true; }
                });
            }
        };
        const link = { href: '/g/' + id + '/', closest: () => gallery, querySelector: () => img };
        modal.mount(gallery, link, id, controller.signal);
        return { gallery, img, controller, button: gallery.button };
    }
    const a = mount('1'), b = mount('2'), c = mount('3');
    assert.equal(resize.length, 1);
    const [observer] = resize;
    assert.equal(observer.targets.size, 7);
    observer.fire([...observer.targets].map(target => ({ target })));
    observer.fire([{ target: a.img }]);
    c.controller.abort();
    assert.equal(raf.length, 1);
    raf.shift()();
    assert.deepEqual(layout, [...Array(5).fill('read'), ...Array(4).fill('write')]);
    assert.equal(a.button.style.bottom, '24px');
    b.gallery.isConnected = false;
    observer.fire([{ target: b.img }]);
    raf.shift()();
    b.controller.abort();
    assert.equal(observer.targets.size, 3);
    assert.ok(observer.targets.has(a.img) && observer.targets.has(a.gallery));
    console.log('[PASS] 三张卡片共用一个 ResizeObserver，一帧内先读后写，移除和中止只释放对应目标');

    const launch = async () => {
        a.button.onclick({ stopPropagation() {} });
        await tick();
        assert.ok(root.open && lock.isLocked());
        while (raf.length) raf.shift()();
    };
    await launch();
    const first = $('img');
    assert.equal(first.src, 'p1');
    assert.ok(first.hidden && !$('.nh-light-wait').hidden);
    first.onload();
    assert.ok(!first.hidden && $('.nh-light-wait').hidden);
    for (const modifier of ['ctrlKey','metaKey']) {
        root.wheel({ [modifier]: true, deltaY: 100, preventDefault: assert.fail, stopPropagation: assert.fail });
    }
    assert.equal($('input').value, 1);
    $('.nh-light-next').onclick();
    assert.ok(!first.hidden && first.src === 'p1' && !$('.nh-light-wait').hidden);
    await tick();
    assert.equal($('img'), first);
    images.at(-1).onerror();
    assert.ok(!$('.nh-light-retry').hidden && !first.hidden && first.src === 'p1');
    $('.nh-light-retry').onclick();
    await tick();
    const stale = images.at(-1);
    const lateLoad = stale.onload;
    $('.nh-light-next').onclick();
    await tick();
    assert.equal(stale.onload, null);
    lateLoad();
    assert.equal($('img'), first);
    images.at(-1).onload();
    assert.equal($('img').src, 'p3');
    assert.ok(!$('img').hidden && $('.nh-light-wait').hidden && $('.nh-light-retry').hidden);
    console.log('[PASS] 修饰键滚轮放行，灯箱换页保留旧图，真实图片报错可重试且迟到事件不覆盖新页');

    const read = $('.nh-light-read'), resume = $('.nh-light-resume');
    assert.equal(read.textContent, '从当前预览页读');
    assert.equal(resume.textContent, '继续第 7 页');
    const opening = read.onclick();
    assert.ok(read.disabled && resume.disabled);
    await resume.onclick();
    await opening;
    await resume.onclick();
    assert.deepEqual(starts.map(r => [r.galleryId, r.source, r.startPage]), [['1','preview',3], ['1','preview',7]]);
    assert.ok(starts.every(r => r.previewSessionId === modal.sessionId && r.returnFocus === a.button));
    const tags = $('.nh-light-tags');
    const esc = { key: 'Escape', stopPropagation() {}, preventDefault() {} };
    tags.onclick();
    assert.ok(!$('aside').hidden);
    root.onkeydown(esc);
    assert.ok($('aside').hidden && tags.focused && root.open && lock.isLocked());
    assert.equal(tags['aria-expanded'], 'false');
    root.onkeydown({ ...esc, repeat: true });
    assert.ok(root.open);
    win.scrollY = 0;
    root.onkeydown(esc);
    assert.ok(!root.open && !lock.isLocked());
    assert.equal(win.scrollY, 421);
    lang = 'en';
    saved = 17;
    await launch();
    assert.equal($('.nh-light-resume').textContent, 'Resume at page 9');
    $('.nh-light-tags').onclick();
    root.oncancel(esc);
    assert.ok(root.open && $('aside').hidden);
    root.oncancel(esc);
    saved = 1;
    await launch();
    assert.ok(!$('.nh-light-resume') && !$('.nh-light-actions').hidden);
    modal.close();
    enabled = false;
    saved = 7;
    await launch();
    assert.ok(!$('.nh-light-resume') && $('.nh-light-actions').hidden);
    a.controller.abort();
    assert.equal(observer.targets.size, 0);
    assert.ok(!root.open && !lock.isLocked());
    console.log('[PASS] Esc 与 cancel 优先关闭标签抽屉，续读与当前页分流，单按钮、禁用和滚动恢复正常');

    // 复用真实 seek 控制器，区分丢失捕获与正常松手后的隐式释放。
    const seek = {
        getBoundingClientRect: () => ({ left: 0, width: 90 }),
        setPointerCapture(id) { this.captured = id; },
        hasPointerCapture(id) { return id === this.captured; },
        releasePointerCapture() { this.captured = null; }
    };
    const ui = { ...control(), classList: { toggle(_, on) { ui.dragging = on; } },
        querySelector: key => key === '.seek-container' ? seek : control() };
    doc.createElement = () => ui;
    const link = { href: '/g/12/', style: {}, appendChild() {} };
    const gallery = { ...control(), dataset: {}, id: '12', querySelector: () => link };
    env.GALLERY_SELECTORS = { coverLink: 'a.cover' };
    const jumps = [];
    env.updatePreview = (_, page) => jumps.push(page);
    env.initPreviewUI(gallery);
    const pointer = (pointerId, clientX) => ({ pointerId, clientX, button: 0, preventDefault() {}, stopPropagation() {} });
    const down = pointer(8, 12), up = pointer(8, 89);
    for (const cancel of ['onpointercancel','onlostpointercapture']) {
        seek.onpointerdown(down);
        assert.ok(ui.dragging && seek.hasPointerCapture(8));
        seek[cancel](down);
        seek.onpointerup(up);
        await tick();
        assert.ok(!ui.dragging && !seek.hasPointerCapture(8));
        assert.deepEqual(jumps, []);
    }
    seek.onpointerdown(down);
    seek.onpointerup(pointer(9, 50));
    assert.ok(ui.dragging);
    seek.onpointermove(pointer(8, 60));
    seek.onpointerup(up);
    seek.onlostpointercapture(up);
    await tick();
    assert.deepEqual(jumps, [9]);
    assert.ok(!ui.dragging && !seek.hasPointerCapture(8));
    console.log('[PASS] 内联拖动区分多指、取消、丢失捕获与正常松手，元数据晚返回时只提交有效跳页');
}
