import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fixture } from './check-browser-fixture.mjs';

const read = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const source = name => read('src/modules/' + name + '.js');
const pass = message => console.log('[PASS]', message);

const blockKey = 'nh_blocked_galleries_v1';
const preferredKey = 'nh_preferred_tags_v1';
const tick = () => new Promise(resolve => setImmediate(resolve));

// 测试仅模拟这里用到的 DOM 接口。布局与真正的点击命中由 --browser 单独检查。
class Element extends EventTarget {
    constructor(tag, className = '', text = '') {
        super();
        this.tag = tag;
        this.className = className;
        this.children = [];
        this.dataset = {};
        this.value = '';
        this.title = '';
        this._text = text;
        this.writes = 0;
        this.classList = {
            contains: value => this.className.split(' ').includes(value),
            toggle: (value, on) => {
                const classes = new Set(this.className.split(' ').filter(Boolean));
                if (on) classes.add(value);
                else classes.delete(value);
                this.className = [...classes].join(' ');
                this.writes++;
            },
            add: value => this.classList.toggle(value, true),
            remove: (...values) => values.forEach(value => this.classList.toggle(value, false))
        };
    }
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    set textContent(value) { this.replaceChildren(); this._text = value; }
    get firstChild() { return this.children[0]; }
    get childElementCount() { return this.children.length; }
    get isConnected() { return this.tag === 'document' || !!this.parentElement?.isConnected; }
    getClientRects() { return this.isConnected ? [{}] : []; }
    contains(node) { return this === node || this.children.some(child => child.contains(node)); }
    // 只解析设置会话依赖的控件和页签，黑名单网格由生产面板完整创建。
    set innerHTML(html) {
        if (this.id !== 'nh-settings-overlay') return;
        const modal = this.appendChild(new Element('div'));
        modal.id = 'nh-settings-modal';
        const body = modal.appendChild(new Element('div', 'nh-modal-body'));
        const controls = body.appendChild(new Element('div', 'nh-setting-item'));
        const modes = controls.appendChild(new Element('div', 'nh-mode-group'));
        for (const [, tag, attrs] of html.matchAll(/<(\w+)([^>]*)>/g)) {
            const tab = attrs.match(/data-tab="(\w+)"/)?.[1];
            const id = attrs.match(/\bid="([^"]+)"/)?.[1];
            if (tab) {
                const button = modal.appendChild(new Element(tag, 'nh-tab-btn'));
                button.dataset.tab = tab;
            } else if (id?.startsWith('tab-')) {
                body.appendChild(new Element(tag, 'nh-tab-content')).id = id;
            } else if (id && id !== modal.id) {
                controls.appendChild(new Element(tag)).id = id;
            }
            if (attrs.includes('nh-block-done')) modal.appendChild(new Element(tag, 'nh-block-done'));
            if (attrs.includes('nh-preview-mode') && attrs.includes('checked')) {
                modes.appendChild(new Element(':checked')).value = attrs.match(/value="(\w+)"/)[1];
            }
        }
    }
    get offsetParent() { return this.matches('.nh-helper-hidden,.nh-site-blacklisted') ? null : this.parentElement; }
    append(...nodes) {
        for (let child of nodes) {
            if (typeof child === 'string') child = new Element('text', '', child);
            if (child.tag === 'fragment') { this.append(...child.children); continue; }
            child.remove();
            child.parentElement = this;
            this.children.push(child);
        }
    }
    appendChild(node) { this.append(node); return node; }
    before(child) {
        child.remove();
        child.parentElement = this.parentElement;
        const list = child.parentElement.children;
        list.splice(list.indexOf(this), 0, child);
    }
    after(child) {
        child.remove();
        child.parentElement = this.parentElement;
        const list = child.parentElement.children;
        list.splice(list.indexOf(this) + 1, 0, child);
    }
    get parentNode() { return this.parentElement; }
    add(option) { this.appendChild(option); }
    remove() {
        if (!this.parentElement) return;
        const list = this.parentElement.children;
        list.splice(list.indexOf(this), 1);
        this.parentElement = null;
    }
    replaceChildren(...nodes) {
        for (const node of this.children) node.parentElement = null;
        this.children = [];
        this._text = '';
        this.append(...nodes);
    }
    matches(selectors) {
        return selectors.split(',').some(selector => {
            const parts = selector.trim().split(' ');
            const token = parts.pop();
            if (parts.length && !this.parentElement?.closest(parts.join(' '))) return false;
            if (token.startsWith('#')) return token.slice(1) === this.id;
            if (token === '[data-tag-name]') return !!this.dataset.tagName;
            const [tag, ...classes] = token.split('.');
            return (!tag || tag === this.tag) && classes.every(key => this.classList.contains(key));
        });
    }
    closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector); }
    querySelectorAll(sel) {
        return this.children.flatMap(child => [...(child.matches(sel) ? [child] : []), ...child.querySelectorAll(sel)]);
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
    getElementById(id) { return this.querySelector('#' + id); }
    setAttribute(key, value) { this[key] = value; }
    removeAttribute(key) { delete this[key]; }
    getAttribute(key) { return key === 'data-tags' ? this.dataset.tags : this[key]; }
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
    setRangeText(text, start, end, mode) {
        assert.equal(mode, 'end');
        this.value = this.value.slice(0, start) + text.replace(/[\r\n]/g, '') + this.value.slice(end);
        this.setSelectionRange(start + text.length, start + text.length);
    }
    scrollIntoView(options) { this.scrolled = options.block; }
    emit(type) {
        const event = new Event(type, { bubbles:true });
        Object.defineProperty(event, 'target', { value:this });
        for (let node = this; node; node = node.parentElement) node.dispatchEvent(event);
    }
    click() {
        assert(!this.disabled);
        this.onclick?.({ preventDefault() {}, stopPropagation() {} });
        this.emit('click');
    }
    focus() {
        const doc = this.closest('document');
        if (!doc || doc.activeElement === this) return;
        doc.activeElement?.blur();
        doc.activeElement = this;
        this.dispatchEvent(new Event('focus'));
    }
    blur() {
        const doc = this.closest('document');
        if (doc?.activeElement !== this) return;
        doc.activeElement = null;
        this.dispatchEvent(new Event('blur'));
    }
    showModal() { this.open = true; }
    close() { this.open = false; this.dispatchEvent(new Event('close')); }
}

function card(id, title, tags = '') {
    const node = new Element('div', 'gallery');
    node.dataset.tags = tags;
    const link = node.appendChild(new Element('a', 'cover'));
    link.href = '/g/' + id + '/';
    link.appendChild(new Element('div', 'caption', title));
    return node;
}

async function searchFor(input, query) {
    input.value = query;
    input.emit('input');
    await new Promise(resolve => setTimeout(resolve, 150));
}

function pasteText(input, text) {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    event.clipboardData = { getData: type => type === 'text' ? text : '' };
    input.dispatchEvent(event);
    return event.defaultPrevented;
}

function checkBox(input, checked) {
    input.checked = checked;
    input.emit('change');
}

// 记录实际赋给面板 img.src 的地址，模拟本地解码成功或失败，不发网络请求。
function captureCovers({ document, stats, $ }, broken = new Set()) {
    const loads = [];
    const create = document.createElement;
    document.createElement = tag => {
        const node = create(tag);
        if (tag === 'img') Object.defineProperty(node, 'src', {
            set(url) {
                loads.push(url);
                queueMicrotask(() => broken.has(url) ? node.onerror?.() : node.onload?.());
            }
        });
        return node;
    };
    const show = async () => {
        await tick();
        stats.intersect([{ target: $('.nh-block-card'), isIntersecting: true }]);
        await tick();
    };
    return { loads, show };
}

async function tab(gm4, gm, lang = 'zh', { locks, noListener = false, liveMeta = false } = {}) {
    const document = new Element('document');
    document.cookie = '';
    document.documentElement = document.appendChild(new Element('html'));
    document.head = document.documentElement.appendChild(new Element('head'));
    document.body = document.documentElement.appendChild(new Element('body'));
    document.createElement = tag => new Element(tag);
    document.createDocumentFragment = () => new Element('fragment');
    const grid = document.body.appendChild(new Element('div', 'index-container'));
    const cards = [card(11, '海边', '29963'), card(22, 'North', '12227'), card(33, '星夜', '29963'), card(44, 'Unknown')];
    grid.append(...cards);
    const events = new Map();
    const window = new EventTarget();
    window.location = new URL(liveMeta ? 'https://nhentai.net/' : 'https://local.invalid/');
    window.scrollTo = () => {};
    const stats = { requests: 0, urls: [], refreshes: 0, timers: [], warnings: [] };
    const network = url => {
        stats.requests++;
        stats.urls.push(url);
        if (new URL(url, window.location.origin).pathname === '/api/v2/galleries') return { ok: false, status: 403, json: async () => ({}) };
        throw new Error('unexpected network');
    };
    const getValue = (key, fallback) => {
        if (stats.rejectRead === key) throw new Error('read rejected');
        return gm[key] ?? fallback;
    };
    const setValue = (key, value) => {
        if (stats.reject === key) throw new Error('write rejected');
        stats.beforeWrite?.(key, value);
        gm[key] = value;
        stats.afterWrite?.(key, value);
    };
    const listen = (key, callback) => events.set(key, callback);
    const env = vm.createContext({
        navigator: { locks },
        IntersectionObserver: class {
            constructor(fn) { stats.intersect = fn; }
            observe() {}
            unobserve() {}
            disconnect() {}
        },
        window, document, location: window.location, AbortController, Event, URL, URLSearchParams, queueMicrotask, requestAnimationFrame: fn => fn(),
        history: { replaceState(_, __, href) { window.location.href = new URL(href, window.location).href; } },
        console: { ...console, warn: (...args) => stats.warnings.push(args) },
        setTimeout(fn, delay) {
            stats.timers.push(delay);
            const timer = setTimeout(fn, delay);
            return delay ? timer.unref() : timer;
        }, clearTimeout,
        Option: class extends Element { constructor(label, value) { super('option', '', label); this.value = value; } },
        MutationObserver: class { constructor(callback) { stats.mutate = callback; } observe() {} },
        ...gm4 ? { GM: { getValue: async (...args) => getValue(...args),
            async setValue(...args) {
                if (stats.waitForWrite) await stats.waitForWrite(...args);
                return setValue(...args);
            }, addValueChangeListener: listen } }
            : { GM_getValue: getValue, GM_setValue: setValue, GM_addValueChangeListener: listen },
        filtersCss: read('src/styles/filters.css'), blocklistCss: read('src/styles/blocklist.css'),
        readerCss: '', previewCss: '', diagnosticsCss: '', innerWidth: 1440, matchMedia: () => ({ matches:false }),
        NhentaiUserscriptBridge: { getData: () => ({}), getThumbUrl: () => '' },
        fetch: network, GM_xmlhttpRequest: network,
        GalleryMeta: { get: network, refresh: () => stats.refreshes++, getRateLimitRemainingMs: () => 0,
            snapshot: id => stats.meta?.[id], readCachedCover: async () => '' },
        lookupTagTranslation: name => name === 'sky' ? { cnName: '天空' } : null,
        ReadingMode: { isEnabled: () => true, isOpen: () => false, updateEntryButtonText() {} },
        getComputedStyle: () => ({ position: 'relative' }),
        resetPreviewSessions() {}, disposeGalleryPreview() {}, initPreviewUI() {}
    });
    if (noListener) {
        if (gm4) delete env.GM.addValueChangeListener;
        else delete env.GM_addValueChangeListener;
    }
    const modules = ['gm-compat', 'reader-policy', 'config-foundation', 'core-cache', 'dom-utils',
        'cdn-utils', 'styles-utils', 'tag-aliases', 'settings-navbar', 'settings-modal', 'detail-blacklist',
        'gallery-normalize', 'gallery-runtime-bridge', 'reader-progress',
        'infinite-scroll', 'gallery-blocklist', 'preferred-tag-ids', 'gallery-filters', 'blocklist-panel', 'detail-explore'];
    if (liveMeta) {
        delete env.NhentaiUserscriptBridge;
        delete env.GalleryMeta;
        modules.push('nhentai-bridge', 'gallery-meta-core', 'gallery-meta-transport', 'gallery-meta-queue-policy',
            'gallery-meta-resolver', 'gallery-meta-request-queue', 'gallery-meta-viewport', 'gallery-meta');
    }
    for (const name of modules) vm.runInContext(source(name), env, { filename: name + '.js' });
    const api = vm.runInContext('({ GMCompat, Config, TagAliases, SettingsModal, GalleryBlocklist, GalleryFilters, GalleryRuntimeBridge, SiteBlacklist, InfiniteScroll, '
        + 'ReadingLibrary, ReadingModeStorage, OverlayScrollLock, remember: entries => rememberGalleryListEntries(entries), runLanguageFilter, '
        + 'resetSingleGalleryEnhancementState, refreshGalleryEnhancements, applyReadingProgressBadges })', env);
    await api.GMCompat.init();
    api.Config.load();
    Object.assign(api.Config.settings, { settingsLanguage: lang, langFilter: [], enableFullBlacklistHide: true });
    if (liveMeta) {
        api.meta = vm.runInContext('GalleryMeta', env);
        Object.assign(api.Config.settings, { showPageNumbers: false, previewMode: 'off' });
    } else api.remember([
        { id: 11, num_pages: 19, tags: [{ name: 'ocean' }] },
        { id: 22, num_pages: 40, tags: [{ name: 'sky', id: 7 }] },
        { id: 33, num_pages: 100, tags: [{ name: 'moon' }] }
    ]);
    const initialized = api.GalleryBlocklist.init();
    api.runLanguageFilter();
    await initialized;
    await tick();
    function remote(key, value) {
        const old = gm[key];
        gm[key] = value;
        return events.get(key)(key, old, value, true);
    }
    const deliver = (key, value) => events.get(key)(key, undefined, value, true);
    return { ...api, scope: env, document, grid, cards, stats, window, remote, deliver, $: sel => document.querySelector(sel),
        visible: () => cards.map(node => !!node.offsetParent) };
}

const tagIdsKey = 'nh_preferred_tag_ids_v1';
const bigEndpoint = '/api/v2/tags/tag/big-breasts';
const star = node => node.querySelector('.nh-preferred-badge')?.textContent;

async function numericList(gm = {}, gm4 = false) {
    const env = await tab(gm4, gm);
    const { scope, grid, Config } = env;
    Config.settings.showPageNumbers = false;
    const list = [card(51, 'A', '2937 29963'), card(52, 'B'), card(53, 'C', '12227'), card(54, 'D')];
    list[1].dataset.nhTagIds = '2937';
    grid.append(...list);
    const requests = [];
    scope.fetch = async (url, options) => {
        const path = new URL(url).pathname;
        requests.push(path);
        assert.equal(options.method, 'GET');
        return Response.json({ id: 2937 });
    };
    return { ...env, list, requests, filters: env.GalleryFilters };
}

{
    const { filters, scope, list, grid, $, runLanguageFilter, stats, remember } = await numericList();
    const response = Promise.withResolvers();
    const paths = [];
    scope.fetch = url => { paths.push(new URL(url).pathname); return response.promise; };
    await filters.setPreferredTags('Big Breasts');
    filters.change({ onlyPreferred: true });
    runLanguageFilter();
    await tick();
    assert.match($('#nh-filter-panel').querySelector('small').textContent, /正在解析/);
    assert(list.every(node => node.offsetParent));
    assert.deepEqual(paths, [bigEndpoint]);
    response.resolve(Response.json({ id: 2937 }));
    await tick();
    assert.deepEqual(list.map(star), ['★', '★', undefined, undefined]);
    assert.deepEqual(list.map(node => !!node.offsetParent), [true, true, false, true]);
    const appended = [card(55, 'E'), card(56, 'F'), card(57, 'G', '1,2937')];
    grid.append(...appended);
    remember([{ id: 55, tag_ids: [2937] }, { id: 56, tagIds: ['2937'] }]);
    runLanguageFilter(appended);
    assert.deepEqual(appended.map(star), ['★', '★', '★']);
    remember([{ id: 54, tag_ids: [9] }]);
    await tick();
    assert(!list[3].offsetParent);
    assert.deepEqual(paths, [bigEndpoint]);
    assert.equal(stats.requests + stats.refreshes, 0);
    pass('偏好 ID · 未悬停数字卡、单飞、追加页、未知卡补齐、零详情请求');
}

{
    const gm = {};
    const env = await numericList(gm, true);
    const db = vm.runInContext(source('db') + '\nDB', env.scope);
    await env.filters.setPreferredTags('巨乳');
    await tick();
    assert.deepEqual(env.requests, []);
    db.data = { female: { 'big breasts': '巨乳' } };
    db.rebuildCnIndex();
    await tick();
    await env.GMCompat.flush();
    assert.deepEqual(env.requests, [bigEndpoint]);
    assert.equal(star(env.list[0]), '★');
    assert(JSON.parse(gm[tagIdsKey]).some(row => row.id === '2937'));
    const second = await numericList(gm, true);
    second.scope.DB = { data: db.data };
    second.runLanguageFilter();
    await tick();
    assert.equal(star(second.list[1]), '★');
    assert.deepEqual(second.requests, []);
    assert.equal(second.stats.requests, 0);
    pass('偏好 ID · GM4 冷启动等待词库、中文反查与跨页面缓存命中');
}

