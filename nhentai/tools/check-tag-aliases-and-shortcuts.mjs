// node tools/check-tag-aliases-and-shortcuts.mjs [--browser]
// 默认只需 Node。直接加载生产模块，不依赖构建顺序，也不改写发布脚本。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const key = 'nh_tag_aliases_v1';
const read = name => fs.readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
const modules = ['gm-compat', 'reader-policy', 'config-foundation', 'dom-utils', 'styles-utils', 'db',
    'settings-navbar', 'tag-aliases', 'search-ui', 'content-translation', 'preview-session', 'preview-modal',
    'preview', 'shortcuts-help'];
const source = modules.map(name => read('modules/' + name + '.js')).join('\n');
const plain = value => JSON.parse(JSON.stringify(value));

// 使用真实构建清单检查依赖顺序、同一 IIFE 内的重名和语法错误。
{
    const build = fs.readFileSync(new URL('../build-userscript.mjs', import.meta.url), 'utf8');
    const files = [...build.matchAll(/^\s*'src\/([^']+\.(?:js|css))',/gm)].map(match => match[1]);
    const search = files.indexOf('modules/search-ui.js');
    assert(search > 0 && files.includes('modules/bootstrap.js'));
    for (const [name, after] of [['tag-aliases', 'db'], ['page-bookmarks', 'reader-progress'], ['shortcuts-help', 'reading-mode']]) {
        const i = files.indexOf('modules/' + after + '.js');
        assert(i >= 0);
        assert.equal(files[i + 1], 'modules/' + name + '.js');
    }
    const bundle = files.map(file => file.endsWith('.css')
        ? 'const ' + file.split('/').pop().slice(0, -4) + 'Css = ' + JSON.stringify(read(file)) + ';'
        : read(file)).join('\n');
    const location = new URL('https://offline.invalid/');
    let starts = 0;
    new vm.Script(bundle, { filename: 'nhentai-in-memory.js' }).runInNewContext({
        location, URL, URLSearchParams, IntersectionObserver: class {}, matchMedia: () => ({ matches: false }),
        window: { location, addEventListener() {} },
        document: { readyState: 'loading', addEventListener(type) { if (type === 'DOMContentLoaded') starts++; } }
    }, { timeout: 3000 });
    assert.equal(starts, 1);
    console.log('[PASS] 同一作用域内组装全部源码与样式，启动监听仅注册一次');
}

{
    // 即使有的存储一直未就绪、有的初始化失败，同步 UI 和全局监听也应当立即安装。
    const bootstrap = read('modules/bootstrap.js');
    const phase = (start, end) => bootstrap.slice(bootstrap.indexOf(start), bootstrap.indexOf(end));
    const calls = [], warnings = [];
    const noop = () => {};
    const context = {
        console: { warn(message) { warnings.push(message); } },
        Styles: { inject: noop }, bindSiteBlacklist: noop, SiteBlacklist: { init: noop },
        GalleryBlocklist: { init() { calls.push('blocks'); return new Promise(noop); } },
        TagAliases: { init() { calls.push('aliases'); throw Error('sync'); } },
        PageBookmarks: { async init() { calls.push('bookmarks'); throw Error('async'); } },
        ShortcutsHelp: { init() { calls.push('help'); } },
        Diagnostics: { sync: noop }, setupSettingsUI() { calls.push('settings'); },
        updatePageSettingsButton: noop, setupLanguageFilterUI: noop, runLanguageFilter: noop,
        runUITranslation: noop, refreshDetailQuickBlacklistButtons: noop, ReadingMode: { refresh: noop },
        debounce: noop, refreshPreviewLayout: noop, previewWide: { addEventListener: noop },
        previewPointer: { addEventListener: noop }, document: { addEventListener: noop }
    };
    vm.runInNewContext(phase('function initCoreUI', 'async function initSearchAndTranslation')
        + phase('function handlePreviewKeyNavigation', 'function isUserscriptPageName')
        + 'initCoreUI(); bindGlobalInteractions();', context);
    assert.deepEqual(calls, ['blocks', 'aliases', 'bookmarks', 'settings', 'help']);
    // 跨 VM 接收 Promise 还需要一次 thenable 同化，等当前微任务队列排空。
    await new Promise(setImmediate);
    assert.equal(warnings.length, 2);
    assert(warnings[0].includes('TagAliases') && warnings[1].includes('PageBookmarks'));
    console.log('[PASS] 存储阻塞、同步异常和异步拒绝均不影响同步设置与快捷键监听');
}

