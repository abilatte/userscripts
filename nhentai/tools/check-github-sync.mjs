// 离线运行真实同步模块、GMCompat、各业务存储和备份。VM 不持有真实凭据或网络接口。
import assert from 'node:assert/strict';
import { setMaxListeners } from 'node:events';
import fs from 'node:fs';
import vm from 'node:vm';
import { setImmediate as drain } from 'node:timers/promises';

const read = path => fs.readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const source = name => read('src/modules/' + name + '.js');
const scripts = [...read('build-userscript.mjs').matchAll(/'src\/modules\/([\w-]+)\.js'/g)].map(m => m[1]);
assert.deepEqual(scripts.slice(-6), ['github-sync-data', 'github-sync-state', 'github-sync', 'list-tools', 'experience', 'bootstrap']);
const modules = new Set(['gm-compat', 'reader-policy', 'config-foundation', 'cdn-utils', 'tag-aliases',
    'settings-navbar', 'settings-modal', 'detail-blacklist', 'search-ui', 'gallery-runtime-bridge',
    'reader-progress', 'page-bookmarks', 'gallery-blocklist', 'blocklist-panel', ...scripts.slice(-6)]);
const compiled = scripts.filter(name => modules.has(name)).map(name => {
    let text = source(name);
    if (name === 'bootstrap') text = text.slice(text.indexOf('    const Bootstrap ='), text.indexOf('    async function main'));
    return new vm.Script(text, { filename: name + '.js' });
});
const expose = new vm.Script('({ gm: GMCompat, Config, sync: GitHubSync, state: GitHubSyncState, data: GitHubSyncData, '
    + 'blocks: GalleryBlocklist, progress: ReadingModeStorage, library: ReadingLibrary, marks: PageBookmarks, '
    + 'aliases: TagAliases, searches: SavedSearches, SettingsBackup, pickImportedSettings, SettingsUIDict, DEFAULT_CONFIG, '
    + 'setupGitHubSyncSettings, githubSyncScopes, githubSyncError, fetchNhentaiJson, Bootstrap })');

const TOKEN_KEY = 'nh_github_sync_token_v1';
const STATE_KEY = 'nh_github_sync_state_v1';
const TOKEN = 'fixture-only-opaque-bearer';
const OTHER = 'fixture-only-replacement';
const REPO = 'offline/synthetic';
const BLOCK = 'nhentai/blocklist.json', PROFILE = 'nhentai/profile.json';
const config = { enabled: true, repo: REPO, blocklistPath: BLOCK, profilePath: PROFILE, syncBlocklist: true };
const all = { ...config, syncReading: true, syncBookmarks: true, syncAliases: true, syncSavedSearches: true };
const profileOnly = { ...all, syncBlocklist: false };
const business = ['nh_blocked_galleries_v1', 'nh_reading_mode_progress_v1', 'nh_reading_library_v1',
    'nh_page_bookmarks_v1', 'nh_tag_aliases_v1', 'nh_saved_searches_v1'];
const copy = value => JSON.parse(JSON.stringify(value));
const equal = (actual, expected, message) => assert.deepEqual(copy(actual), expected, message);
const ok = result => assert.equal(result?.ok, true, JSON.stringify(result));
const error = (result, code) => {
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, code);
};
const block = (id, title = '星图 🚂', blockedAt = 10) => ({ id: String(id), title, blockedAt });
const search = query => ({ name: '搜索 ' + query, raw: query, query });
const bookmark = (pages, updatedAt) => ({ pages, updatedAt });
const summary = (galleryId, lastOpenedAt) => ({
    galleryId, title: '星图', total: 70, languageIds: ['1'], lastOpenedAt, readLater: true, readLaterAt: 8
});
const meta = () => ({ floor: 0 });
const emptyReading = () => ({ progress: { _meta: meta() }, library: { entries: {}, deleted: {}, _meta: meta() } });
const bookmarks = (items = {}) => ({ items, deleted: {}, _meta: meta(), removed: [] });
const items = (items = {}) => ({ items, removed: [] });
const profile = () => ({ app: 'nhentai-pro', kind: 'profile', schema: 1,
    reading: emptyReading(), bookmarks: bookmarks(), aliases: items(), savedSearches: items([]) });
const blockFile = (records = {}) => ({ app: 'nhentai-pro', kind: 'blocklist', schema: 1, blocklist: items(records) });
const range = (n, offset = 1) => Array.from({ length: n }, (_, i) => offset + i);
const b64 = text => Buffer.from(text).toString('base64');
const response = (status, body = {}, responseHeaders = '') => ({ status, responseText: JSON.stringify(body), responseHeaders });
const privateRepo = { private: true, full_name: REPO, id: 51, visibility: 'private' };

// 拦截器可暂停或替换单次响应。所有请求（包括非 GitHub 请求）只能到达这个内存服务。
function server() {
    let seq = 0;
    const files = new Map(), requests = [];
    function put(path, value) {
        const text = typeof value === 'string' ? value : JSON.stringify(value);
        files.set(path, { text, sha: 'sha-' + ++seq });
    }
    function answer(req) {
        if (req.repo) return response(200, privateRepo);
        if (req.blob) {
            const file = [...files.values()].find(file => file.sha === req.blob);
            return file ? response(200, { sha: file.sha, encoding: 'base64', content: b64(file.text) }) : response(404);
        }
        const file = files.get(req.path);
        if (req.method === 'PUT') {
            const body = JSON.parse(req.data);
            if (file?.sha !== body.sha) return response(409);
            put(req.path, Buffer.from(body.content, 'base64').toString('utf8'));
            return response(file ? 200 : 201, { content: { sha: files.get(req.path).sha } });
        }
        if (!file) return response(404);
        const etag = '"' + file.sha + '"';
        if (req.headers['If-None-Match'] === etag) return response(304);
        const size = Buffer.byteLength(file.text);
        const big = size > 1024 * 1024;
        return response(200, { type: 'file', sha: file.sha, size, encoding: big ? 'none' : 'base64',
            content: big ? '' : b64(file.text).replace(/.{60}/g, '$&\n') }, 'ETag: ' + etag + '\r\n');
    }
    const api = {
        files, requests, put, answer, json: path => JSON.parse(files.get(path).text),
        puts: () => requests.filter(r => r.method === 'PUT'),
        gets: path => requests.filter(r => r.path === path && r.method === 'GET'),
        xhr(options) {
            const url = new URL(options.url);
            const root = '/repos/' + REPO;
            const req = { ...options, repo: url.pathname === root,
                path: decodeURIComponent(url.pathname.slice((root + '/contents/').length)),
                blob: url.pathname.split('/git/blobs/')[1], aborted: false };
            requests.push(req);
            queueMicrotask(() => {
                assert.equal(url.origin, 'https://api.github.com');
                assert.ok(req.repo || url.pathname.startsWith(root + '/contents/') || req.blob);
                assert.ok(['GET', 'PUT'].includes(req.method));
                const result = api.intercept?.(req) ?? answer(req);
                if (result === 'hold') return;
                if (typeof result === 'string') req[result]({ message: 'synthetic error' });
                else {
                    req.status = result.status;
                    req.onload(result);
                }
            });
            return { abort() { req.aborted = true; req.onabort(); } };
        }
    };
    return api;
}

function clock() {
    let now = 1_800_000_000_000, seq = 0;
    const timers = new Map();
    return {
        Date: class extends Date { static now() { return now; } },
        setTimeout(fn, ms) {
            // 无锁 GM4 写后会跨任务回读，零延时让出一轮事件循环，无需推进业务时钟。
            if (!ms) return setImmediate(fn);
            timers.set(++seq, { fn, at: now + ms });
            return seq;
        },
        clearTimeout(id) { if (typeof id === 'object') clearImmediate(id); else timers.delete(id); },
        async tick(ms) {
            await drain();
            const end = now + ms;
            for (;;) {
                const [id, next] = [...timers].sort((a, b) => a[1].at - b[1].at)[0] ?? [];
                if (!next || next.at > end) break;
                timers.delete(id);
                now = next.at;
                next.fn();
                await drain();
            }
            now = end;
        }
    };
}

function device(settings = config, { gm4 = false, locks = false, token = TOKEN } = {}) {
    const storage = new Map([['user_settings', JSON.stringify({ githubSync: settings })],
        ['nh_reading_mode_layout_preset_v2', true]]);
    if (token) storage.set(TOKEN_KEY, token);
    const tails = new Map();
    const webLocks = { request(name, run) {
        const task = (tails.get(name) ?? Promise.resolve()).then(run);
        tails.set(name, task.catch(() => {}));
        return task;
    } };
    return { storage, gm4, time: clock(), navigator: locks ? { locks: webLocks } : {} };
}

async function tab(remote, disk = device()) {
    const { storage, gm4, time, navigator } = disk;
    const logs = [], site = [], events = new EventTarget();
    // 各业务键的 GM4 回读、同步 GM 回读及调度器分别监听同一个虚拟窗口的 focus。
    setMaxListeners(16, events);
    const document = Object.assign(new EventTarget(), {
        hidden: false, cookie: '', querySelectorAll: () => [], querySelector: () => null, getElementById: () => null
    });
    const record = (...args) => logs.push(args.map(String));
    const get = (key, fallback) => storage.has(key) ? structuredClone(storage.get(key)) : fallback;
    function write(key, value) {
        if (disk.reject?.(key, value)) throw Error('fixture write failed');
        if (value === undefined) storage.delete(key);
        else storage.set(key, structuredClone(value));
    }
    const gm = gm4 ? { GM: {
        async getValue(key, fallback) { return get(key, fallback); },
        async setValue(key, value) { await disk.delay?.(key, value); write(key, value); },
        async deleteValue(key) { write(key, undefined); }, xmlHttpRequest: remote.xhr
    } } : { GM_getValue: get, GM_setValue: write, GM_deleteValue: key => write(key), GM_xmlhttpRequest: remote.xhr };
    const env = vm.createContext({
        ...gm, ...time, navigator, document, URL, URLSearchParams, location: new URL('https://nhentai.net/'),
        AbortController, Event, TextEncoder, TextDecoder, atob, btoa, console: { log: record, warn: record, error: record },
        addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
        dispatchEvent: events.dispatchEvent.bind(events), matchMedia: () => ({ matches: false }),
        fetch: async (url, init) => {
            site.push({ url, init });
            return { ok: true, status: 200, json: async () => ({}) };
        }
    });
    env.window = env;
    for (const script of compiled) script.runInContext(env);
    const api = expose.runInContext(env);
    await api.gm.init();
    api.Config.load();
    return { ...api, env, site, logs, disk, storage, time, remote,
        focus: () => events.dispatchEvent(new Event('focus')),
        visibility(hidden) { document.hidden = hidden; document.dispatchEvent(new Event('visibilitychange')); },
        snapshot: () => business.map(key => storage.get(key)) };
}