{
    const { filters, list, requests, remember, scope, runLanguageFilter, stats } = await numericList();
    await filters.setPreferredTags('chinese');
    filters.change({ onlyPreferred: true });
    assert.equal(star(list[0]), '★');
    assert(!list[2].offsetParent);
    list[2].dataset.tags = '35762';
    remember([{ id: 88, tags: [{ id: 35762, name: 'sole female' }] }]);
    await filters.setPreferredTags('sole female');
    assert.equal(star(list[2]), '★');
    await filters.setPreferredTags('天空');
    list[2].dataset.tags = '7';
    runLanguageFilter();
    assert.equal(star(list[2]), '★');
    scope.GalleryMeta.knownTagId = key => key === 'artist:test-name' ? 2937 : undefined;
    await filters.setPreferredTags('test name');
    assert.equal(star(list[0]), '★');
    await tick();
    assert.deepEqual(requests, []);
    assert.equal(stats.requests, 0);
    pass('偏好 ID · 内置语言、详情标签、译名和页面标签缓存被动学习');
}

for (const ns of ['artist', 'parody']) {
    const { $, list, requests, scope, GMCompat } = await numericList();
    scope.DB = { indexReady: true, workerListeners: new Set(), ensureWorker() {},
        search: async () => [{ namespace: ns, value: 'blue moon', cn: '蓝月' }] };
    $('.nh-filter-toggle').click();
    const input = $('.nh-preference-field input');
    input.focus();
    input.value = '蓝';
    input.dispatchEvent(new Event('input'));
    await new Promise(resolve => setTimeout(resolve, 220));
    $('.nh-pref-suggestion-box').firstChild.click();
    await GMCompat.flush();
    await tick();
    assert.deepEqual(requests, ['/api/v2/tags/' + ns + '/blue-moon']);
    assert.equal(star(list[0]), '★');
    pass('偏好 ID · 联想选中 ' + ns + ' 仅查询确切命名空间');
}

{
    const gm = {};
    const { filters, scope, list, $, GMCompat } = await numericList(gm);
    let calls = 0;
    scope.fetch = async () => { calls++; return new Response(null, { status: 404 }); };
    await filters.setPreferredTags('missing title');
    filters.change({ onlyPreferred: true });
    await tick();
    await GMCompat.flush();
    assert.equal(calls, 1);
    assert(list[2].offsetParent);
    assert.match($('#nh-filter-panel').querySelector('small').textContent, /仅按标题/);
    const second = await numericList(gm);
    second.runLanguageFilter();
    await tick();
    assert.deepEqual(second.requests, []);
    const rows = JSON.parse(gm[tagIdsKey]);
    rows[0].at -= 86400001;
    const expired = await numericList({ ...gm, [tagIdsKey]: JSON.stringify(rows) });
    expired.runLanguageFilter();
    await tick();
    assert.deepEqual(expired.requests, ['/api/v2/tags/tag/missing-title']);
    pass('偏好 ID · 404 负缓存保留未知卡，24 小时过期后重试');
}

{
    const gm = {};
    const { filters, scope, list, requests, stats, runLanguageFilter, GMCompat } = await numericList(gm);
    await filters.setPreferredTags('无对应译名');
    await tick();
    assert.deepEqual(requests, []);
    const fetch = scope.fetch;
    scope.fetch = async () => { throw new Error('offline'); };
    await filters.setPreferredTags('big breasts');
    filters.change({ onlyPreferred: true });
    await tick();
    assert(list[2].offsetParent && !gm[tagIdsKey]);
    const now = Date.now() + 31000;
    scope.Date = class extends Date { static now() { return now; } };
    scope.fetch = fetch;
    stats.reject = tagIdsKey;
    runLanguageFilter();
    await tick();
    await GMCompat.flush();
    assert.deepEqual(requests, [bigEndpoint]);
    assert(!gm[tagIdsKey]);
    assert.equal(star(list[0]), '★');
    assert(!list[2].offsetParent);
    pass('偏好 ID · 无映射中文零请求、断网不写负缓存、存储拒写仍可匹配');
}

{
    const { scope, filters, remember, requests, list } = await numericList();
    remember([{ id: 99, tags: [{ name: 'big breasts', type: 'tag', id: 2937 }] }]);
    scope.DB = { data: { mixed: { 'big breasts': '巨乳' }, artist: { 'silver wind': '银风' } } };
    await filters.setPreferredTags('巨乳');
    assert.equal(star(list[0]), '★');
    assert.deepEqual(requests, []);
    await filters.setPreferredTags('银风');
    await tick();
    assert.deepEqual(requests, ['/api/v2/tags/artist/silver-wind']);
    pass('偏好 ID · 先学习英文后获得中文映射，词库限定作者命名空间');
}

{
    const { scope, filters, runLanguageFilter, list } = await numericList();
    const timers = [];
    let now = Date.now(), until = now + 700, notes = 0, calls = 0;
    scope.Date = class extends Date { static now() { return now; } };
    const original = scope.setTimeout;
    scope.setTimeout = (fn, ms) => [700, 900, 250].includes(ms) ? timers.push({ fn, ms }) : original(fn, ms);
    const advance = async ms => {
        assert.deepEqual(timers.map(t => t.ms), [ms]);
        now += ms;
        timers.shift().fn();
        await tick();
    };
    scope.GalleryMeta.getRateLimitRemainingMs = () => Math.max(0, until - now);
    scope.GalleryMeta.noteRateLimit = () => { notes++; until = now + 900; };
    scope.fetch = async () => ++calls === 1 ? new Response(null, { status: 429 }) : Response.json({ id: 2937 });
    await filters.setPreferredTags(Array.from({ length: 50 }, (_, i) => 'word ' + i));
    await tick();
    assert.equal(calls, 0);
    await advance(700);
    runLanguageFilter();
    assert.equal(calls, 1);
    assert.equal(notes, 1);
    await advance(900);
    assert.equal(star(list[0]), '★');
    for (let i = 1; i < 20; i++) await advance(250);
    assert.equal(calls, 21);
    assert.deepEqual(timers, []);
    filters.change({ onlyPreferred: true });
    assert(list[2].offsetParent);
    pass('偏好 ID · 共享冷却、429 仅计一次、串行间隔、最多 20 个词');
}

{
    const { scope, filters, list, runLanguageFilter, remember, stats } = await numericList();
    const pages = [];
    scope.GalleryMeta.prewarmListTags = ids => {
        pages.push([...ids]);
        remember([{ id: 54, tag_ids: [29963] }]);
    };
    runLanguageFilter();
    assert.deepEqual(pages, []);
    await filters.setPreferredTags('chinese');
    runLanguageFilter();
    await tick();
    assert.deepEqual(pages, [['44', '54']]);
    assert.equal(star(list[3]), '★');
    scope.location.pathname = '/search/';
    filters.change({ onlyPreferred: true });
    runLanguageFilter();
    assert.equal(pages.length, 1);
    assert.equal(stats.requests, 0);
    pass('偏好 ID · 关闭页数角标后整页仅预热一次，无偏好和筛选暂停时不预热');
}

// 在同一 VM 里运行实际 Bridge、列表解析、凭据等待和共享冷却，只替换网络。
{
    const { scope, cards, GalleryFilters: filters, runLanguageFilter } = await tab(false, {}, 'zh', { liveMeta: true });
    scope.location.pathname = '/tag/sky/';
    const paths = [], response = Promise.withResolvers();
    scope.fetch = async url => {
        const path = new URL(url).pathname;
        paths.push(path);
        if (path === '/api/v2/tags/tag/sky') return response.promise;
        return Response.json({ result: [{ id: 44, tag_ids: [2937] }] });
    };
    cards[0].dataset.tags = '2937';
    await filters.setPreferredTags('sky');
    runLanguageFilter();
    await tick();
    assert.deepEqual(paths, ['/api/v2/tags/tag/sky']);
    response.resolve(Response.json({ id: 2937 }));
    await tick();
    assert.deepEqual(paths, ['/api/v2/tags/tag/sky', '/api/v2/galleries/tagged']);
    assert.equal(star(cards[0]), '★');
    assert.equal(star(cards[3]), '★');
    pass('偏好 ID · /tag/sky/ 混合卡片与列表预热共用一次标签请求');
}

async function skyPagination() {
    const env = await tab(false, {}, 'zh', { liveMeta: true });
    const { scope, InfiniteScroll: scroll } = env;
    scope.location.pathname = '/tag/sky/';
    const paths = [];
    scope.fetch = async url => {
        const { pathname, searchParams } = new URL(url);
        paths.push(pathname);
        if (pathname === '/api/v2/tags/tag/sky') return Response.json({ id: 2937 });
        assert.equal(pathname, '/api/v2/galleries/tagged');
        assert.equal(searchParams.get('tag_id'), '2937');
        return Response.json({ result: [{ id: Number(searchParams.get('page')), tag_ids: [2937] }] });
    };
    const next = () => scroll.fetchNextPageViaApi('/tag/sky/?page=2', scroll.createRequestToken());
    return { ...env, paths, next };
}

{
    const { scope, Config, paths, next } = await skyPagination();
    const credentials = Promise.withResolvers();
    Config.refreshCredentials = () => credentials.promise;
    let active = true;
    const cancelled = Object.assign(new Error('Preference cleared'), { paused: true });
    const first = scope.requestNhentaiTagId('tag', 'sky', () => { if (!active) throw cancelled; });
    const page = next();
    active = false;
    assert.deepEqual(paths, []);
    credentials.resolve();
    const [a, b] = await Promise.allSettled([first, page]);
    assert.equal(a.status, 'rejected');
    assert.equal(a.reason, cancelled);
    assert.equal(b.status, 'fulfilled');
    assert.equal(b.value.entries[0].id, 2);
    assert.deepEqual(paths, ['/api/v2/tags/tag/sky', '/api/v2/galleries/tagged']);
    pass('共享标签 · 等待凭据时首个调用方取消，后加入的分页仍能成功');
}

{
    const { scope, paths, next } = await skyPagination();
    const errors = [new Error('Preference cleared'), new Error('Stale pagination')];
    const results = await Promise.allSettled(errors.map(error =>
        scope.requestNhentaiTagId('tag', 'sky', () => { throw error; })));
    results.forEach((result, i) => {
        assert.equal(result.status, 'rejected');
        assert.equal(result.reason, errors[i]);
    });
    assert.deepEqual(paths, []);
    assert.equal((await next()).entries[0].id, 2);
    assert.deepEqual(paths, ['/api/v2/tags/tag/sky', '/api/v2/galleries/tagged']);
    pass('共享标签 · 全部取消时各自收到原错误，零请求且不阻塞后续分页');
}

{
    const { scope, paths } = await skyPagination();
    const sent = Promise.withResolvers(), response = Promise.withResolvers();
    scope.fetch = url => {
        paths.push(new URL(url).pathname);
        sent.resolve();
        return response.promise;
    };
    const lookup = scope.requestNhentaiTagId('tag', 'sky');
    await sent.promise;
    const late = scope.requestNhentaiTagId('tag', 'sky', () => { throw new Error('Stale request'); });
    response.resolve(Response.json({ result: { id: 2937 } }));
    await assert.rejects(late, /Stale request/);
    assert.equal(await lookup, 2937);
    assert.equal(await scope.requestNhentaiTagId('tag', 'sky'), 2937);
    assert.deepEqual(paths, ['/api/v2/tags/tag/sky']);
    pass('共享标签 · 发出请求后加入的调用方仍独立检查，成功结果可复用');
}

for (const source of ['列表预热', '偏好解析']) {
    const { cards, meta, GalleryFilters: filters, paths, next } = await skyPagination();
    if (source === '列表预热') {
        await meta.prewarmListTags(['44']);
        assert.deepEqual(paths, ['/api/v2/tags/tag/sky', '/api/v2/galleries/tagged']);
    } else {
        // 全部卡片已有数字 ID，只有偏好解析会查询标签。
        cards[3].dataset.tags = '2937';
        await filters.setPreferredTags('sky');
        await tick();
        assert.equal(star(cards[3]), '★');
        assert.deepEqual(paths, ['/api/v2/tags/tag/sky']);
    }
    const page = await next();
    assert.equal(page.entries[0].id, 2);
    assert.equal(paths.filter(path => path === '/api/v2/tags/tag/sky').length, 1);
    assert.equal(meta.knownTagId('tag:sky'), 2937);
    pass('共享标签 · ' + source + '结束后分页复用已解析 ID');
}

{
    const env = await tab(false, {}, 'zh', { liveMeta: true });
    const { scope, meta, cards, GalleryFilters: filters, runLanguageFilter } = env;
    const response = Promise.withResolvers(), paths = [];
    scope.fetch = url => { paths.push(new URL(url).search); return response.promise; };
    await filters.setPreferredTags('chinese');
    await tick();
    assert.deepEqual(paths, ['?page=1']);
    const onlyPage = meta.isSinglePageHome();
    // 模拟同步初始化阶段在列表请求之后再次注入不含标签的 Bridge 数据。
    scope.window.nhentai_data_v1 = { page: 'homepage', galleries: [{ id: 44, num_pages: 20 }] };
    meta.refresh();
    runLanguageFilter();
    response.resolve(Response.json({ result: [{ id: 44, num_pages: 20, tag_ids: [29963] }], num_pages: 1 }));
    assert.equal(await onlyPage, true);
    await tick();
    assert.equal(cards[3].dataset.nhTagIds, '29963');
    assert.equal(star(cards[3]), '★');
    assert.deepEqual(paths, ['?page=1']);
    pass('偏好 ID · 不完整 Bridge 种子不覆盖同页在途标签，首页复用总页数');
}

{
    const { scope, meta, GalleryFilters: filters, runLanguageFilter, grid, stats } = await tab(false, {}, 'zh', { liveMeta: true });
    let now = Date.now();
    scope.Date = class extends Date { static now() { return now; } };
    const requests = [];
    scope.fetch = async url => {
        requests.push(new URL(url).pathname);
        return new Response(null, { status: 429, headers: { 'Retry-After': '2' } });
    };
    await filters.setPreferredTags('chinese');
    await tick();
    assert(meta.getRateLimitRemainingMs() >= 2000);
    assert(!stats.timers.includes(2000), '429 不得安排列表重试');
    for (let i = 0; i < 3; i++) {
        now += 10000;
        envRemount();
        await tick();
    }
    function envRemount() {
        grid.parentElement.querySelector('#nh-gallery-filters').remove();
        filters.cleanup();
        runLanguageFilter();
    }
    assert.deepEqual(requests, ['/api/v2/galleries']);
    scope.location.pathname = '/search/';
    runLanguageFilter();
    await tick();
    now += 10000;
    runLanguageFilter();
    await tick();
    assert.deepEqual(requests, ['/api/v2/galleries', '/api/v2/search']);
    pass('偏好 ID · 持续 429 时冷却结束、同页重挂载均不重试，换页仅一次');
}

{
    const { scope, Config, GalleryFilters: filters, stats } = await tab(false, {}, 'zh', { liveMeta: true });
    const wait = Promise.withResolvers();
    let checks = 0;
    Config.refreshCredentials = () => { checks++; return wait.promise; };
    await filters.setPreferredTags('english');
    await tick();
    assert.equal(checks, 1);
    await filters.setPreferredTags('');
    wait.resolve();
    await tick();
    assert.deepEqual(stats.urls, []);
    pass('偏好 ID · 等待凭据期间清空偏好，实际发送前取消预热');
}

{
    const { scope, list, filters, requests } = await numericList();
    const db = vm.runInContext(source('db') + '\nDB', scope);
    db.data = { tag: { 'blue sky': '晴空', 'clear sky': '晴空' } };
    db.rebuildCnIndex();
    scope.fetch = async url => {
        requests.push(new URL(url).pathname);
        return Response.json({ id: requests.length === 1 ? 2937 : 12227 });
    };
    await filters.setPreferredTags('晴空');
    filters.change({ onlyPreferred: true });
    await tick();
    assert.equal(star(list[0]), '★');
    assert(list[2].offsetParent && !star(list[2]), '另一候选未完成时不能隐藏');
    await new Promise(resolve => setTimeout(resolve, 310));
    assert.equal(star(list[2]), '★');
    assert.deepEqual(requests, ['/api/v2/tags/tag/blue-sky', '/api/v2/tags/tag/clear-sky']);
    pass('偏好 ID · 一个译名的多个站内标签全部参与匹配');
}

