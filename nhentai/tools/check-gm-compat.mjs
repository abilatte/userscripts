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
const lockPrefix = 'nh_pro_lock_';
const commitPrefix = 'nh_pro_commit_';
const pendingPrefix = 'nh_pro_pending_';
const reservationsPrefix = 'nh_pro_reservations_';
const credentialVersionPrefix = 'nh_pro_credential_version_';
const versionKey = credentialVersionPrefix + credentials;
const confirmedVersion = versionKey + '_confirmed';
const businessKey = key => ![lockPrefix, commitPrefix, pendingPrefix, reservationsPrefix, credentialVersionPrefix]
    .some(prefix => key.startsWith(prefix));
const commitKeys = key => ['', '_1', '_2', '_3'].map(suffix => commitPrefix + key + suffix);
const transactionKeys = key => [...commitKeys(key), pendingPrefix + key, reservationsPrefix + key];
function snapshot(store, key) {
    return commitKeys(key).filter(name => store.has(name)).map(name => JSON.parse(store.get(name)))
        .sort((a, b) => b.seq - a.seq)[0];
}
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
    // 模拟同一扩展的首个标签页可以注册菜单，后续标签页同步抛错或异步拒绝。
    const tabs = ['first', 'throw', 'reject'].map(mode => sandbox({
        GM_getValue: (key, fallback) => key === 'user_settings' ? '{"showPageSettingsButton":false}' : fallback,
        GM_setValue() {},
        GM_registerMenuCommand() {
            if (mode === 'throw') throw Error('duplicate menu');
            if (mode === 'reject') return Promise.reject(Error('no menu in background'));
            return 1;
        }
    }));
    for (const tab of tabs) {
        await tab.gm.init();
        tab.Config.load();
        tab.updatePageSettingsButton();
        tab.setupSettingsUI();
    }
    await new Promise(setImmediate);
    assert.deepEqual(tabs.map(tab => tab.gm.capabilities.menuCommand), [true, false, false]);
    assert.deepEqual(tabs.map(tab => tab.nav.button?.id), [undefined, 'nh-web-settings-btn', 'nh-web-settings-btn']);
    console.log('[PASS] 多标签页菜单注册失败独立降级，同步抛错和异步拒绝都保留页面设置');
}

// 单键故障注入只拦截业务值，辅助键仍走独立的持久存储。
function singleKeyGM(gm) {
    const meta = new Map();
    return { ...gm,
        getValue: async (key, fallback) => businessKey(key) ? gm.getValue(key, fallback) : meta.get(key),
        setValue: async (key, value) => businessKey(key) ? gm.setValue(key, value) : meta.set(key, value),
        deleteValue: async key => { meta.delete(key); }
    };
}

// 每页有独立的缓存和写队列。只共享 GM 持久层、时钟和（可选的）同源锁。
async function injectLateProgress(scenario) {
    const emptyRace = scenario === '双方读到空租约';
    const interleave = scenario === '迟写落盘后第三页提交';
    const web = scenario === 'Web Locks 超时后跨页提交';
    const store = new Map(), writes = [], grants = [], emptyReads = [], deletions = [];
    const firstRead = Promise.withResolvers(), secondRead = Promise.withResolvers();
    const started = Promise.withResolvers(), resume = Promise.withResolvers();
    const landed = Promise.withResolvers(), finish = Promise.withResolvers();
    const lock = lockPrefix + progress;
    let now = 1000, tail = Promise.resolve(), holder, delayed = false;
    const tab = name => sandbox({
        Date: class extends Date { static now() { return now; } },
        navigator: web ? { locks: { request(key, callback) {
            assert.equal(key, 'nh-pro:' + progress);
            const run = tail.then(async () => {
                assert.equal(holder, undefined);
                grants.push(name);
                holder = name;
                try { return await callback(); } finally { holder = undefined; }
            });
            tail = run.catch(() => {});
            return run;
        } } } : {},
        GM: {
            async getValue(key) {
                const snapshot = structuredClone(store.get(key));
                if (emptyRace && key === lock && snapshot === undefined) {
                    emptyReads.push(name);
                    if (name === 'A') {
                        firstRead.resolve();
                        await secondRead.promise;
                    } else if (name === 'B') {
                        secondRead.resolve();
                        await started.promise; // B 此时才收到以前读到的空快照。
                    }
                }
                return snapshot;
            },
            async setValue(key, value) {
                if (web) assert.equal(holder, name);
                const pause = key === progress && name === 'A' && !delayed;
                if (pause) {
                    delayed = true;
                    started.resolve();
                    await resume.promise;
                }
                store.set(key, structuredClone(value));
                if (key === progress) writes.push([name, JSON.parse(value)]);
                if (pause) {
                    landed.resolve();
                    if (interleave) await finish.promise; // 已污染主键，A 还不能开始恢复。
                }
            },
            async deleteValue(key) { deletions.push(key); store.delete(key); }
        }
    });
    const a = tab('A'), b = tab('B');
    await Promise.all([a.gm.init([progress], 2500, web ? 40 : 1000), b.gm.init([progress])]);
    a.reader.set(11, { page: 3, total: 9, updatedAt: now });
    const pending = a.gm.flush();
    await (emptyRace ? firstRead : started).promise;
    if (web) {
        assert.equal(await pending, false);
        assert.equal(holder, undefined);
    }
    now += emptyRace || web ? 1 : 120000;
    if (!web && !emptyRace) assert(now - store.get(lock).exp > 60000);
    await b.reader.erase([11]);
    assert.ok(await b.gm.flush());
    if (emptyRace) assert.deepEqual(emptyReads, ['A', 'B']);
    const tombstone = { deletedAt: now };
    assert.deepEqual(writes, [['B', { 11: tombstone }]]);
    assert(!store.get(lock)?.owner);
    const first = snapshot(store, progress);
    const third = { page: 7, total: 10, updatedAt: now + 1 };
    async function commitC() {
        const c = tab('C');
        await c.gm.init([]); // 不预读；C 必须直接从已被 A 覆盖的主键和最新快照开始事务。
        c.reader.set(22, third);
        assert.ok(await c.gm.flush());
        return c.reader.get(11);
    }
    if (web) await commitC();
    resume.resolve();
    await landed.promise;
    assert.deepEqual(writes.at(-1), ['A', { 11: { page: 3, total: 9, updatedAt: 1000 } }]);
    const seenByC = interleave ? await commitC() : null;
    if (interleave) assert.deepEqual(writes.map(([name]) => name), ['B', 'A', 'C']);
    finish.resolve();
    if (web) await delay(0); // 让超时的底层 Promise 把修复排入 A 的同键队列。
    else assert.ok(await pending);
    assert.ok(await a.gm.flush());
    const expected = interleave || web ? { 11: tombstone, 22: third } : { 11: tombstone };
    assert.deepEqual(JSON.parse(store.get(progress)), expected, '主键必须保留墓碑及后继提交');
    assert.deepEqual(deletions, [], '不能通过删除辅助键释放租约');
    assert.equal(first.seq, 2, 'A 的主键挂起时已经预留序号 1');
    assert.deepEqual(JSON.parse(first.value), { 11: tombstone });
    const final = snapshot(store, progress);
    assert(final.seq > first.seq);
    assert.equal(final.value, store.get(progress));
    assert.equal(final.at, now);
    assert.equal(seenByC, null, 'C 不得读到 A 的迟写');
    if (web) assert.deepEqual(grants, ['A', 'B', 'C', 'A']);
    await b.gm.refreshValues([progress]);
    const fresh = tab('fresh');
    await fresh.gm.init([progress]);
    for (const page of [a, b, fresh]) {
        assert.equal(page.reader.get(11), null);
        assert.deepEqual(JSON.parse(page.gm.getValue(progress)), expected);
    }
}

async function checkFiveTimes(scenario, run, outcome = '墓碑保留', label = 'BLOCK-01') {
    const results = await Promise.allSettled(Array.from({ length: 5 }, run));
    const errors = results.filter(result => result.status === 'rejected');
    console.log(`[${errors.length ? 'FAIL' : 'PASS'}] ${label} ${scenario}，${outcome} ${5 - errors.length}/5`);
    if (errors.length) {
        console.error(errors[0].reason);
        process.exitCode = 1;
    }
}

for (const scenario of ['双方读到空租约', '挂起 120 秒后接管', '迟写落盘后第三页提交', 'Web Locks 超时后跨页提交']) {
    await checkFiveTimes(scenario, () => injectLateProgress(scenario));
}