function sandbox(gm4 = false, store = new Map()) {
    const listeners = new Map();
    const warnings = [];
    let reject = false;
    const getValue = (name, fallback) => store.get(name) ?? fallback;
    const setValue = (name, value) => {
        if (reject && name === key) return false;
        store.set(name, value);
    };
    const addValueChangeListener = (name, fn) => {
        assert(!listeners.has(name), '重复的存储监听器 ' + name);
        listeners.set(name, fn);
    };

    class Element extends EventTarget {
        constructor(tag) {
            super();
            this.tag = tag;
            this.className = this.value = this.text = '';
            this.children = [];
            this.attrs = {};
            this.dataset = {};
            this.style = {};
            this.writes = 0;
            this.classList = {
                contains: name => this.className.split(' ').includes(name),
                add: name => { if (!this.classList.contains(name)) this.className += ' ' + name; },
                remove: name => { this.className = this.className.split(' ').filter(c => c !== name).join(' '); },
                toggle: (name, state) => state ? this.classList.add(name) : this.classList.remove(name)
            };
        }
        get textContent() { return this.text + this.children.map(node => node.textContent).join(''); }
        set textContent(value) { this.text = value; this.children = []; this.writes++; }
        setAttribute(name, value) { this.attrs[name] = String(value); }
        getAttribute(name) { return name === 'title' ? this.title : this.attrs[name]; }
        removeAttribute(name) {
            if (name === 'title') delete this.title;
            if (name.startsWith('data-')) delete this.dataset[name.slice(5).replace(/-(.)/g, (_, c) => c.toUpperCase())];
            delete this.attrs[name];
        }
        get isConnected() { return this === document || !!this.parentNode?.isConnected; }
        get childElementCount() { return this.children.length; }
        append(...children) { for (const node of children) this.appendChild(node); }
        appendChild(node) { this.children.push(node); node.parentNode = node.parentElement = this; return node; }
        remove() {
            if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(node => node !== this);
            this.parentNode = this.parentElement = null;
        }
        matches(selector) {
            if (selector.includes('[data-nh-translated]')) return !!this.dataset.nhTranslated;
            if (selector.includes('[aria-modal=')) return this.attrs['aria-modal'] === 'true' && !this.hidden;
            if (selector === '#nh-preview-modal[open]') return this.id === 'nh-preview-modal' && !!this.open;
            if (selector.includes('.tag-popup.is-loaded')) return this.className === 'tag-popup is-loaded';
            if (selector === 'dialog:modal') return this.open;
            if (selector.includes('[contenteditable')) return ['input', 'textarea', 'select'].includes(this.tag);
            if (selector === 'form[action="/search/"]') return this.tag === 'form';
            if (selector === 'input[name="q"]') return this.attrs.name === 'q';
            if (selector === '.tag .name, a.tagchip .name' || selector === 'span.name') return this.className === 'name';
            if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
            return selector === this.tag || selector === '#' + this.id;
        }
        querySelectorAll(selector) {
            return this.children.flatMap(n => [...(n.matches(selector) ? [n] : []), ...n.querySelectorAll(selector)]);
        }
        querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
        closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest(selector); }
        getBoundingClientRect() { return { left: 0, top: 0, width: 300, height: 36 }; }
        focus() { document.activeElement = this; }
        setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
        scrollIntoView() {}
        showModal() { this.open = true; }
        close() { this.open = false; queueMicrotask(() => this.dispatchEvent(new Event('close'))); }
    }

    const document = new Element('html');
    document.documentElement = document;
    document.clientWidth = 1200;
    document.createElement = tag => new Element(tag);
    document.getElementById = id => document.querySelector('#' + id);
    document.body = document.appendChild(new Element('body'));
    document.body.focus();
    const location = new URL('https://offline.invalid/');
    const window = Object.assign(new EventTarget(), {
        location, innerWidth: 1200, innerHeight: 800, scrollX: 0, scrollY: 400, scrollTo() {},
        getComputedStyle: node => node.style
    });
    const context = vm.createContext({
        window, location, document, URL, AbortController, Event, setTimeout, clearTimeout,
        requestAnimationFrame: fn => fn(), console: { warn: (...args) => warnings.push(args) },
        readerCss: '', previewCss: '', diagnosticsCss: '', matchMedia: () => ({ matches: false }),
        ...gm4 ? { GM: { getValue: async (...a) => getValue(...a), setValue: async (...a) => setValue(...a),
            deleteValue: async name => store.delete(name), addValueChangeListener } }
            : { GM_getValue: getValue, GM_setValue: setValue, GM_addValueChangeListener: addValueChangeListener }
    });
    const api = vm.runInContext(source + '\n({GMCompat, Config, SettingsUIDict, TagAliases, ShortcutsHelp, ' +
        'OverlayScrollLock, DB, DB_VERSION, lookupTagTranslation, runContentTranslation, setupSearchUI, buildTagList})', context);
    Object.assign(api.Config.settings, { settingsLanguage: 'zh', enableTranslation: true, translationMode: 'clean',
        enableQuickTags: false, enableSuggestions: true, searchSuggestionMode: 'auto' });
    return { ...api, document, window, context, store, warnings, reject: flag => { reject = flag; },
        remote: () => listeners.get(key)(key, undefined, '{"old":"过期通知"}', true) };
}

{
    const { TagAliases: aliases, DB_VERSION } = sandbox();
    assert.equal(DB_VERSION, 7);
    const input = [' # 注释', '', ' Artist:Hanput = 汉普特 ', 'sole FEMALE => 单女主', 'artist:foo',
        'tag:a => A=B', 'unknown:foo = 名', ' :wrong = 名', 'bad = ', 'tag: = 空', 'x = ' + '字'.repeat(65),
        ' tag:A = 甲=乙', 'emoji = ' + '🌟'.repeat(64), '__proto__ = 名', 'a:b:c = 名', 'word:译名'];
    const parsed = aliases.parseLines(input.join('\r\n'));
    assert.deepEqual([...parsed.invalidLines], [5, 7, 8, 9, 10, 11, 14, 15, 16]);
    assert.equal(parsed.truncated, false);
    assert.equal(aliases.formatLines(parsed.entries),
        'artist:hanput = 汉普特\nemoji = ' + '🌟'.repeat(64) + '\nsole female = 单女主\ntag:a = 甲=乙');
    assert.deepEqual(aliases.parseLines(aliases.formatLines(parsed.entries)).entries, parsed.entries);
    const lines = Array.from({ length: 501 }, (_, i) => 'tag:k' + i + ' = 星' + i);
    const full = aliases.parseLines(lines.concat('tag:k0 => 新值').join('\n'));
    assert.equal(full.truncated, true);
    assert.equal(Object.keys(full.entries).length, 500);
    assert.equal(full.entries['tag:k0'], '新值');
    assert(!Object.hasOwn(full.entries, 'tag:k500'));
    assert.deepEqual(plain(await aliases.setAll({ ...full.entries, extra: '额外' })), { ok: true, count: 500 });
    assert.equal(aliases.search('星').length, 12);
    assert.equal(aliases.search('星', 3).length, 3);
    assert.equal(aliases.search('星', 0).length, 0);
    assert.equal(aliases.search('').length, 0);
    await aliases.importSnapshot({ extra: '额外' });
    assert.equal(aliases.lookup('extra'), '');
    assert.equal(aliases.lookup('k0', 'tag'), '新值');
    console.log('[PASS] 别名语法、行号、往返、64 字符与 500 条上限、搜索限额');
}