{
    const now = Date.now();
    const rows = Array.from({ length: 500 }, (_, i) => ({ key: 'tag:old-' + i, id: String(i + 1), at: now }));
    const gm = { [tagIdsKey]: JSON.stringify(rows) };
    const { filters, GMCompat, requests } = await numericList(gm);
    await filters.setPreferredTags('big breasts');
    await tick();
    await GMCompat.flush();
    const stored = JSON.parse(gm[tagIdsKey]);
    assert.equal(stored.length, 500);
    assert.equal(stored[0].key, 'tag:old-1');
    assert.equal(stored.at(-1).key, 'tag:big-breasts');
    stored.at(-1).at = now - 30 * 86400000;
    const fresh = await numericList({ [tagIdsKey]: JSON.stringify(stored) });
    await fresh.filters.setPreferredTags('big breasts');
    await tick();
    assert.deepEqual(requests, [bigEndpoint]);
    assert.deepEqual(fresh.requests, [bigEndpoint]);
    pass('偏好 ID · 500 条缓存淘汰最早记录，正缓存 30 天过期');
}

{
    const gm = {};
    const { filters, scope, GMCompat, list } = await numericList(gm);
    scope.fetch = async () => new Response(null, { status: 503 });
    await filters.setPreferredTags('big breasts');
    filters.change({ onlyPreferred: true });
    await tick();
    await GMCompat.flush();
    assert(list[2].offsetParent && !gm[tagIdsKey]);
    const fresh = await numericList(gm);
    fresh.runLanguageFilter();
    await tick();
    assert.deepEqual(fresh.requests, [bigEndpoint]);
    pass('偏好 ID · 503 不持久化，后续页面可以重新请求');
}

{
    const { scope, filters, requests } = await numericList();
    const timer = {}, original = scope.setTimeout, cancel = scope.clearTimeout;
    let scheduled = 0, cancelled = 0;
    scope.setTimeout = (fn, ms) => {
        if (ms !== 12345) return original(fn, ms);
        scheduled++;
        return timer;
    };
    scope.clearTimeout = task => task === timer ? cancelled++ : cancel(task);
    scope.GalleryMeta.getRateLimitRemainingMs = () => 12345;
    await filters.setPreferredTags('big breasts');
    filters.cleanup();
    assert.equal(scheduled, 1);
    assert.equal(cancelled, 1);
    assert.deepEqual(requests, []);
    pass('偏好 ID · 离开列表释放解析冷却定时器');
}

{
    const gm = {};
    const env = await tab(true, gm);
    const { $, scope, document, stats, GalleryFilters, GMCompat, TagAliases } = env;
    const tags = $('.nh-preference-field input');
    const toggle = $('.nh-filter-toggle');
    const menu = () => $('.nh-pref-suggestion-box');
    const key = (key, props) => {
        const event = Object.assign(new Event('keydown', { cancelable: true }), { key }, props);
        tags.onkeydown(event);
        return event;
    };
    const type = (value, caret = value.length, isComposing = false) => {
        tags.value = value;
        tags.setSelectionRange(caret, caret);
        tags.dispatchEvent(Object.assign(new Event('input'), { isComposing }));
    };
    toggle.click();
    tags.focus();
    type('手填');
    assert(key('Enter').defaultPrevented);
    assert.notEqual(document.activeElement, tags);
    await GMCompat.flush();
    assert.deepEqual(JSON.parse(gm[preferredKey]), ['手填'], '没有 DB 仍可手动提交');
    gm.nh_tag_aliases_v1 = JSON.stringify({
        'tag:star map': '星图', '-moon': '星月', 'artist:north': '星北', 'sky': '星空'
    });
    assert(await TagAliases.refresh());
    tags.focus();
    type('星图');
    assert.equal(menu().firstChild.textContent, 'tag星图star map');
    key('ArrowDown');
    key('Enter');
    assert.equal(tags.value, 'star map, ');
    assert(!menu());
    tags.blur();
    await GMCompat.flush();
    assert.deepEqual(JSON.parse(gm[preferredKey]), ['star map'], '无 DB 也能选择并保存本地别名');

    // 手动推进防抖计时，不依赖机器速度。异步结果可以单独延后交付。
    const timers = new Set();
    const { setTimeout, clearTimeout } = scope;
    scope.setTimeout = (fn, delay) => {
        if (delay < 160 || delay > 200) return setTimeout(fn, delay);
        timers.add(fn);
        return fn;
    };
    scope.clearTimeout = timer => { if (!timers.delete(timer)) clearTimeout(timer); };
    const advance = async () => {
        assert(timers.size <= 1);
        for (const timer of timers) { timers.delete(timer); void timer(); }
        await tick();
    };
    const queries = [];
    let starts = 0, pending;
    const results = [
        { finalValue: 'female:"big breasts"', cn: '巨乳' },
        { finalValue: 'tags:"BIG BREASTS"' },
        { finalValue: '-tag:"sole female"', cn: '单女主' }
    ];
    const db = scope.DB = {
        indexReady: false, workerListeners: new Set(),
        ensureWorker() { starts++; },
        setReady(ready) {
            this.indexReady = ready;
            this.workerListeners.forEach(listener => listener(ready));
        },
        async search(query) {
            queries.push(query);
            if (pending) return pending.promise;
            if (query === '星') return [
                { namespace: 'tag', value: 'sky', cn: '天空' },
                { namespace: 'tag', value: 'starlight', cn: '星光' }
            ];
            return results;
        }
    };
    const outsideCount = () => getEventListeners(document, 'pointerdown').length;
    const baseline = outsideCount();
    function assertClosed() {
        assert(!menu());
        assert.equal(tags.getAttribute('aria-expanded'), 'false');
        assert(!tags.getAttribute('aria-activedescendant'));
        assert.equal(db.workerListeners.size, 0);
        assert.equal(outsideCount(), baseline);
        assert.equal(timers.size, 0);
    }
    assert.equal(starts, 0);
    tags.focus();
    assert.equal(starts, 1);
    assert.equal(db.workerListeners.size, 1);
    type('Ocean， 星北');
    menu().firstChild.click();
    assert.equal(tags.value, 'Ocean, north, ');
    assertClosed();
    await GMCompat.flush();
    assert.deepEqual(JSON.parse(gm[preferredKey]), ['ocean', 'north']);
    pass('偏好联想 · 无 DB 或索引未就绪时直接显示、选择和保存本地别名');

    type('Ocean， 星 ');
    const firstAlias = menu().firstChild;
    assert.deepEqual(menu().children.map(item => item.textContent), ['tag星图star map', 'artist星北north', 'tag星空sky']);
    key('ArrowDown');
    await advance();
    assert(!queries.length);
    db.setReady(true);
    await advance();
    assert.deepEqual(queries, ['星']);
    assert.deepEqual(menu().children.map(item => item.textContent),
        ['tag星图star map', 'artist星北north', 'tag星空sky', 'tag星光starlight']);
    assert.equal(menu().firstChild, firstAlias);
    assert.equal(firstAlias.getAttribute('aria-selected'), 'true');
    assert.equal(tags.getAttribute('aria-activedescendant'), firstAlias.id);
    assert.equal(new Set(menu().children.map(item => item.id)).size, 4);
    assert(!$('.nh-helper-suggestion-box'));
    assert.equal(tags.getAttribute('aria-controls'), menu().id);
    assert.equal(menu().getAttribute('role'), 'listbox');
    for (const type of ['wheel', 'touchmove']) {
        const scroll = new Event(type, { bubbles: true });
        menu().dispatchEvent(scroll);
        assert(scroll.cancelBubble && !scroll.defaultPrevented, '菜单滚动不能冒泡到自动补页监听器');
    }
    const option = menu().firstChild;
    assert(!option.dispatchEvent(new Event('pointerdown', { cancelable: true })));
    option.click();
    assert.equal(tags.value, 'Ocean, star map, ');
    assert.equal(tags.selectionEnd, tags.value.length);
    assert.equal(document.activeElement, tags);
    assertClosed();
    await GMCompat.flush();
    assert.deepEqual(JSON.parse(gm[preferredKey]), ['ocean', 'star map']);
    pass('偏好联想 · 无 DB 手动提交、延迟初始化、中文末段、别名正词与排除、去重和指针选择');

    type('one、 big br ；two', 7);
    type('one、 big bre ；two', 7);
    assert(!menu());
    await advance();
    assert.deepEqual(queries, ['星', 'big bre']);
    assert.equal(menu().childElementCount, 2);
    assert.equal(menu().firstChild.textContent, 'female巨乳big breasts');
    assert.equal(tags.getAttribute('aria-expanded'), 'true');
    assert(key('ArrowUp').defaultPrevented);
    assert.equal(menu().children[1].getAttribute('aria-selected'), 'true');
    assert(key('ArrowDown').defaultPrevented);
    assert.equal(menu().children[1].getAttribute('aria-selected'), 'false');
    assert.equal(menu().firstChild.getAttribute('aria-selected'), 'true');
    assert.equal(menu().firstChild.scrolled, 'nearest');
    assert.equal(tags.getAttribute('aria-activedescendant'), menu().firstChild.id);
    assert(key('Enter').defaultPrevented);
    assertClosed();
    assert.equal(tags.value, 'one, big breasts, two');
    assert.equal(tags.selectionStart, tags.value.indexOf('two'));
    assert.equal(document.activeElement, tags);
    await GMCompat.flush();
    assert.deepEqual(JSON.parse(gm[preferredKey]), ['one', 'big breasts', 'two']);
    const sample = card(55, 'Unknown');
    GalleryFilters.apply(sample, '55', { tags: [{ name: 'big breasts' }] }, {});
    assert(sample.querySelector('.nh-preferred-badge'), '原始标签应能被 matchPreferred 命中');
    GalleryFilters.change({ onlyPreferred: true });
    assert.equal(GalleryFilters.apply(sample, '55', { tags: ['other'] }, {}), true);
    type('BIG BREASTS; two， bi');
    tags.selectionEnd = null;
    await advance();
    assert.equal(queries.at(-1), 'bi');
    menu().firstChild.click();
    assert.equal(tags.value, 'BIG BREASTS, two, ');
    type('solo');
    await advance();
    menu().children[1].click();
    assert.equal(tags.value, 'sole female, ');
    assert(GalleryFilters.isSuppressingAutoRefill());
    assert.equal(stats.requests, 0);
    pass('偏好联想 · 英文中段、方向键与 ARIA、Enter 即时保存、去命名空间与引号、实际星标和仅看命中');

    type('星');
    key('ArrowDown');
    const highlighted = menu().firstChild;
    const checkHighlight = () => {
        assert(menu().firstChild === highlighted, '重建索引时保留同一别名节点');
        assert.equal(highlighted.getAttribute('aria-selected'), 'true');
        assert.equal(tags.getAttribute('aria-activedescendant'), highlighted.id);
    };
    await advance();
    assert.equal(menu().childElementCount, 4);
    const oldWorkerOption = menu().children[3];
    db.setReady(false);
    checkHighlight();
    assert.equal(menu().childElementCount, 3, '索引失效时只移除旧 Worker 选项');
    oldWorkerOption.click();
    assert.equal(tags.value, '星');
    db.setReady(true);
    checkHighlight();
    pending = Promise.withResolvers();
    await advance();
    db.setReady(false);
    db.setReady(true);
    pending.resolve(results);
    pending = null;
    await tick();
    assert.equal(menu().childElementCount, 3, '重建前已发出的搜索不能回填旧选项');
    await advance();
    checkHighlight();
    assert.deepEqual(menu().children.map(item => item.textContent),
        ['tag星图star map', 'artist星北north', 'tag星空sky', 'tag星光starlight']);
    key('Enter');
    assert.equal(tags.value, 'star map, ');
    assertClosed();
    pass('偏好联想 · Worker 重建保留别名节点、键盘高亮与 Enter 选择，重新合并索引结果');

    type('sky, old, moon');
    tags.setSelectionRange(5, 8);
    let inputs = 0;
    const countInputs = event => { assert(event.bubbles); inputs++; };
    tags.addEventListener('input', countInputs);
    assert(!pasteText(tags, 'single line'), '普通粘贴仍交给浏览器');
    assert.equal(inputs, 0);
    assert(pasteText(tags, 'big breasts\nsole female\r\n巨乳'));
    tags.removeEventListener('input', countInputs);
    assert.equal(inputs, 1);
    assert.equal(tags.value, 'sky, big breasts, sole female, 巨乳, moon');
    assert.equal(tags.selectionStart, tags.value.indexOf(', moon'));
    assert.equal(tags.selectionEnd, tags.selectionStart);
    await advance();
    assert.equal(queries.at(-1), '巨乳');
    assert.equal(menu().firstChild.textContent, 'female巨乳big breasts');
    tags.blur();
    assertClosed();
    await GMCompat.flush();
    assert.deepEqual(JSON.parse(gm[preferredKey]), ['sky', 'big breasts', 'sole female', '巨乳', 'moon']);
    tags.focus();
    type('前，旧、后');
    tags.setSelectionRange(2, 3);
    assert(pasteText(tags, '\n first,\r\n \n、second\rthird；\n'));
    assert.equal(tags.value, '前，first, second, third、后');
    assert.equal(tags.selectionEnd, tags.value.indexOf('、'));
    key('Enter');
    await GMCompat.flush();
    assert.deepEqual(JSON.parse(gm[preferredKey]), ['前', 'first', 'second', 'third', '后']);
    pass('偏好联想 · 多行粘贴替换选区、折叠空行和分隔符、光标联想、失焦及 Enter 持久化');

    for (const [value, text] of [
        ['sky, old, moon', '\n\n'],
        ['sky, old, moon', ',\r\n;'],
        ['sky, old, moon', ',;'],
        ['sky，  old  ；  moon', ' \n 、\r\n ']
    ]) {
        tags.focus();
        type(value);
        const start = value.indexOf('old');
        tags.setSelectionRange(start, start + 3);
        assert(pasteText(tags, text));
        assert.equal(tags.value, 'sky, moon');
        assert.equal(tags.selectionStart, tags.value.indexOf('moon'));
        assert.equal(tags.selectionEnd, tags.selectionStart);
        await advance();
        assert.equal(queries.at(-1), 'moon');
        tags.blur();
        assertClosed();
        await GMCompat.flush();
        assert.deepEqual(JSON.parse(gm[preferredKey]), ['sky', 'moon']);
    }
    pass('偏好联想 · 粘贴空行或纯分隔符时合并选区两侧的分隔符，光标停在下一词前');

    tags.focus();
    type('abc');
    await advance();
    const esc = key('Escape');
    assert(esc.defaultPrevented && esc.cancelBubble);
    assert.equal(document.activeElement, tags);
    assertClosed();
    type('abc、  ');
    await advance();
    assert(!menu());
    tags.emit('compositionstart');
    type('拼');
    assert(!key('Enter').defaultPrevented);
    assert(!key('ArrowDown').defaultPrevented);
    await advance();
    assert(!menu());
    tags.emit('compositionend');
    await advance();
    assert.equal(queries.at(-1), '拼');
    assert(!key('Enter', { isComposing: true }).defaultPrevented);
    type('未完成', 2, true);
    await advance();
    assert(!menu() && !queries.includes('未完成'));
    type('manual');
    await advance();
    assert(menu() && key('Enter').defaultPrevented);
    assert.notEqual(document.activeElement, tags);
    assertClosed();
    await GMCompat.flush();
    assert.deepEqual(JSON.parse(gm[preferredKey]), ['manual']);
    pass('偏好联想 · Escape 保持焦点、空段、IME 组字保护与未选中时 Enter 提交失焦');

    tags.focus();
    pending = Promise.withResolvers();
    type('late');
    await advance();
    const late = pending;
    pending = null;
    type('星');
    await advance();
    late.resolve(results);
    await tick();
    assert.equal(menu().firstChild.textContent, 'tag星图star map');
    const obsolete = menu().firstChild;
    tags.blur();
    obsolete.click();
    assert.equal(tags.value, '星');
    assertClosed();
    tags.focus();
    await advance();
    assert(menu());
    document.body.emit('pointerdown');
    assertClosed();
    type('close');
    await advance();
    assert(menu());
    toggle.click();
    assertClosed();
    toggle.click();
    type('open');
    await advance();
    assert(menu());
    const panel = $('#nh-filter-panel');
    panel.hidden = true;
    stats.mutate([{ type: 'attributes', target: panel, attributeName: 'hidden' }]);
    assertClosed();
    panel.hidden = false;
    for (const action of ['blur', 'collapse', 'remove']) {
        tags.focus();
        pending = Promise.withResolvers();
        type(action);
        await advance();
        assert.equal(queries.at(-1), action);
        if (action === 'blur') tags.blur();
        if (action === 'collapse') toggle.click();
        if (action === 'remove') {
            const root = $('#nh-gallery-filters');
            root.remove();
            stats.mutate([{ type: 'childList', target: document.body, removedNodes: [root], addedNodes: [] }]);
        }
        assertClosed();
        pending.resolve(results);
        await tick();
        assertClosed();
        assert(!tags.closest('.nh-preference-field').querySelector('.nh-pref-suggestion-box'));
        if (action === 'collapse') toggle.click();
    }
    assert.equal(stats.requests, 0);
    pass('偏好联想 · 乱序响应、过期点击、外部按下、失焦、折叠与卸载取消查询并移除监听');
}