function storageRace(web, target, timeout) {
    const store = new Map(), landed = [], writes = [], deadlines = new Set();
    const lockKeys = target === credentials ? [credentials, clearedKey] : [target];
    let now = 1000, tail = Promise.resolve(), pause;
    const locks = { request(name, run) {
        assert.ok(lockKeys.some(key => name === 'nh-pro:' + key));
        const task = tail.then(run);
        tail = task.catch(() => {});
        return task;
    } };
    function takeGate(method, key, value) {
        if (!pause?.[method]?.(key, value)) return;
        const gate = pause;
        pause = null;
        gate.started.resolve({ key, value });
        return gate;
    }
    const tab = () => sandbox({
        Date: class extends Date { static now() { return now; } },
        navigator: web ? { locks } : {},
        // 只推进默认 10 秒的写超时。拿到 Web Lock 时，等锁计时器应已撤销。
        setTimeout(fn, ms) {
            if (!timeout || ms !== 10000) return setTimeout(fn, ms);
            deadlines.add(fn);
            return fn;
        },
        clearTimeout(handle) { if (!deadlines.delete(handle)) clearTimeout(handle); },
        GM: {
            async getValue(key) {
                const value = structuredClone(store.get(key));
                const gate = takeGate('read', key, value);
                if (gate) await gate.resume.promise;
                return value;
            },
            async setValue(key, value) {
                const gate = takeGate('write', key, value);
                if (gate) {
                    await gate.resume.promise;
                    landed.push(key);
                }
                if (key === target) writes.push(value);
                store.set(key, structuredClone(value));
                if (gate?.finish) await gate.finish.promise;
            },
            async deleteValue(key) {
                if (key === target) writes.push(undefined);
                store.delete(key);
            }
        }
    });
    async function suspend(tab, start, matches, finish) {
        const started = Promise.withResolvers(), resume = Promise.withResolvers();
        const gate = typeof matches === 'function' ? { write: matches } : matches;
        pause = { ...gate, started, resume, finish };
        const result = start();
        const flushed = tab.gm.flush();
        const operation = await Promise.race([started.promise, flushed.then(() => assert.fail('未挂起目标操作'))]);
        if (timeout) {
            assert.equal(deadlines.size, 1);
            now += 10000;
            const [expire] = deadlines;
            expire();
            assert.equal(await flushed, false);
            if (target === credentials) assert.equal(await result, false);
            assert.equal(deadlines.size, 0);
        } else {
            now += 610;
            assert.ok(store.get(lockPrefix + target).exp < now);
        }
        return { ...operation, release: resume.resolve, reject: () => resume.reject(Error('write rejected')), flushed, result };
    }
    return { store, landed, writes, tab, suspend, get now() { return now; }, tick(ms = 1) { now += ms; } };
}

function progressRace(web) {
    const race = storageRace(web, progress, web);
    const { suspend } = race;
    race.suspend = (tab, page, matches, finish) => suspend(tab,
        () => tab.reader.set(11, { page, total: 9, updatedAt: race.now }), matches, finish);
    return race;
}

// Round 5：主键和快照各有一笔旧写。两笔在同一轮落盘，任何一页都来不及先修复另一份。
async function doubleLateProgress({ history, web, samePage, wrap }) {
    const race = progressRace(web);
    const { store, landed, tab, suspend } = race;
    const a = tab(), b = samePage ? a : tab(), c = tab();
    if (history) {
        c.reader.set(11, { page: 2, total: 9, updatedAt: race.now });
        assert.equal(await c.gm.flush(), true);
        assert.equal(snapshot(store, progress).value, store.get(progress));
        race.tick();
    }
    const main = await suspend(a, 3, key => key === progress);
    const commit = await suspend(b, 4, key => commitKeys(progress).includes(key));
    assert.equal(JSON.parse(main.value)[11].page, 3);
    assert.equal(JSON.parse(store.get(progress))[11].page, 4);
    const delayed = JSON.parse(commit.value);
    assert.equal(delayed.value, store.get(progress));
    assert.equal(delayed.seq, history ? 3 : 2);
    assert.equal(commit.key, commitKeys(progress)[delayed.seq % 4]);
    if (wrap) {
        // 不避让在途槽时，三次成功保存后的删除正好绕回 B 的槽。
        for (const page of [5, 6, 7]) {
            c.reader.set(11, { page, total: 9, updatedAt: race.now });
            race.tick();
            assert.equal(await c.gm.flush(), true);
            assert.equal(JSON.parse(store.get(progress))[11].page, page);
            assert.equal(store.has(commit.key), false);
        }
    }
    assert.equal((await c.reader.erase([11])).get(11), race.now);
    assert.equal(await c.gm.flush(), true);
    const tombstone = store.get(progress);
    assert.deepEqual(JSON.parse(tombstone), { 11: { deletedAt: race.now } });
    const acknowledged = snapshot(store, progress);
    assert.equal(acknowledged.value, tombstone);
    if (wrap) assert.ok(acknowledged.seq > delayed.seq + 4);
    else assert.equal(acknowledged.seq, delayed.seq + 1);
    const slot = commitKeys(progress)[acknowledged.seq % 4];
    assert.notEqual(commit.key, slot);

    const order = history ? [commit, main] : [main, commit];
    for (const write of order) write.release();
    await Promise.resolve(); // 两笔写入均已落盘，原页尚未收到完成回调。
    assert.deepEqual(landed, order.map(write => write.key));
    assert.equal(store.get(progress), main.value);
    assert.equal(store.get(commit.key), commit.value);
    assert.deepEqual(snapshot(store, progress), acknowledged);
    await delay(0);
    if (!web) assert.deepEqual(await Promise.all(order.map(write => write.flushed)), [true, true]);
    for (const page of new Set([a, b])) assert.equal(await page.gm.flush(), true);
    const d = tab();
    await d.gm.init([progress]);
    assert.equal(d.gm.hasReadError(progress), false);
    assert.equal(d.reader.get(11), null);
    assert.equal(d.gm.getValue(progress), tombstone);
    assert.equal(await d.gm.flush(), true);
    assert.equal(store.get(progress), tombstone);
    assert.equal(snapshot(store, progress).value, tombstone);
    assert.deepEqual(JSON.parse(store.get(slot)), acknowledged, '原始删除提交本身必须完好');
}

await checkFiveTimes('无锁主键与快照同轮迟写', () => doubleLateProgress({}));
await checkFiveTimes('无锁已有历史快照，反向放行双迟写', () => doubleLateProgress({ history: true }));
await checkFiveTimes('无锁双迟写跨过一整圈', () => doubleLateProgress({ wrap: true }));
for (const samePage of [true, false]) {
    await checkFiveTimes(`Web Locks ${samePage ? '同页' : '跨页'}两次超时后双迟写`,
        () => doubleLateProgress({ web: true, samePage }));
}

// Round 6：已完成的主键写入不能因为后续读取异常永久占用提交槽。
async function failedReadbacks(web, cleanupFails = false, refresh = false) {
    const store = new Map(), failed = [];
    let now = 1000, failNext = false, metadataOffline = false, cleanupErrors = 0;
    const tab = () => sandbox({
        Date: class extends Date { static now() { return now; } },
        navigator: web ? { locks: { request: (_, run) => run() } } : {},
        GM: {
            async getValue(key) {
                if (key === progress && failNext) {
                    failNext = false;
                    failed.push(JSON.parse(store.get(key))[11].page);
                    metadataOffline = cleanupFails;
                    throw Error('post-write read failed');
                }
                if (metadataOffline && key === pendingPrefix + progress) {
                    cleanupErrors++;
                    throw Error('pending unavailable');
                }
                return structuredClone(store.get(key));
            },
            async setValue(key, value) {
                store.set(key, structuredClone(value));
                if (key === progress) failNext = [2, 3, 4].includes(JSON.parse(value)[11].page);
            }
        }
    });
    let { gm, reader } = tab();
    const save = async page => {
        metadataOffline = false;
        reader.set(11, { page, total: 9, updatedAt: ++now });
        return gm.flush();
    };
    assert.equal(await save(1), true);
    for (const page of [2, 3, 4]) {
        assert.equal(await save(page), false);
        assert.equal(JSON.parse(store.get(progress))[11].page, page);
        if (refresh) {
            // 销毁本页的 deferredRetirements，下一页只能看到持久化的两份预留。
            metadataOffline = false;
            if (page === 4) now += 86400000;
            ({ gm, reader } = tab());
            await gm.init([progress]);
            assert.equal(gm.hasReadError(progress), false);
        }
    }
    assert.deepEqual(failed, [2, 3, 4]);
    assert.equal(cleanupErrors, cleanupFails ? 3 : 0);
    if (!cleanupFails) for (const prefix of [pendingPrefix, reservationsPrefix]) {
        assert.deepEqual(JSON.parse(store.get(prefix + progress)).writes, [], '回读抛错后不应占用任何槽位');
    }
    const abandoned = JSON.parse(store.get(pendingPrefix + progress)).writes;
    if (refresh) assert.deepEqual(abandoned.map(item => item.reserved), [2, 3, 4]);
    for (const page of [5, 6, 7]) {
        const previous = snapshot(store, progress);
        assert.equal(await save(page), true);
        const head = snapshot(store, progress);
        assert.equal(JSON.parse(head.value)[11].page, page);
        assert.equal(store.get(progress), head.value);
        assert.deepEqual(JSON.parse(store.get(commitKeys(progress)[previous.seq % 4])), previous);
        for (const prefix of [pendingPrefix, reservationsPrefix]) {
            assert.deepEqual(JSON.parse(store.get(prefix + progress)).writes.map(item => item.id), [head.id]);
        }
    }
    if (refresh) assert.deepEqual(abandoned.map(item => item.at), [1002, 1003, 1004]);
    // 最后一次保存与删除同毫秒，墓碑必须比该版本晚一刻。
    assert.equal((await reader.erase([11])).get(11), now + 1);
    assert.equal(await gm.flush(), true);
    assert.equal(reader.get(11), null);
    assert.deepEqual(JSON.parse(store.get(progress)), { 11: { deletedAt: now + 1 } });
    assert.equal(snapshot(store, progress).value, store.get(progress));
}