let passed = 0;
async function group(name, run) {
    try {
        await run();
        await drain();
    } catch (cause) {
        throw new Error(name + ' — ' + cause.message, { cause });
    }
    console.log('[PASS]', name);
    passed++;
}

await group('G01 固定文件结构、数字顺序、UTF-8 与稳定字节', async () => {
    const { data, time } = await tab(server());
    const ids = ['9000000000', '5000000000', '20', '3'];
    const encode = ids => data.serialize('blocklist', items(Object.fromEntries(ids.map(id => [id, block(id)]))));
    const first = encode(ids);
    assert.match(first, /星图 🚂/u);
    assert.deepEqual([...first.matchAll(/"id":"(\d+)"/g)].map(m => m[1]), ids.slice().reverse());
    equal(Object.keys(data.validate('blocklist', first)), ['app', 'kind', 'schema', 'blocklist']);
    await time.tick(12345);
    assert.equal(encode(ids.reverse()), first);
    assert.equal(data.serialize('blocklist', data.validate('blocklist', first)), first);
    const input = profile();
    input.aliases.items = { 'tag:星': '星空 🌌', 2: '乙', 11: '甲' };
    input.savedSearches.items = [search('z'), search('a')];
    const text = data.serialize('profile', input);
    const parsed = data.validate('profile', text);
    equal(Object.keys(parsed), ['app', 'kind', 'schema', 'reading', 'bookmarks', 'aliases', 'savedSearches']);
    assert.equal(parsed.savedSearches.items[0].query, 'a');
    assert.ok(text.indexOf('"11"') < text.indexOf('"2"'));
    assert.ok(!/exportedAt|generatedAt|updatedAt|syncedAt/.test(text));
    input.savedSearches.items.reverse();
    assert.equal(data.serialize('profile', input), text);
    assert.equal(data.serialize('profile', parsed), text);
    input.bookmarks._meta.clearedAt = 0;
    assert.equal(data.serialize('profile', input), text);
    const max = time.Date.now() + 86400000;
    input.bookmarks._meta.clearedAt = max;
    equal(data.validate('profile', data.serialize('profile', input)).bookmarks._meta, { floor: 0, clearedAt: max });
    for (const value of [-1, 1.5, '1', true, null, undefined, max + 1]) {
        input.bookmarks._meta.clearedAt = value;
        assert.throws(() => data.validate('profile', input), /INVALID_REMOTE/);
        assert.throws(() => data.serialize('profile', input), /INVALID_REMOTE/);
    }
});

await group('G02 拒绝错误结构、重复键、越界记录、错误编码和未来版本，业务键零覆盖', async () => {
    const remote = server(), a = await tab(remote, device(profileOnly));
    ok(await a.aliases.setAll({ safe: '保留' }));
    const original = a.snapshot();
    const valid = profile();
    valid.aliases.items = { extra: '云端' };
    valid.reading.progress[7] = { page: 1, total: 10, updatedAt: 100 };
    const invalid = [
        { ...valid, unexpected: true }, { ...valid, schema: 2 }, { ...valid, kind: 'blocklist' },
        { ...valid, app: 'other' }, { ...valid, aliases: null }, { ...valid, bookmarks: undefined },
        JSON.stringify(valid).replace('"schema":1', '"schema":0,"schema":1'),
        JSON.stringify(valid).replace('"page":1', '"p\\u0061ge":7,"page":1'),
        JSON.stringify(valid).replace('"extra"', '"__proto__"'), '{'
    ];
    for (const mutate of [
        p => { p.reading.progress[7].page = '1'; }, p => { p.reading.progress[7].page = 11; },
        p => { p.reading.progress[7].updatedAt = -1; }, p => { p.reading.progress[7].updatedAt = a.time.Date.now() + 86400001; },
        p => { p.reading.progress[7].url = 'no'; }, p => { p.bookmarks._meta.floor = 1.5; },
        p => { p.bookmarks._meta.clearedAt = -1; }, p => { p.bookmarks._meta.clearAt = 1; },
        p => { p.reading.progress._meta.clearedAt = 1; }, p => { p.reading.library._meta.clearedAt = 1; },
        p => { p.bookmarks.items[1] = bookmark([2, 2], 2); }, p => { p.bookmarks.items[1] = bookmark(range(51), 2); },
        p => { p.bookmarks.items[1] = bookmark([1], 1); p.bookmarks.deleted[1] = { deletedAt: 4 }; },
        p => { p.reading.library.entries[1] = { ...summary('1', 1), readLater: 1 }; },
        p => { p.aliases.items = Object.fromEntries(range(501).map(id => [id, 'a'])); },
        p => { p.savedSearches.items = range(31).map(id => search(String(id))); },
        p => { p.savedSearches.items = [search('a'), search('a')]; },
        p => { p.aliases.removed = [{ hash: 'invalid', deletedAt: 1 }]; },
        p => { for (const id of range(201)) p.reading.progress[id] = { deletedAt: id }; }
    ]) {
        const data = copy(valid);
        mutate(data);
        invalid.push(data);
    }
    for (const value of invalid) {
        remote.put(PROFILE, value);
        error(await a.sync.run(), 'INVALID_REMOTE');
        assert.deepEqual(a.snapshot(), original);
    }
    for (const content of ['!@#', b64(Buffer.from([0xff, 0xfe])), b64(JSON.stringify(valid) + ' ').slice(0, -1)]) {
        remote.intercept = req => !req.repo ? response(200, { type: 'file', sha: 'sha', encoding: 'base64', content }) : null;
        error(await a.sync.run(), 'INVALID_REMOTE');
        assert.deepEqual(a.snapshot(), original);
    }
    assert.equal(remote.puts().length, 0);
});

await group('G03 封面地址双向校验与签名参数清理', async () => {
    const remote = server(), a = await tab(remote);
    const clean = 'https://t1.nhentai.net/galleries/12/thumb.png';
    const dirty = [clean + '?auth=discard', clean + '#token', 'https://outside.invalid/a.png',
        'https://nhentai.net/api/v2/image.png', '//t1.nhentai.net/img.png', clean.replace('/12/', '/12%2f'),
        clean.replace('/12/', '/12%255c'), 'https://user@t1.nhentai.net/a.png'];
    for (const [index, cover] of dirty.entries()) {
        const value = blockFile({ 1: { ...block(1), cover } });
        const sanitized = JSON.parse(a.data.serialize('blocklist', value)).blocklist.items[1];
        assert.equal(sanitized.cover, index < 2 ? clean : undefined);
        remote.put(BLOCK, value);
        error(await a.sync.run(), 'INVALID_REMOTE');
        assert.equal(a.storage.has(business[0]), false);
    }
    remote.put(BLOCK, blockFile({ 1: { ...block(1), cover: clean } }));
    ok(await a.sync.run());
    assert.equal((await a.data.snapshot('blocklist')).items[1].cover, clean);
    await a.blocks.merge([{ ...block(2), cover: dirty[0] }, { ...block(3), cover: dirty[2] }]);
    ok(await a.sync.run());
    const pushed = remote.json(BLOCK).blocklist.items;
    assert.equal(pushed[2].cover, clean);
    assert.ok(!('cover' in pushed[3]));
});

await group('G04 令牌与站点 Key 隔离、备份与日志脱敏、上传前阻断', async () => {
    const remote = server(), a = await tab(remote, device(config, { token: null }));
    const siteKey = 'fixture-only-site-key';
    assert.ok(await a.Config.set('apiKey', siteKey));
    ok(await a.sync.saveToken(TOKEN));
    ok(await a.sync.saveConfig({ ...config, token: TOKEN, apiKey: siteKey }));
    ok(await a.sync.run());
    await a.fetchNhentaiJson('/api/v2/user');
    assert.equal(a.site[0].init.headers.Authorization, 'Key ' + siteKey);
    const backup = await a.SettingsBackup.snapshot();
    const safe = [backup, a.storage.get('user_settings'), a.sync.getStatus()];
    for (const { url, headers, data, anonymous, redirect } of remote.requests) {
        assert.equal(new URL(url).origin, 'https://api.github.com');
        assert.equal(headers.Authorization, 'Bearer ' + TOKEN);
        assert.ok(anonymous && redirect === 'error');
        safe.push(url, data, data && Buffer.from(JSON.parse(data).content, 'base64').toString());
    }
    assert.ok(!JSON.stringify(a.site).includes(TOKEN));
    for (const secret of [TOKEN, siteKey]) assert.ok(!JSON.stringify(safe).includes(secret));
    assert.equal(remote.puts().length, 1);
    const unsubscribe = a.data.bindLocalChanges(() => { throw Error(TOKEN); });
    await a.blocks.merge([block(5)]);
    unsubscribe();
    assert.ok(!JSON.stringify(a.logs).includes(TOKEN));
    for (const [index, secret] of [TOKEN, siteKey, 'ghp_fixture', 'github_pat_fixture'].entries()) {
        await a.blocks.merge([block(1, secret, 20 + index)]);
        await a.sync.notifyLocalChange('blocklist');
        error(await a.sync.run(), 'SECRET_LEAK_BLOCKED');
        assert.ok(!JSON.stringify([a.logs, a.sync.getStatus(), a.storage.get(STATE_KEY)]).includes(secret));
    }
    assert.equal(remote.puts().length, 1);
});