{
    // 运行 DB 生成的真实索引代码，用本地消息替代浏览器 Worker 传输。
    const { $, scope, stats, GMCompat, document } = await tab(false, {});
    let script;
    scope.Blob = class { constructor(parts) { script = parts.join(''); } };
    scope.URL = class extends URL {
        static createObjectURL() { return 'blob:offline'; }
        static revokeObjectURL() {}
    };
    scope.Worker = class {
        constructor() {
            this.self = { postMessage: data => queueMicrotask(() => this.onmessage({ data })) };
            vm.runInNewContext(script, { self: this.self });
        }
        postMessage(data) { this.self.onmessage({ data }); }
        terminate() {}
    };
    for (const name of ['db', 'search-ui']) vm.runInContext(source(name), scope, { filename: name + '.js' });
    const db = vm.runInContext('DB', scope);
    db.data = { tag: { sky: '天空', 'star map': '星图' } };
    $('.nh-filter-toggle').click();
    const tags = $('.nh-preference-field input');
    assert(!db.worker);
    tags.focus();
    await tick();
    assert(db.indexReady);
    await searchPreferred('sky、star m');
    assert.equal(tags.value, 'sky, star map, ');
    await searchPreferred('天空');
    assert.equal(tags.value, 'sky, ');
    assert.equal(document.activeElement, tags);
    await GMCompat.flush();
    assert.deepEqual(JSON.parse(GMCompat.getValue(preferredKey)), ['sky']);
    assert($('.gallery .nh-preferred-badge'));
    tags.setSelectionRange(0, tags.value.length);
    assert(pasteText(tags, 'sky,\r\n\n tag:"star m"'));
    assert.equal(tags.value, 'sky, tag:"star m"');
    assert.equal(tags.selectionEnd, tags.value.length);
    await new Promise(resolve => setTimeout(resolve, 210));
    const option = $('.nh-pref-suggestion-box').firstChild;
    assert.equal(option.textContent, 'tag星图star map');
    option.click();
    assert.equal(tags.value, 'sky, star map, ');
    await GMCompat.flush();
    assert.deepEqual(JSON.parse(GMCompat.getValue(preferredKey)), ['sky', 'star map']);
    assert.equal(stats.requests, 0);
    db.terminateWorker();
    pass('偏好联想 · 真实 DB.search 中英文查询、多行粘贴、命名空间检索与原名回填');

    async function searchPreferred(value) {
        tags.value = value;
        tags.setSelectionRange(value.length, value.length);
        tags.emit('input');
        await new Promise(resolve => setTimeout(resolve, 210));
        $('.nh-pref-suggestion-box').firstChild.click();
    }
}