for (const gm4 of [false, true]) {
    const store = new Map([[key, '{"sky":"天空"}']]);
    const env = sandbox(gm4, store);
    const { TagAliases: aliases, GMCompat: gm } = env;
    await gm.init();
    await Promise.all([aliases.init(), aliases.init()]);
    assert.equal(aliases.lookup('Sky', 'artist'), '天空');
    const calls = [];
    const off = aliases.subscribe(changed => calls.push([...changed]));
    const values = {
        ' Artist:Sky ': ' 蓝天 ', sky: '天空', 'character:rem': '雷姆', 'parody:fate': '命运',
        'tag:sole female': '单女主', 'group:bar': 'Bar 社', 'language:chinese': '汉语', 'category:manga': '漫画'
    };
    assert.deepEqual(plain(await aliases.setAll(values)), { ok: true, count: 8 });
    assert.equal(aliases.lookup(' SKY ', ' ARTIST '), '蓝天');
    assert.equal(aliases.lookup('sky', 'tag'), '天空');
    assert.equal(aliases.lookup('unknown'), '');
    assert.equal(aliases.lookup('constructor'), '');
    assert.equal(JSON.parse(store.get(key))['artist:sky'], '蓝天');
    assert.deepEqual(plain(aliases.search('女主')), [
        { raw: 'tag:sole female', namespace: 'tag', name: 'sole female', alias: '单女主' }
    ]);
    assert.equal(aliases.search(' SoLE ')[0].name, 'sole female');
    assert.equal(aliases.search('artist:sky')[0].raw, 'artist:sky');
    assert.equal(aliases.search('BAR 社')[0].namespace, 'group');
    assert.equal(aliases.search('天空')[0].namespace, '');
    const copy = aliases.getAll();
    copy.sky = '副本';
    const snapshot = plain(aliases.exportSnapshot());
    assert.equal(snapshot.sky, '天空');
    await aliases.refresh();
    assert.equal(calls.length, 1);
    assert(!calls[0].includes('sky'));
    env.reject(true);
    assert.deepEqual(plain(await aliases.setAll({ bad: '拒写' })), { ok: false, count: 8 });
    assert.equal(await gm.flush(), false);
    assert.deepEqual(plain(aliases.getAll()), snapshot);
    assert.deepEqual(JSON.parse(store.get(key)), snapshot);
    assert.equal(calls.length, 1);
    env.reject(false);
    const other = sandbox(gm4, store).TagAliases;
    await other.init();
    assert.deepEqual(plain(other.getAll()), snapshot);
    assert((await other.setAll({ sky: '另一页', local: '保留' })).ok);
    await env.remote();
    assert.equal(aliases.lookup('sky'), '另一页');
    assert.equal(aliases.lookup('rem', 'character'), '');
    assert.equal(calls.length, 2);
    off();
    // 模拟另一页刚写完，通知尚未到达。导入必须重读，不能覆盖新值。
    assert((await other.setAll({ sky: '最新', local: '保留' })).ok);
    assert.deepEqual(plain(await aliases.importSnapshot(snapshot)), { ok: true, count: 9 });
    assert.equal(aliases.lookup('sky'), '最新');
    assert.equal(aliases.lookup('local'), '保留');
    assert.equal(aliases.lookup('rem', 'character'), '雷姆');
    assert.equal(calls.length, 2);
    const saved = store.get(key);
    for (const bad of [null, [], 'not-json', { tag: {} }, JSON.parse('{"__proto__":"bad"}')]) {
        assert.equal((await aliases.importSnapshot(bad)).ok, false);
        assert.equal(store.get(key), saved);
    }
    assert((await aliases.setAll({})).ok);
    assert.equal(aliases.formatLines(), '');
    assert(!env.warnings.some(args => String(args[0]).includes('Tag alias update failed')));
    console.log('[PASS] 预读、优先级、拒写回滚、跨页监听、取消订阅、备份合并与非法数据保护 / ' + (gm4 ? 'GM4' : 'GM'));
}

for (const gm4 of [false, true]) {
    const base = { change: '旧值', remove: '删除', keep: '原值', gone: '另一页删除' };
    const store = new Map([[key, JSON.stringify(base)]]);
    const a = sandbox(gm4, store).TagAliases, b = sandbox(gm4, store).TagAliases;
    await Promise.all([a.init(), b.init()]);
    const loaded = a.getAll();
    const edit = { change: '新值', keep: '原值', gone: '另一页删除', added: '本页新增' };
    assert.ok((await b.setAll({ change: '旧值', remove: '删除', keep: '已更新', remote: '另一页新增' })).ok);
    assert.ok((await a.setAll(edit, loaded)).ok);
    const merged = { change: '新值', keep: '已更新', added: '本页新增', remote: '另一页新增' };
    assert.deepEqual(JSON.parse(store.get(key)), merged);
    assert.deepEqual(plain(a.getAll()), merged);

    const extra = Object.fromEntries(Array.from({ length: 496 }, (_, i) => ['k' + i, '值']));
    const full = { ...merged, ...extra };
    assert.ok((await b.setAll(full)).ok);
    const saved = store.get(key);
    const overflow = await a.setAll({ ...merged, change: '未提交', extra: '超限' }, merged);
    assert.ok(!overflow.ok && overflow.full);
    assert.equal(store.get(key), saved, '超限不部分提交，不挤掉其他页的条目');
    const replacement = { ...merged, extra: '补位' };
    delete replacement.change;
    assert.ok((await a.setAll(replacement, merged)).ok);
    assert.deepEqual(plain(a.getAll()), { ...replacement, ...extra });
    console.log('[PASS] 别名按编辑差量保留跨页增删改，合并超限原子拒绝，删除后补位 / ' + (gm4 ? 'GM4' : 'GM'));
}