await group('G05 GM4 凭据替换、删除、超时迟写、无锁租约接管及辅助键回收', async () => {
    for (const locks of [true, false]) for (const takeover of locks ? [false] : [false, true]) {
        for (const remove of [true, false]) {
            const disk = device(config, { token: null, gm4: true, locks });
            const remote = server(), a = await tab(remote, disk), b = await tab(remote, disk);
            const { storage, time } = disk;
            const residues = secret => [...storage].filter(([, v]) => JSON.stringify(v).includes(secret)).map(([k]) => k);
            ok(await a.sync.saveToken(TOKEN));
            assert.deepEqual(residues(TOKEN), [TOKEN_KEY]);
            const gate = Promise.withResolvers();
            let delayed = 0;
            disk.delay = (key, value) => {
                if (key === TOKEN_KEY && value === TOKEN) {
                    delayed++;
                    return gate.promise;
                }
            };
            const late = a.sync.saveToken(TOKEN);
            await drain();
            assert.equal(delayed, 1);
            await time.tick(takeover ? 610 : 10_000);
            if (takeover) assert.ok(storage.get('nh_pro_lock_' + TOKEN_KEY).exp < time.Date.now());
            else error(await late, 'STORAGE');
            ok(await (remove ? b.sync.clearToken() : b.sync.saveToken(OTHER)));
            const expected = remove ? undefined : OTHER;
            assert.equal(storage.get(TOKEN_KEY), expected);
            assert.deepEqual(residues(TOKEN), []);
            gate.resolve();
            error(await late, 'STORAGE');
            await drain();
            await a.gm.flush();
            assert.equal(delayed, 1);
            assert.equal(storage.get(TOKEN_KEY), expected);
            assert.deepEqual(residues(TOKEN), []);
            assert.deepEqual(residues(OTHER), remove ? [] : [TOKEN_KEY]);
            const version = 'nh_pro_credential_version_' + TOKEN_KEY;
            const latest = JSON.parse(storage.get(version));
            assert.deepEqual(latest, JSON.parse(storage.get(version + '_confirmed')));
            assert.ok(!latest.pending && !latest.ids && !Object.hasOwn(latest, 'value'));
            assert.equal(await a.gm.getValueAsync(TOKEN_KEY), expected);
            ok(await b.sync.clearToken());
            assert.equal(storage.has(TOKEN_KEY), false);
            assert.deepEqual(residues(OTHER), []);
            assert.equal(remote.requests.length, 0);
        }
    }
});

await group('G06 强制私有仓库、固定仓库 ID、写前再次检查可见性', async () => {
    for (const fields of [{ private: false }, { private: undefined }, { private: 'true' },
        { visibility: 'public' }, { id: undefined }, { full_name: 'offline/wrong' }]) {
        const remote = server(), a = await tab(remote);
        remote.intercept = () => response(200, { ...privateRepo, ...fields });
        error(await a.sync.testConnection(), 'NOT_PRIVATE');
        error(await a.sync.run(), 'NOT_PRIVATE');
        assert.ok(remote.requests.every(r => r.repo && r.method === 'GET'));
    }
    for (const fields of [{ private: false }, { id: 52 }]) {
        const remote = server(), a = await tab(remote);
        let probes = 0;
        remote.intercept = req => req.repo && ++probes > 1 ? response(200, { ...privateRepo, ...fields }) : null;
        error(await a.sync.run(), 'NOT_PRIVATE');
        assert.equal(probes, 2);
        assert.equal(remote.puts().length, 0);
    }
    const remote = server(), a = await tab(remote);
    remote.put(BLOCK, blockFile());
    ok(await a.sync.run());
    ok(await a.sync.saveConfig({ blocklistPath: 'different/file.json' }));
    remote.intercept = req => req.repo ? response(200, { ...privateRepo, id: 52 }) : null;
    error(await a.sync.testConnection(), 'NOT_PRIVATE');
    error(await a.sync.run(), 'NOT_PRIVATE');
    assert.equal(remote.gets('different/file.json').length, 0);
    assert.equal(remote.puts().length, 0);
});

await group('G07 HTTP 错误映射、Retry-After 退避、网络异常、30 秒超时及中止', async () => {
    const remote = server(), a = await tab(remote);
    for (const status of [401, 403, 404, 409, 422, 500, 503]) {
        remote.intercept = () => response(status);
        error(await a.sync.run(), status < 500 ? String(status) : 'NETWORK');
        assert.equal(a.sync.getStatus('blocklist').lastError, status < 500 ? String(status) : 'NETWORK');
    }
    for (const event of ['onerror', 'onabort', 'ontimeout']) {
        remote.intercept = () => event;
        error(await a.sync.run(), event === 'ontimeout' ? 'TIMEOUT' : 'NETWORK');
    }
    remote.intercept = () => ({ ...response(200, privateRepo), finalUrl: 'https://untrusted.invalid/' });
    error(await a.sync.run(), 'NETWORK');
    remote.intercept = () => 'hold';
    const pending = a.sync.run();
    await a.time.tick(29_999);
    const request = remote.requests.at(-1);
    assert.ok(a.sync.getStatus().busy && !request.aborted);
    assert.equal(request.timeout, 30_000);
    await a.time.tick(1);
    error(await pending, 'TIMEOUT');
    assert.ok(request.aborted);
    request.onload(response(200, privateRepo));
    assert.equal(a.sync.getStatus().lastError, 'TIMEOUT');
    for (const status of [429, 403]) {
        remote.intercept = () => response(status, {}, 'Retry-After: 65\r\n');
        error(await a.sync.run(), '403');
        const count = remote.requests.length;
        remote.intercept = null;
        await a.time.tick(64_999);
        error(await a.sync.testConnection(), '403');
        assert.equal(remote.requests.length, count);
        await a.time.tick(1);
        ok(await a.sync.testConnection());
        assert.equal(remote.requests.length, count + 1);
    }
    assert.equal(remote.puts().length, 0);
});

await group('G08 首建、ETag 与 304、远端消失、超 1 MiB Blob、冲突重试上限', async () => {
    const remote = server(), a = await tab(remote);
    await a.blocks.merge([block(1)]);
    ok(await a.sync.run());
    assert.equal(remote.gets(BLOCK)[0].status, 404);
    assert.equal(remote.puts()[0].status, 201);
    assert.ok(!('sha' in JSON.parse(remote.puts()[0].data)));
    assert.equal(remote.json(BLOCK).blocklist.items[1].title, '星图 🚂');
    ok(await a.sync.run());
    const etag = a.state.load().files.blocklist.etag;
    assert.ok(etag);
    ok(await a.sync.run());
    assert.equal(remote.gets(BLOCK).at(-1).headers['If-None-Match'], etag);
    assert.equal(remote.gets(BLOCK).at(-1).status, 304);
    assert.equal(remote.puts().length, 1);
    // 模拟业务键已落盘但没有通知。304 后必须拿到完整文件才能写。
    const oldSha = remote.files.get(BLOCK).sha;
    await a.blocks.merge([block(2)]);
    ok(await a.sync.run());
    assert.deepEqual(remote.gets(BLOCK).slice(-2).map(r => r.status), [304, 200]);
    assert.equal(JSON.parse(remote.puts().at(-1).data).sha, oldSha);
    assert.equal(a.state.load().files.blocklist.etag, '');
    remote.files.delete(BLOCK);
    error(await a.sync.run(), 'REMOTE_MISSING');
    assert.equal(remote.puts().length, 2);
    const big = JSON.stringify(blockFile({ 1: block(1), 2: block(2), 3: block(3) })) + ' '.repeat(1024 * 1024);
    remote.put(BLOCK, big);
    ok(await a.sync.run());
    assert.ok(remote.requests.some(req => req.blob === remote.files.get(BLOCK).sha));
    assert.ok(a.blocks.has('3'));
    for (const status of [409, 422]) for (const recover of [false, true]) {
        const repo = server(), page = await tab(repo);
        await page.blocks.merge([block(2)]);
        repo.intercept = req => {
            if (req.method !== 'PUT') return;
            if (recover && repo.puts().length > 1) return;
            if (recover) repo.put(BLOCK, blockFile({ 1: block(1) }));
            return response(status, { message: 'sha was not supplied' });
        };
        const result = await page.sync.run();
        if (recover) {
            ok(result);
            assert.deepEqual(Object.keys(repo.json(BLOCK).blocklist.items), ['1', '2']);
            assert.ok(JSON.parse(repo.puts()[1].data).sha);
        } else error(result, String(status));
        assert.equal(repo.puts().length, recover ? 2 : 3);
        assert.equal(repo.gets(BLOCK).length, repo.puts().length);
    }
    const bad = server(), page = await tab(bad);
    bad.intercept = req => req.method === 'PUT' ? response(422, { message: 'invalid path' }) : null;
    error(await page.sync.run(), '422');
    assert.equal(bad.puts().length, 1);
});

// 用业务入口操作两个独立设备。没有直接写同步基线、日志或远端删除记录。
async function seed(a, id) {
    await a.blocks.merge([block(id)]);
    a.progress.set(id, { page: 7, total: 70, updatedAt: 5 });
    await a.progress.pending;
    await a.library.upsert(summary(id, 6));
    ok(await a.marks.toggle(id, 3, 70));
    ok(await a.aliases.setAll({ ...a.aliases.getAll(), ['tag:item' + id]: '别名' + id }));
    assert.equal(await a.searches.change(list => [...list, search('query' + id)]), '');
    await drain();
}