for (const web of [false, true]) {
    await checkFiveTimes(`${web ? 'Web Locks' : '无锁'} 连续三次主键成功、回读抛错`,
        () => failedReadbacks(web), '第 5/6/7 页及删除均成功');
    await checkFiveTimes(`${web ? 'Web Locks' : '无锁'} 回读及预留清理同时失败`,
        () => failedReadbacks(web, true), '恢复后第 5/6/7 页及删除均成功');
    await checkFiveTimes(`${web ? 'Web Locks' : '无锁'} 回读及清理双失败后逐页刷新，推进 24 小时`,
        () => failedReadbacks(web, true, true), '回收失联预留，第 5/6/7 页及删除均成功');
}

// 较长写超时按六倍计算。Web Locks 页也要避让另一个管理器仍持有的对应租约。
{
    const race = storageRace(true, progress, false);
    const { store, tab } = race;
    const { gm } = tab();
    await gm.init([], 2500, 20000);
    assert.ok(await gm.setValue(progress, 'initial'));
    const owner = 'active';
    const writes = [2, 3, 4].map(reserved => ({ id: 'held-' + reserved, seq: 1, reserved, owner, at: race.now }));
    for (const prefix of [pendingPrefix, reservationsPrefix]) {
        store.set(prefix + progress, JSON.stringify({ rev: 2, writes }));
    }
    race.tick(120000);
    assert.equal(await gm.setValue(progress, 'early'), false, '刚好到达 TTL 仍应避让');
    assert.equal(await gm.flush(), false);
    race.tick();
    store.set(lockPrefix + progress, { owner, exp: race.now + 1 });
    assert.equal(await gm.setValue(progress, 'busy'), false, '对应租约仍有效时不得回收');
    assert.equal(await gm.flush(), false);
    assert.equal(store.get(progress), 'initial');
    race.tick();
    assert.ok(await gm.setValue(progress, 'recovered'));
    assert.ok(await gm.flush());
    assert.equal(snapshot(store, progress).seq, 6, '跨过失联序号，并避开最高提交所在的槽 1');
    assert.equal(store.get(progress), 'recovered');
    console.log('[PASS] BLOCK-01 六倍写超时边界、有效租约保护及过期接管');
}

await checkFiveTimes('Web Locks 主键及快照超时后明确拒写', async () => {
    const { store, tab, suspend } = progressRace(true);
    const a = tab();
    for (const target of [progress, commitKeys(progress)[1]]) {
        const stalled = await suspend(a, 2, key => key === target);
        const pending = () => JSON.parse(store.get(pendingPrefix + progress)).writes;
        assert.equal(pending().length, 1, '超时未决时必须保留预留');
        stalled.reject();
        await delay(0);
        assert.equal(await a.gm.flush(), true);
        assert.deepEqual(pending(), []);
    }
}, '未决时保留，拒写后释放');

async function latePendingProgress(frozen) {
    const race = progressRace(true);
    const { store, tab, suspend, landed } = race;
    const a = tab(), b = tab(), c = tab();
    const pending = pendingPrefix + progress;
    const finish = frozen ? Promise.withResolvers() : null;
    const old = await suspend(a, 2, key => key === pending, finish);
    assert.equal(store.has(progress), false);
    c.reader.set(11, { page: 3, total: 9, updatedAt: race.now });
    assert.equal(await c.gm.flush(), true);
    assert.equal(snapshot(store, progress).seq, 1);
    assert.equal(JSON.parse(store.get(progress))[11].page, 3);
    const commit = await suspend(b, 4, key => commitKeys(progress).includes(key));
    const delayed = JSON.parse(commit.value);
    assert.equal(delayed.seq, 2);
    assert.equal(commit.key, commitKeys(progress)[2]);
    assert.equal(JSON.parse(delayed.value)[11].page, 4);
    assert.equal(delayed.value, store.get(progress));
    assert.ok(JSON.parse(store.get(pending)).writes.some(item => item.id === delayed.id));
    old.release();
    await Promise.resolve();
    assert.equal(store.get(pending), old.value, 'A 的旧登记已覆盖 B 的预留');
    if (!frozen) {
        await delay(0);
        assert.equal(await a.gm.flush(), true);
        assert.deepEqual(JSON.parse(store.get(pending)).writes.map(item => item.id), [delayed.id],
            'A 迟到后的锁内补偿必须恢复 B 的在途预留');
    }
    assert.equal((await c.reader.erase([11])).get(11), race.now);
    assert.equal(await c.gm.flush(), true);
    const tombstone = snapshot(store, progress);
    assert.deepEqual(JSON.parse(tombstone.value), { 11: { deletedAt: race.now } });
    commit.release();
    await Promise.resolve();
    assert.deepEqual(landed, [pending, commit.key]);
    assert.equal(store.get(commit.key), commit.value);
    const afterLanding = snapshot(store, progress);
    finish?.resolve();
    await delay(0);
    assert.deepEqual(await Promise.all([a.gm.flush(), b.gm.flush()]), [true, true]);
    const fresh = tab();
    await fresh.gm.init([progress]);
    assert.equal(fresh.gm.hasReadError(progress), false);
    assert.equal(fresh.reader.get(11), null);
    assert.equal(await fresh.gm.flush(), true);
    assert.ok(tombstone.seq > delayed.seq);
    assert.notEqual(commitKeys(progress)[tombstone.seq % 4], commit.key);
    assert.deepEqual(afterLanding, tombstone, 'B 落盘瞬间也不能覆盖删除提交');
    assert.deepEqual(snapshot(store, progress), tombstone);
    assert.equal(store.get(progress), tombstone.value);
    assert.equal(fresh.gm.getValue(progress), tombstone.value);
}

for (const frozen of [false, true]) {
    await checkFiveTimes('Web Locks 迟到 pending 覆写 → 删除 → 迟到快照' + (frozen ? '（A 回调冻结）' : ''),
        () => latePendingProgress(frozen), '墓碑保留，新页读回 null', 'BLOCK-02');
}