for (const gm4 of [false, true]) {
    const base = Object.fromEntries(Array.from({ length: 500 }, (_, i) => ['k' + i, '值' + i]));
    const persisted = { ...base, last: '第 501 条' };
    const raw = JSON.stringify(persisted);
    const store = new Map([[key, raw]]);
    let writes = 0;
    store.set = (name, value) => {
        if (name === key) writes++;
        return Map.prototype.set.call(store, name, value);
    };
    const { TagAliases: aliases } = sandbox(gm4, store);
    await aliases.init();
    // 面板只见过前 500 条。修改一条不代表同意删除存储里未见的第 501 条。
    const result = await aliases.setAll({ ...base, k0: '未提交' }, base);
    assert.ok(!result.ok && result.full && result.limitExceeded);
    assert.ok((await aliases.importSnapshot({ extra: '导入' })).limitExceeded);
    assert.equal(writes, 0);
    assert.equal(store.get(key), raw);
    const loaded = aliases.getAll();
    assert.deepEqual(plain(loaded), persisted);
    assert.ok(aliases.parseLines(aliases.formatLines(loaded)).truncated);
    const draft = { ...loaded, k0: '已提交' };
    delete draft.k1;
    const parsed = aliases.parseLines(aliases.formatLines(draft));
    assert.equal(parsed.truncated, false);
    assert.deepEqual(plain(await aliases.setAll(parsed.entries, loaded)), { ok: true, count: 500 });
    assert.deepEqual(JSON.parse(store.get(key)), draft);
    console.log('[PASS] 存储已有 501 条时拒绝超限编辑与导入，显式删至 500 条后保留末项 / ' + (gm4 ? 'GM4' : 'GM'));
}

{
    const { TagAliases, store, window } = sandbox();
    await TagAliases.setAll(new Map([['sky', '晴空']]));
    store.set(key, '{bad');
    assert.equal(await TagAliases.refresh(), false);
    assert.equal(TagAliases.lookup('sky'), '晴空');
    assert.throws(() => TagAliases.exportSnapshot(), /unavailable/);
    store.set(key, '{"sky":"云天"}');
    window.dispatchEvent(new Event('focus'));
    assert.equal(TagAliases.lookup('sky'), '云天');
    store.delete(key);
    window.dispatchEvent(new Event('focus'));
    assert.equal(TagAliases.lookup('sky'), '');
    console.log('[PASS] 损坏存储阻止错误备份，重新聚焦恢复并同步删除');
}

{
    const { TagAliases, DB, runContentTranslation, lookupTagTranslation, buildTagList, document, warnings, context } = sandbox();
    await TagAliases.init();
    const tag = (name, href) => {
        const link = document.body.appendChild(document.createElement('a'));
        link.setAttribute('href', href);
        const span = link.appendChild(document.createElement('span'));
        span.className = 'name';
        span.textContent = name;
        return span;
    };
    const sky = tag('Sky', '/artist/sky/');
    const same = tag('sky', '/tag/sky/');
    const category = tag('Manga', '/category/manga/');
    const hyphen = tag('x-ray', '/tag/x-ray/');
    runContentTranslation();
    await TagAliases.setAll({ 'artist:sky': '别名', 'category:manga': '自定义分类', 'x-ray': '射线' });
    assert.equal(sky.textContent, '别名');
    assert.equal(category.textContent, '自定义分类');
    assert.equal(hyphen.textContent, '射线');
    await TagAliases.setAll({});
    assert.equal(sky.textContent, 'Sky');
    assert.equal(hyphen.textContent, 'x-ray');
    DB.data = { tag: { sky: '天空', 'x-ray': '光线' }, artist: { sky: '作者' } };
    runContentTranslation();
    assert.equal(sky.textContent, '作者');
    assert.equal(same.textContent, '天空');
    assert.equal(hyphen.textContent, '光线');
    const writes = same.writes;
    const meta = { tags: [{ type: 'artist', name: 'sky' }] };
    const gallery = document.body.appendChild(document.createElement('div'));
    gallery.className = 'gallery';
    gallery.dataset.gid = '123';
    const popup = gallery.appendChild(document.createElement('div'));
    popup.className = 'tag-popup is-loaded';
    const previews = vm.runInContext('previewStates', context);
    previews.set('123', { meta, tagsHtml: '旧缓存' });
    previews.set('456', { meta: { tags: [{ type: 'artist', name: 'hanput' }] }, tagsHtml: '未变缓存' });
    const lightbox = document.body.appendChild(document.createElement('dialog'));
    lightbox.id = 'nh-preview-modal';
    lightbox.showModal();
    const drawer = lightbox.appendChild(document.createElement('aside'));
    drawer.id = 'nh-light-drawer';
    drawer.append(document.createElement('span'));
    const detail = lightbox.appendChild(document.createElement('a'));
    detail.className = 'nh-light-detail';
    detail.pathname = '/g/123/';
    let session = 'first';
    const preview = vm.runInContext('PreviewModal', context);
    Object.defineProperty(preview, 'sessionId', { get: () => session });
    preview.isSessionCurrent = id => id === session;
    context.GalleryMeta = { get: async id => { assert.equal(id, '123'); return meta; } };
    await TagAliases.setAll({ 'artist:sky': '<自定义>', 'tag:x-ray': '透视' });
    assert.equal(lookupTagTranslation('Sky', 'artist').cnName, '<自定义>');
    assert.equal(sky.textContent, '<自定义>');
    assert.equal(hyphen.textContent, '透视');
    assert.match(buildTagList([{ type: 'artist', name: 'sky' }]), /&lt;自定义&gt;/);
    assert.match(popup.innerHTML, /&lt;自定义&gt;/);
    assert.equal(drawer.innerHTML, popup.innerHTML);
    const translated = sky.writes;
    runContentTranslation();
    await TagAliases.refresh();
    assert.equal(sky.writes, translated);
    assert.equal(same.writes, writes);
    await TagAliases.setAll({ sky: '通用' });
    assert.equal(sky.textContent, '通用');
    assert.equal(same.textContent, '通用');
    await TagAliases.setAll({});
    assert.equal(sky.textContent, '作者');
    assert.equal(hyphen.textContent, '光线');
    assert.match(drawer.innerHTML, /作者/);
    assert.equal(previews.get('456').tagsHtml, '未变缓存');
    let complete;
    context.GalleryMeta.get = () => new Promise(resolve => { complete = resolve; });
    await TagAliases.setAll({ sky: '稍后返回' });
    session = 'next';
    complete(meta);
    await Promise.resolve();
    assert.match(drawer.innerHTML, /作者/);
    assert.deepEqual(warnings, []);
    console.log('[PASS] 无词库、EhTag 覆盖与恢复、分类、连字符、预览转义和未变标签免重绘');
}

