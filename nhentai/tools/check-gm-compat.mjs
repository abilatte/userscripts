import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture } from './check-browser-fixture.mjs';

const settings = 'user_settings';
const credentials = 'nh_api_credentials_v1';
const legacyKey = 'nh_api_credentials_legacy_v1';
const testKey = 'nh_api_credentials_test_v1';
const clearedKey = 'nh_api_credentials_cleared_v1';
const layout = 'nh_reading_mode_layout_preset_v2';
const progress = 'nh_reading_mode_progress_v1';
const grants = fs.readFileSync('src/entry/header.js', 'utf8').matchAll(/^\/\/ @grant (\S+)/gm);
assert.deepEqual([...grants].map(match => match[1]).sort(), [
    'GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM_xmlhttpRequest', 'GM_registerMenuCommand',
    'GM.getValue', 'GM.setValue', 'GM.deleteValue', 'GM.xmlHttpRequest',
    'GM_addValueChangeListener', 'GM.addValueChangeListener'
].sort());
for (const gm4 of [false,true]) {
    const inline = fixture({gm4}).match(/<script>([\s\S]+?)<\/script>/);
    assert.ok(inline);
    new vm.Script(inline[1], { filename:'offline-fixture.js' });
}

let localAccess = 0;
function sandbox(globals = {}) {
    const nav = { insertBefore(node) { this.button = node; } };
    const document = {
        querySelector: selector => selector === 'ul.menu.left' ? nav : null,
        getElementById: id => nav.button?.id === id ? nav.button : null,
        createElement: () => ({ remove() { delete nav.button; } })
    };
    const context = vm.createContext({
        document, URL, location: new URL('https://nhentai.net/'), AbortController,
        console: { warn() {} }, setTimeout, clearTimeout, addEventListener() {}, runContentTranslation() {},
        showSettingsModal() { nav.opened = true; }, ...globals
    });
    context.window = context;
    Object.defineProperty(context, 'localStorage', {
        get() { localAccess++; throw Error('unexpected localStorage access'); }
    });
    document.cookie = '';
    for (const module of ['gm-compat', 'reader-policy', 'config-foundation', 'db', 'settings-navbar', 'reader-progress', 'detail-blacklist']) {
        const filename = 'src/modules/' + module + '.js';
        vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
    }
    const api = vm.runInContext(`({ gm: GMCompat, Config, DB, idb: IDB_Helper, reader: ReadingModeStorage,
        setupSettingsUI, updatePageSettingsButton, buildNhentaiApiHeaders, fetchNhentaiJson })`, context);
    return { ...api, nav };
}

{
    const store = new Map([[settings, '{"showPageSettingsButton":false,"apiKey":"synthetic"}']]);
    const menus = [];
    const { gm, Config, DB, nav, setupSettingsUI, updatePageSettingsButton } = sandbox({
        GM_getValue: (key, fallback) => store.get(key) ?? fallback,
        GM_setValue: (key, value) => store.set(key, value),
        GM_deleteValue: key => store.delete(key),
        GM_registerMenuCommand: (label, callback) => menus.push({ label, callback }),
        GM_xmlhttpRequest: r => r.onload({status:200, responseText:'legacy'}),
        GM: { getValue: () => 'wrong', xmlHttpRequest: r => r.onerror() }
    });
    assert.deepEqual({ ...gm.capabilities }, {storage:'sync', menuCommand:true, xhr:'legacy'});
    assert.equal(store.size, 1);
    await gm.init();
    Config.load();
    assert.equal(store.get(layout), true);
    assert.equal(JSON.parse(store.get(legacyKey)).apiKey, 'synthetic');
    assert.ok(!('apiKey' in JSON.parse(store.get(settings))));
    setupSettingsUI();
    updatePageSettingsButton();
    assert.equal(menus.length, 2);
    assert.equal(nav.button, undefined);
    menus[0].callback();
    assert.equal(nav.button.id, 'nh-web-settings-btn');
    assert.equal(JSON.parse(store.get(settings)).showPageSettingsButton, true);
    store.set('external', 42);
    assert.equal(gm.getValue('external'), 42);
    assert.equal(await gm.getValueAsync('external'), 42);
    gm.deleteValue('external');
    assert.ok(!store.has('external'));
    assert.equal((await DB.fetchText('https://offline.invalid')).text, 'legacy');
}

