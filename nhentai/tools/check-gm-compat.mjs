import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture } from './check-browser-fixture.mjs';

const settings = 'user_settings';
const layout = 'nh_reading_mode_layout_preset_v2';
const progress = 'nh_reading_mode_progress_v1';
const grants = fs.readFileSync('src/entry/header.js', 'utf8').matchAll(/^\/\/ @grant (\S+)/gm);
assert.deepEqual([...grants].map(match => match[1]).sort(), [
    'GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM_xmlhttpRequest', 'GM_registerMenuCommand',
    'GM.getValue', 'GM.setValue', 'GM.deleteValue', 'GM.xmlHttpRequest'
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
        document, console: { warn() {} }, addEventListener() {}, runContentTranslation() {},
        showSettingsModal() { nav.opened = true; }, ...globals
    });
    context.window = context;
    Object.defineProperty(context, 'localStorage', {
        get() { localAccess++; throw Error('unexpected localStorage access'); }
    });
    for (const module of ['gm-compat', 'reader-policy', 'config-foundation', 'db', 'settings-navbar', 'reader-progress']) {
        const filename = 'src/modules/' + module + '.js';
        vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
    }
    const api = vm.runInContext(`({ gm: GMCompat, Config, DB, idb: IDB_Helper, reader: ReadingModeStorage,
        setupSettingsUI, updatePageSettingsButton })`, context);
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
    assert.equal(JSON.parse(store.get(settings)).apiKey, 'synthetic');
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
    assert.deepEqual(reads, [settings,layout,progress].map(key => [key,undefined]));
    await ready;
    await gm.init();
    Config.load();
    assert.equal(reads.length, 3);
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
    await gm.flush();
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
    await gm.flush();
    assert.deepEqual(writes.slice(1,5), [['x',1],['fail',2],['x',3],['x']]);
    assert.ok(!store.has('x'));
    assert.equal(JSON.parse(store.get(settings)).readingModeBackground, 'warm');
    assert.equal(JSON.parse(store.get(settings)).apiKey, 'synthetic');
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
    assert.equal(JSON.parse(gm.getValue(settings)).apiKey, 'synthetic');
    assert.equal((await DB.fetchText('https://offline.invalid')).ok, false);
    gm.deleteValue(settings);
    assert.equal(gm.getValue(settings), undefined);
}
assert.equal(localAccess, 0);
console.log('[PASS] GM 同步、纯异步、thenable、菜单、词库迁移、串行写入及读取失败保护');