async function clearStoredSecrets(sync, web) {
    const store = new Map([[layout, true]]);
    const get = key => structuredClone(store.get(key));
    const set = (key, value) => { store.set(key, structuredClone(value)); };
    const remove = key => { store.delete(key); };
    const { gm, Config } = sandbox({
        navigator: web ? { locks: { request: (_, run) => run() } } : {},
        ...sync ? { GM_getValue: get, GM_setValue: set, GM_deleteValue: remove }
            : { GM: { getValue: async k => get(k), setValue: async (k, v) => set(k, v),
                deleteValue: async k => remove(k) } }
    });
    await gm.init();
    Config.load();
    const secret = 'synthetic-only-round-6';
    function seedHistory(key) {
        // 模拟旧版本留下的四个快照和租约内联记录。清理不能只覆盖下一个槽。
        const value = store.get(key);
        assert.ok(JSON.stringify(value).includes(secret));
        const commit = { id: 'old', seq: 8, value };
        for (const [i, name] of commitKeys(key).entries()) {
            set(name, JSON.stringify({ id: 'old-' + i, seq: 4 + i, value }));
        }
        const pending = { writes: [], value };
        set(pendingPrefix + key, JSON.stringify(pending));
        set(reservationsPrefix + key, JSON.stringify({ rev: 1, ...pending }));
        set(lockPrefix + key, { owner: null, exp: 0, journal: { commit, pending } });
    }
    function secretKeys() {
        return [...store].filter(([, value]) => JSON.stringify(value)?.includes(secret)).map(([name]) => name);
    }
    assert.ok(await Config.set('apiKey', secret));
    assert.equal(Config.get('apiKey'), secret);
    assert.deepEqual(secretKeys(), [credentials], '保存凭据时只允许主键包含原值');
    seedHistory(credentials);
    assert.ok(await Config.set('apiKey', ''));
    assert.equal(await gm.flush(), true);
    assert.equal(Config.get('apiKey'), '');
    assert.equal(JSON.parse(gm.getValue(credentials)).apiKey, '');
    assert.equal(JSON.parse(store.get(credentials)).apiKey, '');
    assert.deepEqual(secretKeys(), [], '清空凭据后主键、四槽、pending 和租约均不得残留原值');
    assert.ok([...transactionKeys(credentials), lockPrefix + credentials].every(name => !store.has(name)));
    // 删除可能先清掉缓存，随后排队中的保存才完成，不能再次把原值留在缓存中。
    const queued = gm.updateValue(credentials, () => JSON.stringify({ apiKey: secret }), { optimistic: true });
    const erased = gm.deleteValue(credentials);
    assert.deepEqual(await Promise.all([queued, erased, gm.flush()]), [true, true, true]);
    assert.equal(gm.getValue(credentials), undefined);
    assert.equal(store.has(credentials), false);
    assert.deepEqual(secretKeys(), []);
    const replacement = JSON.stringify({ apiKey: 'synthetic-replacement' });
    const replace = [gm.updateValue(credentials, () => secret), gm.deleteValue(credentials),
        gm.setValue(credentials, replacement), gm.flush()];
    assert.deepEqual(await Promise.all(replace), [true, true, true, true]);
    assert.equal(gm.getValue(credentials), replacement);
    assert.equal(store.get(credentials), replacement);
    assert.ok(await gm.setValue(credentials, ''));
    assert.equal(gm.getValue(credentials), '');
    assert.equal(store.get(credentials), '');
    assert.deepEqual(secretKeys(), []);
    for (const key of [legacyKey, 'arbitrary']) {
        for (let i = 0; i < 4; i++) assert.ok(await gm.setValue(key, secret + i));
        if (key === legacyKey) assert.deepEqual(secretKeys(), [key], '凭据不应保留历史副本');
        seedHistory(key);
        assert.ok(await gm.deleteValue(key));
        assert.equal(await gm.flush(), true);
        assert.equal(store.has(key), false);
        assert.equal(gm.getValue(key), undefined);
        assert.equal(await gm.getValueAsync(key), undefined);
        assert.deepEqual(secretKeys(), [], '删除任意键后全存储均不得残留原值');
    }
}

for (const sync of [false, true]) for (const web of [false, true]) {
    await checkFiveTimes(`${sync ? 'GM' : 'GM4'} ${web ? 'Web Locks' : '无锁'} 清空凭据及删除任意键`,
        () => clearStoredSecrets(sync, web), '全存储零残留', '隐私');
}

// Round 7：A 的第二次主键写超时并释放锁，B 成功后旧值才真正落盘。
async function lateCredentials(web, action, config) {
    const { store, tab, suspend, landed } = storageRace(web, credentials, true);
    const old = 'old-cred', replacement = 'new-cred';
    store.set(layout, true);
    const open = async () => {
        const page = tab();
        await page.gm.init(); // 使用默认 10 秒写超时。
        if (config) page.Config.load();
        return page;
    };
    const save = (page, value) => config ? page.Config.set('apiKey', value) : page.gm.setValue(credentials, value);
    const apiKey = raw => config && raw !== undefined ? JSON.parse(raw).apiKey : raw;
    const version = () => JSON.parse(store.get(credentialVersionPrefix + credentials));
    const a = await open();
    assert.ok(await save(a, old));
    assert.ok(await a.gm.flush());
    assert.equal(apiKey(store.get(credentials)), old);
    const initial = version();
    const pending = await suspend(a, () => save(a, old), key => key === credentials);
    assert.equal(apiKey(pending.value), old);
    const b = await open();
    const expected = action === '替换' ? replacement : action === '清空' ? '' : undefined;
    assert.ok(await (action === '删除' ? b.gm.deleteValue(credentials) : save(b, expected)));
    assert.ok(await b.gm.flush());
    const committed = store.get(credentials);
    assert.equal(apiKey(committed), expected);
    assert.equal(b.gm.getValue(credentials), committed);
    const latest = version();
    assert.ok(latest.seq > initial.seq);
    if (action === '替换') assert.equal(latest.value, committed);
    else assert.equal(latest.deleted, true);
    const clean = () => assert.deepEqual([...store].filter(entry => JSON.stringify(entry).includes(old))
        .map(([key]) => key), [], '主键及所有辅助键均不得残留旧凭据');
    clean();
    pending.release();
    await Promise.resolve();
    assert.deepEqual(landed, [credentials]);
    assert.equal(store.get(credentials), pending.value, '确认迟写确实覆盖了 B 的主键');
    await delay(0);
    assert.deepEqual(await Promise.all([a.gm.flush(), b.gm.flush()]), [true, true]);
    clean();
    const actual = store.get(credentials);
    if (action === '清空') assert.ok(actual === undefined || apiKey(actual) === '');
    else assert.equal(actual, committed);
    if (action === '删除') assert.equal(store.has(credentials), false);
    assert.equal(version().seq, latest.seq);
    assert.equal(Object.hasOwn(version(), 'value'), false, '补偿后不再保留明文副本');
    assertCredentialRetired(store, old, replacement);
    assert.equal(a.gm.getValue(credentials), actual, '超时页的缓存必须同步补偿');
    const fresh = await open();
    assert.equal(fresh.gm.hasReadError(credentials), false);
    assert.equal(fresh.gm.getValue(credentials), actual);
    assert.equal(await fresh.gm.getValueAsync(credentials), actual);
    assert.ok(await fresh.gm.flush());
    if (config) for (const page of [a, b, fresh]) assert.equal(page.Config.get('apiKey'), expected ?? '');
    clean();
}

for (const web of [false, true]) for (const action of ['清空', '删除', '替换']) {
    for (const config of [false, true]) {
        await checkFiveTimes(`${web ? 'Web Locks' : '无锁'} ${config ? 'Config' : 'GM4'} 凭据主键超时后${action}，再放行旧写`,
            () => lateCredentials(web, action, config), '新页读回正确，旧凭据零残留', '隐私');
    }
}

function assertCredentialRetired(store, ...secrets) {
    const head = JSON.parse(store.get(versionKey));
    assert.deepEqual(head.pending ?? [], [], '已经结束的写入必须退登记');
    assert.equal(Object.hasOwn(head, 'ids'), false);
    assert.deepEqual(JSON.parse(store.get(confirmedVersion)), head, '两个版本记录必须收敛');
    assert.equal(Object.hasOwn(head, 'value'), false, '无在途写时不能保留恢复值');
    for (const secret of secrets) {
        const copies = [...store].filter(([key, value]) => key !== credentials && JSON.stringify(value)?.includes(secret));
        assert.deepEqual(copies.map(([key]) => key), [], '所有辅助键均不得留有凭据明文');
    }
}