await group('G09 两台设备五个模块离线增删收敛，复查无复活', async () => {
    const remote = server(), a = await tab(remote, device(all)), b = await tab(remote, device(all));
    await seed(a, '1');
    ok(await a.sync.init());
    ok(await b.sync.init());
    assert.equal(remote.puts().length, 2);
    assert.ok(b.blocks.has('1') && b.progress.get('1') && await b.library.get('1') && b.marks.has('1', 3));
    assert.ok(b.aliases.getAll()['tag:item1'] && b.searches.read().length === 1);
    await a.time.tick(100);
    ok(await a.blocks.restore('1'));
    await a.progress.erase(['1']);
    assert.equal(await a.library.remove('1'), true);
    ok(await a.marks.clearGallery('1'));
    ok(await a.aliases.setAll({}));
    assert.equal(await a.searches.change(() => []), '');
    await drain();
    ok(await a.sync.run({ force: true }));
    await seed(b, '2');
    assert.ok(b.blocks.has('1') && b.marks.has('1', 3));
    ok(await b.sync.run());
    const writes = remote.puts().length;
    for (const page of [a, b, await tab(remote, device(all))]) {
        ok(await page.sync.run({ force: true }));
        assert.ok(!page.blocks.has('1') && page.blocks.has('2'));
        assert.ok(!page.progress.get('1') && page.progress.get('2'));
        assert.ok(!await page.library.get('1') && await page.library.get('2'));
        assert.ok(!page.marks.has('1', 3) && page.marks.has('2', 3));
        equal(page.aliases.getAll(), { 'tag:item2': '别名2' });
        equal(page.searches.read(), [search('query2')]);
        assert.equal(page.sync.getStatus().pendingCount, 0);
    }
    assert.equal(remote.puts().length, writes);
    const p = remote.json(PROFILE);
    assert.ok(p.reading.progress[1].deletedAt && p.reading.library.deleted[1].deletedAt && p.bookmarks.deleted[1].deletedAt);
    for (const domain of [remote.json(BLOCK).blocklist, p.aliases, p.savedSearches, p.bookmarks]) {
        assert.match(domain.removed[0].hash, /^[a-f0-9]{64}$/);
    }
    assert.doesNotMatch(JSON.stringify(p), /query1|tag:item1/);
});

await group('G10 页码回退、同刻删除优先、取消稍后阅读、摘要墓碑与 200 条下界', async () => {
    const a = await tab(server());
    const merge = async (left, right) => (await a.data.merge('reading', null, left, right)).merged;
    const left = emptyReading(), right = emptyReading();
    left.progress[1] = { page: 50, total: 70, updatedAt: 15 };
    right.progress[1] = { page: 2, total: 70, updatedAt: 16 };
    left.progress[2] = { page: 8, total: 70, updatedAt: 10 };
    right.progress[2] = { deletedAt: 10 };
    left.library.entries[1] = summary('1', 20);
    right.library.entries[1] = { ...summary('1', 10), title: '旧摘要', readLater: false, readLaterAt: 25 };
    left.library.entries[2] = summary('2', 15);
    right.library.deleted[2] = { deletedAt: 15 };
    const result = await merge(left, right);
    assert.equal(result.progress[1].page, 2);
    assert.equal(result.progress[2].deletedAt, 10);
    equal(result.library.entries[1], { ...summary('1', 20), readLater: false, readLaterAt: 25 });
    assert.equal(result.library.deleted[2].deletedAt, 15);
    equal(await merge(right, left), copy(result));
    await a.library.upsert({ ...summary('1', 1), thumbnail: 'local-only.png' });
    await a.library.setPaused(true);
    const local = await a.data.snapshot('reading');
    const next = (await a.data.merge('reading', null, local, result)).merged;
    await a.data.applyRemote('reading', next);
    assert.equal((await a.library.get('1')).thumbnail, 'local-only.png');
    assert.equal(await a.library.isPaused(), true);
    equal(await a.data.snapshot('reading'), copy(result));
    assert.equal(await a.library.toggleReadLater('1'), true);
    assert.equal(await a.library.toggleReadLater('1'), false);
    assert.equal((await a.data.snapshot('reading')).library.entries[1].readLater, false);

    const one = emptyReading(), two = emptyReading();
    for (const i of range(202)) {
        const state = i % 2 ? one : two;
        state.progress[i] = { page: 1, total: 2, updatedAt: i };
        state.library.entries[i] = summary(String(i), i + 10);
        state.progress[i + 300] = { deletedAt: i };
        state.library.deleted[i + 300] = { deletedAt: i };
    }
    const kept = await merge(one, two);
    assert.equal(Object.keys(kept.progress).length, 401);
    assert.equal(Object.keys(kept.library.entries).length, 200);
    assert.equal(Object.keys(kept.library.deleted).length, 200);
    assert.equal(kept.progress._meta.floor, 2);
    assert.equal(kept.library._meta.floor, 2);
    assert.ok(kept.progress[3] && kept.progress[303] && !kept.progress[2] && !kept.progress[302]);
    const stale = emptyReading(), trimmed = emptyReading();
    trimmed.progress._meta.floor = trimmed.library._meta.floor = 10;
    stale.progress[1] = { page: 2, total: 10, updatedAt: 10 };
    stale.library.entries[1] = summary('1', 10);
    const rejected = await merge(stale, trimmed);
    assert.ok(!rejected.progress[1] && !rejected.library.entries[1]);
});

await group('G11 页书签三方合并、整本删除、清空下界、容量阻断与主动重加', async () => {
    const remote = server(), a = await tab(remote, device({ ...config, syncBlocklist: false, syncBookmarks: true }));
    const book = (pages, at) => bookmarks({ 1: bookmark(pages, at) });
    const merge = (...args) => a.data.merge('bookmarks', ...args);
    const base = book([3, 12], 1), left = book([12], 2), right = book([3, 12, 28], 3);
    const annotated = book([3, 12], 2), other = book([3, 12], 3);
    annotated.items[1].notes = {3: '甲'};
    other.items[1].notes = {12: '乙'};
    const mergedNotes = (await merge(base, annotated, other)).merged;
    equal(mergedNotes.items[1].notes, {3:'甲', 12:'乙'});
    const profileWithNotes = { ...profile(), bookmarks: mergedNotes };
    equal(a.data.validate('profile', a.data.serialize('profile', profileWithNotes)).bookmarks.items[1].notes, {3:'甲', 12:'乙'});
    const journal = a.data.diff('bookmarks', base, left);
    const first = await merge(base, left, right, journal);
    equal(first.merged.items[1].pages, [12, 28]);
    assert.equal(first.merged.removed.length, 1);
    const stale = await merge(base, right, first.merged);
    equal(stale.merged.items[1].pages, [12, 28]);
    const again = await merge(first.nextBase, book([3, 12, 28], 5), first.merged);
    equal(again.merged.items[1].pages, [3, 12, 28]);
    assert.equal(again.merged.removed.length, 0);
    const deleted = bookmarks();
    deleted.deleted[1] = { deletedAt: 3 };
    const removed = (await merge(base, right, deleted)).merged;
    assert.ok(removed.deleted[1] && !removed.items[1]);
    ok(await a.marks.toggle('1', 3, 70));
    ok(await a.marks.clearAll());
    const cleared = await a.data.snapshot('bookmarks');
    assert.ok(cleared._meta.floor > 0);
    equal((await merge(base, cleared, right)).merged.items, {});
    equal((await merge(null, right, cleared)).merged.items, {});
    ok(await a.marks.toggle('1', 12, 70));
    ok(await a.sync.run());
    assert.deepEqual(remote.json(PROFILE).bookmarks.items[1].pages, [12]);
    const limit = await merge(null, book(range(30), 2), book(range(21, 31), 3));
    assert.equal(limit.errorCode, 'CAPACITY_EXCEEDED');
    assert.ok(!limit.changedLocal && !limit.changedRemote && !limit.merged);
    const b = await tab(remote, device({ ...profileOnly, syncReading: false, syncAliases: false, syncSavedSearches: false }));
    ok(await b.marks.importSnapshot({ 1: bookmark(range(50, 13), b.time.Date.now() + 100) }));
    const before = b.snapshot();
    error(await b.sync.run(), 'CAPACITY_EXCEEDED');
    assert.deepEqual(b.snapshot(), before);
    assert.equal(remote.puts().length, 1);
    assert.deepEqual(remote.json(PROFILE).bookmarks.items[1].pages, [12]);
});

await group('G12 未勾选的模块保持原样、重新启用完整拉取、全部关闭跳过文件', async () => {
    const remote = server(), a = await tab(remote, device(profileOnly));
    const cloud = profile();
    cloud.reading.progress[7] = { page: 2, total: 5, updatedAt: 5 };
    cloud.bookmarks.items[7] = bookmark([1, 3], 1);
    cloud.savedSearches.items = [search('sky')];
    remote.put(PROFILE, cloud);
    ok(await a.sync.run());
    ok(await a.sync.saveConfig({ syncBookmarks: false, syncReading: false, syncSavedSearches: false }));
    await a.library.upsert(summary('1', 1));
    ok(await a.marks.toggle('1', 5, 70));
    assert.equal(await a.searches.change(() => [search('local')]), '');
    ok(await a.aliases.setAll({ 'tag:cloud': '天空' }));
    ok(await a.sync.run());
    const pushed = remote.json(PROFILE);
    for (const name of ['reading', 'bookmarks', 'savedSearches']) assert.deepEqual(pushed[name], cloud[name]);
    assert.ok(a.marks.has('1', 5) && await a.library.get('1'));
    equal(a.searches.read(), [search('local')]);
    ok(await a.sync.run());
    assert.ok(a.state.load().files.profile.etag);
    ok(await a.sync.saveConfig({ syncReading: true }));
    const count = remote.gets(PROFILE).length;
    ok(await a.sync.run({ smart: true }));
    assert.equal(remote.gets(PROFILE).length, count + 1);
    assert.equal(remote.gets(PROFILE).at(-1).headers['If-None-Match'], undefined);
    assert.equal(remote.json(PROFILE).reading.library.entries[1].galleryId, '1');
    // 没有其他写入或 SHA 变更时，重新勾选也应跳过冷却和条件读取。
    ok(await a.sync.run());
    ok(await a.sync.saveConfig({ syncReading: false }));
    ok(await a.sync.saveConfig({ syncReading: true }));
    ok(await a.sync.run({ smart: true }));
    assert.equal(remote.gets(PROFILE).length, count + 3);
    assert.equal(remote.gets(PROFILE).at(-1).headers['If-None-Match'], undefined);
    ok(await a.sync.saveConfig({ syncReading: false, syncAliases: false, syncBlocklist: true }));
    ok(await a.sync.run({ force: true }));
    assert.equal(remote.gets(PROFILE).length, count + 3);
    assert.equal(remote.gets(BLOCK).length, 1);
    const fresh = server(), b = await tab(fresh, device({ ...config, syncBlocklist: false, syncAliases: true }));
    await b.library.upsert(summary('1', 1));
    ok(await b.sync.run());
    assert.deepEqual(fresh.json(PROFILE), profile());
    const external = profile();
    external.savedSearches.items = [search('z'), search('a')];
    fresh.put(PROFILE, external);
    ok(await b.aliases.setAll({ 'tag:sky': '星空' }));
    ok(await b.sync.run());
    assert.deepEqual(fresh.json(PROFILE).savedSearches, external.savedSearches, '未勾选的常用搜索应保持原有顺序');
});