{
    const dict = Object.fromEntries(['tag','artist','group','parody','character','language'].map(ns => [ns,{ sky:'星空' }]));
    const store = new Map([
        [settings, '{"showPageSettingsButton":false,"readingModeImageGap":18,"apiKey":"synthetic"}'],
        [layout, true], [progress, '{"101":{"page":4,"total":10}}'],
        ['tag_db', JSON.stringify(dict)], ['db_version', 7], ['last_update', 123]
    ]);
    const reads = [], writes = [], urls = [];
    const { gm, Config, reader, DB, idb, nav, setupSettingsUI, updatePageSettingsButton } = sandbox({
        GM: {
            async getValue(key, fallback) {
                reads.push([key, fallback]);
                await delay(5);
                return store.get(key) ?? fallback;
            },
            async setValue(key, value) {
                await delay(value === 1 ? 15 : 2);
                writes.push([key, value]);
                if (key === 'fail') throw Error('quota');
                store.set(key, value);
            },
            async deleteValue(key) {
                await delay(1);
                writes.push([key]);
                store.delete(key);
            },
            async xmlHttpRequest(details) {
                urls.push(details.url);
                await delay(2);
                details.onload({ status:200, responseText:'A'.repeat(40) });
            }
        }
    });
    assert.deepEqual({ ...gm.capabilities }, {storage:'async', menuCommand:false, xhr:'gm4'});
    assert.equal(Config.get('showPageSettingsButton'), true);
    assert.equal(reads.length, 0);
    const ready = Promise.all([gm.init(), gm.init()]);
    assert.deepEqual(reads, [settings,credentials,clearedKey,legacyKey,testKey,layout,progress].map(key => [key,undefined]));
    await ready;
    await gm.init();
    Config.load();
    assert.equal(reads.length, 7);
    assert.ok(await gm.flush());
    assert.deepEqual(writes.map(([key]) => key), [legacyKey, settings]);
    writes.length = 0;
    assert.equal(Config.get('readingModeImageGap'), 18);
    assert.equal(Config.get('showPageSettingsButton'), false);
    assert.equal(reader.get('101').page, 4);
    assert.equal(gm.registerMenuCommand('test', () => {}), false);
    setupSettingsUI();
    updatePageSettingsButton();
    nav.button.onclick({ preventDefault() {} });
    assert.ok(nav.opened);
    assert.equal(await DB.fetchReleaseSha(), 'a'.repeat(40));
    assert.match(urls[0], /^https:\/\/raw\.githubusercontent\.com\/EhTagTranslation\/.+\/sha\?t=/);
    const migrated = new Map();
    idb.open = async () => true;
    idb.get = async key => migrated.get(key);
    idb.set = async (key, value) => migrated.set(key, value);
    idb.claimPrimaryProbe = async () => false;
    await DB.init();
    assert.equal(await gm.flush(), true);
    assert.equal(migrated.get('tag_db').tag.sky, '星空');
    assert.deepEqual({ ...migrated.get('db_meta') }, { lastUpdate:123, version:7 });
    assert.ok(!store.has('tag_db'));
    assert.deepEqual(writes, [['tag_db']]);
    gm.setValue('x', 1);
    gm.setValue('fail', 2);
    gm.setValue('x', 3);
    assert.equal(gm.getValue('x'), 3);
    gm.deleteValue('x');
    assert.equal(gm.getValue('x', 'missing'), 'missing');
    Config.set('readingModeBackground', 'warm');
    reader.set('102', { page:5, total:9 });
    assert.equal(reader.get('102').page, 5);
    assert.equal(JSON.parse(store.get(progress))['102'], undefined);
    assert.equal(await gm.flush(), false);
    assert.equal(await gm.flush(), true);
    assert.deepEqual(writes.slice(1,5), [['x',1],['fail',2],['x',3],['x']]);
    assert.ok(!store.has('x'));
    assert.equal(JSON.parse(store.get(settings)).readingModeBackground, 'warm');
    assert.equal(JSON.parse(store.get(legacyKey)).apiKey, 'synthetic');
    assert.ok(!('apiKey' in JSON.parse(store.get(settings))));
    assert.equal(JSON.parse(store.get(progress))['101'].page, 4);
    assert.equal(JSON.parse(store.get(progress))['102'].page, 5);
}

