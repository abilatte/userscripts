import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// 直接运行源码和实际的 Worker 脚本，检查联想与表单提交是否使用同一种查询语义。
class TestWorker {
    postMessage(message) {
        if (!this.scope) {
            this.scope = { postMessage: data => this.onmessage({ data }) };
            this.workerContext = vm.createContext({ self: this.scope });
            vm.runInContext(context.workerSource, this.workerContext);
        }
        this.scope.onmessage({ data: message });
    }
    terminate() {}
}
const disk = new Map(), watchers = new Map();
const listeners = {};
function element() {
    const classes = new Set();
    return {
        dataset: {}, children: [], attributes: {}, style: {}, isConnected: true,
        classList: {
            contains: name => classes.has(name), add: name => classes.add(name),
            remove: name => classes.delete(name),
            toggle: (name, on) => on ? classes.add(name) : classes.delete(name)
        },
        set className(value) { classes.clear(); classes.add(value); },
        get className() { return [...classes].join(' '); },
        setAttribute(name, value) { this.attributes[name] = value; },
        getAttribute(name) { return this.attributes[name]; },
        addEventListener(name, fn) { (this.listeners ??= {})[name] = fn; },
        dispatchEvent(e) { this.listeners?.[e.type]?.(e); },
        focus() { context.document.activeElement = this; },
        setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
        appendChild(child) { this.children.push(child); },
        append(...children) { this.children.push(...children); },
        set textContent(value) { this.children = []; this.text = value; },
        get textContent() { return this.text; },
        remove() { this.isConnected = false; },
        click(shiftKey = false) { return this.onclick({ shiftKey, preventDefault() {}, stopPropagation() {} }); }
    };
}
const input = element();
const form = element();
form.querySelector = () => input;
form.requestSubmit = () => { form.listeners.submit(); form.submitted = input.value; };
input.parentNode = form;
const suggestions = () => form.children.filter(el => el.className === 'nh-helper-suggestion-box' && el.isConnected);
const context = vm.createContext({
    Blob: class { constructor(parts) { context.workerSource = parts.join(''); } },
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    AbortController, setTimeout, clearTimeout, Worker: TestWorker, Event,
    GM_getValue: (key, fallback) => disk.get(key) ?? fallback,
    GM_setValue: (key, value) => disk.set(key, value),
    GM_addValueChangeListener: (key, fn) => watchers.set(key, fn),
    window: { addEventListener() {} },
    document: {
        addEventListener() {}, querySelector: () => form, getElementById: () => null,
        createElement: element,
        querySelectorAll: sel => sel === '.nh-helper-suggestion-box' ? suggestions() : []
    },
    debounce: fn => token => { listeners.scheduled = () => fn(token); }
});
for (const name of ['gm-compat', 'reader-policy', 'config-foundation', 'db', 'settings-navbar', 'search-ui', 'ui-translation']) {
    const filename = `src/modules/${name}.js`;
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
}
const { DB, Config, SavedSearches, SettingsUIDict } = vm.runInContext('({ DB, Config, SavedSearches, SettingsUIDict })', context);
const { zh, en } = SettingsUIDict;
assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
for (const key of Object.keys(zh)) {
    assert.ok(zh[key].trim() && en[key].trim(), key);
    assert.deepEqual(zh[key].match(/{\w+}/g)?.sort(), en[key].match(/{\w+}/g)?.sort(), key);
}
console.log('[PASS] SettingsUIDict 中英文键和插值严格对等，共', Object.keys(zh).length, '项');
// 同时检查模块实际引用的键、条件分支、动态前缀和独立加载时的双语兜底。
const moduleText = name => fs.readFileSync('src/modules/' + name + '.js', 'utf8');
const placeholders = text => (text.match(/{\w+}/g) || []).sort();
function checkKey(key, ...fallbacks) {
    assert.ok(Object.hasOwn(zh, key) && Object.hasOwn(en, key), '缺少文案 ' + key);
    for (const fallback of fallbacks) assert.deepEqual(placeholders(zh[key]), placeholders(fallback), key);
}
const tabs = ['browse', 'reading', 'blocklist', 'translate', 'search', 'data'];
const settingsSource = moduleText('settings-modal');
assert.deepEqual([...settingsSource.matchAll(/data-tab="(\w+)"/g)].map(m => m[1]), tabs);
assert.deepEqual([...settingsSource.matchAll(/id="tab-(\w+)"/g)].map(m => m[1]), tabs);
for (const name of ['gallery-blocklist', 'gallery-filters', 'reader-view', 'reader-thumbnails',
    'favorite-service', 'detail-explore', 'preview-modal', 'blocklist-panel', 'reading-library-ui', 'settings-modal']) {
    const source = moduleText(name);
    for (const [, key, cn, english] of source.matchAll(/\b(?:t|label|readerText|previewLabel)\('(\w+)',\s*'([^']*)',\s*'([^']*)'/g)) {
        checkKey(key, cn, english);
    }
    for (const [, fn, key] of source.matchAll(/\b(getUIText|t|tr|label)\('(\w+)'(?!\s*\+)/g)) {
        const prefix = name === 'reading-library-ui' && fn === 't' ? 'library_'
            : name === 'reader-view' && fn === 'label' ? 'reading_mode_' : '';
        checkKey(prefix + key);
    }
}
const panelSource = moduleText('blocklist-panel');
const panelKeys = new Set();
for (const [, key, cn, english] of panelSource.matchAll(/(blocklist_\w+): \['([^']*)', '([^']*)'\]/g)) {
    panelKeys.add(key);
    checkKey(key, cn, english);
}
assert.deepEqual(panelKeys, new Set(Object.keys(zh).filter(key => key.startsWith('blocklist_'))));
for (const [, key] of panelSource.matchAll(/'(blocklist_\w+)'/g)) assert.ok(panelKeys.has(key), key);
for (const [, key, cn, english] of moduleText('reading-library-ui').matchAll(/\['(library_action_\w+)', '([^']*)', '([^']*)'\]/g)) {
    checkKey(key, cn, english);
}
for (const key of ['continue','later','finished','added','removed','unmark','resume','pause','show','hide',
    'no_match','empty','confirm_all','confirm_later','confirm_progress']) checkKey('library_' + key);
for (const key of ['desc_btn_forced_no_menu','desc_btn','api_key_configured','api_key_not_configured',
    'api_key_saved','api_key_cleared','btn_save_reload','btn_save','tag_alias_unsaved','tag_alias_discard',
    'gallery_filter_summary','gallery_reveal_count','gallery_manage_blocklist','gallery_clear_filters','explore_submit']) checkKey(key);
for (const mode of ['off','inline','hover','click']) {
    checkKey('preview_' + mode);
    checkKey('hint_' + mode);
}
for (const [, name] of settingsSource.matchAll(/\breading(?:Row|Select|Number)\('(\w+)'/g)) {
    checkKey('reading_mode_' + name);
    checkKey('reading_mode_desc_' + name);
}
for (const bg of vm.runInContext('Object.keys(ReaderSettings.backgrounds)', context)) checkKey('reading_mode_' + bg);
for (const [key, vars] of Object.entries({
    reading_auto_preload:'{count}', reading_auto_concurrency:'{count}', tag_alias_invalid:'{lines}', tag_alias_saved:'{count}',
    library_bookmarks_count:'{count}', library_current:'{tab}{count}', reading_mode_page_number:'{page}'
})) checkKey(key, vars);
console.log('[PASS] 设置六页签顺序，黑名单、阅读中心、筛选、缩略图、收藏、详情和灯箱引用及双语兜底插值');
Object.assign(Config.settings, { enableSuggestions: true, enableQuickTags: true, settingsLanguage: 'zh' });
const longStars = Object.fromEntries(Array.from({ length: 35 }, (_, i) => ['star a very long name ' + i, '']));
const fragments = Object.fromEntries(Array.from({ length: 35 }, (_, i) => ['a' + i + 'beam', '']));
DB.data = {
    tag: {
        sky: '星空', 'night sky': '夜 空', ...longStars, 'star z': '星图', ...fragments,
        'z beam': '光线', light: '光', 'light with a very long name': '', 'a-light': '', 'alight': '',
        'north pole': '北极 ABC', 'abc': 'abc'
    },
    artist: { north: '北方' }
};
DB.rebuildCnIndex();
context.setupSearchUI();
for (const [raw, expected] of [
    ['-"星空"', '-tags:"sky"'],
    ['-"夜 空" 星空', '-tags:"night sky" tags:"sky"'],
    ['-artists: "北方" -tag:星空', '-artists:"north" -tags:"sky"'],
    ['artist: 星空 -"unknown title" pages:>30', 'artist:星空 -"unknown title" pages:>30'],
    ['"星空" tags:"night sky"', 'tags:"sky" tags:"night sky"']
]) {
    input.value = raw;
    form.listeners.submit();
    assert.equal(input.value, expected, raw);
}
assert.equal(DB.worker, null);
DB.ensureWorker();
for (const [raw, expected, fragment = raw] of [
    ['-星空', '-tags:"sky"'],
    ['-"星空"', '-tags:"sky"'],
    ['-"夜 空', '-tags:"night sky"'],
    ['pages:>10 -tag: "星空', '-tags:"sky"', '-tag: "星空'],
    ['tags:"sky" night   sk', 'tags:"night sky"', 'night   sk'],
    ['tags:"sky" -night   sk', '-tags:"night sky"', '-night   sk'],
    ['artist:星空', null], ['-artists: "星空"', null], ['-tags:"sky" ', null]
]) {
    const items = await DB.search(raw);
    assert.equal(items[0]?.finalValue ?? null, expected, raw);
    if (expected) assert.equal(items[0].originalMatch, fragment);
}
DB.terminateWorker();
console.log('[PASS] 负号、带空格的引号词、多空格片段与限定分类在表单和 Worker 中保持一致');

DB.ensureWorker();
const values = async query => Array.from(await DB.search(query), item => item.value);
assert.equal((await values('star'))[0], 'star z');
assert.equal((await values('beam'))[0], 'z beam');
assert.deepEqual(await values('light'), ['light', 'light with a very long name', 'a-light', 'alight']);
assert.deepEqual(await values('北极'), ['north pole']);
assert.deepEqual(await values('ABC'), ['abc', 'north pole']);
assert.deepEqual(await values('artists:北极'), []);
const worker = code => vm.runInContext(code, DB.worker.workerContext);
assert.ok(worker('index.all.han.every(item => hasCjkText(item.term))'));
assert.ok(worker('index.all.other.every(item => item.term !== "星空")'));
await DB.search('first');
await DB.search('second');
for (let i = 0; i < 30; i++) await DB.search('term' + i);
await DB.search('first');
await DB.search('last');
assert.equal(worker('queryCache.size'), 32);
assert.equal(worker('queryCache.has("first") && !queryCache.has("second")'), true);
DB.worker.postMessage({ type: 'init', data: DB.data });
assert.equal(worker('queryCache.size'), 0);
console.log('[PASS] 35 个长前缀不挤掉 star z，词边界、片段排序、混合译名、LRU 淘汰与重建清空');

const quick = form.children.find(node => node.id === 'nh-helper-quick-tags');
const exclude = quick.children.find(node => node.textContent === zh.qt_exclude);
const saved = quick.children.find(node => node.textContent === zh.qt_saved);
const tags = quick.children.find(node => node.className === 'nh-quick-scroll');
const tag = key => tags.children.find(node => node.textContent === zh[key]);
const type = value => {
    input.value = value;
    input.setSelectionRange(value.length, value.length);
    input.listeners.input();
};
type('');
input.focus();
input.listeners.focus();
assert.equal(DB.workerListeners.size, 1);
input.listeners.compositionstart();
type('星空');
await listeners.scheduled();
assert.equal(suggestions().length, 0);
assert.equal(worker('queryCache.size'), 0);
input.listeners.compositionend();
await listeners.scheduled();
assert.ok(suggestions().length);
exclude.click();
assert.equal(exclude.getAttribute('aria-pressed'), 'true');
suggestions()[0].children[0].click();
assert.equal(input.value, '-tags:"sky" ');
assert.equal(exclude.getAttribute('aria-pressed'), 'false');
for (const [text, expected] of [['-星空', '-tags:"sky" '], ['星空', 'tags:"sky" ']]) {
    type(text);
    if (text.startsWith('-')) exclude.click();
    await listeners.scheduled();
    suggestions()[0].children[0].click();
    assert.equal(input.value, expected);
}
type('pages:>10 -');
exclude.click();
tag('qt_tags').click(true);
assert.equal(input.value, 'pages:>10 -tags:""');
type('');
exclude.click();
tag('qt_pages').click(true);
assert.equal(input.value, 'pages:');
assert.equal(exclude.getAttribute('aria-pressed'), 'false');
type('');
exclude.click();
tag('qt_artists').click();
tag('qt_groups').click();
assert.equal(input.value, '-artists:"" groups:""');
for (const [query, caret, expected] of [
    ['星空 pages:>20', 1, 'tags:"sky" pages:>20'],
    ['-tags:"星空" pages:>20', 8, '-tags:"sky" pages:>20'],
    ['星空后缀', 2, 'tags:"sky" 后缀']
]) {
    type(query);
    input.setSelectionRange(caret, caret);
    await listeners.scheduled();
    suggestions()[0].children.find(row => row.innerHTML.includes('星空')).click();
    assert.equal(input.value, expected);
}
console.log('[PASS] 词中联想消耗同词后缀，保留负号、后续条件和无关文本');
input.listeners.blur();
assert.equal(DB.workerListeners.size, 0);
DB.terminateWorker();

// 模拟聚焦时词库还没有返回，随后建索引。期间不轮询。
const original = DB.data;
DB.data = {};
input.listeners.focus();
type('星空');
await listeners.scheduled();
assert.equal(suggestions().length, 0);
DB.data = original;
DB.syncWorker();
await listeners.scheduled();
assert.equal(suggestions().length, 1);
console.log('[PASS] Worker 就绪通知、输入法组合期、联想与快捷标签单次排除、已有负号和 pages');

const key = 'nh_saved_searches_v1';
const panel = quick.children.find(node => node.className === 'nh-saved-panel');
const [editor, list] = panel.children;
const [name, add] = editor.children;
const raw = '  -"夜 空"   星空 pages:>20  ';
const query = '-tags:"night sky" tags:"sky" pages:>20';
type(raw);
saved.click();
assert.equal(panel.hidden, false);
assert.equal(suggestions().length, 0);
name.value = '<b>夜</b>';
await add.click();
assert.deepEqual(JSON.parse(disk.get(key)), [{ name: '<b>夜</b>', raw, query }]);
assert.equal(list.children[0].children[0].textContent, '<b>夜</b>');
const old = list.children[0].children[1];
const remote = items => {
    const value = JSON.stringify(items);
    const prev = disk.get(key);
    disk.set(key, value);
    watchers.get(key)(key, prev, value, true);
};
const other = { name: '其他标签页', raw: 'sky', query: 'sky' };
remote([other, ...SavedSearches.read()]);
assert.equal(list.children.length, 2);
await old.click();
assert.deepEqual(JSON.parse(disk.get(key)), [other]);
await SavedSearches.save(raw, '夜空');
await SavedSearches.save(raw, '新名称');
assert.equal(SavedSearches.read().length, 2);
assert.equal(SavedSearches.read()[0].name, '新名称');
DB.data = {};
list.children[0].children[0].click();
assert.equal(form.submitted, query);
assert.equal(input.value, query);
assert.equal(panel.hidden, true);
DB.data = original;
assert.equal(await SavedSearches.save('   ', ''), 'saved_search_no_query');
for (let i = 2; i < 30; i++) await SavedSearches.save('q' + i, '');
const full = disk.get(key);
assert.equal(await SavedSearches.save('overflow', ''), 'saved_search_full');
assert.equal(disk.get(key), full);
assert.equal(SavedSearches.read().length, 30);
assert.equal(await SavedSearches.save('q2', 'rename'), '');
assert.equal(SavedSearches.read().length, 30);
assert.deepEqual([...disk.keys()], [key]);
input.listeners.blur();
DB.terminateWorker();
console.log('[PASS] 常用组合原文与规范化查询、命名、跨页增删、无词库回填提交、去重和 30 条上限');

// 可选无布局 DOM 检查：--dom [jsdom 目录]。直接加载生产模块，无需生成用户脚本。
if (process.argv[2] === '--dom') {
    const { createRequire } = await import('node:module');
    const path = await import('node:path');
    const require = createRequire(import.meta.url);
    const { JSDOM } = require(process.argv[3] ? path.resolve(process.argv[3]) : 'jsdom');
    for (const mobile of [true, false]) {
        const dom = new JSDOM(`<nav><ul class="menu left"></ul><a href="/logout/">Logout</a></nav>
            <form action="/search/"><input name="q"><div role="listbox"><div class="nh-saved-searches"></div>
            <div class="nh-recent-searches"></div></div></form>
            <div id="tags"><div class="tag-container">Tags: <a class="tag" href="/tag/sky/">sky</a></div></div>`,
            { url: 'https://offline.invalid/g/101/', runScripts: 'outside-only', pretendToBeVisual: true });
        try {
            const win = dom.window, doc = win.document;
            const style = doc.createElement('style');
            style.textContent = fs.readFileSync('src/styles/base.css', 'utf8');
            doc.head.appendChild(style);
            const $ = selector => doc.querySelector(selector);
            const posts = [], storage = new Map();
            let failWrite = false;
            const get = (key, fallback) => storage.get(key) ?? fallback;
            const set = (key, value) => {
                if (failWrite) throw Error('quota');
                storage.set(key, value);
            };
            Object.assign(win, {
                matchMedia: () => ({ matches: mobile }), scrollTo() {},
                _n_app: { options: { blacklisted_tags: [19] } },
                GalleryMeta: { get: async () => ({ tags: [{ id: 17, name: 'sky', type: 'tag', url: '/tag/sky/' }] }) },
                fetch: async (_, options) => {
                    posts.push(JSON.parse(options.body));
                    return Response.json({});
                },
                ...mobile ? { GM: { getValue: async (...a) => get(...a), setValue: async (...a) => set(...a) } }
                    : { GM_getValue: get, GM_setValue: set }
            });
            const scope = dom.getInternalVMContext();
            for (const name of ['gm-compat', 'reader-policy', 'config-foundation', 'dom-utils', 'db', 'tag-aliases', 'settings-navbar',
                'settings-modal', 'detail-blacklist', 'search-ui', 'gallery-runtime-bridge', 'image-loader', 'preview-modal']) {
                const filename = 'src/modules/' + name + '.js';
                vm.runInContext(fs.readFileSync(filename, 'utf8'), scope, { filename });
            }
            const { GMCompat, Config, DB, SiteBlacklist } = vm.runInContext('({ GMCompat, Config, DB, SiteBlacklist })', scope);
            await GMCompat.init();
            Config.load();
            await GMCompat.flush();
            let revealed;
            win.HTMLElement.prototype.scrollIntoView = function() { revealed = this; };
            win.showSettingsModal();
            assert.deepEqual([...doc.querySelectorAll('.nh-tab-btn')].map(el => el.dataset.tab), tabs);
            assert.deepEqual([...doc.querySelectorAll('.nh-tab-btn')].map(el => el.textContent),
                ['浏览', '阅读', '黑名单', '翻译', '搜索与筛选', '数据与调试']);
            const body = () => $('.nh-modal-body');
            $('#nh-tab-reading').click();
            assert.equal(revealed, $('#nh-tab-reading'));
            assert.equal($('#tab-reading #cfg-reading-mode-preload').placeholder, '自动 · 当前 ' + (mobile ? 2 : 3) + ' 页');
            assert.equal($('#cfg-reading-mode-concurrency + button').textContent, '自动 · 当前 ' + (mobile ? 2 : 4) + ' 张');
            body().scrollTop = 60;
            $('#nh-tab-data').click();
            assert.equal(body().scrollTop, 0);
            body().scrollTop = 100;
            $('#nh-tab-reading').click();
            assert.equal(body().scrollTop, 60);
            $('#nh-lang-switch').click();
            assert.equal(body().scrollTop, 60);
            assert.equal($('#nh-settings-save').textContent, en.btn_save_reload);
            $('#nh-tab-data').click();
            assert.equal(body().scrollTop, 100);
            $('#nh-lang-switch').click();
            $('#nh-tab-translate').click();
            assert.equal($('#nh-settings-save').textContent, zh.btn_save);
            $('#cfg-trans').click();
            assert.ok($('#cfg-trans-mode + button').disabled);
            assert.equal($('#nh-settings-save').textContent, zh.btn_save_reload);
            $('#cfg-trans').click();
            assert.equal($('#nh-settings-save').textContent, zh.btn_save);
            $('#nh-settings-cancel').click();

            win.setupLanguageFilterUI();
            const select = el => el.onclick({ stopPropagation() {} });
            const oldFilter = Config.get('langFilter');
            await select($('.nh-lang-item'));
            assert.deepEqual([...oldFilter], []);
            assert.deepEqual([...Config.get('langFilter')], ['29963']);
            failWrite = true;
            await select($('.nh-lang-all'));
            assert.deepEqual([...Config.get('langFilter')], ['29963']);
            assert.equal($('.nh-lang-item').getAttribute('aria-checked'), 'true');
            assert.equal($('.nh-toast-error').textContent, zh.storage_write_failed);
            assert.equal(Config.dirty.has('langFilter'), false);
            failWrite = false;
            await select($('.nh-lang-all'));
            assert.deepEqual([...Config.get('langFilter')], []);

            await win.refreshDetailQuickBlacklistButtons();
            const toggle = () => win.handleQuickBlacklistToggle({ preventDefault() {}, stopPropagation() {},
                currentTarget: $('.nh-tag-blacklist-btn') });
            await toggle();
            const expired = $('.nh-blacklist-undo');
            await toggle();
            await expired.onclick();
            const undo = $('.nh-blacklist-undo');
            await undo.onclick();
            await undo.onclick();
            assert.deepEqual(posts, [{ added: [17], removed: [] }, { added: [], removed: [17] }, { added: [17], removed: [] }]);
            assert.deepEqual([...SiteBlacklist.tagSet], [19, 17]);
            await toggle();
            await toggle();
            await $('.nh-blacklist-undo').onclick();
            assert.deepEqual(posts.at(-1), { added: [], removed: [17] });
            assert.deepEqual([...SiteBlacklist.tagSet], [19]);
            $('#tags a').href = '/tag/unknown/';
            await win.refreshDetailQuickBlacklistButtons();
            assert.equal($('.nh-tag-blacklist-btn'), null);

            Config.settings.enableSuggestions = false;
            DB.data = { tag: { sky: '星空' } };
            DB.rebuildCnIndex();
            win.visualViewport = Object.assign(new win.EventTarget(), { height: 280, offsetTop: 10, width: 390 });
            win.setupSearchUI();
            const input = $('input[name=q]');
            input.value = '星空';
            input.focus();
            const official = $('form > [role=listbox]');
            assert.equal(win.getComputedStyle($('#nh-helper-quick-tags')).display, 'flex');
            assert.equal(win.getComputedStyle(official).translate, '0 var(--nh-quick-height)');
            const panel = $('.nh-saved-panel');
            panel.getBoundingClientRect = () => ({ top: 120 });
            $('#nh-helper-quick-tags [aria-expanded]').click();
            assert.equal($('.nh-saved-editor input').form, null);
            assert.equal(panel.style.maxHeight, '162px');
            win.visualViewport.height = 220;
            win.visualViewport.dispatchEvent(new win.Event('resize'));
            assert.equal(panel.style.maxHeight, '102px');
            assert.ok($('form').classList.contains('nh-saved-open'));
            assert.equal(win.getComputedStyle(official).display, 'none');
            $('.nh-saved-editor input').value = '夜空';
            await $('.nh-saved-editor button').onclick();
            input.value = 'another';
            await $('.nh-saved-editor button').onclick();
            $('.nh-saved-row button:last-child').click();
            await GMCompat.flush();
            assert.equal(panel.hidden, false);
            assert.equal(doc.querySelectorAll('.nh-saved-row').length, 1);
            let submitted;
            $('form').onsubmit = e => { e.preventDefault(); submitted = new win.FormData(e.target).get('q'); };
            $('.nh-saved-row button').click();
            assert.equal(submitted, 'tags:"sky"');
            assert.equal(panel.hidden, true);
            assert.notEqual(win.getComputedStyle(official).display, 'none');
            console.log('[PASS] DOM', mobile ? '移动策略 / GM4' : '桌面策略 / GM 同步',
                '六分类、滚动恢复、语言回滚、详情撤销与清理、视口高度、收藏提交');
        } finally {
            dom.window.close();
        }
    }
}