for (const gm4 of [false, true]) {
    const gm = { [blockKey]: JSON.stringify({ 33: { id: '33', title: '星夜', blockedAt: 1 } }) };
    const env = await tab(gm4, gm, gm4 ? 'en' : 'zh');
    const { GalleryBlocklist: blocks, GMCompat, document, $, cards, visible, stats } = env;
    assert.deepEqual(visible(), [true, true, false, true]);
    assert.equal($('.nh-filter-toggle').textContent, gm4 ? 'Filters' : '筛选');
    assert.equal(document.querySelectorAll('.nh-block-gallery-btn').length, 4);
    const first = $('.nh-block-gallery-btn');
    first.click();
    assert.equal(cards[0].offsetParent, null, '同一事件内隐藏');
    assert(stats.timers.includes(6000));
    $('.nh-blacklist-undo').click();
    assert(cards[0].offsetParent, '撤销无需等待 GM4');
    await GMCompat.flush();
    assert(!JSON.parse(gm[blockKey])[11]);
    first.click();
    await GMCompat.flush();
    const saved = JSON.parse(gm[blockKey]);
    assert.equal(saved[11].title, '海边');
    assert.equal(saved[11].id, '11');
    assert(saved[11].blockedAt > 0);
    const other = await tab(gm4, gm);
    assert(other.GalleryBlocklist.has(11));
    await other.GalleryBlocklist.restore(11);
    await env.remote(blockKey, gm[blockKey]);
    assert(!blocks.has(11));
    await other.GalleryBlocklist.block(22, 'North');
    env.window.dispatchEvent(new Event('focus'));
    await tick();
    assert(blocks.has(22));
    $('.nh-filter-reveal').click();
    assert(cards[1].classList.contains('nh-block-revealed') && cards[1].offsetParent);
    assert(!other.GalleryBlocklist.revealBlocked);
    cards[1].querySelector('.nh-block-gallery-btn').click();
    assert(!blocks.has(22));
    $('.nh-filter-reveal').click();
    await GMCompat.flush();
    assert.deepEqual(visible(), [true, true, false, true]);
    stats.reject = blockKey;
    assert.equal(await blocks.block(44), false);
    assert(!blocks.has(44) && $('.nh-toast-error'));
    assert.equal(stats.warnings.length, 1);
    stats.reject = null;
    assert.equal(await blocks.merge(JSON.stringify({
        11: { id: '11', title: '<img onerror=1>', blockedAt: 30 },
        22: { id: 22, title: 'North', blockedAt: 20 },
        33: { id: 33, title: 'OLD', blockedAt: 0 },
        44: { id: '666', title: 'Wrong', blockedAt: 40 }
    })), 2);
    const copy = await blocks.exportData();
    assert.deepEqual(Object.keys(copy), ['11', '22', '33']);
    assert.equal(copy[33].title, '星夜');
    copy[33].title = '';
    assert.equal((await blocks.exportData())[33].title, '星夜');
    pass((gm4 ? 'GM4' : 'GM') + ' · 持久化、即时撤销、监听和 focus、临时显示、拒写回滚、导出与去重合并');

    assert.equal($('.nh-filter-reveal').textContent, gm4 ? 'Reveal 3 hidden' : '可临时显示 3 本');
    env.Config.settings.langFilter = ['29963'];
    env.runLanguageFilter();
    assert.equal($('.nh-filter-reveal').textContent, gm4 ? 'Reveal 2 hidden' : '可临时显示 2 本');
    assert.match($('.nh-filter-reasons').firstChild.textContent, /1/);
    const beforeReveal = visible().filter(Boolean).length;
    $('.nh-filter-reveal').click();
    assert.equal(visible().filter(Boolean).length - beforeReveal, 2);
    assert(!cards[1].offsetParent && blocks.has(22), '仍受语言筛选的单本只计入交叠原因');
    $('.nh-filter-reveal').click();
    env.Config.settings.langFilter = [];
    env.runLanguageFilter();
    $('.nh-filter-toggle').click();
    assert.equal($('.nh-filter-manage').hidden, false);
    $('.nh-filter-manage').click();
    await tick();
    const settings = env.SettingsModal;
    assert.equal(settings.getActiveTab(), 'blocklist');
    assert.ok(settings.openedByBlocklistManager && env.OverlayScrollLock.isLocked());
    const list = $('.nh-block-grid'), search = $('.nh-block-search'), sort = $('.nh-block-sort');
    assert.equal(list.firstChild.dataset.id, '11');
    assert.equal($('.nh-block-title').textContent, '<img onerror=1>');
    assert.equal($('.nh-block-cover strong').textContent, '#11');
    assert(!list.querySelector('img'));
    assert.equal(document.head.querySelectorAll('style').filter(el => el.dataset.nhStyleKey === 'feature-blocklist').length, 1);
    const blur = $('.nh-block-blur input');
    assert.equal(blur.checked, false);
    checkBox(blur, true);
    await GMCompat.flush();
    assert.ok($('.nh-block-panel').classList.contains('is-cover-blurred'));
    assert.equal(JSON.parse(gm.user_settings).blocklistBlurCovers, true);
    await searchFor(search, 'north');
    assert.equal(list.childElementCount, 1);
    assert.match(list.textContent, /#22/);
    await searchFor(search, '#33');
    assert.match(list.textContent, /星夜/);
    await searchFor(search, '');
    sort.value = 'title';
    sort.emit('change');
    const names = list.querySelectorAll('.nh-block-title').map(el => el.textContent);
    assert.deepEqual(names, [...names].sort(new Intl.Collator(undefined, { numeric:true, sensitivity:'base' }).compare));
    $('.nh-block-multi').click();
    for (const box of list.querySelectorAll('input').slice(0, 2)) checkBox(box, true);
    assert.match($('.nh-block-bulk').textContent, /\(2\)/);
    $('.nh-block-bulk').click();
    await GMCompat.flush();
    await tick();
    assert.equal(list.childElementCount, 1);
    $('.nh-block-restore').click();
    await GMCompat.flush();
    await tick();
    assert.equal(list.childElementCount, 0);
    assert.equal($('.nh-block-empty').hidden, false);
    await blocks.merge(copy);
    $('.nh-block-more').click();
    await searchFor(search, 'north');
    $('.nh-block-clear').click();
    assert.equal($('.nh-block-confirm').hidden, false);
    assert.match($('.nh-block-accept').textContent, /3/);
    assert.equal(document.activeElement, $('.nh-block-cancel'));
    $('.nh-block-cancel').click();
    assert.ok($('.nh-block-confirm').hidden && blocks.has(11));
    $('.nh-block-clear').click();
    // 确认期间另一页重新拉黑 #22 并新增 #44，两条都不能被旧快照清除。
    const updated = { ...copy, 22:{ ...copy[22], blockedAt:50 }, 44:{ id:'44', blockedAt:60 } };
    await env.remote(blockKey, JSON.stringify(updated));
    $('.nh-block-accept').click();
    await GMCompat.flush();
    await tick();
    assert.deepEqual(Object.keys(JSON.parse(gm[blockKey])), ['22','44']);
    assert.match($('#nh-toast-root').textContent, gm4 ? /Removed 2 from the blocklist/ : /已从黑名单恢复 2 本/);
    $('.nh-block-clear').click();
    $('.nh-block-accept').click();
    await GMCompat.flush();
    await tick();
    blocks.closeManager();
    assert(!settings.isOpen() && !env.OverlayScrollLock.isLocked());
    assert.deepEqual(JSON.parse(gm[blockKey]), {});
    settings.open({ tab:'translate' });
    const alias = $('#nh-tag-aliases-input');
    alias.value = 'sky = 草稿';
    alias.oninput();
    blocks.openManager();
    await tick();
    assert.equal(env.Config.get('blocklistBlurCovers'), true, '此前单本拒写不能回滚已落盘的模糊开关');
    assert.equal(env.Config.baseline.blocklistBlurCovers, true);
    assert.ok($('.nh-block-blur input').checked);
    blocks.closeManager();
    assert.ok(settings.isOpen() && settings.getActiveTab() === 'blocklist');
    await $('#nh-settings-save').onclick();
    assert.equal(settings.getActiveTab(), 'translate');
    assert.equal(alias.value, 'sky = 草稿');
    assert.equal(gm.nh_tag_aliases_v1, undefined);
    settings.close();
    assert(!env.OverlayScrollLock.isLocked());
    blocks.openManager();
    await tick();
    settings.switchTab('reading');
    settings.switchTab('blocklist');
    await tick();
    blocks.closeManager();
    assert.ok(settings.isOpen() && env.OverlayScrollLock.isLocked(), '切走后不再自动关闭这次设置会话');
    stats.reject = 'user_settings';
    checkBox($('.nh-block-blur input'), false);
    await tick();
    assert.equal(JSON.parse(gm.user_settings).blocklistBlurCovers, true);
    assert.ok(!env.Config.dirty.has('blocklistBlurCovers'));
    assert.equal(env.Config.get('blocklistBlurCovers'), true, '拒写后立即回滚独立偏好');
    assert.ok($('.nh-block-blur input').checked && $('.nh-block-panel').classList.contains('is-cover-blurred'));
    assert.ok($('.nh-toast-error'));
    settings.close();
    assert.equal(env.Config.get('blocklistBlurCovers'), true);
    assert.ok(!env.OverlayScrollLock.isLocked() && !env.Config.dirty.has('blocklistBlurCovers'));
    stats.reject = null;
    env.window.location.pathname = '/g/22/';
    const detail = document.body.appendChild(new Element('div'));
    detail.id = 'bigcontainer';
    const info = detail.appendChild(new Element('div'));
    info.id = 'info';
    info.appendChild(new Element('h1', 'title', 'North'));
    const detailCover = detail.appendChild(new Element('div'));
    detailCover.id = 'cover';
    detailCover.appendChild(new Element('img')).src = '/covers/22.jpg?signature=fixture';
    const group = info.appendChild(new Element('div', 'buttons'));
    const reader = group.appendChild(new Element('button', 'nh-reading-mode-entry'));
    reader.id = 'nh-reading-mode-btn';
    env.runLanguageFilter();
    env.runLanguageFilter();
    assert.equal(group.childElementCount, 2);
    assert(!$('#nh-gallery-filters'));
    assert(!$('#nh-block-detail').matches('.secondary'));
    $('#nh-block-detail').click();
    assert(blocks.has(22));
    assert.equal($('#nh-block-detail')['aria-pressed'], 'true');
    assert.equal(blocks.list().find(item => item.id === '22').cover, 'https://local.invalid/covers/22.jpg');
    $('#nh-block-detail').click();
    assert(!blocks.has(22));
    assert.equal($('#nh-reading-mode-btn'), reader);
    await GMCompat.flush();
    assert.equal(stats.requests + stats.refreshes, 0);
    pass((gm4 ? 'GM4' : 'GM') + ' · 黑名单页签、模糊持久化、排序搜索、单条及批量恢复、清空快照、别名草稿与详情页切换');
}

for (const gm4 of [false, true]) {
    const gm = {
        nh_reading_mode_progress_v1: JSON.stringify({ 11: { page: 1 }, 22: { page: 2, total: 40 }, 33: { page: 100, total: 100 } }),
        nh_reading_library_v1: JSON.stringify({ entries: { 22: { galleryId: '22', readLater: true } } })
    };
    const env = await tab(gm4, gm);
    const { cards, $, document, grid, visible, stats, GalleryFilters: filters, GalleryBlocklist: blocks } = env;
    const root = $('#nh-gallery-filters');
    assert.equal(document.body.firstChild, root);
    assert.ok(root.isConnected && $('#nh-filter-panel').hidden);
    assert.deepEqual($('.nh-filters-row').querySelectorAll('button').filter(el => !el.hidden).map(el => el.className),
        ['nh-filter-toggle']);
    assert.ok($('.nh-filter-count').hidden && !$('.nh-filter-chips').childElementCount);
    $('.nh-filter-toggle').click();
    const panel = $('#nh-filter-panel');
    assert.equal(panel.hidden, false);
    assert.ok(!$('.nh-filter-manage').hidden && !$('.nh-filter-count').hidden && $('.nh-filter-clear').hidden);
    const [reading, pages] = panel.querySelectorAll('select');
    const [custom, later, quick, tags, only] = panel.querySelectorAll('input');
    for (const [status, expected] of [
        ['unread', [true,false,false,true]], ['reading', [false,true,false,false]],
        ['finished', [false,false,true,false]], ['all', [true,true,true,true]]
    ]) {
        reading.value = status;
        reading.onchange();
        assert.deepEqual(visible(), expected);
    }
    pages.value = '40';
    pages.onchange();
    assert.deepEqual(visible(), [false,true,true,true]);
    $('.nh-filter-toggle').click();
    assert.ok(root.isConnected && panel.hidden && !$('.nh-filter-clear').hidden && !$('.nh-filter-count').hidden);
    assert.equal($('.nh-filter-chip').textContent, '40P+ ×');
    $('.nh-filter-toggle').click();
    pages.value = 'custom';
    pages.onchange();
    custom.value = '99';
    custom.validity = { valid: true };
    custom.oninput();
    assert.deepEqual(visible(), [false,false,true,true]);
    $('.nh-filter-chip').click();
    assert.deepEqual(visible(), [true,true,true,true]);
    later.checked = true;
    later.onchange();
    await tick();
    assert.deepEqual(visible(), [false,true,false,false]);
    await env.ReadingLibrary.toggleReadLater('33');
    await tick();
    assert.deepEqual(visible(), [false,true,true,false]);
    quick.checked = true;
    quick.onchange();
    assert(document.documentElement.classList.contains('nh-quick-block'));
    tags.value = '天空，星夜, 天空';
    tags.onchange();
    await env.GMCompat.flush();
    assert.deepEqual(JSON.parse(gm[preferredKey]), ['天空','星夜']);
    assert.equal(document.querySelectorAll('.nh-preferred-badge').length, 2);
    only.checked = true;
    only.onchange();
    later.checked = false;
    later.onchange();
    assert.deepEqual(visible(), [false,true,true,true], '未知标签可见');
    await filters.setPreferredTags('SKY, 海边');
    assert.deepEqual(visible(), [true,true,false,true]);
    assert.equal(document.querySelectorAll('.nh-preferred-badge').length, 2);
    await blocks.block(22, 'North');
    assert.deepEqual(visible(), [true,false,false,true]);
    env.SiteBlacklist.applyDiff([7]);
    blocks.setReveal(true);
    assert.equal(cards[1].offsetParent, null, '仅解除本地单本隐藏');
    $('.nh-filter-clear').click();
    assert.equal(cards[1].offsetParent, null, '清除不穿透账号黑名单');
    env.SiteBlacklist.applyDiff([], [7]);
    assert(cards[1].offsetParent);
    blocks.setReveal(false);
    env.Config.settings.langFilter = ['12227'];
    env.runLanguageFilter();
    assert.deepEqual(visible(), [false,false,false,false]);
    for (let i = 0; i < env.InfiniteScroll.maxConsecutiveEmptyPages; i++) env.InfiniteScroll.trackEmptyPage(grid);
    assert(env.InfiniteScroll.pausedForEmptyPages);
    await blocks.restore(22);
    env.InfiniteScroll.trackEmptyPage(grid);
    assert(!env.InfiniteScroll.pausedForEmptyPages);
    assert.deepEqual(visible(), [false,true,false,false]);
    env.Config.settings.langFilter = [];
    filters.change({ minPages: 40 });
    assert(cards[3].offsetParent);
    env.remember([{ id: 44, num_pages: 23, tags: [{ name: 'sky' }] }]);
    await tick();
    assert(!cards[3].offsetParent && cards[3].querySelector('.nh-preferred-badge'), '无页数角标时也响应已有列表元数据');
    env.remember([{ id: 44, tags: [] }]);
    await tick();
    assert(cards[3].offsetParent);
    const late = cards[3].querySelector('a.cover').appendChild(new Element('div','nh-page-number','12P'));
    stats.mutate([{ type: 'childList', target: late.parentElement, addedNodes: [late], removedNodes: [] }]);
    assert.deepEqual(visible(), [false,true,true,false]);
    assert.match($('.nh-filter-count').textContent, /已加载 4 本 · 显示 2 本/);
    const writes = cards.map(node => node.writes);
    env.runLanguageFilter();
    assert.deepEqual(cards.map(node => node.writes), writes, '重复刷新未重写卡片 class');
    assert.equal(document.querySelectorAll('#nh-gallery-filters').length, 1);
    assert.equal(document.querySelectorAll('#nh-filters-style').length, 1);
    assert.equal(stats.requests + stats.refreshes, 0);
    const duplicate = grid.appendChild(card(22, 'Again'));
    env.refreshGalleryEnhancements(duplicate);
    assert.equal(stats.refreshes, 1, '仅原列表增强流程刷新元数据');
    await blocks.block(22);
    assert(!duplicate.offsetParent && !cards[1].offsetParent);
    assert.equal($('.nh-filter-count').textContent, '已加载 5 本 · 显示 1 本');
    assert.equal($('.nh-filter-reveal').textContent, '可临时显示 2 本');
    duplicate.querySelector('a.cover').href = '/g/33/';
    env.resetSingleGalleryEnhancementState(duplicate);
    env.runLanguageFilter(duplicate);
    assert(duplicate.offsetParent && !duplicate.querySelector('.nh-preferred-badge'));
    duplicate.remove();
    stats.mutate([{ type: 'childList', target: grid, addedNodes: [], removedNodes: [duplicate] }]);
    assert.equal($('.nh-filter-count').textContent, '已加载 4 本 · 显示 1 本');
    assert.equal($('.nh-filter-reveal').textContent, '可临时显示 1 本');
    for (const [pathname, className] of [['/user/favorites', ''], ['/search/', 'gallery-grid'], ['/tag/sky/', 'index-container']]) {
        env.window.location.pathname = pathname;
        const next = new Element('div', className);
        if (!className) next.id = 'favcontainer';
        next.append(card(22, 'North'), card(33, 'Moon'));
        document.body.replaceChildren(next);
        env.runLanguageFilter();
        assert.equal(document.body.firstChild, $('#nh-gallery-filters'));
        assert.equal(next.childElementCount, 2);
        assert.equal(next.firstChild.offsetParent, null);
        assert.equal($('.nh-filter-count').textContent, '已加载 2 本 · 显示 1 本');
        assert.equal($('.nh-filter-reveal').textContent, '可临时显示 1 本');
    }
    assert.equal(stats.requests, 0);
    assert.equal(stats.refreshes, 1);
    assert.equal(stats.warnings.length, 0);
    pass((gm4 ? 'GM4' : 'GM') + ' · 组合筛选、标签翻译、未知数据补齐、拉黑优先、空页熔断、节点复用与零额外请求');
}

{
    const gm = {};
    const [a, b] = await Promise.all([tab(true, gm), tab(true, gm)]);
    const lockKey = 'nh_pro_lock_' + blockKey;
    const started = Promise.withResolvers(), resume = Promise.withResolvers();
    const writes = [];
    a.stats.waitForWrite = (key, raw) => {
        if (key === blockKey && !writes.length) {
            started.resolve(Object.keys(JSON.parse(raw)));
            return resume.promise;
        }
    };
    a.stats.afterWrite = b.stats.afterWrite = (key, raw) => {
        if (key === blockKey) writes.push(Object.keys(JSON.parse(raw)));
    };
    const first = a.GalleryBlocklist.block(11);
    assert.deepEqual(await started.promise, ['11']);
    assert(gm[lockKey].owner && gm[lockKey].exp > Date.now());
    gm[lockKey] = { ...gm[lockKey], exp: Date.now() - 1 }; // A 被后台冻结至租约过期。
    assert(await b.GalleryBlocklist.block(22));
    assert.deepEqual(writes, [['22']]);
    resume.resolve();
    assert(await first);
    assert.deepEqual(writes[1], ['11']);
    assert.deepEqual(Object.keys(JSON.parse(gm[blockKey])), ['11', '22']);
    for (const env of [a, b]) {
        assert.deepEqual(Object.keys(await env.GalleryBlocklist.exportData()), ['11', '22']);
        assert.deepEqual(env.visible(), [false, false, true, true]);
    }
    assert(!gm[lockKey]);
    pass('无 Web Locks 双 GM4 黑名单，A 挂起至 B 写完 [22]，A 迟写 [11] 后两页均隐藏 [11, 22]');
}

for (const separateTasks of [false, true]) {
    // 单独模拟租约键在两页间不可见，强制穿透互斥，继续覆盖写后重放。
    let raw;
    const storage = () => ({ get [blockKey]() { return raw; }, set [blockKey](value) { raw = value; } });
    const [a, b] = await Promise.all([tab(true, storage()), tab(true, storage())]);
    const gate = Promise.withResolvers(), writes = [];
    a.stats.waitForWrite = b.stats.waitForWrite = (key, raw) => {
        if (key === 'nh_pro_lock_' + blockKey) return;
        assert.equal(key, blockKey);
        writes.push(Object.keys(JSON.parse(raw)));
        if (writes.length === 2) gate.resolve();
        return separateTasks ? gate.promise.then(tick) : gate.promise;
    };
    assert.deepEqual(await Promise.all([a.GalleryBlocklist.block(11), b.GalleryBlocklist.block(22)]), [true, true]);
    assert.deepEqual(writes, [['11'], ['22'], ['11', '22']]);
    assert.deepEqual(Object.keys(JSON.parse(raw)), ['11', '22']);
    assert(a.GalleryBlocklist.has(11) && a.GalleryBlocklist.has(22));
    assert.deepEqual(Object.keys(await b.GalleryBlocklist.exportData()), ['11','22']);
    pass('无锁双页黑名单都完成两次读取后才放行写入，重放收敛为 [11, 22] / '
        + (separateTasks ? '分次落盘' : '同轮落盘'));
}

for (const gm4 of [false, true]) {
    const gm = {};
    let tail = Promise.resolve();
    const locks = { request(name, operation) {
        assert.equal(name, 'nh-pro:' + blockKey);
        return tail = tail.then(operation);
    } };
    const a = await tab(gm4, gm, 'zh', { locks }), b = await tab(gm4, gm, 'zh', { locks });
    assert(await b.GalleryBlocklist.block(22));
    const stale = gm[blockKey];
    assert.deepEqual(Object.keys(JSON.parse(stale)), ['22']);
    assert(await a.GalleryBlocklist.block(11));
    const committed = gm[blockKey];
    assert.deepEqual(Object.keys(JSON.parse(committed)), ['11', '22']);
    const late = a.deliver(blockKey, stale);
    assert(a.GalleryBlocklist.has(11), '监听回调内也不能短暂采用旧载荷');
    await late;
    assert.equal(a.GMCompat.getValue(blockKey), committed);
    assert(a.GalleryBlocklist.has(11) && a.GalleryBlocklist.has(22));
    assert.deepEqual(a.visible(), [false, false, true, true]);
    a.stats.rejectRead = blockKey;
    await a.deliver(blockKey, stale);
    assert(a.GalleryBlocklist.has(11), '读取失败不能降级采用旧载荷');
    assert(a.GMCompat.hasReadError(blockKey));
    a.stats.rejectRead = null;
    await a.deliver(blockKey, stale);
    assert(!a.GMCompat.hasReadError(blockKey));
    pass((gm4 ? 'GM4' : 'GM') + ' · B 写 [22]、A 持锁合并 [11, 22] 后投递旧通知，缓存和卡片不回退');
}

for (const gm4 of [false, true]) {
    const gm = {};
    const original = { 33: { id: '33', title: 'Original', blockedAt: 1 } };
    const other = { 22: { id: '22', title: 'Remote', blockedAt: 2 } };
    gm[blockKey] = JSON.stringify(original);
    const locks = { request: (_, operation) => Promise.resolve().then(operation) };
    const { GalleryBlocklist: blocks, GMCompat: compat, remote, stats } = await tab(gm4, gm, 'zh', { locks });
    await assert.rejects(blocks.merge([{ id: 44, blockedAt: Date.now() + 2 * 86400000 }]), /Invalid blocklist/);
    assert(!blocks.has(44));
    const save = blocks.block(11, 'Local');
    assert(blocks.has(11), '等待 Web Lock 时同步 GM 也要即时显示');
    remote(blockKey, JSON.stringify(other));
    stats.beforeWrite = () => remote(blockKey, JSON.stringify(other));
    assert(await save);
    stats.beforeWrite = null;
    const persisted = JSON.parse(gm[blockKey]);
    assert.deepEqual(Object.keys(persisted), ['11', '22']);
    assert(blocks.has(11) && blocks.has(22) && !blocks.has(33));
    assert.equal(compat.getValue(blockKey), gm[blockKey]);

    stats.reject = blockKey;
    const failed = blocks.block(44);
    const exporting = blocks.exportData();
    assert(!await failed);
    assert.deepEqual(JSON.parse(JSON.stringify(await exporting)), persisted);
    assert(!blocks.has(44));
    stats.reject = null;
    stats.rejectRead = blockKey;
    assert(!await blocks.block(44));
    assert(compat.hasReadError(blockKey));
    assert(!blocks.has(44), '重读持续失败也不能保留未落盘的拉黑项');
    await assert.rejects(blocks.exportData(), /read failed/);
    stats.rejectRead = null;
    gm[blockKey] = JSON.stringify(original);
    assert.deepEqual(Object.keys(await blocks.exportData()), ['33']);
    assert(!compat.hasReadError(blockKey));
    assert(blocks.has(33) && !blocks.has(11) && !blocks.has(22));
    assert(await blocks.block(44));
    assert.deepEqual(Object.keys(await blocks.exportData()), ['33', '44']);
    stats.afterWrite = (key, raw) => { gm[key] = JSON.stringify({ ...JSON.parse(raw), ...other }); };
    assert(await blocks.block(11));
    assert.equal(compat.getValue(blockKey), gm[blockKey], '管理器未广播变更时也核对最终落盘值');
    assert(blocks.has(11) && blocks.has(22));
    pass((gm4 ? 'GM4' : 'GM') + ' · 锁内远端交错、未来时间拒绝、失败回滚、读取恢复与导出快照');
}

{
    let offline = true, raw;
    const gm = {
        get [blockKey]() {
            if (offline) throw Error('offline');
            return raw;
        },
        set [blockKey](value) { raw = value; }
    };
    const { GalleryBlocklist: blocks, GMCompat: compat } = await tab(true, gm);
    assert(!await blocks.block(11));
    assert(!blocks.has(11) && compat.hasReadError(blockKey));
    await assert.rejects(blocks.exportData(), /read failed/);
    offline = false;
    assert(await blocks.block(22));
    assert(!compat.hasReadError(blockKey));
    assert.deepEqual(Object.keys(await blocks.exportData()), ['22']);
    pass('GM4 首次读取失败时没有可回滚的快照，不保留未提交项，恢复后可继续写入');
}

{
    const { Config, window, $, stats, InfiniteScroll: scroll, GalleryFilters: filters,
        GalleryRuntimeBridge: bridge } = await tab(true, {});
    Config.settings.enableInfiniteScroll = false;
    scroll.init();
    assert(!scroll.wheelHandler && !scroll.touchHandler);
    const events = ['wheel', 'touchmove', 'pointerdown', 'keydown'];
    const pagehide = getEventListeners(window, 'pagehide').length; // Config 也在离页时保存。
    const check = count => {
        for (const type of events) assert.equal(getEventListeners(window, type).length, count, type);
        assert.equal(getEventListeners(window, 'pagehide').length, pagehide + count);
        assert.equal(bridge.isPassiveNetworkPaused(), Boolean(count));
    };
    // EventTarget.dispatchEvent 不能创建受信事件，直接投递模拟的原生输入到实际注册的回调。
    function input(type, fields) {
        for (const listener of getEventListeners(window, type)) listener({ type, isTrusted: true, ...fields });
    }
    check(0);
    for (const [type, fields] of [
        ['wheel', { deltaY: 80 }], ['touchmove', { touches: [{ clientY: 20 }] }],
        ['pointerdown', { button: 1 }], ...['PageDown', ' ', 'ArrowDown'].map(key => ['keydown', { key }])
    ]) {
        const before = stats.refreshes;
        filters.change({ minPages: 40 });
        filters.suppressAutoRefill();
        check(1);
        window.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: 80 }));
        window.dispatchEvent(new Event('scroll'));
        input('keydown', { key: 'PageDown', target: $('#nh-filter-panel select') });
        input('keydown', { key: 'ArrowDown', defaultPrevented: true });
        input('keydown', { key: 'a' });
        input('pointerdown', { button: 0, target: $('.nh-filter-toggle') });
        input('wheel', { deltaY: 10, ctrlKey: true });
        input('touchmove', { touches: [{}, {}] });
        check(1);
        assert.equal(stats.refreshes, before);
        input(type, fields);
        check(0);
        await tick();
        assert.equal(stats.refreshes, before + 1, type + ' 应唤醒一次角标及预取扫描');
        assert(!scroll.inputIntentSinceInit);
    }
    const before = stats.refreshes;
    filters.suppressAutoRefill();
    filters.cleanup();
    check(0);
    filters.suppressAutoRefill();
    window.dispatchEvent(new Event('pagehide'));
    check(0);
    filters.suppressAutoRefill();
    window.location.pathname = '/g/88/';
    filters.mount();
    check(0);
    await tick();
    assert.equal(stats.refreshes, before);
    assert.equal(stats.requests, 0);
    pass('关闭无限滚动后滚轮、触摸、指针和翻页键独立恢复角标与预取，暂停结束或销毁后无残留监听');
}

{
    const { GalleryBlocklist: blocks, InfiniteScroll: scroll, window, cards, $, stats } = await tab(true, {});
    assert(await blocks.block(11));
    const check = revealed => {
        assert.equal(blocks.revealBlocked, revealed);
        assert.equal(!!cards[0].offsetParent, revealed);
        assert.equal(cards[0].classList.contains('nh-block-revealed'), revealed);
        assert.equal($('.nh-filter-reveal')['aria-pressed'], String(revealed));
    };
    blocks.setReveal(true);
    check(true);
    scroll.syncRouteAfterAppend('/?page=2', window.location.href);
    assert.equal(window.location.search, '?page=2');
    blocks.syncRoute(); // W5-A 在替换 URL 后调用，期间不执行列表渲染。
    check(false);
    assert.match($('.nh-filter-count').textContent, /显示 3 本/);
    blocks.setReveal(true);
    window.location.hash = 'anchor';
    blocks.syncRoute();
    check(true);
    window.location.search = '?page=3';
    blocks.apply(cards[1], '22');
    check(false);
    blocks.setReveal(true);
    window.location.pathname = '/search/';
    window.dispatchEvent(new Event('popstate'));
    check(false);
    assert.equal(stats.refreshes + stats.requests, 0);
    pass('无限滚动推进 /?page=2 后同步复位临时显示、旧卡片和按钮，增量 apply 与后退同样复位');
}