{
    const { DB } = sandbox({ GM: {
        async xmlHttpRequest({url}) {
            if (url.includes('failure')) throw Error('offline');
            return {status:200, responseText:'promise-only'};
        }
    } });
    assert.equal((await DB.fetchText('https://offline.invalid')).text, 'promise-only');
    assert.equal((await DB.fetchText('https://offline.invalid/failure')).ok, false);
}

for (const thenable of [false, true]) {
    const store = new Map([[settings, '{"settingsLanguage":"en"}'], [layout, true]]);
    const { gm, Config } = sandbox({
        GM_getValue(key) {
            const value = store.get(key);
            return thenable ? { then(resolve) { resolve(value); } } : Promise.resolve(value);
        },
        async GM_setValue(key, value) { await delay(2); store.set(key, value); }
    });
    await gm.init();
    assert.equal(gm.capabilities.storage, 'async');
    Config.load();
    assert.equal(Config.get('settingsLanguage'), 'en');
    Config.set('settingsLanguage', 'zh');
    await gm.flush();
    assert.equal(JSON.parse(store.get(settings)).settingsLanguage, 'zh');
}

for (const sync of [false, true]) {
    const writes = [];
    const read = key => {
        if (key === layout) return false;
        throw Error('storage unavailable');
    };
    const write = (...args) => writes.push(args);
    const { gm, Config, reader } = sandbox(sync
        ? { GM_getValue:read, GM_setValue:write }
        : { GM:{ getValue:async key => read(key), setValue:async (...args) => write(...args) } });
    await gm.init();
    Config.load();
    assert.ok(gm.hasReadError(settings) && gm.hasReadError(progress) && !gm.hasReadError(layout));
    Config.set('showPageNumbers', false);
    reader.set('42', { page:2 });
    await gm.flush();
    assert.deepEqual(writes, []);
    assert.equal(reader.get('42').page, 2);
}

{
    const writes = [];
    const { gm, Config } = sandbox({ GM: {
        async getValue(key) {
            if (key === layout) throw Error('layout unavailable');
            if (key === settings) return '{"readingModeImageGap":18}';
        },
        async setValue(...args) { writes.push(args); }
    } });
    await gm.init();
    Config.load();
    await gm.flush();
    assert.equal(Config.get('readingModeImageGap'), 18);
    assert.deepEqual(writes, []);
}