function fire(node, type, props = {}) {
    const event = Object.assign(new Event(type, { cancelable: true }), props);
    node.dispatchEvent(event);
    return event.defaultPrevented;
}

for (const scopedFirst of [true, false]) {
    const { TagAliases, context } = sandbox();
    const exact = ['artist:sky', '天空作者'], bare = ['sky', '天空'];
    const others = Array.from({ length: 12 }, (_, i) => ['extra' + i, '天空' + i]);
    await TagAliases.setAll(new Map([scopedFirst ? exact : bare, ...others, scopedFirst ? bare : exact]));
    const suggest = vm.runInContext('getAliasSuggestions', context);
    assert.equal(TagAliases.search('天空', 1, 'artist')[0].alias, '天空作者');
    for (const query of ['artist:天空', 'artists:sky', '-artist:天空']) {
        const results = suggest(query);
        assert.equal(results.length, query.endsWith('sky') ? 1 : 12);
        assert.equal(results.filter(item => item.value === 'sky').length, 1);
        assert.equal(results[0].cn, '天空作者');
        assert.equal(results[0].finalValue, (query.startsWith('-') ? '-' : '') + 'artists:"sky"');
    }
    assert.equal(suggest('character:sky')[0].cn, '天空');
}
console.log('[PASS] 限定分类的同名别名优先，互换顺序、达到显示上限后仍可覆盖通用项');

for (const scopedFirst of [true, false]) {
    const { TagAliases, context } = sandbox();
    const exact = ['artist:sky', '画师'], bare = ['sky', '天空'];
    await TagAliases.setAll(new Map(scopedFirst ? [exact, bare] : [bare, exact]));
    const suggest = vm.runInContext('getAliasSuggestions', context);
    assert.equal(TagAliases.search('天空', 1, 'artist').length, 0);
    assert.equal(suggest('artist:天空').length, 0);
    assert.equal(suggest('artists:画师')[0].finalValue, 'artists:"sky"');
    assert.equal(suggest('artist:sky')[0].cn, '画师');
    assert.equal(suggest('character:天空')[0].cn, '天空');
    assert.equal(suggest('天空')[0].finalValue, 'tags:"sky"');
}
console.log('[PASS] 两种写入顺序下分类专属别名未命中时均不回退到被覆盖的通用别名');