for (const gm4 of [false, true]) {
    const env = await tab(gm4, {
        nh_reading_mode_progress_v1: JSON.stringify({
            11: { page: 1, total: 1 }, 22: { page: 1, total: 40 },
            33: { page: 100, total: 0 }, 44: { page: 2, total: 2 }
        })
    });
    const { document, grid, cards, window, $, stats, visible, GalleryFilters: filters,
        GalleryBlocklist: blocks, InfiniteScroll: scroll, ReadingModeStorage: progress, GalleryRuntimeBridge: bridge } = env;
    env.applyReadingProgressBadges(cards);
    assert(cards[0].querySelector('.nh-read-progress.is-finished'));
    assert(!cards[1].querySelector('.nh-read-progress'));
    assert.equal(progress.getReadingState({ page: 6, total: 5 }), 'finished');
    assert.equal(progress.getReadingState(null), 'unread');
    assert.equal(progress.getReadingState({ page: 1, total: 10 }), 'unread');
    assert.equal(progress.getReadingState({ page: 2, total: 0 }), 'reading');
    document.body.id = 'content';
    document.documentElement.scrollHeight = window.innerHeight = 844;
    scroll.nextUrl = '/?page=2';
    scroll.ensureSentinel(document.body);
    scroll.ensureFallbackListener();
    scroll.sentinel.getBoundingClientRect = () => ({ top: 600 });
    assert(scroll.hasUserScrollActivation(), '筛选前保留无滚动条补页');
    // 模拟一页仍没有结果，哨兵依然可见。手动查一页不能解锁自动补页。
    filters.change({ later: true });
    await tick();
    assert(!$('.nh-filter-empty').hidden && !$('.nh-filter-next').hidden);
    const load = scroll.loadNextPage;
    const steps = [];
    scroll.loadNextPage = opts => {
        steps.push(opts?.manual ? 'manual' : 'auto');
        scroll.nextUrl = '/?page=' + (steps.length + 2);
        if (opts?.manual) {
            scroll.trackEmptyPage(grid);
            scroll.finishLoadWithObserver();
        }
    };
    try {
        for (let index = 1; index <= 2; index++) {
            $('.nh-filter-next').click();
            stats.intersect([{ isIntersecting: true }]);
            scroll.checkSentinelVisibility('visibility-900');
            assert.equal(steps.length, index);
            assert.equal(steps.at(-1), 'manual');
            assert(filters.isSuppressingAutoRefill());
        }
        window.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: 100 }));
        assert.deepEqual(steps, ['manual', 'manual', 'auto']);
    } finally {
        filters.change({ later: false });
        scroll.inputIntentSinceInit = true;
        filters.isSuppressingAutoRefill();
        scroll.inputIntentSinceInit = false;
        scroll.loadNextPage = load;
        scroll.nextUrl = '/?page=2';
        scroll.resetEmptyPageState();
        await tick();
    }
    pass((gm4 ? 'GM4' : 'GM') + ' · 逐页检查每次只加载一页，真实滚动入口恢复自动加载');
    assert.equal(bridge.isPassiveNetworkPaused(), false);
    window.scrollY = 220;
    scroll.inputIntentSinceInit = scroll.userScrolledSinceInit = true;
    const menu = $('#nh-filter-panel select');
    menu.value = 'finished';
    menu.onchange();
    assert.deepEqual(visible(), [true, false, false, true], '阅读状态只使用保存的进度，不用列表元数据改判');
    assert(filters.isSuppressingAutoRefill());
    assert.equal(bridge.isPassiveNetworkPaused(), true);
    scroll.observe();
    stats.intersect([{ isIntersecting: true }]);
    window.scrollY = 0;
    window.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new Event('resize'));
    for (const delay of [120, 360, 900]) scroll.checkSentinelVisibility('visibility-' + delay);
    await tick();
    assert.deepEqual(stats.urls, []);
    assert(bridge.isPassiveNetworkPaused(), '重排触发的 scroll / resize 不得恢复被动请求');
    assert(!scroll.isLoadingState() && !scroll.hasUserScrollActivation());
    window.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: 100 }));
    await tick();
    assert.deepEqual(stats.urls, ['https://local.invalid/api/v2/galleries?page=2']);
    assert(!filters.isSuppressingAutoRefill());
    assert(!bridge.isPassiveNetworkPaused());
    scroll.resetRetryState();
    scroll.lastAttemptAt = 0;
    filters.change({ reading: 'reading' });
    assert(bridge.isPassiveNetworkPaused());
    assert.deepEqual(visible(), [false, false, true, false]);
    scroll.checkSentinelVisibility();
    assert.equal(stats.requests, 1);
    await scroll.handleSentinelClick();
    assert.equal(stats.requests, 2);
    assert(!filters.isSuppressingAutoRefill());
    assert(!bridge.isPassiveNetworkPaused());
    scroll.cleanup();
    filters.change({ reading: 'all' });
    await blocks.block(11);
    blocks.setReveal(true);
    assert(blocks.revealBlocked && cards[0].offsetParent);
    window.location.hash = 'local';
    env.runLanguageFilter();
    assert(blocks.revealBlocked && cards[0].offsetParent);
    for (const route of ['/search/?q=sky', '/search/?q=moon', '/search/?q=moon&page=2']) {
        window.location.href = new URL(route, window.location).href;
        env.runLanguageFilter(cards[1]); // SPA 首批增量更新可能不含之前临时显示的卡片。
        assert(!blocks.revealBlocked && !cards[0].offsetParent);
        assert(!cards[0].classList.contains('nh-block-revealed'));
        assert.equal($('.nh-filter-reveal')['aria-pressed'], 'false');
        blocks.setReveal(true);
        assert(cards[0].offsetParent);
    }
    grid.id = 'related-container';
    cards[0].before(new Element('h2'));
    window.location.pathname = '/g/88/';
    env.runLanguageFilter();
    assert(!blocks.revealBlocked && !cards[0].offsetParent && !$('#nh-gallery-filters'));
    assert(!bridge.isPassiveNetworkPaused());
    assert(!cards[0].classList.contains('nh-block-revealed'));
    $('.nh-related-read').click();
    assert.deepEqual(cards.map(card => card.classList.contains('nh-explore-read')), [true, false, false, true]);
    assert.equal(stats.requests, 2);
    pass((gm4 ? 'GM4' : 'GM') + ' · 1/1 进度一致，筛选暂停被动网络，零补页，滚轮与点击恢复，搜索、翻页和详情复位');
}

{
    const { scope, cards, GalleryBlocklist: blocks, GMCompat, stats } = await tab(true, {});
    const cover = 'https://t2.nhentai.net/galleries/11/thumb.jpg';
    const page = 'https://i1.nhentai.net/galleries/11/2.jpg';
    const gallery = cards[0];
    gallery.dataset.gid = '11';
    const img = gallery.querySelector('a.cover').appendChild(new Element('img'));
    img.style = {};
    img.src = cover + '?temporary=1#fragment';
    scope.ImageLoader = { subscribe: sources => ({ promise:Promise.resolve(sources[0]) }) };
    for (const name of ['preview-session', 'preview']) vm.runInContext(source(name), scope, { filename:name + '.js' });
    const bindings = vm.runInContext('previewBindings', scope);
    for (const original of [img.src, 'data:image/png;base64,AA==']) {
        img.src = original;
        const controller = new AbortController();
        bindings.set(gallery, controller);
        scope.applyPreviewImage(img, {}, [page], { req:1 }, 1, gallery);
        await tick();
        assert.equal(img.src, page);
        gallery.querySelector('.nh-block-gallery-btn').click();
        await GMCompat.flush();
        assert.equal((await blocks.exportData())[11].cover, original.startsWith('https:') ? cover : undefined);
        controller.abort();
        assert.equal(img.src, original);
        assert.ok((await blocks.restore(11)).ok);
    }
    img.setAttribute('data-src', cover + '?sig=redacted');
    assert.ok(await blocks.block(11, '', { gallery }));
    assert.equal((await blocks.exportData())[11].cover, cover);
    stats.meta = { 22:{ cover:'/covers/22.jpg?query' } };
    assert.ok(await blocks.block(22, '', { gallery }));
    assert.equal((await blocks.exportData())[22].cover, 'https://local.invalid/covers/22.jpg');
    assert.ok(await blocks.block(33, '', { thumbnail:'galleries/33/thumb.png' }));
    assert.equal((await blocks.exportData())[33].cover, 'https://t1.nhentai.net/galleries/33/thumb.png');
    const invalid = ['/api/gallery/1', '/api/v2/galleries/2', '/api/gallery/1.png', '/g/11/cover.png',
        '/logout', '/user/favorites', 'https://t1.nhentai.net/api/2.webp', 'https://i2.nhentai.net/cover',
        'javascript:alert(1)', 'data:image/png;base64,AA==', '//t2.nhentai.net/a.png',
        'https://t2.nhentai.net.evil.invalid/a.png', 'https://x@t2.nhentai.net/a.png', 'https://t1.nhentai.net:123/a',
        'https://t2.nhentai.net/a\\b', 'https://t2.nhentai.net/' + 'x'.repeat(2048)];
    await blocks.merge(invalid.map((cover, i) => ({ id:100 + i, blockedAt:1, cover })));
    const exported = await blocks.exportData();
    invalid.forEach((_, i) => assert.ok(!Object.hasOwn(exported[100 + i], 'cover')));
    assert.equal(stats.requests, 0);
    pass('内联预览换图保留原封面，原图无效不取内页，懒加载、缩略图、快照及导入 URL 清洗');
}

{
    const gm = { nh_reading_mode_layout_preset_v2: true, user_settings: '{"blocklistBlurCovers":false}' };
    const openTab = () => tab(false, gm, 'zh', { noListener: true });
    const a = await openTab(), b = await openTab();
    const { SettingsModal: settings, Config, window, document, $ } = b;
    const listeners = () => [getEventListeners(window, 'focus'), getEventListeners(document, 'visibilitychange')];
    const initial = listeners();
    a.SettingsModal.open({ tab: 'blocklist' });
    settings.open({ tab: 'browse' });
    $('#cfg-hover-popup-scale').value = '135';
    settings.switchTab('blocklist');
    await tick();
    Config.setDeferred('readingModeImageScalePercent', 125, 60000);
    const check = value => {
        // Config.get 会主动回读，直接核对事件返回时的内存和面板。
        assert.equal(Config.settings.blocklistBlurCovers, value);
        assert.equal(Config.baseline.blocklistBlurCovers, value);
        assert.equal($('.nh-block-blur input').checked, value);
        assert.equal($('.nh-block-panel').classList.contains('is-cover-blurred'), value);
        assert.equal($('#cfg-hover-popup-scale').value, '135');
        assert.equal(Config.settings.readingModeImageScalePercent, 125);
        assert.ok(Config.dirty.has('readingModeImageScalePercent'));
    };
    const write = async value => {
        checkBox(a.$('.nh-block-blur input'), value);
        await a.GMCompat.flush();
        assert.equal(JSON.parse(gm.user_settings).blocklistBlurCovers, value);
        check(!value);
    };
    await write(true);
    window.dispatchEvent(new Event('focus'));
    check(true);
    await write(false);
    window.dispatchEvent(new Event('focus'));
    check(false);
    await write(true);
    document.hidden = true;
    document.emit('visibilitychange');
    check(false);
    document.hidden = false;
    document.emit('visibilitychange');
    check(true);
    settings.switchTab('browse');
    assert.deepEqual(listeners(), initial);
    settings.switchTab('blocklist');
    settings.close();
    assert.deepEqual(listeners(), initial);
    await Config.flush();
    a.SettingsModal.close();
    pass('B3 同步 GM 无变更监听，活动黑名单页在聚焦或恢复可见时回读模糊偏好，保留草稿并清理监听');
}

for (const gm4 of [false, true]) {
    const gm = { nh_reading_mode_layout_preset_v2: true };
    const a = await tab(gm4, gm), b = await tab(gm4, gm);
    const settings = b.SettingsModal;
    const check = value => {
        assert.equal(b.$('.nh-block-blur input').checked, value);
        assert.equal(b.$('.nh-block-panel').classList.contains('is-cover-blurred'), value);
        assert.equal(b.Config.get('blocklistBlurCovers'), value);
    };
    settings.open({ tab: 'browse' });
    a.SettingsModal.open({ tab: 'blocklist' });
    await tick();
    checkBox(a.$('.nh-block-blur input'), true);
    await a.GMCompat.flush();
    settings.switchTab('blocklist');
    await tick();
    check(true); // 即使 GM 没有通知，进入页签也要主动回读。
    settings.switchTab('browse');
    checkBox(a.$('.nh-block-blur input'), false);
    await a.GMCompat.flush();
    settings.switchTab('blocklist');
    assert.ok(b.$('.nh-block-grid').hidden, '偏好回读期间旧网格不可见');
    await tick();
    assert.ok(!b.$('.nh-block-grid').hidden);
    check(false);
    for (const value of [true, false, true]) {
        checkBox(a.$('.nh-block-blur input'), value);
        await a.GMCompat.flush();
        await b.deliver('user_settings', '{}');
        check(value);
        assert.equal(b.Config.baseline.blocklistBlurCovers, value);
    }
    a.SettingsModal.close();
    if (gm4) {
        const started = Promise.withResolvers(), release = Promise.withResolvers();
        b.stats.waitForWrite = key => {
            if (key !== 'user_settings') return;
            started.resolve();
            return release.promise;
        };
        checkBox(b.$('.nh-block-blur input'), false);
        await started.promise;
        check(false);
        settings.close();
        settings.open({ tab: 'blocklist' });
        await tick();
        check(false);
        release.reject(Error('delayed GM4 refusal'));
        await b.GMCompat.flush();
        await tick();
        check(true);
        assert.ok(b.$('.nh-toast-error') && !b.Config.dirty.has('blocklistBlurCovers'));
        assert.equal(JSON.parse(gm.user_settings).blocklistBlurCovers, true);
        assert.equal(b.Config.baseline.blocklistBlurCovers, true);
        pass('GM4 迟到拒写跨越关闭和重开，立即恢复当前面板开关和模糊样式');
    }
    settings.close();
    pass((gm4 ? 'GM4' : 'GM') + ' · 标签页切入回读和已挂载面板同步模糊开关，忽略旧载荷');
}

{
    const env = await tab(true, {});
    const { GalleryBlocklist: blocks, SettingsModal: settings, scope, $, stats } = env;
    const { loads, show } = captureCovers(env);
    await blocks.merge([{ id: 99, blockedAt: 1 }]);
    let reads = 0, cached = '/covers/99.jpg';
    scope.GalleryMeta.readCachedCover = async id => {
        assert.equal(id, '99');
        reads++;
        return cached;
    };
    settings.open({ tab: 'blocklist' });
    await show();
    assert.ok($('.nh-block-cover img'));
    assert.deepEqual(loads, ['https://local.invalid/covers/99.jpg']);
    cached = '';
    $('.nh-block-sort').emit('change');
    assert.ok(!$('.nh-block-cover img'), '重绘时不搬运旧缓存图');
    await show();
    assert.equal(reads, 2);
    assert.ok(!$('.nh-block-cover img'));
    cached = '/covers/new.png';
    settings.switchTab('reading');
    settings.switchTab('blocklist');
    await show();
    assert.equal(loads.at(-1), 'https://local.invalid/covers/new.png');
    cached = '';
    $('#nh-lang-switch').click();
    await show();
    assert.equal(reads, 4);
    assert.ok(!$('.nh-block-cover img'), '语言重建后遵守清库、过期、关闭或私人收藏拦截的空结果');
    stats.meta = { 99: { cover: '/covers/live.avif' } };
    $('.nh-block-sort').emit('change');
    await show();
    assert.equal(reads, 4);
    assert.equal(loads.at(-1), 'https://local.invalid/covers/live.avif');
    stats.meta = {};
    settings.switchTab('reading');
    settings.switchTab('blocklist');
    assert.ok(!$('.nh-block-cover img'));
    await show();
    assert.ok(!$('.nh-block-cover img'));
    assert.equal(reads, 5);
    assert.equal(loads.length, 3);
    assert.equal(stats.requests, 0);
    settings.close();
    pass('无记录封面时重绘、重新激活和语言重建都重新校验快照和缓存，不复用失效图片');
}

{
    const env = await tab(false, {});
    const { GalleryBlocklist: blocks, SettingsModal: settings, $, stats } = env;
    const failed = 'https://t1.nhentai.net/galleries/99/thumb.jpg';
    const updated = 'https://t2.nhentai.net/galleries/99/thumb.webp';
    const { loads, show } = captureCovers(env, new Set([failed]));
    await blocks.merge([{ id: 99, blockedAt: 1, cover: failed }]);
    settings.open({ tab: 'blocklist' });
    await show();
    assert.ok(!$('.nh-block-cover img'));
    $('#nh-lang-switch').click();
    await show();
    assert.deepEqual(loads, [failed]);
    await blocks.merge({ items: [{ id: 99, blockedAt: 2, cover: updated }] });
    await show();
    assert.deepEqual(loads, [failed, updated]);
    const image = $('.nh-block-cover img');
    assert.ok(image);
    $('.nh-block-sort').emit('change');
    assert.equal($('.nh-block-cover img'), image);
    assert.equal(stats.requests, 0);
    settings.close();
    pass('失败封面按 ID 和 URL 去重，换地址立即重试，记录自带的有效封面保留解码节点');
}