// 610ms 时租约已过期，10s 写超时和 2.5s 读超时均未触发。回读返回挂起前的旧快照。
async function earlyLeaseTakeoverCredentials(action, config, phase) {
    const { store, tab, suspend, landed, writes } = storageRace(false, credentials, false);
    const old = 'old-cred-early', replacement = 'new-cred-early';
    store.set(layout, true);
    const open = async () => {
        const page = tab();
        await page.gm.init();
        if (config) page.Config.load();
        return page;
    };
    const save = (page, value) => config ? page.Config.set('apiKey', value) : page.gm.setValue(credentials, value);
    const apiKey = raw => config && raw !== undefined ? JSON.parse(raw).apiKey : raw;
    const version = () => JSON.parse(store.get(versionKey));
    const a = await open();
    assert.ok(await save(a, old));
    assert.ok(await a.gm.flush());
    assert.equal(version().seq, 1);
    const gates = {
        '预登记': (key, raw) => key === versionKey && JSON.parse(raw).pending?.includes(2),
        '预登记确认': (key, raw) => key === confirmedVersion && JSON.parse(raw).pending?.includes(2),
        '主键': key => key === credentials,
        '版本提交': (key, raw) => key === versionKey && JSON.parse(raw).seq === 2,
        '版本确认': (key, raw) => key === confirmedVersion && JSON.parse(raw).seq === 2,
        '写后回读': { read: key => key === credentials && writes.length === 2 }
    };
    const pending = await suspend(a, () => save(a, old), gates[phase]);
    if (pending.key === credentials) assert.equal(apiKey(pending.value), old);
    assert.equal(writes.length, ['预登记', '预登记确认', '主键'].includes(phase) ? 1 : 2);
    const b = await open();
    const expected = action === '替换' ? replacement : action === '清空' ? '' : undefined;
    assert.ok(await (action === '删除' ? b.gm.deleteValue(credentials) : save(b, expected)));
    assert.ok(await b.gm.flush());
    const committed = store.get(credentials);
    assert.equal(apiKey(committed), expected);
    const latest = version();
    if (action !== '替换') assert.equal(latest.deleted, true);
    else if (phase === '主键') assert.equal(latest.value, committed);
    const clean = () => assert.deepEqual([...store].filter(entry => JSON.stringify(entry).includes(old))
        .map(([key]) => key), [], '主键及所有辅助键均不得残留旧凭据');
    clean();
    const beforeRelease = writes.length;
    pending.release();
    const results = await Promise.all([pending.result, pending.flushed]);
    await delay(0);
    assert.deepEqual(await Promise.all([a.gm.flush(), b.gm.flush()]), [true, true]);
    assert.deepEqual(landed, phase === '写后回读' ? [] : [pending.key]);
    assert.deepEqual(writes.slice(beforeRelease).map(apiKey).filter(value => value === old),
        phase === '主键' ? [old] : [], '只允许已发出的主键写落盘，绝不允许重放');
    assert.deepEqual(results, [false, false], '失去租约的旧操作及其 flush 必须报告失败');
    clean();
    const actual = store.get(credentials);
    if (action === '清空') assert.ok(actual === undefined || apiKey(actual) === '');
    else assert.equal(actual, committed);
    if (action === '删除') assert.equal(store.has(credentials), false);
    assert.equal(version().seq, latest.seq, '放行旧操作不能回退或重提新版本');
    if (action !== '替换') assert.equal(version().deleted, true);
    assertCredentialRetired(store, old, replacement);
    assert.equal(a.gm.getValue(credentials), actual, '失去租约的页面也必须读取接管后的状态');
    const fresh = await open();
    assert.equal(fresh.gm.getValue(credentials), actual);
    assert.equal(await fresh.gm.getValueAsync(credentials), actual);
    if (config) for (const page of [a, b, fresh]) assert.equal(page.Config.get('apiKey'), expected ?? '');
    clean();
}

for (const phase of ['主键', '预登记', '预登记确认', '版本提交', '版本确认', '写后回读']) {
    for (const action of ['清空', '删除', '替换']) for (const config of [false, true]) {
        await checkFiveTimes(`无锁 610ms 在${phase}时接管 ${config ? 'Config' : 'GM4'} 凭据${action}`,
            () => earlyLeaseTakeoverCredentials(action, config, phase), '不重放，辅助键零明文', 'R8-BLOCK-02');
    }
}

// A 的主键写占用 2，B 的版本写 3 带有待恢复的明文，C 删除并确认 4。
// 让 B 先落盘。在 B 收到回调之前或之后，A 的补偿都只能看到 C 的墓碑。
async function lateCredentialVersion(frozen, timeout) {
    const { store, tab, suspend, landed, writes } = storageRace(false, credentials, timeout);
    const a = tab(), b = tab(), c = tab();
    const old = 'synthetic-stalled-primary', removed = 'synthetic-deleted-version';
    const version = () => JSON.parse(store.get(versionKey));
    assert.ok(await a.gm.setValue(credentials, old));
    assert.ok(await a.gm.flush());
    const primary = await suspend(a, () => a.gm.setValue(credentials, old), key => key === credentials);
    const finish = frozen ? Promise.withResolvers() : null;
    const stale = await suspend(b, () => b.gm.setValue(credentials, removed),
        (key, value) => key === versionKey && JSON.parse(value).seq === 3, finish);
    assert.equal(JSON.parse(stale.value).value, removed);
    assert.equal(store.get(credentials), removed);
    assert.ok(await c.gm.deleteValue(credentials));
    assert.ok(await c.gm.flush());
    assert.equal(version().seq, 4);
    assert.equal(version().deleted, true);
    assert.equal(store.has(credentials), false);
    const start = writes.length;
    stale.release();
    await Promise.resolve();
    assert.deepEqual(landed, [versionKey]);
    if (!frozen) {
        await stale.flushed;
        await delay(0);
        await b.gm.flush();
    }
    primary.release();
    await primary.flushed;
    await delay(0);
    const repaired = await a.gm.flush();
    const during = version();
    finish?.resolve();
    await stale.flushed;
    await delay(0);
    assert.ok(repaired && await b.gm.flush());
    assert.deepEqual(landed, [versionKey, credentials]);
    assert.deepEqual(writes.slice(start), [old, undefined], '补偿不得写回已被删除的第 3 版，即使随后又删除');
    for (const head of [during, version()]) {
        assert.equal(head.seq, 4);
        assert.equal(head.deleted, true);
    }
    assert.equal(store.has(credentials), false);
    assertCredentialRetired(store, old, removed);
    const fresh = tab();
    await fresh.gm.init([credentials]);
    assert.equal(fresh.gm.getValue(credentials), undefined);
    assert.equal(await fresh.gm.getValueAsync(credentials), undefined);
}

for (const timeout of [false, true]) for (const frozen of [false, true]) {
    await checkFiveTimes(`${timeout ? '超时' : '610ms 接管'}版本 3 迟于删除 4 落盘${frozen ? '，冻结版本回调' : ''}`,
        () => lateCredentialVersion(frozen, timeout), '墓碑不回退，补偿不恢复已删除值', 'W8-A');
}

// 两笔版本写分别卡在不同的物理键，删除后一起落盘。两个回调均冻结，先让旧主键触发补偿。
for (const clear of [false, true]) {
    await checkFiveTimes(`两个版本键同时被迟写覆盖，${clear ? '清空' : '删除'}后先补偿主键`, async () => {
        const { store, tab, suspend, writes, landed } = storageRace(false, credentials, false);
        const [a, b, c, d] = [tab(), tab(), tab(), tab()];
        const first = 'synthetic-primary', second = 'synthetic-version', third = 'synthetic-confirmation';
        assert.ok(await a.gm.setValue(credentials, first));
        const primary = await suspend(a, () => a.gm.setValue(credentials, first), key => key === credentials);
        const finish = Promise.withResolvers();
        const version = await suspend(b, () => b.gm.setValue(credentials, second),
            (key, value) => key === versionKey && JSON.parse(value).seq === 3, finish);
        const confirmation = await suspend(c, () => c.gm.setValue(credentials, third),
            (key, value) => key === confirmedVersion && JSON.parse(value).seq === 4, finish);
        assert.ok(await (clear ? d.gm.setValue(credentials, '') : d.gm.deleteValue(credentials)));
        assert.ok(await d.gm.flush());
        const committed = JSON.parse(store.get(versionKey));
        assert.equal(committed.seq, 5);
        assert.equal(committed.deleted, true);
        const start = writes.length;
        version.release();
        confirmation.release();
        primary.release();
        await primary.flushed;
        await delay(0);
        const repaired = await a.gm.flush();
        finish.resolve();
        await Promise.all([version.flushed, confirmation.flushed]);
        await delay(0);
        assert.deepEqual(await Promise.all([b.gm.flush(), c.gm.flush()]), [true, true]);
        assert.ok(repaired);
        assert.deepEqual(landed, [versionKey, confirmedVersion, credentials]);
        assert.deepEqual(writes.slice(start), [first, undefined]);
        assert.equal(store.has(credentials), false);
        const head = JSON.parse(store.get(versionKey));
        assert.equal(head.seq, 5);
        assert.equal(head.deleted, true);
        assertCredentialRetired(store, first, second, third);
    }, '所有旧凭据均不得恢复', 'W8-A');
}