{
    const { TagAliases, setupSearchUI, document, Config, DB, context, warnings } = sandbox();
    const entries = { 'artist:hanput': '汉普特', 'sole female': '单女主', 'category:manga': '绘本',
        sky: '天空', 'tag:sky': '<b>星空</b>', 'character:sky': '云' };
    await TagAliases.setAll(entries);
    const form = document.body.appendChild(document.createElement('form'));
    const input = form.appendChild(document.createElement('input'));
    input.setAttribute('name', 'q');
    const options = () => form.querySelectorAll('.nh-helper-suggestion-item');
    const type = (value, caret = value.length) => {
        input.value = value;
        input.setSelectionRange(caret, caret);
        fire(input, 'input');
    };
    let scheduled;
    context.debounce = fn => arg => { scheduled = () => fn(arg); };
    setupSearchUI();
    const slash = props => fire(document, 'keydown', { key: '/', ...props });
    for (const guard of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'repeat', 'isComposing']) {
        assert(!slash({ [guard]: true }), guard);
    }
    assert(!slash({ keyCode: 229 }));
    const editor = document.body.appendChild(document.createElement('textarea'));
    editor.focus();
    assert(!slash() && document.activeElement === editor);
    for (const native of [false, true]) {
        const modal = document.body.appendChild(document.createElement(native ? 'dialog' : 'div'));
        if (native) modal.showModal();
        else modal.setAttribute('aria-modal', 'true');
        const button = modal.appendChild(document.createElement('button'));
        button.focus();
        assert.ok(!slash() && document.activeElement === button);
        if (!native) {
            modal.style.display = 'none';
            document.body.focus();
            assert.ok(slash() && document.activeElement === input);
        }
        modal.remove();
    }
    console.log('[PASS] / 尊重原生与 ARIA 模态框中的按钮焦点，隐藏后可聚焦搜索');
    document.body.focus();
    assert(slash() && document.activeElement === input);
    assert(!slash(), '在搜索框内可直接输入斜杠');
    fire(input, 'focus');
    for (const [query, shiftKey, expected] of [
        ['汉普', false, 'artists:"hanput" '], ['汉普', true, '-artists:"hanput" '],
        ['-汉普', true, '-artists:"hanput" '], ['-单女', false, '-tags:"sole female" '],
        ['pages:>10 -artists: "汉', false, 'pages:>10 -artists:"hanput" '],
        ['-sole    fe', false, '-tags:"sole female" '], ['character:Sky', true, '-characters:"sky" '],
        ['category:绘本', false, 'tags:"manga" ']
    ]) {
        type(query);
        assert.equal(options().length, 1, query);
        assert.equal(options()[0].querySelector('.nh-alias-badge').textContent, '别名');
        await scheduled();
        assert.equal(DB.worker, null);
        options()[0].onclick({ shiftKey });
        assert.equal(input.value, expected, query);
        assert.equal(options().length, 0);
    }
    type('pages:>20');
    assert.equal(options().length, 0);
    type('artists:单女');
    assert.equal(options().length, 1); // 裸名也能在显式命名空间中使用。
    fire(input, 'keydown', { key: 'Tab' });
    assert.equal(input.value, 'artists:"sole female" ');
    type('tags:汉普');
    assert.equal(options().length, 0);
    type('tags:"星" tail', 7);
    assert.equal(options()[0].querySelector('.content-wrapper').textContent, '<b>星空</b>tag:sky');
    fire(input, 'keydown', { key: 'Tab', shiftKey: true });
    assert.equal(input.value, '-tags:"sky" tail');
    fire(input, 'compositionstart');
    type('汉');
    assert.equal(options().length, 0);
    fire(input, 'compositionend');
    assert.equal(options().length, 1);
    DB.workerFailed = true;
    DB.notifyWorkerState();
    assert.equal(options().length, 1);
    Config.settings.searchSuggestionMode = 'off';
    type('汉');
    assert.equal(options().length, 0);
    Config.settings.searchSuggestionMode = 'auto';
    Config.settings.settingsLanguage = 'en';
    setupSearchUI();
    assert.equal(options()[0].querySelector('.nh-alias-badge').textContent, 'Alias');
    await TagAliases.setAll({ ...entries, 'artist:hanput': '修改' });
    assert.equal(options().length, 0);
    // 实际执行 DB.initWorker 生成的索引脚本，仅控制消息回到主线程的时机。
    let workerSource, reply;
    const workerQueries = [];
    context.Blob = class { constructor(parts) { workerSource = parts.join(''); } };
    context.URL = { createObjectURL: () => 'blob:offline', revokeObjectURL() {} };
    context.Worker = class {
        constructor() {
            this.self = { postMessage: data => { reply = () => this.onmessage({ data }); } };
            vm.runInNewContext(workerSource, { self: this.self });
        }
        postMessage(data) {
            if (data.type === 'search') workerQueries.push(data.query);
            this.self.onmessage({ data });
        }
        terminate() {}
    };
    DB.data = { tag: { sky: '原译名', sketch: '速写', 'star map': '星图' } };
    DB.ensureWorker();
    type('tags:sk');
    const first = options()[0];
    assert.match(first.textContent, /星空/);
    fire(input, 'keydown', { key: 'ArrowDown' });
    reply();
    assert(DB.indexReady);
    const pending = scheduled();
    reply();
    await pending;
    assert.equal(options().length, 2);
    assert.equal(options()[0], first);
    assert.match(options()[1].innerHTML, /sketch/);
    assert.equal(first.getAttribute('aria-selected'), 'true');
    assert.equal(input.getAttribute('aria-activedescendant'), first.id);
    fire(input, 'keydown', { key: 'Enter', shiftKey: true });
    assert.equal(input.value, '-tags:"sky" ');
    type('tags:sk');
    const stale = scheduled();
    type('新输入');
    reply();
    await stale;
    first.onclick({});
    assert.equal(input.value, '新输入');
    assert.equal(options().length, 0);
    // 与 Chrome 回归用例相同：派发 input 后才将光标移到查询中间。
    await TagAliases.setAll({ 'tag:sky': '星空' });
    const finishSearch = async () => {
        const pending = scheduled();
        reply();
        await pending;
    };
    const beforeMove = workerQueries.length;
    type('tags:sky');
    const oldAlias = options()[0];
    assert.match(oldAlias.textContent, /星空/);
    // 浏览器在 keydown 返回后才移动光标，两次左移都发生在 200 ms 防抖回调之前。
    for (const caret of [7, 6]) {
        assert.ok(!fire(input, 'keydown', { key: 'ArrowLeft' }));
        input.setSelectionRange(caret, caret);
    }
    assert.equal(options().length, 0);
    await finishSearch();
    assert.deepEqual(workerQueries.slice(beforeMove), ['tags:s']);
    assert.notEqual(options()[0], oldAlias);
    assert.match(options()[0].textContent, /星空/);
    assert.ok(options().some(item => /star map/.test(item.innerHTML)));
    console.log('[PASS] 即时别名出现后连续左移两次，防抖仍按新光标查询 Worker 并显示结果');

    const head = 'star ma -star   ma';
    type(head + ' pages:>30');
    input.setSelectionRange(head.length, head.length);
    await finishSearch();
    assert.ok(fire(input, 'keydown', { key: 'Tab' }));
    assert.equal(input.value, 'star ma -tags:"star map" pages:>30');
    type('-"原译名" pages:>30');
    input.setSelectionRange(5, 5);
    await finishSearch();
    assert.ok(fire(input, 'keydown', { key: 'Tab' }));
    assert.equal(input.value, '-tags:"sky" pages:>30');
    console.log('[PASS] 防抖期间移动光标，真实 Worker 补全多空格片段和引号排除词并保留后缀');

    type('tags:sk');
    for (const change of [() => { DB.revision++; }, () => input.setSelectionRange(2, 7)]) {
        const old = options()[0];
        fire(input, 'keydown', { key: 'ArrowDown' });
        DB.notifyWorkerState();
        change();
        await finishSearch();
        assert.equal(options().length, 2);
        assert.notEqual(options()[0], old);
        assert.equal(input.getAttribute('aria-activedescendant'), undefined);
        assert.match(options()[0].textContent, /星空/);
        assert.match(options()[1].innerHTML, /sketch/);
        old.onclick({});
        assert.equal(input.value, 'tags:sk');
    }
    type('tags:sk');
    input.value = '星图';
    input.setSelectionRange(2, 2);
    await finishSearch();
    assert.equal(options().length, 1);
    assert.match(options()[0].innerHTML, /star map/);
    type('tags:sk pages:>30');
    assert.equal(options().length, 0);
    input.setSelectionRange(7, 7);
    const moved = scheduled();
    assert.equal(options().length, 1, '不等待 Worker 即可显示新光标位置的别名');
    input.setSelectionRange(0, 0);
    reply();
    await moved;
    assert.equal(options().length, 1, '发送请求后移动光标，不追加失效结果');
    assert.ok(!fire(input, 'keydown', { key: 'Tab' }));
    assert.equal(input.value, 'tags:sk pages:>30');
    console.log('[PASS] Worker 就绪后按最新选区、值及词库版本重建别名，拒绝请求发出后的过期结果');
    DB.terminateWorker();
    assert.deepEqual(warnings, []);
    console.log('[PASS] 即时别名联想、无 Worker、输入法、Shift、负号、光标、中英文徽标、去重与迟到结果');
}