{
    const { gm, Config, DB } = sandbox();
    await gm.init();
    Config.load();
    Config.set('apiKey', 'synthetic');
    assert.deepEqual({ ...gm.capabilities }, {storage:'memory', menuCommand:false, xhr:'none'});
    assert.equal(JSON.parse(gm.getValue(credentials)).apiKey, 'synthetic');
    assert.equal(await gm.flush(), false);
    assert.equal((await DB.fetchText('https://offline.invalid')).ok, false);
    gm.deleteValue(settings);
    assert.equal(gm.getValue(settings), undefined);
}
// 两个完全独立的页面只共享管理器存储与浏览器同源锁。
for (const sync of [true, false]) {
    const store = new Map([[layout, true], [settings, JSON.stringify({
        apiKey: 'old', apiKeyTestStatus: 'success', apiKeyTestedAt: 45, unknown: 17
    })]]);
    const read = k => store.get(k);
    const write = (k, v) => store.set(k, v);
    const locks = new Map();
    const tab = () => sandbox(sync ? { GM_getValue: read, GM_setValue: write } : {
        navigator: { locks: { request(key, operation) {
            const task = (locks.get(key) || Promise.resolve()).then(operation);
            locks.set(key, task);
            return task;
        } } },
        GM: { async getValue(k) { await delay(1); return read(k); },
            async setValue(k, v) { await delay(3); write(k, v); } }
    });
    const a = tab(), b = tab();
    const flushBoth = async () => assert.deepEqual(await Promise.all([a.gm.flush(), b.gm.flush()]), [true,true]);
    await Promise.all([a.gm.init(), b.gm.init()]);
    a.Config.load();
    b.Config.load();
    await flushBoth();
    assert.equal(JSON.parse(read(legacyKey)).apiKeyTestedAt, 45);
    assert.deepEqual(JSON.parse(read(settings)), { unknown: 17 });
    b.Config.setDeferred('readingModeImageScalePercent', 125);
    a.Config.set('apiKey', '');
    a.Config.set('showPageNumbers', false);
    b.Config.flush();
    await flushBoth();
    b.Config.set('apiKeyTestStatus', 'success'); // 清除前发起的测试迟到
    await flushBoth();
    const tombstone = JSON.parse(read(credentials));
    assert.ok(tombstone.updatedAt > 0);
    assert.deepEqual(JSON.parse(read(clearedKey)), {clearedAt:tombstone.updatedAt});
    assert.deepEqual(tombstone, { apiKey: '', apiKeyTestStatus: '', apiKeyTestedAt: 0, updatedAt: tombstone.updatedAt });
    assert.deepEqual(JSON.parse(read(settings)), { unknown: 17, showPageNumbers: false, readingModeImageScalePercent: 125 });
    b.Config.settings.readingModeImageGap = 13;
    b.Config.save();
    await flushBoth();
    assert.deepEqual(JSON.parse(read(settings)), { unknown: 17, showPageNumbers: false,
        readingModeImageScalePercent: 125, readingModeImageGap: 13 });
    a.reader.set('101', { page: 23, total: 40 });
    await flushBoth();
    b.reader.set('102', { page: 5, total: 8 });
    b.reader.merge({ 101: { page: 3, total: 40, updatedAt: 1 } });
    await flushBoth();
    const saved = JSON.parse(read(progress));
    for (const [id, page, total] of [[101,23,40], [102,5,8]]) {
        assert.ok(saved[id].updatedAt > 1);
        assert.deepEqual(saved[id], { page, total, updatedAt: saved[id].updatedAt });
    }
    assert.equal(b.reader.get('101').page, 23);
}

// 无 Web Locks。A 在各个读写边界暂停，B 执行显式操作后才放行。首次预读不计入迁移读。
for (const action of ['clear','save','clear-save'])
for (const pause of ['first-read','second-read','before-write']) {
    const store = new Map([[layout,true], [settings,'{"apiKey":"legacy"}']]);
    const started = Promise.withResolvers(), resume = Promise.withResolvers();
    let reads = 0;
    const pauseRead = { 'first-read': 2, 'second-read': 3 }[pause];
    const writes = [];
    const a = sandbox({ GM: {
        async getValue(key) {
            const snapshot = store.get(key);
            if (key === legacyKey && ++reads === pauseRead) {
                started.resolve();
                await resume.promise;
            }
            if (key === clearedKey && writes.includes(legacyKey)) await delay(10);
            return snapshot;
        },
        async setValue(key, value) {
            if (key === legacyKey && pause === 'before-write') {
                started.resolve();
                await resume.promise;
            }
            writes.push(key);
            store.set(key,value);
        }
    } });
    const sync = { GM_getValue: key => store.get(key), GM_setValue: (k,v) => store.set(k,v) };
    const b = sandbox(sync), c = sandbox(sync);
    await a.gm.init();
    a.Config.load();
    await started.promise;
    b.Config.load();
    c.Config.load();
    const path = '/api/v2/blacklist/ids';
    assert.equal(c.buildNhentaiApiHeaders(path).Authorization, 'Key legacy');
    const migrated = JSON.parse(store.get(legacyKey));
    assert.equal(migrated.source,'legacy');
    assert.equal(migrated.updatedAt,0);
    assert.ok(!store.has(credentials));
    if (action !== 'save') assert.ok(await b.Config.set('apiKey',''));
    const expected = action === 'clear' ? '' : 'fresh';
    if (expected) assert.ok(await b.Config.set('apiKey',expected));
    const explicit = store.get(credentials), marker = store.get(clearedKey);
    const clearedAt = marker ? JSON.parse(marker).clearedAt : 0;
    assert.equal(!!marker,action !== 'save');
    assert.equal(JSON.parse(explicit).apiKey,expected);
    if (expected) assert.ok(JSON.parse(explicit).updatedAt > clearedAt);
    else assert.equal(JSON.parse(explicit).updatedAt,clearedAt);
    const auth = expected ? 'Key fresh' : undefined;
    assert.equal(c.buildNhentaiApiHeaders(path).Authorization,auth);
    resume.resolve();
    assert.ok(await a.gm.flush());
    assert.equal(store.get(credentials),explicit);
    assert.equal(store.get(clearedKey),marker);
    assert.ok(!writes.includes(credentials) && !writes.includes(clearedKey));
    assert.equal(writes.includes(legacyKey),pause !== 'first-read');
    assert.deepEqual(JSON.parse(store.get(legacyKey)),migrated);
    assert.equal(a.Config.settings.apiKey,expected);
    assert.equal(a.buildNhentaiApiHeaders(path).Authorization,auth);
    for (const globals of [sync, {GM:{getValue:async key=>store.get(key)}}]) {
        const freshTab = sandbox(globals);
        await freshTab.gm.init();
        freshTab.Config.load();
        assert.equal(freshTab.Config.settings.apiKey,expected);
        assert.equal(freshTab.Config.get('apiKey'),expected);
        assert.equal(freshTab.buildNhentaiApiHeaders(path).Authorization,auth);
    }
    if (expected) {
        assert.ok(await b.Config.set('apiKey',''));
        assert.ok(JSON.parse(store.get(clearedKey)).clearedAt>JSON.parse(explicit).updatedAt);
    }
    console.log('[PASS] 无锁迁移 '+pause+' / '+action+'，显式凭据和请求头一致');
}