{
    const gm = {};
    const { SettingsModal: settings, GalleryBlocklist: blocks, $, stats, cards, grid, GalleryFilters: filters, GMCompat } = await tab(true, gm);
    settings.open({ tab: 'blocklist' });
    await tick();
    $('.nh-block-more').click();
    const reveal = $('.nh-block-reveal input');
    assert.equal(reveal.disabled, true);
    const file = $('#nh-block-actions').querySelectorAll('input').find(el => el.type === 'file');
    const upload = async data => {
        const before = $('#nh-toast-root')?.children.at(-1);
        file.files = [{ text: async () => JSON.stringify(data) }];
        file.emit('change');
        await tick();
        await GMCompat.flush();
        await tick();
        const toast = $('#nh-toast-root').children.at(-1);
        assert.ok(toast !== before, '每次导入须有新的结果提示');
        return toast;
    };
    for (const invalid of [{ settings: { theme: 'dark' } }, { items: 'bad' }, { blockedGalleries: { bad: 1 } },
        [{ title: 'missing ID' }], { 11: { id: 22, blockedAt: 2 } }, { 11: { id: 11 } }]) {
        const toast = await upload(invalid);
        assert.ok(toast.classList.contains('nh-toast-error'));
        assert.match(toast.textContent, /导入失败/);
        assert.equal(gm[blockKey], undefined);
    }
    const record = { id: 99, blockedAt: 1 };
    assert.match((await upload({ items: [record] })).textContent, /合并导入 1/);
    assert.equal(reveal.disabled, true, '库里有记录但本页没有拉黑卡片');
    assert.match((await upload({ blockedGalleries: { 99: record } })).textContent, /合并导入 0/);
    assert.match((await upload([{ id: 11, blockedAt: 2 }])).textContent, /合并导入 1/);
    assert.equal(reveal.disabled, false);
    checkBox(reveal, true);
    assert.ok(reveal.checked && blocks.isRevealed());
    checkBox(reveal, false);
    cards[0].remove();
    filters.updateCounts([cards[0]]);
    assert.equal(reveal.disabled, true);
    grid.append(cards[0]);
    filters.updateCounts([cards[0]]);
    assert.equal(reveal.disabled, false);
    await blocks.restore(11);
    assert.ok(reveal.disabled && !reveal.checked);
    assert.equal(stats.requests, 0);
    settings.close();
    pass('非法备份提示导入失败，支持数组、包装和 ID 映射，重复可合并 0 条，临时显示跟随本页卡片');
}

{
    const records = Array.from({ length: 5001 }, (_, i) => ({
        id: String(10000 + i), title: 'Gallery ' + i, blockedAt: i
    }));
    const { GalleryBlocklist: blocks, SettingsModal: settings, GMCompat, $, document, stats } = await tab(true, {});
    for (const id of ['1234567890123456789012345', '9007199254740992', Number.MAX_SAFE_INTEGER + 1, [11], '011']) {
        assert.equal(await blocks.block(id), false);
        await assert.rejects(blocks.merge([{ id, blockedAt: 1 }]), /Invalid blocklist/);
        assert.equal(blocks.has(id), false);
    }
    assert(await blocks.block(Number.MAX_SAFE_INTEGER));
    assert(blocks.has(String(Number.MAX_SAFE_INTEGER)));
    assert.deepEqual({ ...await blocks.restore(Number.MAX_SAFE_INTEGER) }, { ok:true, restoredCount:1 });
    assert.equal(await blocks.merge([...records, { id: [99], blockedAt: 1 }, { id: '0', blockedAt: null }]), 5001);
    assert.equal(Object.keys(await blocks.exportData()).length, 5001);
    settings.open({ tab:'blocklist' });
    await tick();
    const cards = () => document.querySelectorAll('.nh-block-card');
    function checkPage(number, size = 24, total = 209) {
        assert.equal($('.nh-block-page-status').textContent, number + ' / ' + total);
        assert.equal(cards().length, size);
        assert.ok(cards().length <= 24);
        assert.equal($('.nh-block-next').disabled, number === total);
        assert.equal($('.nh-block-prev').disabled, number === 1);
    }
    checkPage(1);
    assert.equal(cards()[0].dataset.id, '15000');
    $('.nh-block-multi').click();
    $('.nh-block-select-page').click();
    assert.equal(cards().filter(card => card.querySelector('input').checked).length, 24);
    $('.nh-block-next').click();
    checkPage(2);
    assert.equal(cards()[0].dataset.id, '14976');
    checkBox(cards()[0].querySelector('input'), true);
    const jump = $('.nh-block-jump');
    assert.equal(jump.max, '209');
    jump.valueAsNumber = 209;
    jump.emit('change');
    checkPage(209, 9);
    assert.equal(cards().at(-1).dataset.id, '10000');
    checkBox(cards()[0].querySelector('input'), true);
    assert.match($('.nh-block-bulk').textContent, /\(26\)/);
    settings.switchTab('reading');
    settings.switchTab('blocklist');
    await tick();
    checkPage(209, 9);
    assert.ok(cards()[0].querySelector('input').checked);
    $('#nh-lang-switch').click();
    await tick();
    checkPage(209, 9);
    assert.equal($('.nh-block-bulk').textContent, 'Restore selected (26)');
    $('.nh-block-bulk').click();
    await GMCompat.flush();
    await tick();
    checkPage(208, 7, 208);
    assert.equal(blocks.count(), 4975);
    assert.ok(!blocks.has(15000) && !blocks.has(14976) && !blocks.has(10008) && blocks.has(14975));
    assert.ok($('.nh-block-bulk').disabled);
    await searchFor($('.nh-block-search'), '#10000');
    checkPage(1, 1, 1);
    $('.nh-block-restore').click();
    await GMCompat.flush();
    await tick();
    assert(!blocks.has(10000));
    assert.equal(cards().length, 0);
    assert.equal($('.nh-block-empty span').textContent, 'No matching galleries');
    settings.close();
    assert.equal(stats.requests, 0);
    pass('5,001 条 → 209 页，每页最多 24 张卡片，跨页多选、语言重建、批量恢复后钳制页码与搜索');
}

{
    // 使用真实的打开、元数据渲染和关闭路径，只替换时钟与 DOM。
    let now = 0, coarse = false, pending, request;
    const timers = new Map();
    const advance = ms => {
        const end = now + ms;
        while (timers.size) {
            const [timer, due] = [...timers].sort((a, b) => a[1] - b[1])[0];
            if (due > end) break;
            now = due;
            timers.delete(timer);
            timer.fn();
        }
        now = end;
    };
    const document = new Element('document'), window = new EventTarget();
    window.matchMedia = () => ({ matches: coarse });
    const root = document.appendChild(new Element('div'));
    const tagTrigger = root.appendChild(new Element('button'));
    const tagPopup = root.appendChild(new Element('div', 'tag-popup is-loaded'));
    const pill = tagPopup.appendChild(new Element('span'));
    tagPopup.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 100 });
    const controls = { root, tagTrigger, tagPopup };
    const binding = new AbortController();
    binding.inline = controls;
    const gallery = { dataset: { gid: '102' }, querySelector: () => ({}) };
    const state = { curr: 1, generation: 0, req: 0 };
    const env = vm.createContext({
        document, window, AbortController, hoverTimeout: null, previewPopupState: {},
        Date: { now: () => now },
        setTimeout(fn, ms) { const timer = { fn }; timers.set(timer, now + ms); return timer; },
        clearTimeout: timer => timers.delete(timer),
        Config: { get: () => 'inline' }, getSettingsLanguage: () => 'zh', getUIText: key => key,
        GALLERY_SELECTORS: { coverImage: 'img' }, previewBindings: new Map([[gallery, binding]]),
        getPreviewState: () => state, isPreviewTargetCurrent: () => !binding.signal.aborted,
        GalleryMeta: { get: () => pending.promise }
    });
    vm.runInContext(source('preview'), env);
    env.bindPreviewTags(controls, () => {
        if (pending) request = env.updatePreview(gallery, 0);
    }, binding.signal);
    const fire = (node, type, target, props = {}) => {
        const event = Object.assign(new Event(type), props);
        Object.defineProperty(event, 'target', { value: target });
        node.dispatchEvent(event);
    };
    const pointer = (type, x = 20, target = pill) =>
        fire(document, type, target, { pointerType: 'touch', clientX: x, clientY: 20 });
    const expanded = open => {
        assert.equal(root.classList.contains('is-tags-open'), open);
        assert.equal(tagTrigger['aria-expanded'], String(open));
    };
    const clean = () => {
        assert.equal(timers.size, 0);
        assert.ok(!controls.touchAutoClose && !controls.touchAbort && !controls.onTagsSettled);
        for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel',
            'touchstart', 'touchmove', 'touchend', 'touchcancel']) {
            assert.equal(getEventListeners(document, type).length, 0, type);
        }
        for (const node of [window, tagPopup]) assert.equal(getEventListeners(node, 'scroll').length, 0);
    };
    const open = (pointerType = 'touch') => {
        if (pointerType) tagTrigger.onpointerdown({ pointerType });
        tagTrigger.click();
        expanded(true);
    };
    const closesIn = ms => {
        advance(ms - 1);
        expanded(true);
        advance(1);
        expanded(false);
        clean();
    };
    open();
    closesIn(1600);
    open('pen');
    closesIn(1600);
    for (const result of ['empty', 'failed', 'loaded']) {
        tagPopup.classList.remove('is-loaded');
        pending = Promise.withResolvers();
        open();
        advance(7000);
        expanded(true);
        if (result === 'failed') pending.reject(new Error('offline'));
        else pending.resolve(result === 'loaded' ? { tags: [], pages: [], total: 1 } : null);
        await request;
        pending = null;
        assert.equal(tagPopup.classList.contains('is-loaded'), result === 'loaded');
        closesIn(1600);
    }
    pass('触摸与笔打开缓存标签、慢加载、空结果和失败，渲染后完整保留 1600ms');
    open();
    advance(1500);
    pointer('pointerdown');
    pointer('pointermove', 26);
    advance(5000);
    expanded(true);
    pointer('pointerup');
    closesIn(4500);
    open();
    fire(document, 'touchstart', pill, { touches: [{ clientX: 0, clientY: 0 }] });
    fire(document, 'touchmove', pill, { touches: [{ clientX: 3, clientY: 4 }] });
    advance(500);
    fire(document, 'touchend', pill, { touches: [] });
    closesIn(1600);
    const scrollInside = () => {
        fire(window, 'scroll', tagPopup);
        fire(tagPopup, 'scroll', tagPopup);
    };
    open();
    pointer('pointerdown');
    scrollInside();
    pointer('pointercancel');
    advance(4400);
    scrollInside();
    fire(window, 'scroll', pill);
    closesIn(4500);
    pass('面板内拖动 6px、轻触抖动 5px、取消与惯性滚动的计时边界');
    const touch = (type, count) => fire(document, type, pill, {
        touches: Array.from({ length: count }, () => ({ clientX: 20, clientY: 20 }))
    });
    open();
    touch('touchstart', 1);
    pointer('pointerdown');
    pointer('pointercancel');
    assert.equal(timers.size, 0);
    scrollInside();
    assert.equal(timers.size, 0);
    advance(5000);
    expanded(true);
    touch('touchend', 0);
    closesIn(4500);
    open();
    pointer('pointerdown');
    touch('touchstart', 1);
    touch('touchstart', 2);
    touch('touchend', 1);
    pointer('pointerup');
    advance(5000);
    expanded(true);
    touch('touchcancel', 0);
    closesIn(1600);
    open();
    pointer('pointerdown');
    touch('touchstart', 1);
    touch('touchend', 0);
    advance(5000);
    expanded(true);
    pointer('pointerup');
    closesIn(1600);
    pass('原生滚动取消指针、部分触点抬起或触摸先结束时，等两路事件都结束才计时');
    for (const leave of [
        () => fire(document, 'touchstart', document),
        () => fire(window, 'scroll', document)
    ]) {
        open();
        scrollInside();
        leave();
        advance(700);
        scrollInside();
        closesIn(300);
    }
    open();
    fire(window, 'scroll', document);
    advance(700);
    touch('touchstart', 1);
    scrollInside();
    touch('touchend', 0);
    closesIn(4500);
    pass('外部操作后惯性滚动不能延长 1000ms 期限，重新按下面板可恢复滚动');
    open();
    scrollInside();
    advance(500);
    pointer('pointerdown');
    pointer('pointerup');
    closesIn(1600);
    pass('滚动后新一次静止轻触使用 1600ms 短计时');
    for (const outside of [
        () => pointer('pointerdown', 20, document), () => fire(document, 'touchstart', document),
        () => fire(window, 'scroll', window), () => fire(window, 'scroll', document),
        () => fire(window, 'scroll', root), () => pointer('pointermove', 110)
    ]) {
        open();
        pointer('pointerdown');
        pointer('pointermove', 28);
        outside();
        pointer('pointerup');
        advance(600);
        fire(window, 'scroll', document);
        closesIn(400);
    }
    open();
    advance(1200);
    fire(window, 'scroll', document);
    scrollInside();
    closesIn(400);
    tagPopup.classList.remove('is-loaded');
    pending = Promise.withResolvers();
    open();
    fire(document, 'touchstart', document);
    advance(700);
    pending.resolve({ tags: [], pages: [], total: 1 });
    await request;
    pending = null;
    closesIn(300);
    open();
    root.onfocusout({ relatedTarget: new Element('button') });
    expanded(false);
    clean();
    pass('面板外触摸或滚动最迟 1000ms 关闭，保留更早期限，焦点转移立即关闭');
    coarse = true;
    open(null);
    closesIn(1600);
    tagTrigger.onpointerenter({ pointerType: 'mouse' });
    advance(10000);
    expanded(true);
    clean();
    tagTrigger.onpointerleave({ relatedTarget: null });
    expanded(false);
    open('mouse');
    advance(10000);
    expanded(true);
    clean();
    tagTrigger.click();
    for (const key of ['Enter', ' ']) {
        tagTrigger.onkeydown({ key, preventDefault() {}, stopPropagation() {} });
        advance(10000);
        expanded(true);
        clean();
        tagTrigger.click();
    }
    open();
    tagTrigger.click();
    clean();
    tagPopup.classList.remove('is-loaded');
    open();
    closesIn(8000);
    pending = Promise.withResolvers();
    open();
    fire(window, 'scroll', document);
    assert.equal(timers.size, 2);
    binding.abort();
    pending.resolve({ tags: [], pages: [], total: 1 });
    await request;
    assert(!tagPopup.classList.contains('is-loaded'));
    expanded(false);
    clean();
    pass('粗指针回退、鼠标悬停和固定、键盘切换、加载上限、关闭与卸载零残留');
}