{
    const { ShortcutsHelp: help, OverlayScrollLock: lock, Config, document, context } = sandbox();
    const press = (key, props) => fire(document, 'keydown', { key, ...props });
    const modal = () => document.getElementById('nh-shortcuts-modal');
    const anchor = document.body.appendChild(document.createElement('button'));
    let acquired = 0, released = 0;
    const { acquire, release } = lock;
    lock.acquire = (...args) => { acquired++; acquire(...args); };
    lock.release = (...args) => { released++; release(...args); };
    help.init();
    help.init();
    for (const props of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true },
        { keyCode: 229 }, { repeat: true }]) assert(!press('?', props));
    for (const tag of ['input', 'textarea', 'select', 'div']) {
        const target = document.body.appendChild(document.createElement(tag));
        target.isContentEditable = tag === 'div';
        target.focus();
        assert(!press('?'));
    }
    anchor.focus();
    const other = document.body.appendChild(document.createElement('dialog'));
    other.showModal();
    assert(!press('?'));
    other.remove();
    const blocking = document.body.appendChild(document.createElement('div'));
    blocking.setAttribute('aria-modal', 'true');
    assert(!press('?'));
    blocking.remove();
    assert.equal(acquired, 0);
    assert(press('?', { shiftKey: true }));
    help.open();
    assert.equal(acquired, 1);
    assert(help.isOpen() && lock.isLocked());
    assert.equal(modal().querySelectorAll('section').length, 2);
    assert.equal(modal().querySelectorAll('dt').length, 13);
    assert.match(modal().textContent, /快捷键总览.*聚焦搜索框.*排除标签.*滚动阅读器.*缩略图导航.*书签.*退出阅读器/);
    assert.deepEqual(modal().querySelectorAll('kbd').map(el => el.textContent), [
        '?', '/', 'Shift', 'Esc', '↑', '↓', 'J', 'K', 'Space', 'G', 'B', 'Backspace', 'A', 'F', '+', '-', '0', 'R', 'Esc'
    ]);
    assert(!press('?', { repeat: true }));
    for (const props of [{ ctrlKey: true }, { altKey: true }, { shiftKey: true }, { metaKey: true },
        { isComposing: true }, { keyCode: 229 }]) {
        assert.ok(!press('Escape', props) && help.isOpen());
    }
    const prevented = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' });
    prevented.preventDefault();
    document.dispatchEvent(prevented);
    assert.ok(help.isOpen() && lock.isLocked());
    console.log('[PASS] 快捷键总览忽略带修饰键、输入法和已被处理的 Esc');
    assert(press('?'));
    assert(!modal() && !lock.isLocked());
    assert.equal(document.activeElement, anchor);
    Config.settings.settingsLanguage = 'en';
    assert(press('?'));
    await Promise.resolve();
    assert(help.isOpen() && lock.isLocked(), '上一实例的延迟 close 不得关闭新实例');
    assert.match(modal().textContent, /Keyboard shortcuts.*Focus the search box.*Scroll reader.*Thumbnail navigation.*Retry failed pages/);
    assert(press('Escape'));
    assert(!press('Escape'));
    assert(!help.isOpen() && !lock.isLocked());
    help.toggle();
    modal().oncancel({ preventDefault() {} });
    help.open();
    modal().onclick({ target: modal() });
    help.open();
    modal().close();
    help.open();
    await Promise.resolve();
    assert(help.isOpen() && lock.isLocked());
    modal().querySelector('button').onclick();
    assert(!help.isOpen() && !lock.isLocked());
    const create = document.createElement;
    document.createElement = tag => {
        const node = create(tag);
        if (tag === 'dialog') node.showModal = () => { throw new Error('showModal failed'); };
        return node;
    };
    assert.throws(() => help.open(), /showModal failed/);
    assert(!help.isOpen() && !modal() && !lock.isLocked());
    let watcher;
    context.CloseWatcher = class {
        constructor() { watcher = this; }
        destroy() { this.destroyed = true; }
    };
    document.createElement = tag => Object.assign(create(tag), { showModal: undefined });
    help.open();
    watcher.onclose();
    assert(watcher.destroyed && !lock.isLocked());
    help.open();
    help.destroy();
    help.destroy();
    assert(!press('?'));
    assert(watcher.destroyed && !help.isOpen() && !lock.isLocked());
    assert.equal(acquired, released);
    console.log('[PASS] 快捷键守卫、两种语言、原生与备用关闭、异常清理、焦点归还、滚动锁成对释放');
}