{
    const events = {};
    const store = new Map([[layout,true],[legacyKey,'{"apiKey":"old"}']]);
    const tab = sandbox({
        addEventListener: (name,fn) => { events[name] = fn; },
        GM_addValueChangeListener: (key,fn) => { events[key] = fn; },
        GM: { getValue: async key => store.get(key) }
    });
    await tab.gm.init();
    tab.Config.load();
    assert.equal(tab.Config.get('apiKey'),'old');
    store.set(legacyKey,'{"apiKey":"migrated"}');
    events[legacyKey](legacyKey,null,store.get(legacyKey),true);
    assert.equal(tab.Config.get('apiKey'),'migrated');
    store.set(legacyKey,'{"apiKey":"focused"}');
    await events.focus();
    assert.equal(tab.Config.get('apiKey'),'focused');
    store.set(credentials,'{"apiKey":"expired","updatedAt":0}');
    await tab.Config.refreshCredentials();
    assert.equal(tab.Config.get('apiKey'),'');
    assert.equal(tab.buildNhentaiApiHeaders('/api/v2/blacklist/ids').Authorization,undefined);
}

for (const trigger of ['listener','focus','visibilitychange','request']) {
    const events = {};
    const store = new Map([[layout,true],[credentials,'{"apiKey":"previous","updatedAt":10}']]);
    const on = (event, fn) => { events[event] = fn; };
    let sent;
    const tab = sandbox({
        document: {cookie:'', addEventListener:on}, addEventListener:on,
        GM_addValueChangeListener: trigger === 'listener' ? on : undefined,
        GM: { getValue: async key => store.get(key), setValue: async (k,v) => store.set(k,v) },
        fetch: async (_, init) => { sent = init.headers; return {json: async () => ({})}; }
    });
    await tab.gm.init();
    tab.Config.load();
    assert.equal(tab.Config.settings.apiKey, 'previous');
    const marker=JSON.stringify({clearedAt:10});
    store.set(clearedKey,marker);
    if (trigger === 'listener') events[clearedKey](clearedKey,null,marker,true);
    else if (trigger === 'request') {
        await tab.fetchNhentaiJson('/api/v2/blacklist/ids');
        assert.equal(sent.Authorization,undefined);
    } else {
        events[trigger]();
        await delay(0);
    }
    assert.equal(tab.Config.get('apiKey'),'',trigger);
    store.set(credentials,'{"apiKey":"previous","source":"legacy","updatedAt":100}');
    await tab.Config.refreshCredentials();
    assert.equal(tab.Config.get('apiKey'),'');
    store.set(credentials,'{"apiKey":"fresh","source":"explicit","updatedAt":11}');
    await tab.Config.refreshCredentials();
    assert.equal(tab.Config.get('apiKey'),'fresh');
    const cleared = JSON.stringify({apiKey:'', updatedAt:Date.now()+5000});
    store.set(credentials,cleared);
    if (trigger === 'listener') events[credentials](credentials,null,cleared,true);
    else if (trigger === 'request') {
        await tab.fetchNhentaiJson('/api/v2/blacklist/ids');
        assert.equal(sent.Authorization,undefined);
    } else {
        events[trigger]();
        await delay(0);
    }
    assert.equal(tab.Config.settings.apiKey,'',trigger);
    const newer = JSON.stringify({apiKey:'', updatedAt:Date.now()+10000});
    store.set(credentials,newer);
    await tab.Config.set('apiKey','outdated');
    assert.equal(store.get(credentials),newer);
    assert.equal(tab.Config.get('apiKey'),'');
}
console.log('[PASS] 异步凭据监听、聚焦、可见性变化及请求前刷新，旧写入不能覆盖较新墓碑');

