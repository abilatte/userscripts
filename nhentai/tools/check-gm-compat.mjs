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
const libraryKey = 'nh_reading_library_v1';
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
// 浏览器允许同一事件注册多个监听器（例如凭据与阅读进度都监听 focus）。
function eventHub() {
    const listeners = new Map();
    return {
        on(name, callback) {
            if (!listeners.has(name)) listeners.set(name, []);
            listeners.get(name).push(callback);
        },
        emit(name, ...args) {
            assert.ok(listeners.has(name), '缺少监听器 ' + name);
            return Promise.all(listeners.get(name).map(fn => fn(...args)));
        }
    };
}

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
    for (const module of ['gm-compat', 'reader-policy', 'config-foundation', 'db', 'settings-navbar', 'reader-progress', 'reading-mode', 'detail-blacklist']) {
        const filename = 'src/modules/' + module + '.js';
        vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
    }
    const api = vm.runInContext(`({ gm: GMCompat, Config, DB, idb: IDB_Helper, reader: ReadingModeStorage,
        mode: ReadingMode, library: ReadingLibrary,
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
    assert.deepEqual(writes.filter(([key]) => key === 'x'), [['x',1],['x',3],['x']]);
    assert.deepEqual(writes.filter(([key]) => key === 'fail'), [['fail',2]]);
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
// 两个页面争用同一个键。即使旧式 GM_getValue / GM_setValue 是同步的，事务也必须进锁。
for (const sync of [true, false]) {
    const store = new Map();
    const names = [], held = new Set(), queues = new Map();
    const locks = { request(name, fn) {
        names.push(name);
        const task = (queues.get(name) ?? Promise.resolve()).then(async () => {
            held.add(name);
            try { return await fn(); } finally { held.delete(name); }
        });
        queues.set(name, task);
        return task;
    } };
    const set = (k, v) => {
        assert(held.has('nh-pro:' + k));
        store.set(k, v);
    };
    const tab = () => sandbox({ navigator: { locks }, ...sync
        ? { GM_getValue: k => store.get(k), GM_setValue: set }
        : { GM: { getValue: async k => store.get(k), setValue: async (k,v) => { await delay(1); set(k,v); } } }
    });
    const a = tab(), b = tab();
    await Promise.all([a.gm.init(), b.gm.init()]);
    for (const [page, id] of [[a, 11], [b, 22]]) {
        page.reader.set(id, { page: 2, total: 5 });
        assert.equal(page.reader.get(id).page, 2);
        assert.equal(page.reader.lastSave, null);
    }
    assert.deepEqual(await Promise.all([a.gm.flush(), b.gm.flush()]), [true, true]);
    assert.deepEqual(Object.keys(JSON.parse(store.get(progress))), ['11', '22']);
    assert.equal(a.gm.capabilities.storage, sync ? 'sync' : 'async');
    await Promise.all([a.library.toggleReadLater(11), b.library.toggleReadLater(22)]);
    assert.deepEqual(Object.keys(JSON.parse(store.get(libraryKey)).entries), ['11','22']);
    assert.deepEqual(names, [progress, progress, libraryKey, libraryKey].map(k => 'nh-pro:' + k));
    console.log('[PASS] 双页 Web Lock 进度、阅读库互斥，等待期间可见本地预演 / ' + (sync ? 'GM' : 'GM4'));
}

for (const sync of [true, false]) {
    // 未注册任何监听器的键也要二次读取。模拟另一个标签恰好在首次读取后写入。
    let raw = '{"a":1}', reads = 0;
    const get = () => {
        const snapshot = raw;
        if (!reads++) raw = '{"a":2,"b":3}';
        return snapshot;
    };
    const set = (_, value) => { raw = value; };
    const { gm } = sandbox(sync ? { GM_getValue: get, GM_setValue: set }
        : { GM: { getValue: async () => get(), setValue: async (...args) => set(...args) } });
    assert.ok(await gm.updateValue('unwatched', input => JSON.stringify({ ...JSON.parse(input), c: 4 })));
    assert.deepEqual(JSON.parse(raw), { a: 2, b: 3, c: 4 });
    assert(reads >= 2);
    console.log('[PASS] 无锁未监听键基于第二次快照重放变更 / ' + (sync ? 'GM' : 'GM4'));
}

for (const remoteLast of [false, true]) {
    const events = eventHub();
    const old = '{"11":{"page":3,"total":9}}';
    let raw = old;
    const { gm, reader } = sandbox({ GM: {
        addValueChangeListener: events.on,
        getValue: async () => raw,
        async setValue(key, next) {
            // 监听先到、写入随后完成，或另一标签在本页落盘之后又追加了一本。
            raw = remoteLast ? JSON.stringify({ ...JSON.parse(next), 33: { page: 5 } }) : old;
            await events.emit(key, key, null, raw, true);
            if (!remoteLast) raw = next;
        }
    } });
    await gm.init([progress]);
    reader.set(22, { page: 4 });
    assert.ok(await gm.flush());
    assert.equal(gm.getValue(progress), raw);
    assert.equal(reader.get(22).page, 4);
    assert.equal(reader.get(33)?.page, remoteLast ? 5 : undefined);
    console.log('[PASS] GM4 远端通知与写入交错后按持久化快照收敛 / ' + (remoteLast ? '远端最后写' : '本页最后写'));
}

// 两页先完成两轮读取，等两个 setValue 都到达后再让它们依次落盘。
for (const separateTasks of [false, true]) for (const key of [progress, libraryKey]) {
    const store = new Map(), writes = [];
    const bothWriting = Promise.withResolvers();
    const tab = () => sandbox({ GM: {
        getValue: async k => store.get(k),
        async setValue(k, next) {
            assert.equal(k, key);
            writes.push(next);
            if (writes.length === 2) bothWriting.resolve();
            await bothWriting.promise;
            if (separateTasks) await delay(0);
            store.set(k, next);
        }
    } });
    const a = tab(), b = tab();
    await Promise.all([a.gm.init(), b.gm.init()]);
    if (key === progress) {
        a.reader.set(11, { page: 3, total: 50 });
        b.reader.set(22, { page: 5, total: 50 });
    } else {
        assert.deepEqual(await Promise.all([a.library.toggleReadLater(11), b.library.toggleReadLater(22)]), [true, true]);
    }
    assert.deepEqual(await Promise.all([a.gm.flush(), b.gm.flush()]), [true, true]);
    const entries = raw => key === progress ? JSON.parse(raw) : JSON.parse(raw).entries;
    assert.deepEqual(writes.slice(0, 2).map(raw => Object.keys(entries(raw))), [['11'], ['22']]);
    const result = entries(store.get(key));
    assert.deepEqual(Object.keys(result), ['11', '22']);
    assert.equal(writes.length, 3);
    if (key === progress) assert.deepEqual([result[11].page, result[22].page], [3, 5]);
    else assert(result[11].readLater && result[22].readLater);
    console.log('[PASS] 无锁双页同时写入 [11]、[22]，写后重放收敛为 [11, 22] / '
        + (key === progress ? '进度' : '稍后阅读') + (separateTasks ? ' · 分次落盘' : ' · 同轮落盘'));
}

{
    let raw, writes = 0;
    const { library, gm } = sandbox({ GM: {
        getValue: async () => raw,
        async setValue(_, next) {
            const state = JSON.parse(next);
            if (!writes++) state.entries[22] = { galleryId: '22', readLater: true, readLaterAt: 1 };
            raw = JSON.stringify(state);
        }
    } });
    assert.equal(await library.toggleReadLater(11), true);
    assert.ok(await gm.flush());
    assert((await library.isReadLater(11)) && (await library.isReadLater(22)));
    assert.equal(writes, 1);
    console.log('[PASS] 远端已合并本页稍后阅读，重放不会再次反转标记');
}

{
    let value = 0, writes = 0;
    const { gm } = sandbox({ GM: {
        getValue: async () => value,
        async setValue(_, next) { writes++; value = next + 1; }
    } });
    assert.equal(await gm.updateValue('contended', current => current + 1), false);
    assert.equal(await gm.flush(), false);
    assert.equal(writes, 6);
    assert.equal(gm.getValue('contended'), value);
    assert.equal(await gm.flush(), true);
    console.log('[PASS] 无锁持续冲突最多重试 5 次，保留最后读值并报告失败');
}

{
    const store = new Map(), writes = [];
    const pending = Promise.withResolvers();
    let first = true;
    const { gm } = sandbox({ GM: {
        getValue: async key => store.get(key),
        async setValue(key, next) {
            writes.push([key, next]);
            if (key === 'slow' && first) {
                first = false;
                await pending.promise;
            }
            store.set(key, next);
        }
    } });
    await gm.init([], 2500, 100);
    const slow = gm.setValue('slow', 1);
    const queued = gm.setValue('slow', 2);
    const fast = gm.updateValue('fast', () => 3);
    let flushed = false;
    const batch = gm.flush().then(ok => { flushed = true; return ok; });
    await delay(0);
    assert.equal(store.get('fast'), 3);
    assert.deepEqual(writes, [['slow', 1], ['fast', 3]]);
    assert.equal(flushed, false);
    assert.deepEqual(await Promise.all([slow, queued, fast, batch]), [false, true, true, false]);
    assert.equal(store.get('slow'), 2);
    assert.ok(await gm.flush());
    console.log('[PASS] 分键队列互不阻塞，挂起写入超时，同键继续执行，flush 等待并报告失败');
}

{
    const store = new Map();
    let late;
    const { gm } = sandbox({
        navigator: { locks: { request(name, fn) {
            if (!late) {
                late = fn;
                return new Promise(() => {});
            }
            return Promise.resolve().then(fn);
        } } },
        GM: { getValue: async k => store.get(k), setValue: async (k,v) => store.set(k,v) }
    });
    await gm.init([], 2500, 30);
    const first = gm.updateValue('lock', () => 1);
    const next = gm.updateValue('lock', () => 2);
    assert.deepEqual(await Promise.all([first, next, gm.flush()]), [false, true, false]);
    await late();
    assert.equal(store.get('lock'), 2);
    assert.ok(await gm.flush());
    console.log('[PASS] 等锁超时放行后继事务，迟到的授锁回调不能执行旧写入');
}

{
    const store = new Map([[progress, '{"11":{"page":3,"total":9}}']]);
    let waiting, stalled = true;
    class LockManager {
        request(name, { signal }, run) {
            if (name !== 'nh-pro:held') return run();
            waiting = signal;
            return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
        }
    }
    const { gm, reader } = sandbox({ LockManager, navigator: { locks: new LockManager() }, GM: {
        getValue: async k => store.get(k),
        setValue: async (k, v) => stalled ? new Promise(() => {}) : store.set(k, v)
    } });
    await gm.init([progress], 2500, 30);
    const blocked = gm.updateValue('held', () => 1);
    reader.set(11, { page: 4, total: 9 });
    assert.equal(reader.get(11).page, 4);
    assert.deepEqual(await Promise.all([blocked, gm.flush()]), [false, false]);
    assert(waiting.aborted);
    assert.equal(reader.get(11).page, 3);
    assert.equal(reader.lastSave, null);
    stalled = false;
    reader.set(11, { page: 4, total: 9 });
    assert.ok(await gm.flush());
    assert.equal(JSON.parse(store.get(progress))[11].page, 4);
    console.log('[PASS] 支持 AbortSignal 时取消等锁，锁内写入超时回滚预演并可重试');
}

{
    const events = eventHub();
    const store = new Map();
    let gate;
    const { gm } = sandbox({ GM: {
        addValueChangeListener: events.on,
        async getValue(key) {
            const snapshot = store.get(key);
            if (gate) await gate.promise;
            return snapshot;
        },
        setValue: async (key, value) => store.set(key, value)
    } });
    const seen = [];
    gm.watchValues(['watched'], () => seen.push(gm.getValue('watched')));
    const fire = () => events.emit('watched', 'watched', null, 'stale-payload', true);
    store.set('watched', 1);
    const held = gate = Promise.withResolvers();
    const old = fire();
    gate = null;
    store.set('watched', 2);
    await fire();
    held.resolve();
    await old;
    assert.deepEqual(seen, [2]);
    const paused = gate = Promise.withResolvers();
    const beforeCommit = fire();
    gate = null;
    assert.ok(await gm.updateValue('watched', () => 3));
    paused.resolve();
    await beforeCommit;
    assert.deepEqual(seen, [2, 3]);
    assert.equal(gm.getValue('watched'), 3);
    console.log('[PASS] 乱序 GM4 监听重读不能覆盖更新的通知或本地提交');
}

for (const sync of [true, false]) {
    const store = new Map([[progress, '{"11":{"page":3,"total":9}}']]);
    let unreadable = true, reject = true;
    const get = k => {
        if (unreadable) throw Error('offline');
        return store.get(k);
    };
    const set = (k, value) => {
        if (reject) return false;
        store.set(k, value);
    };
    const tab = () => sandbox(sync ? { GM_getValue: get, GM_setValue: set }
        : { GM: { getValue: async k => get(k), setValue: async (...args) => set(...args) } });
    const { gm, reader, mode } = tab();
    await gm.init([progress, 'unrelated']);
    assert(gm.hasReadError(progress));
    unreadable = false;
    await gm.refreshValues([progress]);
    assert(!gm.hasReadError(progress) && gm.hasReadError('unrelated'));
    assert.equal(reader.get(11).page, 3);
    Object.assign(mode, { sessionId: 'retry', source: 'detail', currentGalleryId: '11',
        currentPage: 6, totalPages: 9, hasChangedPage: true });
    mode.persistProgress();
    assert.equal(await gm.flush(), false);
    assert.equal(reader.lastSave, null);
    assert.equal(reader.get(11).page, 3);
    reject = false;
    mode.persistProgress();
    assert.ok(await gm.flush());
    assert.equal(reader.lastSave.page, 6);
    assert.equal(JSON.parse(store.get(progress))[11].page, 6);

    const other = tab();
    await other.reader.erase([11]);
    const deleted = store.get(progress);
    assert(JSON.parse(deleted)[11].deletedAt > 0);
    mode.persistProgress();
    assert.ok(await gm.flush());
    assert.equal(store.get(progress), deleted, '先前翻过页，退出时也不能复活已删除记录');
    assert.equal(reader.get(11), null);
    assert.deepEqual(Object.keys(reader.readAll()), []);
    reader.merge({ 11: { page: 2, updatedAt: 1 } });
    assert.ok(await gm.flush());
    assert.equal(store.get(progress), deleted, '旧备份不能复活记录');
    await delay(2); // 明确在删除时间之后翻页，同一毫秒以删除为准。
    mode.currentPage = 7;
    mode.persistProgress();
    assert.ok(await gm.flush());
    assert.equal(JSON.parse(store.get(progress))[11].page, 7, '主动翻页可以再次记录');
    await other.reader.erase();
    Object.assign(mode, { sessionId: 'no-turn', hasChangedPage: false });
    mode.persistProgress();
    assert.ok(await gm.flush());
    assert.equal(reader.get(11), null);
    assert(JSON.parse(store.get(progress))[11].deletedAt > 0);
    console.log('[PASS] 分键读取恢复、拒写回滚、关闭重试、删除与全清墓碑及主动翻页 / ' + (sync ? 'GM' : 'GM4'));
}

{
    const store = new Map();
    const { reader, library } = sandbox({ GM_getValue: k => store.get(k), GM_setValue: (k,v) => store.set(k,v) });
    for (const id of ['0', '001', '-1', '1.5', '1x', ' 1', [1], null, false,
        Number.MAX_SAFE_INTEGER + 1, '9007199254740992', '1234567890123456789012345']) {
        assert.equal(reader.set(id, { page: 7 }), 0);
        assert.equal(reader.get(id), null);
        assert.equal(await library.upsert({ galleryId: id }), null);
        assert.equal(await library.toggleReadLater(id), null);
        assert.equal(await library.get(id), null);
    }
    assert.equal(store.size, 0);
    assert.equal(reader.merge({ '99999999999999999999': { page: 8 } }), 0);
    assert.equal(await library.merge([{ galleryId: '99999999999999999999' }]), 0);
    assert.equal(reader.set(String(Number.MAX_SAFE_INTEGER), { page: 3 }), 1);
    assert.equal((await library.upsert({ galleryId: Number.MAX_SAFE_INTEGER })).galleryId, '9007199254740991');
    const records = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [i+1, { page: 2, updatedAt: i }]));
    for (let i = 0; i < 205; i++) records['0' + i] = { page: 9, updatedAt: 999 };
    store.set(progress, JSON.stringify({ ...records, 999: { deletedAt: Date.now() } }));
    assert.equal(reader.merge(records), 200);
    assert.equal(Object.keys(reader.readAll()).length, 200);
    assert.equal(reader.get(1).page, 2);
    assert(!JSON.parse(store.get(progress))['001']);
    assert(JSON.parse(store.get(progress))[999].deletedAt);
    console.log('[PASS] 进度 ID 严格规范化，非法 ID 与墓碑不挤占 200 本有效进度');
}

for (const sync of [true, false]) {
    let now = 1000, scheduled;
    const store = new Map([[progress, '{"11":{"page":3,"total":9,"updatedAt":900}}']]);
    const get = key => store.get(key), set = (key, value) => store.set(key, value);
    const tab = () => sandbox({ Date: class extends Date { static now() { return now; } },
        setTimeout(fn, ms) {
            if (ms === 120) { scheduled = fn; return 1; }
            return setTimeout(fn, ms);
        },
        ...sync ? { GM_getValue: get, GM_setValue: set }
            : { GM: { getValue: async k => get(k), setValue: async (k,v) => set(k,v) } }
    });
    const a = tab(), b = tab();
    await Promise.all([a.gm.init(), b.gm.init()]);
    const turned = { page: 4, total: 9, updatedAt: now };
    // 模拟阅读器在实际翻页时记录时间，执行生产的 120ms 防抖回调。
    Object.assign(a.mode, { sessionId: 'debounce', source: 'detail', currentGalleryId: '11', currentPage: 4,
        totalPages: 9, hasChangedPage: true, lastPageChangeAt: now, openedAt: 900 });
    a.mode.scheduleSaveProgress();
    now += 60;
    await b.reader.erase([11]);
    const deletedAt = now;
    now += 60;
    scheduled();
    assert.ok(await a.gm.flush());
    assert.deepEqual(JSON.parse(get(progress))[11], { deletedAt }, '120ms 防抖期间被删除，旧翻页不得复活');
    a.mode.sessionId = null;
    a.reader.set(11, { ...turned, updatedAt: deletedAt });
    assert.ok(await a.gm.flush());
    assert.equal(a.reader.get(11), null);

    const ids = Array.from({ length: 200 }, (_, i) => 100 + i);
    await b.reader.erase(ids.slice(0, 199));
    assert(!Object.hasOwn(JSON.parse(get(progress)), '_meta'));
    now++;
    await b.reader.erase([ids.at(-1)]);
    const trimmed = JSON.parse(get(progress));
    assert.equal(trimmed[11], undefined);
    assert.equal(trimmed._meta.floor, deletedAt);
    assert.equal(Object.values(trimmed).filter(item => item.deletedAt).length, 200);
    assert.deepEqual(Object.keys(a.reader.parse(get(progress))), []);
    a.reader.set(11, turned);
    a.reader.set(11, { ...turned, updatedAt: now }, true);
    a.reader.merge({ 12: { page: 3, updatedAt: deletedAt } });
    assert.ok(await a.gm.flush());
    assert.deepEqual(JSON.parse(get(progress)), trimmed, '淘汰后旧进度、未翻页退出和旧备份均不得复活');
    const fresh = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [i + 400, { page: 5, updatedAt: now }]));
    a.reader.merge(fresh);
    assert.ok(await a.gm.flush());
    assert.equal(Object.keys(a.reader.readAll()).length, 200);
    assert.equal(JSON.parse(get(progress))._meta.floor, deletedAt);
    now++;
    await a.reader.erase([400, 401]);
    assert.equal(JSON.parse(get(progress))._meta.floor, 1120);
    a.reader.set(11, { ...turned, updatedAt: now });
    assert.ok(await a.gm.flush());
    assert.equal(a.reader.get(11).page, 4);
    assert.equal(JSON.parse(get(progress))._meta.floor, 1120);
    assert(!Object.hasOwn(a.reader.readAll(), '_meta'));
    console.log('[PASS] 120ms 防抖、200 墓碑淘汰下界、未翻页退出、配额和后续翻页 / ' + (sync ? 'GM' : 'GM4'));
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

// 两个独立的 GM4 页面。读取事件只更新存储视图，不应改变当前阅读位置。
for (const trigger of ['listener', 'focus', 'visibilitychange', 'no-refresh']) {
    const store = new Map([[progress, '{"101":{"page":4,"total":40,"updatedAt":2}}']]);
    const events = eventHub();
    const document = { addEventListener: events.on, hidden: false };
    const GM = {
        getValue: async key => store.get(key),
        setValue: async (key, value) => store.set(key, value)
    };
    const a = sandbox({ GM: { ...GM, addValueChangeListener: trigger === 'listener' ? events.on : undefined },
        addEventListener: events.on, document });
    const b = sandbox({ GM });
    await Promise.all([a.gm.init(), b.gm.init()]);
    const save = async (tab, page) => {
        if (page) tab.mode.setCurrentPage(page);
        tab.mode.persistProgress();
        assert.ok(await tab.gm.flush());
    };
    for (const [tab, sessionId] of [[a,'old'], [b,'new']]) {
        const initialPage = tab.reader.get('101').page;
        Object.assign(tab.mode, { sessionId, source: 'detail', currentGalleryId: '101',
            initialPage, currentPage: initialPage, totalPages: 40 });
    }
    await save(b, 23);
    const remote = store.get(progress);
    if (trigger === 'listener') await events.emit(progress, progress, null, remote, true);
    if (trigger === 'focus') await events.emit('focus');
    if (trigger === 'visibilitychange') {
        document.hidden = true;
        await events.emit(trigger);
        await delay(0);
        assert.equal(a.reader.get('101').page, 4);
        document.hidden = false;
        await events.emit(trigger);
        await delay(0);
    }
    assert.equal(a.reader.get('101').page, trigger === 'no-refresh' ? 4 : 23);
    assert.equal(a.mode.currentPage, 4);
    await save(a);
    assert.equal(store.get(progress), remote, '旧标签无翻页退出不能更新时间或页码');
    assert.equal(a.reader.get('101').page, 23);
    await save(a, 7);
    assert.equal(JSON.parse(store.get(progress))[101].page, 7, '允许主动回读');
    await save(b, 30);
    const newer = store.get(progress);
    await save(a);
    assert.equal(store.get(progress), newer, '之前翻过页的会话关闭时不能重复覆盖远端');
    await save(a, 4);
    assert.equal(JSON.parse(store.get(progress))[101].page, 4, '允许翻回最初的页码');
    console.log('[PASS] GM4 双标签页进度保护和主动回读 / ' + trigger);
}

{
    // 没有 Web Locks 或值变化事件。旧页退出时读到空快照，在这次读取返回前另一个标签已翻页。
    const store = new Map();
    const started = Promise.withResolvers(), resume = Promise.withResolvers();
    let pause = false;
    const writes = [];
    const a = sandbox({ GM: {
        async getValue(key) {
            const snapshot = store.get(key);
            if (key === progress && pause) {
                pause = false;
                started.resolve();
                await resume.promise;
            }
            return snapshot;
        },
        async setValue(key, value) { writes.push(key); store.set(key, value); }
    } });
    const b = sandbox({ GM: { getValue: async key => store.get(key), setValue: async (k,v) => store.set(k,v) } });
    await Promise.all([a.gm.init(), b.gm.init()]);
    Object.assign(a.mode, { sessionId: 'stale', source: 'detail', currentGalleryId: '101', totalPages: 40, currentPage: 1 });
    pause = true;
    a.mode.persistProgress();
    await started.promise;
    b.reader.set('101', { page: 18, total: 40 });
    assert.ok(await b.gm.flush());
    resume.resolve();
    assert.ok(await a.gm.flush());
    assert.deepEqual(writes, []);
    assert.equal(a.reader.get('101').page, 18);
    assert.equal(JSON.parse(store.get(progress))[101].page, 18);
    console.log('[PASS] 无锁 GM4 旧页退出读取途中收到新进度，重读避免覆盖');
}

{
    const future = Date.now() + 2 * 86400000;
    const store = new Map([[progress, JSON.stringify({
        1: { page: 3, total: 8, updatedAt: 1 },
        2: { page: 8, total: 5, updatedAt: 2 },
        3: { page: 5, total: 10, updatedAt: future },
        4: { page: '2' }
    })]]);
    const { reader } = sandbox({ GM_getValue: k => store.get(k), GM_setValue: (k,v) => store.set(k,v) });
    assert.equal(reader.get('2'), null);
    assert.equal(reader.get('3'), null);
    assert.deepEqual({ ...reader.get('4') }, { page: 2, total: 0, updatedAt: 0 });
    assert.equal(reader.merge({ 1: { page: 4, total: 8, updatedAt: future } }), 0);
    assert.equal(reader.merge({ 1: { page: 9, total: 8, updatedAt: 100 } }), 0);
    assert.equal(reader.merge({ 1: { page: [6], total: 8 }, 2: { page: true } }), 0);
    assert.equal(reader.get('1').page, 3);
    assert.equal(reader.merge({ 3: { page: 2, total: 10, updatedAt: 4 } }), 1);
    assert.equal(reader.get('3').page, 2);
    assert.deepEqual(Object.keys(JSON.parse(store.get(progress))), ['1','3','4']);
    console.log('[PASS] 页码越界及异常未来时间拒绝，旧版缺省字段兼容，坏记录不会压制新进度');
}

for (const sync of [true, false]) {
    const original = '{"15":{"page":1,"total":2,"updatedAt":7}}';
    const store = new Map([[progress, original]]);
    const get = key => store.get(key);
    const set = (key, value) => store.set(key, value);
    const tab = () => sandbox(sync ? { GM_getValue: get, GM_setValue: set } : {
        GM: { getValue: async k => get(k), setValue: async (k, v) => set(k, v) }
    });
    const a = tab(), b = tab();
    await Promise.all([a.gm.init(), b.gm.init()]);
    const library = a.library;
    const item = { galleryId: '15', title: 'Book', thumbnail: '15/cover.jpg', total: 2,
        languageIds: ['29963', 29963, '6346', -1], lastOpenedAt: 100, pages: ['do not persist'] };
    assert.equal(await library.isPaused(), false);
    assert.equal((await library.upsert(item)).title, 'Book');
    const fresh = await b.library.get(15);
    assert.deepEqual(Array.from(fresh.languageIds), ['29963','6346']);
    assert.equal(fresh.thumbnail, item.thumbnail);
    assert.ok(!Object.hasOwn(fresh, 'pages'));
    assert.equal(await b.library.toggleReadLater(15), true);
    const marked = await b.library.getAll();
    assert.equal(await library.isReadLater('15'), true);
    assert.equal(await library.merge([{ ...item, lastOpenedAt: 99, title: 'stale' }]), 0);
    assert.equal(await library.merge([{ ...item, lastOpenedAt: 101, title: 'new' }]), 1);
    assert.equal((await library.getReadLater())[0].title, 'new');
    assert.equal(await library.toggleReadLater('15'), false);
    assert.equal(await library.merge(marked), 0);
    assert.equal(await library.isReadLater(15), false);
    const cancellation = await library.get(15);
    assert.equal(await library.merge([{ ...marked[0], readLaterAt: cancellation.readLaterAt + 1 }]), 1);
    assert.equal((await library.getReadLater())[0].title, 'new', '较新的标记不会带回旧摘要');
    assert.equal(await library.toggleReadLater(15), false);
    assert.equal(await library.setPaused(true), true);
    assert.equal(await b.library.isPaused(), true);
    assert.equal(await b.library.upsert({ galleryId: 16, title: 'paused' }), null);
    assert.equal(await library.get('16'), null);
    assert.equal(await library.toggleReadLater('17', { title: 'Later' }), true);
    assert.equal((await library.get('17')).lastOpenedAt, 0);
    const snapshot = await library.getAll();
    assert.equal(await library.clear(), true);
    assert.equal(await library.isPaused(), true);
    assert.equal((await library.getAll()).length, 0);
    assert.equal(await library.merge(snapshot), 2);
    assert.equal((await library.getReadLater())[0].title, 'Later');
    assert.equal(await library.remove(17), true);
    assert.equal(await library.isReadLater(17), false);
    assert.equal(await library.setPaused(false), false);
    assert.equal(await library.upsert({ galleryId: '__proto__' }), null);
    assert.equal(await library.upsert({ galleryId: '1', lastOpenedAt: Date.now() + 2 * 86400000 }), null);
    await library.clear();
    await library.merge(Array.from({length:205}, (_, i) => ({ galleryId: i + 1, lastOpenedAt: i + 1 })));
    assert.equal((await library.getAll()).length, 200);
    assert.equal(Object.keys(JSON.parse(store.get(libraryKey)).entries).length, 200);
    assert.equal(await library.get(5), null);
    assert.equal((await library.get(6)).lastOpenedAt, 6);
    assert.equal(store.get(progress), original);
    console.log('[PASS] 阅读库独立读写、跨页稍后阅读合并与取消、暂停、清空及 200 条上限 / ' + (sync ? '同步' : 'GM4'));
}

{
    const original = '{"paused":false,"entries":{}}';
    const store = new Map([[libraryKey, original]]);
    const { library, gm } = sandbox({ GM: {
        getValue: async key => store.get(key),
        setValue: async () => false
    } });
    await gm.init();
    await assert.rejects(library.toggleReadLater(19), /write failed/);
    assert.equal(await gm.flush(), false);
    assert.equal(await library.isReadLater(19), false);
    assert.equal(store.get(libraryKey), original);
    const broken = sandbox({ GM_getValue() { throw Error('unavailable'); } });
    await assert.rejects(broken.library.getAll(), /read failed/);
    console.log('[PASS] 阅读库读取失败和 GM4 拒写可见，不假报成功或空库');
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
    const events = eventHub();
    const store = new Map([[layout,true],[legacyKey,'{"apiKey":"old"}']]);
    const tab = sandbox({
        addEventListener: events.on,
        GM_addValueChangeListener: events.on,
        GM: { getValue: async key => store.get(key) }
    });
    await tab.gm.init();
    tab.Config.load();
    assert.equal(tab.Config.get('apiKey'),'old');
    store.set(legacyKey,'{"apiKey":"migrated"}');
    await events.emit(legacyKey,legacyKey,null,store.get(legacyKey),true);
    assert.equal(tab.Config.get('apiKey'),'migrated');
    store.set(legacyKey,'{"apiKey":"focused"}');
    await events.emit('focus');
    assert.equal(tab.Config.get('apiKey'),'focused');
    store.set(credentials,'{"apiKey":"expired","updatedAt":0}');
    await tab.Config.refreshCredentials();
    assert.equal(tab.Config.get('apiKey'),'');
    assert.equal(tab.buildNhentaiApiHeaders('/api/v2/blacklist/ids').Authorization,undefined);
}

for (const trigger of ['listener','focus','visibilitychange','request']) {
    const events = eventHub();
    const store = new Map([[layout,true],[credentials,'{"apiKey":"previous","updatedAt":10}']]);
    const on = events.on;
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
    if (trigger === 'listener') await events.emit(clearedKey,clearedKey,null,marker,true);
    else if (trigger === 'request') {
        await tab.fetchNhentaiJson('/api/v2/blacklist/ids');
        assert.equal(sent.Authorization,undefined);
    } else {
        await events.emit(trigger);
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
    if (trigger === 'listener') await events.emit(credentials,credentials,null,cleared,true);
    else if (trigger === 'request') {
        await tab.fetchNhentaiJson('/api/v2/blacklist/ids');
        assert.equal(sent.Authorization,undefined);
    } else {
        await events.emit(trigger);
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