for (const web of [false, true]) {
    await checkFiveTimes(`${web ? 'Web Locks' : '无锁'} 凭据主键成功、回读抛错后再保存`, async () => {
        const store = new Map();
        const old = 'synthetic-readback-failed', replacement = 'synthetic-after-failure';
        let fail = false, failures = 0;
        const { gm } = sandbox({
            navigator: web ? { locks: { request: (_, run) => run() } } : {},
            GM: {
                getValue(key) {
                    if (key === credentials && fail) {
                        fail = false;
                        failures++;
                        throw Error('credential post-write read failed');
                    }
                    return Promise.resolve(structuredClone(store.get(key)));
                },
                async setValue(key, value) {
                    store.set(key, structuredClone(value));
                    if (key === credentials && value === old) fail = true;
                },
                async deleteValue(key) { store.delete(key); }
            }
        });
        assert.ok(await gm.setValue(credentials, 'initial'));
        assert.ok(await gm.flush());
        assert.equal(await gm.setValue(credentials, old), false);
        assert.equal(await gm.flush(), false);
        assert.equal(failures, 1);
        assert.equal(store.get(credentials), old);
        const afterError = JSON.parse(store.get(versionKey));
        assert.ok(await gm.setValue(credentials, replacement));
        assert.ok(await gm.flush());
        assert.equal(store.get(credentials), replacement);
        assertCredentialRetired(store, old, replacement);
        assert.deepEqual(afterError.pending ?? [], [], '异常返回前必须退登记');
    }, '清理在途记录，辅助键零明文', 'W8-A');
}

await checkFiveTimes('同步 GM 首次凭据主键写才返回 Promise，超时后另一页替换', async () => {
    const store = new Map(), resume = Promise.withResolvers();
    const old = 'synthetic-mixed-old', replacement = 'synthetic-mixed-new';
    const sync = {
        GM_getValue: key => structuredClone(store.get(key)),
        GM_setValue(key, value) {
            if (key === credentials && value === old) return resume.promise.then(() => store.set(key, value));
            store.set(key, structuredClone(value));
        },
        GM_deleteValue(key) { store.delete(key); }
    };
    const { gm } = sandbox(sync), other = sandbox(sync).gm;
    await gm.init([], 2500, 40);
    assert.equal(gm.capabilities.storage, 'sync');
    assert.equal(await gm.setValue(credentials, old), false);
    assert.equal(await gm.flush(), false);
    assert.equal(gm.capabilities.storage, 'async');
    assert.equal(other.setValue(credentials, replacement), true, '同步 GM 仍须同步返回');
    resume.resolve();
    await delay(0);
    assert.ok(await gm.flush());
    assert.equal(store.get(credentials), replacement);
    assert.equal(gm.getValue(credentials), replacement);
    assertCredentialRetired(store, old, replacement);
}, '迟写补偿后保留新值，辅助键零明文', 'W8-A');

// 同步 GM 也可能只对个别调用返回 Promise。后续同步抛错时，仍须等待先前的删除结束。
{
    const key = 'mixed-history', [first, second, third] = commitKeys(key);
    const delayed = Promise.withResolvers(), unhandled = [], visited = [];
    const record = reason => unhandled.push(reason);
    process.on('unhandledRejection', record);
    try {
        const { gm } = sandbox({
            GM_getValue(name) {
                visited.push(name);
                if (name === second) throw Error('sync history read failure');
                if (name === first) return 'snapshot';
            },
            GM_deleteValue(name) {
                if (name === first) return delayed.promise;
            }
        });
        const removal = gm.deleteValue(key);
        let finished = false;
        const flushed = gm.flush().then(ok => { finished = true; return ok; });
        await delay(0);
        const settledEarly = finished;
        delayed.reject(Error('async history deletion failure'));
        assert.deepEqual(await Promise.all([removal, flushed]), [false, false]);
        await delay(0);
        assert.deepEqual(unhandled, [], '同步异常不得使先启动的异步删除脱离 allSettled');
        assert.equal(settledEarly, false);
        assert.ok(visited.includes(second) && visited.includes(third));
        console.log('[PASS] W8-A clearHistory 中途同步抛错仍等待异步删除，零 unhandledRejection');
    } finally {
        process.off('unhandledRejection', record);
    }
}

await checkFiveTimes('Web Locks 删除后旧快照才落盘', async () => {
    const { store, tab, suspend } = progressRace(true);
    const a = tab(), b = tab();
    const old = await suspend(a, 4, key => commitKeys(progress).includes(key));
    assert.ok(await b.gm.deleteValue(progress));
    const tombstone = snapshot(store, progress);
    assert.equal(tombstone.deleted, true);
    old.release();
    await Promise.resolve();
    assert.equal(store.get(old.key), old.value);
    await delay(0);
    assert.equal(await a.gm.flush(), true);
    assert.equal(store.has(progress), false);
    assert.equal(store.has(old.key), false);
    assert.deepEqual(snapshot(store, progress), tombstone);
}, '回收迟到副本并保留无值墓碑', '隐私');

// 单槽旧版的 seq 可以任意取值。下一序号恰好指向旧槽时，必须避开仍在使用的槽 0。
{
    const key = 'ring', slots = commitKeys(key);
    const legacy = JSON.stringify({ seq: 7, id: 'legacy', value: 7 });
    const store = new Map([[key, 7], [slots[0], legacy]]);
    const reads = [], writes = [];
    let active = 0, peak = 0, unreadable = false;
    const { gm } = sandbox({ GM: {
        async getValue(name) {
            if (slots.includes(name)) {
                reads.push(name);
                peak = Math.max(peak, ++active);
                await Promise.resolve();
                active--;
                if (unreadable && name === slots[2]) throw Error('read failed');
            }
            return structuredClone(store.get(name));
        },
        async setValue(name, value) {
            if (name.startsWith(commitPrefix)) writes.push(name);
            store.set(name, structuredClone(value));
        }
    } });
    await gm.init([key]);
    assert.equal(gm.getValue(key), 7);
    assert.deepEqual(reads, slots);
    assert.equal(peak, 4, '四槽必须同一轮发起读取');
    for (let seq = 9; seq <= 16; seq++) {
        assert.equal(await gm.setValue(key, seq), true);
        assert.equal(writes.at(-1), slots[seq % 4]);
        assert.equal(snapshot(store, key).seq, seq);
        assert.equal(snapshot(store, key).value, seq);
        if (seq < 12) assert.equal(store.get(slots[0]), legacy);
    }
    assert.deepEqual(writes, [...slots.slice(1), slots[0], ...slots.slice(1), slots[0]]);
    assert.equal(await gm.flush(), true);
    unreadable = true;
    assert.equal(await gm.updateValue(key, () => 17), false);
    assert.equal(await gm.flush(), false);
    assert.equal(store.get(key), 16, '缺少任一槽的读取结果时不能盲写');
    unreadable = false;

    // 最新槽和三笔未完成的快照都不能覆盖。旧快照实际落盘后，即使回调未返回也可回收。
    const pending = [1, 2, 3].map(slot => ({ id: 'pending-' + slot, seq: 16, reserved: 16 + slot }));
    store.set(pendingPrefix + key, JSON.stringify({ writes: pending }));
    assert.equal(await gm.updateValue(key, () => 17), false);
    assert.equal(await gm.flush(), false);
    assert.equal(store.get(key), 16, '没有安全槽时不得先改主键');
    for (const { id, reserved } of pending) {
        store.set(slots[reserved % 4], JSON.stringify({ id, seq: reserved, value: 16 }));
    }
    assert.equal(await gm.updateValue(key, n => n + 1), true);
    assert.equal(snapshot(store, key).seq, 20);
    assert.equal(store.get(key), 17);
    assert.equal(JSON.parse(store.get(pendingPrefix + key)).writes.length, 1);

    store.set(slots[1], '{');
    store.set(slots[2], JSON.stringify({ seq: 99 }));
    assert.equal(await gm.updateValue(key, n => n + 1), true);
    assert.equal(JSON.parse(store.get(slots[1])).seq, 21, '忽略损坏的槽，沿用最高有效序号');
    assert.equal(store.get(key), 18);
    assert.equal(await gm.flush(), true);
    console.log('[PASS] GM4 旧单槽兼容、四槽并行读取与轮转、满槽保护和回收、读取失败及坏记录隔离');
}

// A 写完主键后仍无响应，不能指望原页的 Promise 回调来完成修复。
for (const inline of [false, true]) {
    const store = new Map();
    const start = Promise.withResolvers(), resume = Promise.withResolvers();
    const landed = Promise.withResolvers(), finish = Promise.withResolvers();
    let now = 1000;
    const page = pause => sandbox({
        Date: class extends Date { static now() { return now; } },
        GM: {
            getValue: async key => structuredClone(store.get(key)),
            async setValue(key, value) {
                if (inline && key !== progress && key !== lockPrefix + progress) return false;
                if (pause && key === progress) {
                    start.resolve();
                    await resume.promise;
                    store.set(key, value);
                    landed.resolve();
                    await finish.promise;
                } else store.set(key, structuredClone(value));
            }
        }
    });
    const a = page(true), b = page(false);
    a.reader.set(11, { page: 3, updatedAt: now });
    await start.promise;
    now += 120000;
    await b.reader.erase([11]);
    const committed = store.get(progress);
    if (inline) {
        const lease = store.get(lockPrefix + progress);
        assert.equal(lease.owner, null);
        assert.equal(lease.exp, 0);
        assert.equal(lease.journal.commit.value, committed);
        assert(!commitKeys(progress).some(name => store.has(name)));
    }
    resume.resolve();
    await landed.promise;
    assert.equal(JSON.parse(store.get(progress))[11].page, 3);
    const fresh = page(false);
    await fresh.gm.init([progress]);
    assert.equal(fresh.reader.get(11), null);
    assert.ok(await fresh.gm.flush());
    assert.equal(store.get(progress), committed, '原页仍冻结时，新页已恢复墓碑');
    finish.resolve();
    assert.ok(await a.gm.flush());
    assert.equal(store.get(progress), committed);
    console.log('[PASS] 迟写已落盘但原页仍冻结，新页首次读取即可恢复墓碑 / ' + (inline ? '租约槽' : '独立快照'));
}