{
    const store = new Map([[layout,true]]);
    let reject = true;
    const {gm, Config} = sandbox({GM:{
        getValue: async key => store.get(key),
        async setValue(key,value) {
            if (reject) return false;
            store.set(key,value);
        }
    }});
    await gm.init();
    Config.load();
    const failed = Config.set('showPageNumbers',false);
    assert.equal(Config.baseline.showPageNumbers,true);
    assert.ok(Config.dirty.has('showPageNumbers'));
    assert.equal(await failed,false);
    reject=false;
    Config.setDeferred('readingModeImageGap',12);
    assert.ok(await Config.flush());
    assert.deepEqual(JSON.parse(store.get(settings)),{readingModeImageGap:12});
    assert.ok(Config.dirty.has('showPageNumbers'));
    assert.ok(await Config.save());
    assert.equal(Config.dirty.size,0);
    assert.equal(Config.baseline.showPageNumbers,false);
    assert.equal(JSON.parse(store.get(settings)).showPageNumbers,false);
    console.log('[PASS] 异步拒写后独立延迟保存不提交失败草稿，重试提交成功');
}

for (const blocked of [settings, credentials, legacyKey, clearedKey]) {
    const legacy = '{"apiKey":"keep","settingsLanguage":"en"}';
    const store = new Map([[settings, legacy], [layout, true]]);
    const { gm, Config } = sandbox({ GM: {
        getValue: k => k === blocked ? new Promise(() => {}) : Promise.resolve(store.get(k)),
        setValue: async (k, v) => store.set(k, v)
    } });
    await gm.init(undefined, 15);
    Config.load();
    assert.ok(gm.hasReadError(blocked));
    Config.set('showPageNumbers', false);
    assert.equal(await gm.flush(), false);
    assert.equal(store.get(settings), legacy);
    assert.ok(!store.has(credentials));
}

for (const sync of [true, false]) {
    const original = '{"apiKey":"keep"}';
    const store = new Map([[layout, true], [settings, original]]);
    const get = key => store.get(key);
    const set = (key, value) => {
        if (key === legacyKey) throw Error('quota');
        store.set(key, value);
    };
    const { gm, Config } = sandbox(sync ? { GM_getValue: get, GM_setValue: set }
        : { GM: { getValue: async k => get(k), setValue: async (k,v) => set(k,v) } });
    await gm.init();
    Config.load();
    assert.equal(await gm.flush(), false);
    assert.equal(store.get(settings), original);
    assert.equal(Config.get('apiKey'), 'keep');
}
console.log('[PASS] 多标签页配置与进度合并、凭据迁移及清除、预读超时和写入失败反馈');
assert.equal(localAccess, 0);
console.log('[PASS] GM 同步、纯异步、thenable、菜单、词库迁移、串行写入及读取失败保护');