if (process.argv.includes('--browser')) {
    // 与 check-browser-regression 一样只使用已安装的 Playwright 和 Chrome。
    const { createRequire } = await import('node:module');
    const path = await import('node:path');
    const require = createRequire(import.meta.url);
    const cache = path.join(process.env.LOCALAPPDATA || '', 'npm-cache/_npx');
    const candidates = [process.env.PLAYWRIGHT_CORE, 'playwright-core',
        ...fs.existsSync(cache) ? fs.readdirSync(cache).map(id => path.join(cache, id, 'node_modules/playwright-core')) : []];
    const pw = candidates.find(name => {
        try { return name && require.resolve(name); } catch { return false; }
    });
    assert(pw, 'Set PLAYWRIGHT_CORE to a local playwright-core installation');
    const browser = await require(pw).chromium.launch({
        executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
        args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking']
    });
    try {
        const page = await browser.newPage({ offline: true, serviceWorkers: 'block' });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.setContent('<style>body{background:#222;color:white;height:2200px}form{width:300px}</style>' +
            '<button id="trigger">Open</button><dialog id="native"></dialog><form action="/search/"><input name="q"></form>' +
            '<div contenteditable="plaintext-only">editor</div><a href="/tag/sky/" class="tag"><span class="name">sky</span></a>');
        await page.addStyleTag({ content: read('styles/base.css') });
        await page.addScriptTag({ content: 'const readerCss="", previewCss="", diagnosticsCss="", disk = new Map();' +
            'const GM_getValue = key => disk.get(key), GM_setValue = (key,value) => disk.set(key,value);\n' + source });
        await page.evaluate(async () => {
            Object.assign(Config.settings, { enableSuggestions: true, enableQuickTags: true, quickTagsSettings: {},
                enableTranslation: true, translationMode: 'append' });
            DB.data = { tag: { sky: '天空', sketch: '素描' } };
            await TagAliases.setAll({ 'tag:sky': '<i>星空</i>' });
            runContentTranslation();
            setupSearchUI();
            ShortcutsHelp.init();
        });
        assert.equal(await page.textContent('.nh-translated-tag'), '<i>星空</i>');
        await page.keyboard.press('/');
        assert.equal(await page.evaluate(() => document.activeElement.name), 'q');
        await page.fill('input', 'sk');
        await page.waitForFunction(() => document.querySelectorAll('.nh-helper-suggestion-item').length === 2);
        assert.equal(await page.locator('.nh-helper-suggestion-item').first().locator('.nh-alias-badge').count(), 1);
        assert.equal(await page.locator('i').count(), 0);
        await page.locator('.nh-helper-suggestion-item').first().click({ modifiers: ['Shift'] });
        assert.equal(await page.inputValue('input'), '-tags:"sky" ');
        await page.keyboard.press('?');
        await page.focus('[contenteditable]');
        await page.keyboard.press('?');
        await page.evaluate(() => document.querySelector('#native').showModal());
        await page.keyboard.press('?');
        assert.equal(await page.locator('#nh-shortcuts-modal').count(), 0);
        await page.evaluate(() => document.querySelector('#native').close());
        for (const [width, height, lang] of [[1440, 900, 'zh'], [390, 844, 'en'], [320, 550, 'zh']]) {
            await page.setViewportSize({ width, height });
            await page.evaluate(lang => {
                Config.settings.settingsLanguage = lang;
                document.getElementById('trigger').focus();
                scrollTo(0, 350);
            }, lang);
            await page.keyboard.press('?');
            const dialog = page.locator('#nh-shortcuts-modal:modal');
            assert.equal(await dialog.count(), 1);
            assert.equal(await dialog.locator('dt').count(), 13);
            assert(await dialog.evaluate(root => [...root.querySelectorAll('.nh-modal-body, .nh-shortcuts-row, dd')]
                .every(node => node.scrollWidth <= node.clientWidth + 1)));
            assert(await dialog.evaluate(root => root.querySelector('.nh-shortcuts-panel').getBoundingClientRect().bottom <= innerHeight));
            await page.keyboard.press('Tab');
            assert(await dialog.evaluate(root => root.contains(document.activeElement)));
            await page.keyboard.press(width === 390 ? '?' : 'Escape');
            assert.deepEqual(await page.evaluate(() => [document.activeElement.id, scrollY, OverlayScrollLock.isLocked()]),
                ['trigger', 350, false]);
        }
        assert.deepEqual(errors, []);
        console.log('[PASS] 离线 Chrome 真实 Worker 与 Shift 点击、弹窗焦点和滚动恢复、1440/390/320px 无横向溢出');
    } finally {
        await browser.close();
    }
}