assert.match(read('src/styles/base.css'), /\.nh-helper-hidden\s*\{\s*display:\s*none !important/);
{
    const launch = read('src/styles/preview.css').match(/^\.nh-preview-launch-btn\s*\{([^}]+)\}/m)[1];
    assert.match(launch, /(?:^|;)\s*color:\s*white\s*;/);
    pass('收藏页预览按钮使用纯白前景色，配合 Chrome 计算样式与移除按钮避让检查');
}
{
    const css = read('src/styles/filters.css');
    assert.match(css, /@media \(hover: none\), \(pointer: coarse\)\s*\{\s*\.gallery > \.nh-block-gallery-btn\s*\{\s*opacity: 1; pointer-events: auto;/);
    assert.doesNotMatch(css, /\.inline-preview-ui(?!\[data-nh-owned="1"\])/);
    assert.equal(css.match(/\.inline-preview-ui\[data-nh-owned="1"\] \.tag-trigger/g).length, 2);
    assert.match(css, /#nh-gallery-filters button, #nh-block-detail, \.gallery > \.nh-block-gallery-btn\s*\{\s*appearance: none;/);
    const badge = css.match(/\.gallery > \.nh-preferred-badge\s*\{([^}]+)\}/)[1];
    const popup = css.match(/\.inline-preview-ui\[data-nh-owned="1"\] \.tag-popup\s*\{([^}]+)\}/)[1];
    const previewCss = read('src/styles/preview.css');
    const preview = previewCss.match(/\.inline-preview-ui(?:\[data-nh-owned="1"\])?\s*\{([^}]+)\}/)[1];
    const zIndex = rule => Number(rule.match(/z-index:\s*(\d+)/)[1]);
    const top = rule => Number(rule.match(/top:\s*(\d+)px/)[1]);
    assert(zIndex(badge) < zIndex(preview));
    const offsets = [...previewCss.matchAll(/\.gallery:has\(> \.nh-block-gallery-btn\) .*?\.tag-popup\s*\{([^}]+)\}/g)];
    assert.equal(offsets.length, 2);
    for (const [, rule] of offsets) assert(top(badge) + 22 <= top(rule));
    assert.match(popup, /max-width:\s*calc\(100% - 10px\)/);
    pass('筛选及拉黑按钮外观、偏好星标与内联预览层级、宽度和 data-nh-owned 样式隔离');
}
for (const file of ['gallery-blocklist', 'gallery-filters', 'blocklist-panel', 'gallery-runtime-bridge']) {
    assert.doesNotMatch(source(file), /\bGalleryMeta\.get\s*\(/);
}


// 在内存中按项目构建顺序组合源码，检查所有模块是否能在同一作用域使用。
const manifest = read('build-userscript.mjs').match(/const sourceFiles = \[([\s\S]*?)\];/)[1];
const files = [...manifest.matchAll(/'(src\/[^']+\.(?:js|css))'/g)].map(match => match[1]);
assert.equal(new Set(files).size, files.length, '构建清单中有重复模块');
for (const file of ['styles/library.css', 'styles/filters.css', 'styles/blocklist.css', 'styles/explore.css',
    'modules/reading-library-ui.js', 'modules/gallery-blocklist.js', 'modules/gallery-filters.js', 'modules/blocklist-panel.js',
    'modules/reader-thumbnails.js', 'modules/favorite-service.js', 'modules/detail-explore.js']) {
    assert.ok(files.includes('src/' + file), '构建清单缺少 ' + file);
}
assert.equal(files[files.indexOf('src/modules/gallery-filters.js') + 1], 'src/modules/blocklist-panel.js');
const bundle = files.map(file => file.endsWith('.css')
    ? 'const ' + path.basename(file, '.css') + 'Css = ' + JSON.stringify(read(file)) + ';'
    : read(file)).join('\n');
new vm.Script(bundle);
pass('内存组装脚本语法与模块作用域');

function favoritesFixture() {
    // 标题占卡片底部 34px。让已有进度的 #102 也带原生移除按钮，触发脚本自己的左下角预览布局。
    return fixture()
        .replace('</style>', '.gallery{padding-bottom:34px}.cover{position:relative}.remove-button{bottom:39px}</style>')
        .replace(/<a class="cover" href="\/g\/102\/">.*?<\/a>/, '$&<button class="remove-button">×</button>')
        .replace('<li><a href="/login/">Login</a></li><li><a href="/register/">Register</a></li>',
            '<li><a href="/users/42/user/">User</a></li><li><a href="/logout/">Log out</a></li>')
        .replace('enableMetaPersistentCache:false, langFilter', "enableMetaPersistentCache:false, previewMode:'click', langFilter");
}

// 同一帧测量同一张卡片。缺失、透明、隐藏或零尺寸的控件都不能作为“无碰撞”通过。
async function checkCoverCorners(card, mobile) {
    await card.locator('.nh-read-progress').waitFor();
    await card.locator('.nh-page-number').waitFor();
    await card.scrollIntoViewIfNeeded();
    if (!mobile) await card.hover();
    await card.locator('.nh-preview-launch-btn').evaluate(async btn => {
        await Promise.all(btn.getAnimations().map(a => a.finished));
    });
    return card.evaluate(gallery => {
        const check = (ok, reason) => { if (!ok) throw Error(innerWidth + 'px cover: ' + reason); };
        const rect = selector => {
            const nodes = gallery.querySelectorAll(selector);
            check(nodes.length === 1, selector + ' count ' + nodes.length);
            const node = nodes[0], r = node.getBoundingClientRect();
            check(r.width > 0 && r.height > 0 && node.checkVisibility({checkOpacity:true, checkVisibilityCSS:true}),
                selector + ' not visible');
            if (node.matches('button')) {
                check(node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)),
                    selector + ' center is covered');
            }
            return r;
        };
        const card = gallery.getBoundingClientRect(), cover = rect('a.cover > img');
        const overlays = {
            progress: rect('.nh-read-progress'), pages: rect('.nh-page-number'),
            preview: rect('.nh-preview-launch-btn'), star: rect('.nh-preferred-badge'),
            block: rect('.nh-block-gallery-btn'), remove: rect('.remove-button'), caption: rect('a.cover .caption')
        };
        const inside = (r, bounds) => r.left >= bounds.left && r.right <= bounds.right
            && r.top >= bounds.top && r.bottom <= bounds.bottom;
        check(inside(cover, card), 'image outside card');
        check(overlays.caption.top >= cover.bottom, 'caption covers image');
        check(overlays.preview.right <= overlays.remove.left, 'favorite preview not left of remove');
        const entries = Object.entries(overlays);
        let pairs = 0, minGap = Infinity;
        for (const [i, [name, a]] of entries.entries()) {
            check(inside(a, name === 'caption' ? card : cover), name + ' out of bounds ' + JSON.stringify(a));
            for (const [other, b] of entries.slice(i + 1)) {
                const dx = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                const dy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                const area = Math.max(0, dx) * Math.max(0, dy);
                check(area === 0, name + ' overlaps ' + other + ' by ' + area + 'px²');
                minGap = Math.min(minGap, Math.hypot(Math.max(0, -dx), Math.max(0, -dy)));
                pairs++;
            }
        }
        return { width: innerWidth, cover: [cover.width, cover.height], caption: overlays.caption.height,
            block: [overlays.block.width, overlays.block.height], pairs, minGap };
    });
}

async function checkMobileTags(card, quick) {
    await card.locator('.tag-trigger').tap();
    const popup = card.locator('.tag-popup.is-loaded');
    await popup.waitFor();
    const layout = await card.evaluate(gallery => {
        const rect = selector => gallery.querySelector(selector).getBoundingClientRect();
        const block = rect('.nh-block-gallery-btn'), badge = rect('.nh-preferred-badge');
        const trigger = rect('.tag-trigger'), popup = rect('.tag-popup');
        const clear = (a, b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
        return {
            triggerTop: getComputedStyle(gallery.querySelector('.tag-trigger')).top,
            badgeLeft: getComputedStyle(gallery.querySelector('.nh-preferred-badge')).left,
            clear: [badge, trigger, popup].every(r => r.height && r.width && clear(block, r))
                && clear(trigger, popup) && clear(badge, popup),
            scroll: getComputedStyle(gallery.querySelector('.tag-popup')).overscrollBehaviorY
        };
    });
    assert.deepEqual(layout, { triggerTop: quick ? '45px' : '41px', badgeLeft: quick ? '48px' : '42px',
        clear: true, scroll: 'contain' });
    await popup.waitFor({ state: 'hidden', timeout: 2500 });
    assert.equal(await card.locator('.tag-trigger').getAttribute('aria-expanded'), 'false');
}

// 可选真实排版检查，不写入生成物或截图。
async function browserCheck() {
    const require = createRequire(import.meta.url);
    const cache = path.join(process.env.LOCALAPPDATA || '', 'npm-cache/_npx');
    const candidates = [process.env.PLAYWRIGHT_CORE, 'playwright-core',
        ...fs.existsSync(cache) ? fs.readdirSync(cache).map(id => path.resolve(cache, id, 'node_modules/playwright-core')) : []];
    const pw = candidates.find(name => {
        if (!name) return false;
        try { return !!require.resolve(name); } catch { return false; }
    });
    assert(pw, 'Set PLAYWRIGHT_CORE for --browser');
    const browser = await require(pw).chromium.launch({
        executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
        headless: true
    });
    try {
        for (const width of [1440, 1024, 390]) {
            const mobile = width === 390;
            const page = await browser.newPage({ viewport: { width, height: mobile ? 844 : 900 }, hasTouch: mobile, isMobile: mobile });
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            const galleryNavigations = [];
            page.context().on('request', request => {
                if (request.isNavigationRequest() && new URL(request.url()).pathname.startsWith('/g/')) {
                    galleryNavigations.push(request.url());
                }
            });
            page.setDefaultTimeout(4000);
            await page.route('**/*', route => {
                const url = new URL(route.request().url());
                if (url.pathname === '/bundle.js') return route.fulfill({ contentType: 'application/javascript', body: bundle });
                if (url.search === '?numeric') return route.fulfill({ contentType: 'text/html', body: fixture() });
                if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: fixture()
                    .replace('enableMetaPersistentCache:false, langFilter', "enableMetaPersistentCache:false, previewMode:'inline', langFilter")
                    .replace('aspect-ratio:5/7', 'height:460px') });
                if (url.pathname === '/user/favorites') return route.fulfill({ contentType: 'text/html', body: favoritesFixture() });
                return route.abort();
            });
            await page.goto('https://local.invalid/?numeric');
            await page.waitForSelector('.nh-preferred-badge');
            await page.click('.nh-filter-toggle');
            await page.getByLabel('仅看命中').check();
            assert.equal(await page.locator('.gallery:visible').count(), 1);
            assert.equal(await page.locator('.gallery:visible a.cover').getAttribute('href'), '/g/102/');
            assert.equal(await page.locator('.nh-page-number').count(), 0);
            assert.deepEqual(await page.evaluate(() => lab.requests.filter(r => /\/(galleries|gallery|tags)[/?]/.test(r))),
                ['/api/v2/galleries?page=1', bigEndpoint]);
            assert.deepEqual(await page.evaluate(() => lab.errors), []);
            pass('Chrome ' + width + ' · 页数关闭、一次列表与一次标签请求、零详情筛选');
            await page.goto('https://local.invalid/user/favorites');
            const card = page.locator('.gallery:has(a.cover[href="/g/102/"])'); // 夹具已有进度 7/500。
            const block = card.locator('.nh-block-gallery-btn');
            await block.waitFor({ state: 'attached' });
            await page.waitForSelector('.nh-page-number');
            assert.equal(await page.locator('#nh-filters-style').count(), 1);
            assert.equal(await block.evaluate(b => getComputedStyle(b).opacity), mobile ? '1' : '0');
            assert.equal(await block.evaluate(b => getComputedStyle(b).pointerEvents), mobile ? 'auto' : 'none');
            assert.deepEqual(await page.locator('.nh-filters-row button:visible').allTextContents(), ['筛选']);
            assert.ok(await page.locator('.nh-filter-count').isHidden());
            await page.click('.nh-filter-toggle');
            const preferred = page.locator('.nh-preference-field input');
            const suggestion = page.locator('.nh-pref-suggestion-box [role=option]').first();
            await preferred.fill('ocean，star m');
            await suggestion.waitFor();
            assert.match(await suggestion.textContent(), /星图star map/);
            assert(await suggestion.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
            if (mobile) await suggestion.tap();
            else await suggestion.click();
            assert.equal(await preferred.inputValue(), 'ocean, star map, ');
            assert(await preferred.evaluate(el => document.activeElement === el && el.selectionEnd === el.value.length));
            await preferred.fill('星空');
            await suggestion.waitFor();
            await preferred.press('ArrowDown');
            await preferred.press('Enter');
            assert.equal(await preferred.inputValue(), 'sky, ');
            await page.waitForFunction(() => window.lab.gm.nh_preferred_tags_v1 === '["sky"]');
            assert.equal(await suggestion.count(), 0);
            pass(width + 'px · 本地 Worker 中英文偏好联想、点击或触摸、键盘与即时存储');
            await page.locator('#nh-filter-panel select').nth(1).selectOption('custom');
            const custom = page.locator('#nh-filter-panel input[type=number]');
            await custom.fill('600');
            assert.equal(await card.isVisible(), false);
            await page.click('.nh-filter-clear');
            assert.equal(await card.isVisible(), true);
            assert.equal(await custom.isVisible(), false);
            await page.locator('.nh-preference-field input').fill('海边的风');
            await page.locator('.nh-preference-field input').press('Enter');
            await card.locator('.nh-preferred-badge').waitFor();
            if (mobile) {
                assert.equal(await page.locator('html.nh-quick-block').count(), 0);
                const initial = await checkCoverCorners(card, mobile);
                assert.equal(initial.width, 390);
                assert.equal(initial.pairs, 21);
                assert.deepEqual(initial.block, [30, 30]);
                pass('390px 默认拉黑按钮与同卡角标 ' + JSON.stringify(initial));
            }
            await page.locator('#nh-filter-panel input[type=checkbox]').nth(1).check();
            if (process.argv.includes('--shots')) console.log('SHOT ' + (await page.screenshot({ type: 'jpeg', quality: 65 })).toString('base64'));
            const metrics = await page.evaluate(() => {
                const rect = node => node.getBoundingClientRect();
                const overlap = (a,b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
                const overlapping = [...document.querySelectorAll('.gallery')].some(g =>
                    [...g.querySelectorAll('.nh-page-number,.nh-read-progress,.remove-button,.nh-preview-launch-btn,.nh-preferred-badge')]
                        .some(node => overlap(rect(node), rect(g.querySelector('.nh-block-gallery-btn')))));
                return [overlapping, document.documentElement.scrollWidth > innerWidth, document.querySelectorAll('.nh-preview-launch-btn').length];
            });
            assert.deepEqual(metrics, [false, false, 10]);
            const corners = await checkCoverCorners(card, mobile);
            assert.equal(corners.width, width);
            assert.equal(corners.pairs, 21);
            if (mobile) assert.deepEqual(corners.block, [36, 36]);
            const url = page.url();
            const history = await page.evaluate(() => lab.historyCalls);
            const original = await card.boundingBox();
            if (mobile) await block.tap();
            else await block.click();
            await page.waitForFunction(key => JSON.parse(lab.gm[key] || '{}')[102]?.id === '102', blockKey);
            assert.equal(page.url(), url);
            assert.deepEqual(await page.evaluate(() => lab.historyCalls), history);
            assert.deepEqual(galleryNavigations, []);
            assert.equal(await page.locator('#nh-preview-modal').count(), 0);
            assert.equal(await page.locator('.gallery.nh-gallery-blocked').count(), 1);
            assert.ok(await card.evaluate(node => node.classList.contains('nh-gallery-blocked')));
            assert.equal(await card.isVisible(), false);
            assert.deepEqual(await page.locator('.gallery').nth(2).boundingBox(), original);
            await page.click('.nh-blacklist-undo');
            assert.deepEqual(await card.boundingBox(), original);
            pass(width + 'px 同卡角标、标题、拉黑命中与零跳转 ' + JSON.stringify(corners));
            await block.click();
            await page.click('.nh-filter-reveal');
            assert.equal(await card.isVisible(), true);
            await page.click('.nh-filter-manage');
            await page.waitForSelector('#nh-tab-blocklist[aria-selected="true"]', {state:'attached'});
            await page.waitForSelector('.nh-block-done');
            await page.click('#tab-blocklist .nh-block-card[data-id="102"] .nh-block-restore');
            await page.waitForFunction(key => !JSON.parse(lab.gm[key])[102], blockKey);
            await page.keyboard.press('Escape');
            await page.waitForSelector('#nh-settings-overlay', { state: 'detached' });
            assert.ok(await card.isVisible() && await page.locator('.nh-filter-reveal').isHidden());
            assert.equal(await page.locator('html.nh-scroll-locked').count(), 0);
            assert.deepEqual(await page.evaluate(() => lab.errors), []);
            await page.goto('https://local.invalid/');
            await page.waitForSelector('#nh-infinite-sentinel', { state: 'attached' });
            await page.waitForSelector('.nh-page-number');
            const listRequests = () => page.evaluate(() => lab.requests.filter(r => r.startsWith('/api/v2/galleries?')));
            const initialRequests = await listRequests();
            assert(!initialRequests.includes('/api/v2/galleries?page=2'));
            await page.click('.nh-filter-toggle');
            await page.locator('.nh-preference-field input').fill('海边的风');
            await page.locator('.nh-preference-field input').press('Enter');
            await card.locator('.nh-preferred-badge').waitFor();
            if (mobile) await checkMobileTags(card, false);
            await page.locator('#nh-filter-panel input[type=checkbox]').nth(1).check();
            if (mobile) await checkMobileTags(card, true);
            const measurements = await card.evaluate(gallery => {
                const find = selector => gallery.querySelector(selector);
                const popup = find('.tag-popup'), badge = find('.nh-preferred-badge');
                const ui = find('.inline-preview-ui');
                ui.style.display = popup.style.display = 'block';
                const a = badge.getBoundingClientRect(), b = popup.getBoundingClientRect();
                return [
                    getComputedStyle(document.querySelector('.nh-filter-toggle')).appearance,
                    getComputedStyle(find('.nh-block-gallery-btn')).appearance,
                    Number(getComputedStyle(badge).zIndex) < Number(getComputedStyle(ui).zIndex),
                    a.height > 0 && b.height > 0 && a.bottom <= b.top,
                    Math.min(a.left, b.left) >= 0 && Math.max(a.right, b.right) <= innerWidth,
                    document.documentElement.scrollWidth <= innerWidth
                ];
            });
            assert.deepEqual(measurements, ['none', 'none', true, true, true, true]);
            assert.deepEqual(await listRequests(), initialRequests);
            await page.locator('#nh-filter-panel select').first().selectOption('finished');
            await page.waitForFunction(() => document.scrollingElement.scrollHeight <= innerHeight + 1);
            await page.waitForTimeout(1100); // 覆盖 120/360/900 ms 延时补页和 IntersectionObserver。
            assert.deepEqual(await listRequests(), initialRequests);
            await page.click('#nh-infinite-sentinel');
            await page.waitForFunction(() => lab.requests.includes('/api/v2/galleries?page=2'));
            assert.deepEqual(await page.evaluate(() => lab.errors), []);
            assert.deepEqual(errors, []);
            await page.close();
            pass(width + 'px 离线浏览器 · 封面避让、内联星标、撤销、恢复、滚动锁、筛选零补页与手动加载');
        }
    } finally {
        await browser.close();
    }
}

if (process.argv.includes('--browser')) await browserCheck();