async function until(check, label) {
    for (let i = 0; i < 100; i++) {
        await drain();
        if (check()) return;
    }
    assert.fail('未进入预期阶段 ' + label);
}

await group('G13 同步 GM / GM4 × 有锁 / 无锁，双标签页认领与 PUT 期间的本地修改', async () => {
    for (const gm4 of [false, true]) for (const locks of [false, true]) {
        const remote = server(), disk = device(config, { gm4, locks });
        const a = await tab(remote, disk), b = await tab(remote, disk);
        remote.put(BLOCK, blockFile());
        ok(await a.sync.init());
        ok(await b.sync.init());
        assert.equal(a.gm.capabilities.storage, gm4 ? 'async' : 'sync');
        let held;
        remote.intercept = req => {
            if (req.path === BLOCK && !held) {
                held = req;
                return 'hold';
            }
        };
        const first = a.sync.run({ force: true });
        await until(() => held, 'A GET');
        const second = b.sync.run({ force: true });
        if (locks) {
            await drain();
            assert.equal(remote.gets(BLOCK).length, 2);
        } else ok(await second);
        held.onload(remote.answer(held));
        if (locks) ok(await first);
        else error(await first, 'INVALID_CONFIG');
        ok(await second);
        assert.equal(remote.gets(BLOCK).length, 3);
        assert.equal(remote.puts().length, 0);

        await a.blocks.merge([block(1)]);
        await until(() => a.sync.getStatus().pendingCount === 1, 'A 已记录待上传');
        held = null;
        remote.intercept = req => {
            if (req.method === 'PUT' && !held) {
                held = req;
                return 'hold';
            }
        };
        const upload = a.sync.run();
        await until(() => held, 'A PUT');
        await b.blocks.merge([block(2)]);
        await until(() => b.state.load().files.blocklist.domains.blocklist.needsFullPull, 'B 编辑');
        b.sync.destroy();
        held.onload(remote.answer(held));
        ok(await upload);
        assert.deepEqual(Object.keys(remote.json(BLOCK).blocklist.items), ['1']);
        assert.equal(a.sync.getStatus().pendingCount, 1);
        await a.time.tick(29_999);
        assert.equal(remote.puts().length, 1);
        await a.time.tick(1);
        await until(() => remote.puts().length === 2 && !a.sync.getStatus().busy, 'A 重新上传');
        assert.deepEqual(Object.keys(remote.json(BLOCK).blocklist.items), ['1', '2']);
        assert.equal(a.sync.getStatus().pendingCount, 0);
        await a.time.tick(60_000);
        assert.equal(remote.puts().length, 2);
    }
});

await group('G14 日志写入前中断、应用后未结算、PUT 后恢复与文件部分失败', async () => {
    {
        const remote = server(), disk = device(), a = await tab(remote, disk);
        remote.put(BLOCK, blockFile({ 1: block(1) }));
        ok(await a.sync.init());
        disk.reject = key => key === STATE_KEY;
        ok(await a.blocks.restore('1'));
        await drain();
        assert.equal(a.sync.getStatus().lastError, 'STORAGE');
        a.sync.destroy();
        disk.reject = null;
        const fresh = await tab(remote, disk);
        ok(await fresh.sync.run());
        assert.deepEqual(remote.json(BLOCK).blocklist.items, {});
        assert.equal(remote.json(BLOCK).blocklist.removed.length, 1);
    }
    for (const crash of ['plan', 'apply', 'settle']) {
        const remote = server(), disk = device(), a = await tab(remote, disk);
        remote.put(BLOCK, blockFile({ 1: block(1) }));
        if (crash === 'settle') await a.blocks.merge([block(2)]);
        let interrupted = false;
        disk.reject = (key, raw) => {
            if (key !== STATE_KEY || interrupted) return false;
            const file = JSON.parse(raw).files.blocklist;
            interrupted = crash === 'plan' ? !!file.inFlight
                : crash === 'apply' ? file.inFlight?.domains.blocklist.applied === true
                : !!file.lastSyncTime && !file.inFlight;
            return interrupted;
        };
        error(await a.sync.run(), 'STORAGE');
        assert.ok(interrupted);
        assert.equal(a.blocks.has('1'), crash !== 'plan');
        assert.equal(remote.puts().length, crash === 'settle' ? 1 : 0);
        a.sync.destroy();
        disk.reject = null;
        // 若上次已把 1 应用到本地，重启后也不能把另一设备刚删除的 1 当作新增。
        if (crash === 'apply') {
            const other = await tab(remote);
            ok(await other.sync.init());
            ok(await other.blocks.restore('1'));
            await drain();
            ok(await other.sync.run());
            assert.equal(remote.json(BLOCK).blocklist.removed.length, 1);
        }
        const writes = remote.puts().length;
        const b = await tab(remote, disk);
        ok(await b.sync.init());
        assert.equal(b.state.load().files.blocklist.inFlight, null);
        assert.equal(b.sync.getStatus().pendingCount, 0);
        assert.equal(b.blocks.has('1'), crash !== 'apply');
        assert.equal(b.blocks.has('2'), crash === 'settle');
        assert.equal(remote.puts().length, writes);
    }
    const remote = server(), a = await tab(remote, device(all));
    remote.put(PROFILE, '{');
    await a.blocks.merge([block(1)]);
    error(await a.sync.run(), 'INVALID_REMOTE');
    const { files } = a.sync.getStatus();
    assert.ok(files.blocklist.lastSyncTime && !files.blocklist.lastError);
    assert.equal(files.profile.lastError, 'INVALID_REMOTE');
    assert.equal(a.sync.getStatus('blocklist').lastError, '');
    remote.put(PROFILE, profile());
    ok(await a.sync.run({ files: ['profile'] }));
    assert.equal(remote.gets(BLOCK).length, 1);
    assert.equal(a.sync.getStatus().lastError, '');
});

await group('G15 异步启动、30 秒合并、120 秒冷却、可见性、强制同步、取消与无回写循环', async () => {
    for (const disk of [device({ ...config, enabled: false }), device(config, { token: null }),
        device({ ...config, syncBlocklist: false })]) {
        const remote = server(), a = await tab(remote, disk);
        ok(await a.sync.init());
        await a.blocks.merge([block(1)]);
        await a.time.tick(120_000);
        a.focus();
        a.visibility(false);
        await drain();
        const result = await a.sync.run({ force: true });
        if (!disk.storage.has(TOKEN_KEY)) error(result, 'NO_TOKEN');
        else ok(result);
        assert.equal(remote.requests.length, 0);
    }
    const remote = server(), a = await tab(remote);
    const db = Promise.withResolvers();
    const phases = [];
    a.env.initSearchAndTranslation = () => { phases.push('DB'); return db.promise; };
    const start = a.Bootstrap.start.call({
        runSyncPhase() { phases.push('UI'); },
        runAsyncPhase: a.Bootstrap.runAsyncPhase
    });
    remote.put(BLOCK, blockFile({ 1: block(1) }));
    await drain();
    assert.deepEqual(phases, ['UI', 'DB']);
    assert.ok(a.blocks.has('1'));
    db.resolve();
    await start;
    assert.equal(remote.puts().length, 0);
    await a.time.tick(119_999);
    a.focus();
    await drain();
    assert.equal(remote.gets(BLOCK).length, 1);
    await a.time.tick(1);
    a.visibility(true);
    a.focus();
    await drain();
    assert.equal(remote.gets(BLOCK).length, 1);
    a.visibility(false);
    a.focus();
    await drain();
    assert.equal(remote.gets(BLOCK).length, 2);
    assert.ok(remote.gets(BLOCK)[1].headers['If-None-Match']);
    await a.time.tick(120_000);
    assert.equal(remote.gets(BLOCK).length, 2, '冷却结束不能自行发起定时拉取');
    a.focus();
    await drain();
    assert.equal(remote.gets(BLOCK).length, 3);
    ok(await a.sync.run({ force: true }));
    assert.equal(remote.gets(BLOCK).length, 4);
    assert.equal(remote.gets(BLOCK).at(-1).headers['If-None-Match'], undefined);
    assert.equal(remote.puts().length, 0);
    await a.blocks.merge([block(2)]);
    await a.time.tick(20_000);
    await a.blocks.merge([block(3)]);
    await a.time.tick(29_999);
    a.focus();
    await drain();
    assert.equal(remote.gets(BLOCK).length, 4);
    assert.equal(a.sync.getStatus().pendingCount, 2);
    await a.time.tick(1);
    assert.equal(remote.puts().length, 1);
    assert.equal(a.sync.getStatus().pendingCount, 0);
    assert.deepEqual(Object.keys(remote.json(BLOCK).blocklist.items), ['1', '2', '3']);
    await a.time.tick(120_000);
    assert.equal(remote.puts().length, 1);

    remote.intercept = req => req.path === BLOCK ? 'hold' : null;
    const blocked = a.sync.run({ force: true });
    await drain();
    const held = remote.requests.at(-1);
    assert.equal(held.path, BLOCK);
    ok(await a.sync.saveConfig({ enabled: false }));
    error(await blocked, 'INVALID_CONFIG');
    assert.ok(held.aborted);
    held.onload(remote.answer(held));
    const count = remote.requests.length;
    a.focus();
    await a.time.tick(120_000);
    assert.equal(remote.requests.length, count);

    const failed = await tab(server());
    failed.env.initSearchAndTranslation = async () => {};
    failed.sync.init = async () => { throw Error(TOKEN); };
    await failed.Bootstrap.runAsyncPhase();
    await drain();
    assert.ok(failed.logs.some(([message]) => message.includes('GitHub sync initialization failed')));
    assert.ok(!JSON.stringify(failed.logs).includes(TOKEN));
});