// 挂起的是快照写入本身。B 的主键比迟到的 A 快照新，不能把它误判成旧主键。
{
    const store = new Map();
    const resume = Promise.withResolvers(), landed = Promise.withResolvers(), finish = Promise.withResolvers();
    let tail = Promise.resolve(), now = 1000;
    const locks = { request(name, run) {
        const task = tail.then(run);
        tail = task.catch(() => {});
        return task;
    } };
    const page = pause => sandbox({
        Date: class extends Date { static now() { return now; } },
        navigator: { locks },
        GM: {
            getValue: async key => structuredClone(store.get(key)),
            async setValue(key, value) {
                if (pause && commitKeys(progress).includes(key)) {
                    await resume.promise;
                    store.set(key, value);
                    landed.resolve();
                    await finish.promise;
                } else store.set(key, value);
            }
        }
    });
    const a = page(true), b = page(false);
    await a.gm.init([], 2500, 40);
    a.reader.set(11, { page: 3, updatedAt: now });
    assert.equal(await a.gm.flush(), false);
    assert.equal(JSON.parse(store.get(progress))[11].page, 3);
    now++;
    await b.reader.erase([11]);
    const committed = store.get(progress);
    assert.deepEqual(JSON.parse(committed), { 11: { deletedAt: now } });
    resume.resolve();
    await landed.promise;
    const late = JSON.parse(store.get(commitKeys(progress)[1]));
    assert.equal(JSON.parse(late.value)[11].page, 3);
    assert.equal(snapshot(store, progress).value, committed, '旧快照落盘后，新快照仍在独立槽内');
    const fresh = page(false);
    await fresh.gm.init([progress]);
    assert.equal(fresh.reader.get(11), null, '较旧的提交快照不能使墓碑复活');
    assert.ok(await fresh.gm.flush());
    assert.equal(snapshot(store, progress).value, committed);
    finish.resolve();
    await delay(0);
    assert.ok(await a.gm.flush());
    assert.equal(store.get(progress), committed);
    assert.equal(snapshot(store, progress).value, committed);
    console.log('[PASS] Web Locks 旧提交快照超时迟到，新页保留较新的主键和快照');
}

for (const remove of [true, false]) {
    const store = new Map([['generic', 'original']]);
    const resume = Promise.withResolvers();
    let tail = Promise.resolve();
    const locks = { request(name, run) {
        assert.equal(name, 'nh-pro:generic');
        const task = tail.then(run);
        tail = task.catch(() => {});
        return task;
    } };
    const page = pause => sandbox({ navigator: { locks }, GM: {
        getValue: async key => structuredClone(store.get(key)),
        async setValue(key, value) {
            if (pause && key === 'generic') await resume.promise;
            store.set(key, structuredClone(value));
        },
        async deleteValue(key) {
            if (pause && key === 'generic') await resume.promise;
            store.delete(key);
        }
    } }).gm;
    const a = page(true), b = page(false);
    await a.init([], 2500, 40);
    assert.equal(await (remove ? a.setValue('generic', 'late') : a.deleteValue('generic')), false);
    assert.equal(await a.flush(), false);
    const latest = remove ? undefined : { ok: false, items: [null, 0] };
    assert.ok(await (remove ? b.deleteValue('generic') : b.updateValue('generic', () => latest)));
    const head = snapshot(store, 'generic');
    assert.equal(!!head.deleted, remove);
    assert.deepEqual(head.value, latest);
    resume.resolve();
    await delay(0);
    assert.ok(await a.flush());
    assert.equal(store.has('generic'), !remove);
    assert.deepEqual(store.get('generic'), latest);
    assert.deepEqual(structuredClone(a.getValue('generic')), latest);
    console.log('[PASS] Web Locks 跨页恢复任意键 / ' + (remove ? '迟写不能撤销删除' : '迟到删除不能清空新对象'));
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
    assert.deepEqual(reads.slice(7).map(([key]) => key).sort(), [
        ...[settings, layout, progress].flatMap(commitKeys),
        ...[settings, layout, progress].map(key => lockPrefix + key)
    ].sort(), '凭据只读主键，其他预读键四槽各查一次，已有业务值且缺少独立快照时检查租约槽');
    assert.ok(await gm.flush());
    assert.deepEqual(writes.map(([key]) => key).filter(businessKey), [legacyKey, settings]);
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
    assert.deepEqual(writes.filter(([key]) => businessKey(key)), [['tag_db']]);
    assert.equal(snapshot(store, 'tag_db').deleted, true);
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
        if (commitKeys(layout).includes(key) || key === lockPrefix + layout) return undefined;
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
        const key = [progress, libraryKey].find(name => transactionKeys(name).includes(k));
        assert(held.has('nh-pro:' + (key ?? k)));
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
    for (const key of [progress, libraryKey]) {
        assert.equal(snapshot(store, key).seq, 2);
        assert.equal(snapshot(store, key).value, store.get(key));
    }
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
        : { GM: singleKeyGM({ getValue: get, setValue: set }) });
    assert.ok(await gm.updateValue('unwatched', input => JSON.stringify({ ...JSON.parse(input), c: 4 })));
    assert.deepEqual(JSON.parse(raw), { a: 2, b: 3, c: 4 });
    assert(reads >= 2);
    console.log('[PASS] 无锁未监听键基于第二次快照重放变更 / ' + (sync ? 'GM' : 'GM4'));
}

for (const remoteLast of [false, true]) {
    const events = eventHub();
    const old = '{"11":{"page":3,"total":9}}';
    let raw = old;
    const { gm, reader } = sandbox({ GM: singleKeyGM({
        addValueChangeListener: events.on,
        getValue: async () => raw,
        async setValue(key, next) {
            // 监听先到、写入随后完成，或另一标签在本页落盘之后又追加了一本。
            raw = remoteLast ? JSON.stringify({ ...JSON.parse(next), 33: { page: 5 } }) : old;
            await events.emit(key, key, null, raw, true);
            if (!remoteLast) raw = next;
        }
    }) });
    await gm.init([progress]);
    reader.set(22, { page: 4 });
    assert.ok(await gm.flush());
    assert.equal(gm.getValue(progress), raw);
    assert.equal(reader.get(22).page, 4);
    assert.equal(reader.get(33)?.page, remoteLast ? 5 : undefined);
    console.log('[PASS] GM4 远端通知与写入交错后按持久化快照收敛 / ' + (remoteLast ? '远端最后写' : '本页最后写'));
}

await checkFiveTimes('无锁同步 GM 连续 100 次读改写均同步返回', async () => {
    let counter = 0, writes = 0, auxiliary = 0;
    const { gm } = sandbox({
        GM_getValue(key) { assert.equal(key, 'counter'); return counter; },
        GM_setValue(key, value) {
            if (key !== 'counter') auxiliary++;
            else { counter = value; writes++; }
        }
    });
    for (let i = 1; i <= 100; i++) {
        assert.equal(gm.updateValue('counter', value => value + 1), true);
        assert.equal(counter, i);
    }
    assert.equal(writes, 100);
    assert.equal(auxiliary, 0);
    assert.ok(await gm.flush());
}, '100 次业务写入，0 次辅助键写入');