await group('G16 双语、令牌表单、黑名单跳转、六页签七下拉及备份导入隔离', async () => {
    const remote = server(), a = await tab(remote, device(all));
    const { zh, en } = a.SettingsUIDict;
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
    const vars = value => [...value.matchAll(/\{\w+\}/g)].map(m => m[0]).sort();
    for (const key of Object.keys(zh)) {
        assert.ok(zh[key].trim() && en[key].trim(), key);
        assert.deepEqual(vars(zh[key]), vars(en[key]), key);
    }
    const t = key => zh[key] || key;
    const errors = source('github-sync').match(/const ERRORS = new Set\(\[([\s\S]*?)\]\)/)[1];
    for (const [, code] of errors.matchAll(/'(\w+)'/g)) {
        assert.ok(zh['gh_sync_error_' + code]);
        assert.equal(a.githubSyncError(t, code), zh['gh_sync_error_' + code]);
    }
    for (const name of Object.values(a.githubSyncScopes)) assert.ok(zh['gh_sync_scope_' + name]);
    assert.equal(a.githubSyncError(t, TOKEN), zh.gh_sync_error_unknown);
    const modal = source('settings-modal'), panel = source('blocklist-panel');
    assert.deepEqual([...modal.matchAll(/data-tab="(\w+)"/g)].map(m => m[1]),
        ['browse', 'reading', 'blocklist', 'translate', 'search', 'data']);
    const staticSelects = [...modal.matchAll(/<select [^>]*id="cfg-[^"$]+"/g)].length;
    assert.equal(staticSelects + [...modal.matchAll(/\$\{readingSelect\('/g)].length, 7);
    assert.match(panel, /'nh-block-sync'/);
    assert.match(panel, /if \(!updateSync\(\)\) return onOpenSyncConfig\?\.\(\)/);
    assert.match(modal, /onOpenSyncConfig: \(\) => SettingsModal\.switchTab\('data', \{ focusSelector: '#nh-github-sync' \}\)/);
    assert.match(modal, /id="tab-data"[\s\S]*id="nh-github-sync"[\s\S]*id="nh-gh-sync-token" type="password"/);
    assert.match(modal, /section\.querySelector\('#nh-gh-sync-repo'\)/);
    assert.match(read('src/entry/header.js'), /^\/\/ @connect\s+api\.github\.com$/m);

    const { node, field, ui } = syncForm(a);
    assert.equal(field('token').value, '');
    assert.equal(field('token-state').textContent, zh.gh_sync_configured);
    assert.ok(Object.values(a.githubSyncScopes).every(name => field(name).checked));
    assert.ok(!ui.isDirty() && !field('now').disabled);
    await field('test').onclick();
    assert.equal(field('token-message').textContent, zh.gh_sync_connected);
    assert.equal(remote.requests.length, 1);
    field('aliases').checked = false;
    node('#nh-github-sync').dispatchEvent(new Event('change'));
    assert.ok(ui.isDirty() && field('now').disabled);
    await field('save').onclick();
    assert.ok(!ui.isDirty() && !a.Config.get('githubSync').syncAliases);
    field('token').value = OTHER;
    node('#nh-github-sync').dispatchEvent(new Event('input'));
    await field('token-save').onclick();
    assert.equal(a.storage.get(TOKEN_KEY), OTHER);
    assert.equal(field('token').value, '');
    assert.ok(!JSON.stringify(ui.draft()).includes(OTHER));
    const backup = await a.SettingsBackup.snapshot();
    assert.ok(!Object.hasOwn(backup.settings, 'githubSync'));
    assert.ok(!JSON.stringify(backup).includes(OTHER));
    const saved = copy(a.Config.get('githubSync'));
    backup.settings.githubSync = { ...all, repo: 'unexpected/target', token: TOKEN };
    backup.settings[TOKEN_KEY] = TOKEN;
    backup.settings.settingsLanguage = 'en';
    const imported = a.SettingsBackup.parse(JSON.stringify(backup));
    const patch = a.pickImportedSettings(imported.settings);
    assert.ok(!Object.hasOwn(patch, 'githubSync') && !Object.hasOwn(patch, TOKEN_KEY));
    assert.ok(await a.Config.setMany(patch));
    assert.ok(await a.SettingsBackup.merge(imported));
    assert.equal(a.Config.get('settingsLanguage'), 'en');
    assert.deepEqual(JSON.parse(a.storage.get('user_settings')).githubSync, saved);
    assert.equal(a.storage.get(TOKEN_KEY), OTHER);
    await field('token-clear').onclick();
    assert.equal(field('token-state').textContent, zh.gh_sync_unconfigured);
    assert.ok(field('now').disabled && !a.storage.has(TOKEN_KEY));
    ui.destroy();
});

await group('G17 B1 超时 PUT 已落盘，另一设备追加后重启仍重放四种删除', async () => {
    for (const notify of [false, true]) {
        const remote = server(), disk = device(all), a = await tab(remote, disk);
        await seed(a, '101');
        ok(await a.marks.toggle('101', 5, 70));
        remote.intercept = req => {
            if (req.method !== 'PUT') return;
            assert.equal(remote.answer(req).status, 201);
            return 'ontimeout';
        };
        error(await a.sync.run(), 'TIMEOUT');
        assert.equal(remote.puts().length, 2);
        assert.ok(a.state.load().files.profile.inFlight.domains.bookmarks.applied);
        remote.intercept = null;
        ok(await a.blocks.restore('101'));
        ok(await a.aliases.setAll({}));
        assert.equal(await a.searches.remove(search('query101')), '');
        ok(await a.marks.toggle('101', 3, 70));
        if (notify) {
            for (const domain of ['blocklist', 'aliases', 'savedSearches', 'bookmarks']) {
                await a.sync.notifyLocalChange(domain);
                const file = a.state.load().files[a.state.fileFor(domain)];
                assert.equal(file.domains[domain].remove.length, 1, domain);
            }
            // 上传后新增又取消的条目也须保留日志，即使两份快照里都找不到它。
            ok(await a.aliases.setAll({ transient: '临时' }));
            await a.sync.notifyLocalChange('aliases');
            ok(await a.aliases.setAll({}));
            await a.sync.notifyLocalChange('aliases');
        }
        a.sync.destroy();
        const b = await tab(remote, device(all));
        ok(await b.sync.run());
        if (!notify) {
            // 远端还改过同一条记录，不能依赖“上传快照恰好是新远端的子集”。
            ok(await b.aliases.setAll({ 'tag:item101': '其他设备的修改' }));
            await b.blocks.merge([block(101, '其他设备的修改', 12)]);
        }
        await seed(b, '202');
        ok(await b.sync.run());
        const fresh = await tab(remote, disk);
        ok(await fresh.sync.run());
        const p = remote.json(PROFILE), blocks = remote.json(BLOCK).blocklist;
        assert.deepEqual(Object.keys(blocks.items), ['202']);
        assert.deepEqual(p.aliases.items, { 'tag:item202': '别名202' });
        assert.deepEqual(p.savedSearches.items, [search('query202')]);
        assert.deepEqual(p.bookmarks.items[101].pages, [5]);
        assert.deepEqual(p.bookmarks.items[202].pages, [3]);
        for (const domain of [blocks, p.bookmarks, p.savedSearches]) assert.equal(domain.removed.length, 1);
        assert.equal(p.aliases.removed.length, notify ? 2 : 1);
        const writes = remote.puts().length;
        ok(await b.sync.run());
        ok(await fresh.sync.run());
        assert.equal(remote.puts().length, writes);
        assert.equal(fresh.sync.getStatus().pendingCount, 0);
    }
});

await group('G18 B2 取消稍后阅读、删摘要、重开及下界迁移均拒绝旧标记', async () => {
    const a = await tab(server());
    await a.library.upsert(summary('101', 10));
    const offline = await a.data.snapshot('reading');
    assert.equal(await a.library.toggleReadLater('101'), false);
    const unmarkedAt = (await a.library.get('101')).readLaterAt;
    assert.ok(await a.library.remove('101'));
    const deleted = await a.data.snapshot('reading');
    const cutoff = deleted.library.deleted[101].deletedAt;
    assert.ok(cutoff >= unmarkedAt);
    const reopened = await a.library.upsert({ galleryId: '101', title: '重开' });
    assert.ok(reopened.lastOpenedAt > cutoff);
    assert.equal(reopened.readLaterAt, cutoff);
    const current = await a.data.snapshot('reading');
    const cleared = emptyReading();
    cleared.library._meta.floor = cutoff;
    await a.data.applyRemote('reading', cleared);
    assert.equal((await a.library.upsert({ galleryId: '101' })).readLaterAt, cutoff);
    const legacy = await a.data.snapshot('reading');
    legacy.library.entries[101].readLaterAt = 0;
    for (const local of [current, legacy]) {
        for (const [left, right] of [[local, offline], [offline, local]]) {
            const { library } = (await a.data.merge('reading', null, left, right)).merged;
            assert.equal(library.entries[101].readLater, false);
            assert.equal(library.entries[101].readLaterAt, cutoff);
        }
    }
    const stale = copy(offline);
    stale.library.entries[101].lastOpenedAt = cutoff + 1;
    for (const other of [cleared, deleted]) {
        const { library } = (await a.data.merge('reading', null, stale, other)).merged;
        assert.equal(library.entries[101].readLater, false);
        assert.equal(library.entries[101].readLaterAt, cutoff);
    }
});

await group('G19 B3 仅取消标记不能复活摘要，重新打开或重新标记可以', async () => {
    const a = await tab(server());
    const removed = emptyReading(), edited = emptyReading();
    for (const id of ['1', '2', '3', '4']) {
        removed.library.deleted[id] = { deletedAt: 20 };
        edited.library.entries[id] = { ...summary(id, 10), readLater: false, readLaterAt: 30 };
    }
    edited.library.entries[2].lastOpenedAt = 21;
    edited.library.entries[3].readLater = true;
    Object.assign(edited.library.entries[4], { readLater: true, readLaterAt: 20, lastOpenedAt: 20 });
    for (const [left, right] of [[removed, edited], [edited, removed]]) {
        const { library } = (await a.data.merge('reading', null, left, right)).merged;
        equal(library.deleted, { 1: { deletedAt: 20 }, 4: { deletedAt: 20 } });
        equal(Object.keys(library.entries), ['2', '3']);
        assert.equal(library.entries[2].readLater, false);
        assert.equal(library.entries[3].readLater, true);
    }
});

await group('G20 B4/B10 清空重加后再删除其他 201 本，旧页和等时页仍失效', async () => {
    const remote = server(), a = await tab(remote, device({ ...profileOnly, syncReading: false }));
    ok(await a.marks.toggle('101', 3, 70));
    ok(await a.marks.clearAll());
    ok(await a.marks.toggle('101', 5, 70));
    const local = await a.data.snapshot('bookmarks'), floor = local._meta.floor;
    assert.ok(local.items[101].updatedAt > floor);
    const cloud = profile();
    for (const at of [floor - 1, floor, floor + 1]) {
        const stale = bookmarks({ 101: bookmark([3], at) });
        for (const [left, right] of [[local, stale], [stale, local]]) {
            const result = await a.data.merge('bookmarks', null, left, right);
            equal(result.merged.items[101].pages, at > floor ? [3, 5] : [5]);
        }
    }
    cloud.bookmarks.items[101] = bookmark([3], floor - 1);
    const old = bookmarks({ 101: bookmark([3, 5], floor - 1) });
    const readded = await a.data.merge('bookmarks', old, local, cloud.bookmarks);
    equal(readded.merged.items[101].pages, [5]);
    const legacy = bookmarks({ 101: bookmark([5], floor + 1) });
    legacy._meta.floor = floor;
    const stale = bookmarks({ 101: bookmark([3], floor), 102: bookmark([2], floor) });
    const retained = await a.data.merge('bookmarks', null, legacy, stale);
    equal(retained.merged.items, { 101: bookmark([3, 5], floor + 1) });
    equal(retained.merged._meta, { floor });
    remote.put(PROFILE, cloud);
    ok(await a.sync.run());
    assert.deepEqual(remote.json(PROFILE).bookmarks.items[101].pages, [5]);
    equal(a.marks.getPages('101'), [5]);

    for (const gm4 of [false, true]) {
        const serverAB = server(), settings = { ...config, syncBlocklist: false, syncBookmarks: true };
        const first = await tab(serverAB, device(settings, { gm4 }));
        const second = await tab(serverAB, device(settings, { gm4 }));
        ok(await second.marks.toggle('101', 3, 70));
        ok(await second.sync.run());
        assert.deepEqual(serverAB.json(PROFILE).bookmarks.items[101].pages, [3]);
        await first.time.tick(1000);
        ok(await first.marks.clearAll());
        const clearedAt = (await first.marks.readSyncSnapshot())._meta.floor;
        ok(await first.marks.toggle('101', 5, 70));
        for (const id of range(201, 1000)) {
            ok(await first.marks.toggle(String(id), 2, 70));
            ok(await first.marks.clearGallery(String(id)));
        }
        const pruned = await first.marks.readSyncSnapshot();
        assert.equal(Object.keys(pruned.deleted).length, 200);
        assert.ok(clearedAt < pruned.items[101].updatedAt && pruned.items[101].updatedAt < pruned._meta.floor);
        const concurrent = bookmarks({ 101: bookmark([7], pruned._meta.floor) });
        concurrent._meta.clearedAt = clearedAt - 1;
        for (const [left, right] of [[pruned, concurrent], [concurrent, pruned]]) {
            const { merged } = await first.data.merge('bookmarks', null, left, right);
            equal(merged.items[101].pages, [5, 7]);
            assert.equal(merged._meta.clearedAt, clearedAt);
        }
        for (const [i, client] of [first, second, first, second].entries()) {
            ok(await client.sync.run());
            for (const state of [serverAB.json(PROFILE).bookmarks, await client.marks.readSyncSnapshot()]) {
                equal(state.items[101]?.pages, [5], (gm4 ? 'GM4' : 'GM') + ' / ' + (i + 1));
                equal(state._meta, { floor: pruned._meta.floor, clearedAt });
            }
        }
        const imported = await tab(server(), device(settings, { gm4 }));
        ok(await imported.marks.importSnapshot({ 101: bookmark([3], clearedAt) }));
        assert.equal((await imported.marks.importSnapshot({ 101: null, _meta: pruned._meta })).ok, false);
        equal(imported.marks.getPages('101'), [3]);
        ok(await imported.marks.importSnapshot({ ...pruned.items, _meta: pruned._meta }));
        ok(await imported.marks.importSnapshot({ 102: bookmark([3], clearedAt), 103: bookmark([6], clearedAt + 1) }));
        equal(imported.marks.exportSnapshot(), { 101: copy(pruned.items[101]), 103: bookmark([6], clearedAt + 1) });
        assert.equal((await imported.marks.readSyncSnapshot())._meta.clearedAt, clearedAt);
    }
});

await group('G21 B5 慢钟设备删除，墓碑严格晚于已见版本，第三台离线设备不能复活', async () => {
    const remote = server(), a = await tab(remote), b = await tab(remote), c = await tab(remote);
    await a.time.tick(2_000);
    const stamp = a.time.Date.now(), item = block(101, '慢钟', stamp);
    await a.blocks.merge([item]);
    await c.blocks.merge([item]);
    ok(await a.sync.run());
    ok(await b.sync.run());
    ok(await b.blocks.restore('101'));
    ok(await b.sync.run());
    assert.equal(remote.json(BLOCK).blocklist.removed[0].deletedAt, stamp + 1);
    ok(await c.sync.run());
    assert.ok(!c.blocks.has('101'));
    assert.deepEqual(remote.json(BLOCK).blocklist.items, {});
    b.progress.set('101', { page: 1, total: 70, updatedAt: stamp });
    await b.progress.pending;
    await b.progress.erase(['101']);
    await b.library.upsert({ ...summary('101', stamp), readLaterAt: stamp + 1 });
    await b.library.remove('101');
    const reading = await b.data.snapshot('reading');
    assert.equal(reading.progress[101].deletedAt, stamp + 1);
    assert.equal(reading.library.deleted[101].deletedAt, stamp + 2);
    const previous = bookmarks({ 101: bookmark([3, 5], stamp) });
    const { merged } = await b.data.merge('bookmarks', previous,
        bookmarks({ 101: bookmark([5], stamp + 1) }), bookmarks({ 101: bookmark([3], stamp + 2) }));
    assert.ok(merged.deleted[101].deletedAt > stamp + 2);
    assert.ok(merged.removed.every(record => record.deletedAt > stamp));
});

// 执行真实设置控制器。DOM 布局和点击后焦点另由 smoke 与 Chrome 模拟页验证。
function syncForm(a, lang = 'zh') {
    const nodes = new Map();
    function node(id) {
        if (!nodes.has(id)) nodes.set(id, Object.assign(new EventTarget(), { value: '', dataset: {}, textContent: '' }));
        return nodes.get(id);
    }
    const field = key => node('#nh-gh-sync-' + key);
    const t = key => a.SettingsUIDict[lang][key] || key;
    const ui = a.setupGitHubSyncSettings({ querySelector: node }, t, undefined, () => {});
    return { node, field, ui, input: () => node('#nh-github-sync').dispatchEvent(new Event('input')) };
}

function holdLock(disk, key) {
    const locks = disk.navigator.locks, { request } = locks;
    const name = 'nh-pro:' + key, gate = Promise.withResolvers();
    const holder = request(name, () => gate.promise);
    let waiting = false;
    locks.request = (target, task) => {
        if (target === name) waiting = true;
        return request(target, task);
    };
    return {
        queued: () => until(() => waiting, name),
        release() { locks.request = request; gate.resolve(); return holder; }
    };
}

await group('G22 B6 同步 GM 与 GM4 六个业务键等锁期间停用或换配置，旧任务零写入', async () => {
    for (const gm4 of [false, true]) for (const [i, key] of business.entries()) {
        const remote = server(), disk = device(all, { gm4, locks: true });
        const a = await tab(remote, disk), b = await tab(remote, disk);
        const cloud = profile();
        if (i === 0) {
            remote.put(BLOCK, blockFile({ 101: block(101) }));
            ok(await a.sync.run({ files: ['blocklist'] }));
            assert.ok(a.blocks.has('101'));
            remote.put(BLOCK, blockFile());
        } else {
            if (i === 1) cloud.reading.progress[101] = { page: 2, total: 70, updatedAt: 10 };
            if (i === 2) cloud.reading.library.entries[101] = summary('101', 10);
            if (i === 3) cloud.bookmarks.items[101] = bookmark([3], 10);
            if (i === 4) cloud.aliases.items = { 'tag:offline': '离线' };
            if (i === 5) cloud.savedSearches.items = [search('new')];
            remote.put(PROFILE, cloud);
        }
        const before = a.snapshot(), writes = [];
        disk.reject = name => { if (business.includes(name)) writes.push(name); return false; };
        const lock = holdLock(disk, key);
        const running = a.sync.run({ force: true, files: [i ? 'profile' : 'blocklist'] });
        await lock.queued();
        ok(await b.sync.saveConfig(i % 2 ? { profilePath: 'new/profile.json' } : { enabled: false }));
        if (i === 2) ok(await b.sync.saveConfig({ enabled: true })); // 相同配置，版本已变化。
        await lock.release();
        error(await running, 'INVALID_CONFIG');
        assert.deepEqual(writes, [], key);
        assert.deepEqual(a.snapshot(), before, key);
        assert.equal(remote.puts().length, 0);
        if (!i) assert.ok(a.blocks.has('101'));
    }
});

await group('G23 B7 状态键拒写不能启用同步，恢复存储、聚焦和重开仍不联网', async () => {
    for (const gm4 of [false, true]) {
        const remote = server(), disk = device({ ...config, enabled: false }, { gm4, locks: true });
        const a = await tab(remote, disk);
        await a.sync.init();
        await a.blocks.merge([block(101)]);
        const before = disk.storage.get('user_settings'), attempted = [];
        disk.reject = key => { attempted.push(key); return key === STATE_KEY; };
        error(await a.sync.saveConfig({ enabled: true }), 'STORAGE');
        assert.ok(attempted.includes(STATE_KEY) && !attempted.includes('user_settings'));
        assert.equal(disk.storage.get('user_settings'), before);
        assert.equal(a.Config.get('githubSync').enabled, false);
        disk.reject = null;
        a.focus();
        a.visibility(false);
        await a.time.tick(120_001);
        const fresh = await tab(remote, disk);
        await fresh.sync.init();
        ok(await a.sync.run({ force: true }));
        assert.equal(remote.requests.length, 0);
        ok(await fresh.sync.saveConfig({ enabled: true }));
        ok(await fresh.sync.run());
        assert.equal(remote.puts().length, 1);
        // 状态先提交，若随后设置键拒写，也不能丢掉原目标的身份、基线或待删除日志。
        ok(await fresh.blocks.restore('101'));
        await until(() => fresh.sync.getStatus().pendingCount === 1, '原目标删除日志');
        const previous = copy(fresh.state.load().files.blocklist);
        disk.reject = key => key === 'user_settings';
        error(await fresh.sync.saveConfig({ blocklistPath: 'unsaved.json' }), 'STORAGE');
        disk.reject = null;
        assert.equal(fresh.Config.get('githubSync').blocklistPath, BLOCK);
        equal(fresh.state.load().files.blocklist, previous);
        ok(await fresh.sync.run());
        assert.deepEqual(remote.json(BLOCK).blocklist.items, {});
        assert.equal(remote.gets('unsaved.json').length, 0);
    }
});

await group('G24 B8 设置过期或排队后路径变化，立即同步在首个请求前中止', async () => {
    for (const gm4 of [false, true]) {
        const remote = server(), disk = device(config, { gm4, locks: true });
        const a = await tab(remote, disk), b = await tab(remote, disk);
        await b.gm.refreshValues([TOKEN_KEY, STATE_KEY]);
        const { field, ui } = syncForm(b);
        assert.equal(field('now').disabled, false);
        const runs = [], run = b.sync.run;
        b.sync.run = options => { runs.push(options); return run(options); };
        ok(await a.sync.saveConfig({ blocklistPath: 'first.json' }));
        await field('now').onclick();
        assert.equal(runs.length, 0);
        assert.equal(field('blocklist-path').value, BLOCK);
        assert.equal(field('status').textContent, b.SettingsUIDict.zh.gh_sync_dirty);
        assert.ok(ui.isDirty() && field('now').disabled);
        assert.equal(remote.requests.length, 0);
        await field('save').onclick();
        assert.ok(!ui.isDirty() && !field('now').disabled);
        const expected = copy(b.Config.get('githubSync'));
        const lock = holdLock(disk, 'github-sync');
        const click = field('now').onclick();
        await lock.queued();
        ok(await a.sync.saveConfig({ blocklistPath: 'second.json' }));
        await lock.release();
        await click;
        assert.equal(runs.length, 1);
        equal(runs[0], { force: true, expectedConfig: expected });
        error(await run({ force: true, expectedConfig: expected }), 'INVALID_CONFIG');
        assert.equal(remote.requests.length, 0);
        assert.ok(ui.isDirty() && field('now').disabled);
        await field('save').onclick();
        await field('now').onclick();
        assert.deepEqual(remote.puts().map(req => req.path), [BLOCK]);
        ui.destroy();
    }
});

await group('G25 M1 临时令牌阻止立即同步，允许测试，清空或保存后恢复', async () => {
    for (const lang of ['zh', 'en']) {
        const remote = server(), a = await tab(remote);
        const { field, ui, input } = syncForm(a, lang);
        field('token').value = OTHER;
        input();
        assert.ok(ui.isDirty() && field('now').disabled && !field('test').disabled);
        assert.ok(field('save').disabled && !field('token-save').disabled);
        assert.equal(field('status').textContent, a.SettingsUIDict[lang].gh_sync_token_dirty);
        await field('now').onclick();
        assert.equal(remote.requests.length, 0);
        await field('test').onclick();
        assert.equal(remote.requests.length, 1);
        assert.ok(remote.requests[0].repo && remote.requests[0].headers.Authorization === 'Bearer ' + OTHER);
        assert.equal(a.storage.get(TOKEN_KEY), TOKEN);
        field('token').value = '';
        input();
        assert.ok(!ui.isDirty() && !field('now').disabled);
        field('token').value = OTHER;
        input();
        await field('token-save').onclick();
        assert.ok(!ui.isDirty() && !field('now').disabled);
        assert.equal(a.storage.get(TOKEN_KEY), OTHER);
        ui.destroy();
    }
});

await group('G26 M2 个人数据存储失败不污染黑名单快捷栏，各文件独立恢复', async () => {
    const remote = server(), a = await tab(remote, device(all));
    const cloud = profile();
    cloud.aliases.items = { sky: '星空' };
    remote.put(PROFILE, cloud);
    remote.put(BLOCK, blockFile());
    a.disk.reject = key => key === business[4];
    error(await a.sync.run(), 'STORAGE');
    const check = (blocklist, profile) => {
        const status = a.sync.getStatus();
        assert.equal(status.lastError, blocklist || profile);
        assert.equal(status.files.blocklist.lastError, blocklist);
        assert.equal(status.files.profile.lastError, profile);
        assert.equal(a.sync.getStatus('blocklist').lastError, blocklist);
        assert.equal(a.sync.getStatus('profile').lastError, profile);
    };
    check('', 'STORAGE');
    ok(await a.sync.run({ files: ['blocklist'] }));
    check('', 'STORAGE');
    a.disk.reject = null;
    ok(await a.sync.run({ files: ['profile'] }));
    check('', '');
    for (const domain of ['aliases', 'blocklist']) {
        a.disk.reject = key => key === STATE_KEY;
        await a.sync.notifyLocalChange(domain);
        const file = a.state.fileFor(domain);
        check(file === 'blocklist' ? 'STORAGE' : '', file === 'profile' ? 'STORAGE' : '');
        a.disk.reject = null;
        ok(await a.sync.run({ files: [file] }));
        check('', '');
    }
});

await group('G27 M3 手册注明事件拉取冷却，恢复默认保留同步配置和令牌', async () => {
    const manual = read('nhentai Pro.md');
    const pull = manual.split('\n').find(line => line.includes('120 秒'));
    for (const word of ['focus', 'visibilitychange', '拉取', '冷却']) assert.ok(pull?.includes(word), word);
    const reset = manual.split('\n').find(line => line.startsWith('「恢复默认」'));
    for (const word of ['保留', 'GitHub', '同步设置', '令牌']) assert.ok(reset?.includes(word), word);
    const a = await tab(server(), device(all));
    const patch = a.pickImportedSettings(a.DEFAULT_CONFIG);
    assert.ok(!Object.hasOwn(patch, 'githubSync'));
    delete patch.settingsLanguage;
    assert.ok(await a.Config.setMany(patch));
    assert.deepEqual(JSON.parse(a.storage.get('user_settings')).githubSync, all);
    assert.equal(a.storage.get(TOKEN_KEY), TOKEN);
});

await group('G28 B9/B10 删除其他 200 / 201 本后交替同步，保留稍后阅读、页书签和进度', async () => {
    const remote = server(), a = await tab(remote, device(profileOnly)), b = await tab(remote, device(profileOnly));
    const t0 = a.time.Date.now(), progress = { page: 7, total: 70, updatedAt: t0 };
    await a.library.upsert({ ...summary('101', t0), readLaterAt: t0 });
    a.progress.set('101', progress);
    await a.progress.pending;
    ok(await a.marks.toggle('101', 3, 70));
    ok(await a.sync.run());
    ok(await b.sync.run());
    await a.time.tick(1000);

    for (const count of range(201)) {
        const id = String(1000 + count);
        await a.library.upsert({ galleryId: id });
        assert.ok(await a.library.remove(id));
        a.progress.set(id, { page: 2, total: 70 });
        await a.progress.pending;
        assert.equal((await a.progress.erase([id])).size, 1);
        ok(await a.marks.toggle(id, 2, 70));
        ok(await a.marks.clearGallery(id));
        if (count < 200) continue;

        const reading = await a.data.snapshot('reading'), marks = await a.data.snapshot('bookmarks');
        for (const table of [reading.library, reading.progress, marks]) {
            if (count === 200) assert.equal(table._meta.floor, 0);
            else assert.ok(table._meta.floor > t0);
        }
        assert.equal(marks._meta.clearedAt, undefined);
        const check = ({ library, progress: records }, bookmarks, where) => {
            const item = library.entries[101];
            equal([item?.readLater, item?.readLaterAt, bookmarks.items[101], records[101]],
                [true, t0, bookmark([3], t0), progress], count + ' / ' + where);
        };
        check(reading, marks, '删除后');
        for (const [i, client] of [a, b, a, b].entries()) {
            ok(await client.sync.run());
            const cloud = remote.json(PROFILE);
            check(cloud.reading, cloud.bookmarks, '远端 ' + i);
            check(await client.data.snapshot('reading'), await client.data.snapshot('bookmarks'), '本地 ' + i);
        }
    }
});

assert.equal(passed, 28);
console.log('[github-sync] G01–G28 全部通过（28/28，纯离线）');