{
    const store = new Map(), writes = [], owners = new Set();
    const name = lockPrefix + 'counter';
    const tab = () => sandbox({ GM: {
        getValue: async key => structuredClone(store.get(key)),
        async setValue(key, value) {
            if (key === name) {
                if (value !== 0) {
                    assert.ok(value.owner && value.exp > Date.now());
                    owners.add(value.owner);
                }
            } else if (transactionKeys('counter').includes(key)) {
                assert.ok(store.get(name)?.owner);
            } else {
                assert.equal(key, 'counter');
                assert.ok(store.get(name)?.owner);
                writes.push(value);
                await delay(5);
            }
            store.set(key, value);
        },
        deleteValue: async key => { store.delete(key); }
    } });
    const a = tab(), b = tab();
    const increment = ({ gm }) => gm.updateValue('counter', (n = 0) => n + 1);
    assert.deepEqual(await Promise.all([increment(a), increment(b)]), [true, true]);
    assert.equal(owners.size, 2);
    assert.deepEqual(writes, [1, 2]);
    assert.equal(store.get('counter'), 2);
    assert.equal(store.get(name), 0);
    const committed = snapshot(store, 'counter');
    assert.equal(committed.seq, 2);
    assert.equal(committed.value, 2);
    assert.equal(await a.gm.updateValue('counter', () => { throw Error('update failed'); }), false);
    assert.equal(store.get(name), 0, '业务异常后也要释放自己持有的租约');
    assert.deepEqual(snapshot(store, 'counter'), committed, '失败事务不能改动已提交快照');
    assert.equal(await a.gm.flush(), false);
    console.log('[PASS] 无 Web Locks 的 GM4 双页同时加一，租约回读、退避与异常释放，实际只写 1、2');
}

{
    const name = lockPrefix + 'abandoned';
    const store = new Map([[name, { owner: 'gone', exp: 1 }]]);
    const { gm } = sandbox({ GM: {
        getValue: async key => store.get(key),
        setValue: async (key, value) => store.set(key, value),
        deleteValue: async key => { store.delete(key); }
    } });
    assert.ok(await gm.updateValue('abandoned', () => 'current'));
    assert.equal(store.get('abandoned'), 'current');
    assert.equal(store.get(name), 0);
    assert.equal(snapshot(store, 'abandoned').value, 'current');
    console.log('[PASS] GM4 接管长期失联的租约后释放占用，保留独立提交快照');
}

// 没有 Web Locks 和变更通知。A 交出 setValue 后挂起，直到 B 确认提交才让旧值真正落盘。
for (const scenario of ['append', 'erase', 'timeout-erase']) {
    const key = scenario === 'append' ? 'ids' : progress;
    const store = new Map();
    const started = Promise.withResolvers(), resume = Promise.withResolvers();
    const writes = [];
    let now = 1000;
    const tab = name => sandbox({
        Date: class extends Date { static now() { return now; } },
        GM: {
            getValue: async k => structuredClone(store.get(k)),
            deleteValue: async k => { store.delete(k); },
            async setValue(k, value) {
                if (k === key) {
                    if (name === 'A' && !writes.length) {
                        started.resolve();
                        await resume.promise;
                    }
                    writes.push([name, value]);
                }
                store.set(k, structuredClone(value));
            }
        }
    });
    const a = tab('A'), b = tab('B');
    const timeout = scenario === 'timeout-erase';
    await Promise.all([a.gm.init([key], 2500, timeout ? 40 : 1000), b.gm.init([key])]);
    const append = (page, id) => page.gm.updateValue(key, (ids = []) => [...new Set([...ids, id])].sort());
    if (scenario === 'append') append(a, 11);
    else a.reader.set(11, { page: 3, total: 9, updatedAt: now });
    const pending = a.gm.flush();
    await started.promise;
    const lease = store.get(lockPrefix + key);
    assert(lease?.owner && lease.exp > now);
    if (timeout) assert.equal(await pending, false);
    now++;
    const other = scenario === 'append' ? append(b, 22) : b.reader.erase([11]);
    await delay(0);
    if (!timeout) assert.deepEqual(writes, [], '租约有效时另一页须等待');
    now = lease.exp + 1; // 模拟后台页面冻结超过租期。
    assert.ok(await other);
    assert.ok(await b.gm.flush());
    const committed = store.get(key);
    assert.equal(writes[0][0], 'B');
    resume.resolve();
    if (!timeout) assert.ok(await pending);
    await delay(0);
    assert.ok(await a.gm.flush());
    if (scenario === 'append') {
        assert.deepEqual(committed, [22]);
        assert.deepEqual(store.get(key), [11, 22]);
    } else {
        assert(JSON.parse(committed)[11].deletedAt > 1000);
        assert.equal(store.get(key), committed, 'A 的旧进度不得覆盖 B 已提交的墓碑');
        assert.equal(a.reader.get(11), null);
    }
    assert.deepEqual(a.gm.getValue(key), store.get(key));
    await b.gm.refreshValues([key]);
    assert.deepEqual(b.gm.getValue(key), store.get(key));
    assert.equal(store.get(lockPrefix + key), 0, '回收完成后释放占用');
    assert.deepEqual(snapshot(store, key).value, store.get(key));
    console.log('[PASS] 无 Web Locks 双 GM4，A 挂起至 B 完成后再落盘 / '
        + (scenario === 'append' ? '[11, 22]' : timeout ? '写入超时后仍保留墓碑' : '过期租约仍保留墓碑'));
}

// 模拟两页只能读到各自的租约（管理器读延迟）。保留双写穿透互斥时的重放检查。
for (const separateTasks of [false, true]) for (const key of [progress, libraryKey]) {
    const store = new Map(), writes = [];
    const bothWriting = Promise.withResolvers();
    const tab = () => sandbox({ GM: singleKeyGM({
        getValue: async k => store.get(k),
        async setValue(k, next) {
            assert.equal(k, key);
            writes.push(next);
            if (writes.length === 2) bothWriting.resolve();
            await bothWriting.promise;
            if (separateTasks) await delay(0);
            store.set(k, next);
        }
    }) });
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
    const { library, gm } = sandbox({ GM: singleKeyGM({
        getValue: async () => raw,
        async setValue(_, next) {
            const state = JSON.parse(next);
            if (!writes++) state.entries[22] = { galleryId: '22', readLater: true, readLaterAt: 1 };
            raw = JSON.stringify(state);
        }
    }) });
    assert.equal(await library.toggleReadLater(11), true);
    assert.ok(await gm.flush());
    assert((await library.isReadLater(11)) && (await library.isReadLater(22)));
    assert.equal(writes, 1);
    console.log('[PASS] 远端已合并本页稍后阅读，重放不会再次反转标记');
}

{
    let value = 0, writes = 0;
    const { gm } = sandbox({ GM: singleKeyGM({
        getValue: async () => value,
        async setValue(_, next) { writes++; value = next + 1; }
    }) });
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
    const landed = [];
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
            if (key === 'slow') landed.push(next);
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
    assert.deepEqual(writes.filter(([key]) => businessKey(key)), [['slow', 1], ['fast', 3]]);
    assert.equal(flushed, false);
    assert.deepEqual(await Promise.all([slow, queued, fast, batch]), [false, true, true, false]);
    assert.equal(store.get('slow'), 2);
    assert.ok(await gm.flush());
    console.log('[PASS] 分键队列互不阻塞，挂起写入超时，同键继续执行，flush 等待并报告失败');
    pending.resolve();
    await delay(0);
    assert.ok(await gm.flush());
    assert.deepEqual(landed, [2, 1, 2]);
    assert.equal(store.get('slow'), 2);
    assert.equal(gm.getValue('slow'), 2);
    console.log('[PASS] GM4 超时迟写实际落盘 2 → 1 → 2，磁盘和内存均保留最新提交');
}

for (const action of ['reject', 'delete', 'remote']) {
    const store = new Map();
    const resume = Promise.withResolvers();
    const { gm } = sandbox({ GM: {
        getValue: async key => store.get(key),
        async setValue(key, value) {
            if (value === 1) await resume.promise;
            if (value === 3) return false;
            store.set(key, value);
            if (value === 1 && action === 'remote') store.set(key, 4);
        },
        deleteValue: async key => { store.delete(key); }
    } });
    await gm.init([], 2500, 30);
    const first = gm.setValue('x', 1);
    const next = gm.setValue('x', 2);
    assert.deepEqual(await Promise.all([first, next, gm.flush()]), [false, true, false]);
    if (action === 'reject') {
        assert.equal(await gm.setValue('x', 3), false);
        assert.equal(await gm.flush(), false);
    }
    if (action === 'delete') assert.ok(await gm.deleteValue('x'));
    resume.resolve();
    await delay(0);
    assert.ok(await gm.flush());
    const expected = { reject: 2, delete: undefined, remote: 4 }[action];
    assert.equal(store.get('x'), expected);
    assert.equal(gm.getValue('x'), expected);
    console.log('[PASS] GM4 超时迟写按成功提交和最终读值恢复 / ' + action);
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
    a.reader.set(11, { ...turned, updatedAt: deletedAt }, true);
    a.reader.set(ids[0], { ...turned, updatedAt: now }, true); // 仍有墓碑时，晚开的会话也不能覆盖。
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
    assert.deepEqual(writes.filter(businessKey), []);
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
