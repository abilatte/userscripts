// 无依赖、无网络。执行源模块和真实的认证/响应解析，fetch 只接收下列预设请求。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = path => fs.readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const origin = 'https://nhentai.net';
const identity = origin + '/api/v2/user';
const url = id => origin + '/api/v2/galleries/' + id + '/favorite';

// 仅实现这些模块使用的 DOM 操作。捕获阶段和链接的默认行为分开记录。
class Element {
    constructor(tag, className = '', text = '') {
        Object.assign(this, { tag, className, nodeType: 1, dataset: {}, style: { setProperty() {} },
            attributes: {}, handlers: new Map(), childNodes: [], parentNode: null });
        if (text) this.textContent = text;
    }
    get classList() {
        const names = new Set(this.className.split(/\s+/).filter(Boolean));
        const toggle = (name, on) => {
            if (on) names.add(name);
            else names.delete(name);
            this.className = [...names].join(' ');
        };
        return { contains: name => names.has(name), toggle, add: name => toggle(name, true), remove: name => toggle(name, false) };
    }
    get children() { return this.childNodes.filter(n => n.nodeType === 1); }
    get childElementCount() { return this.children.length; }
    get isConnected() { return this.tag === 'document' || !!this.parentNode?.isConnected; }
    get textContent() { return this.childNodes.map(n => n.nodeType === 3 ? n.data : n.textContent).join(''); }
    set textContent(text) { this.childNodes = [{ nodeType: 3, data: String(text) }]; }
    get pathname() { return new URL(this.href, origin).pathname; }
    get origin() { return new URL(this.href, origin).origin; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return name === 'href' ? this.href : this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; }
    addEventListener(type, fn) { this.handlers.set(type, [...this.handlers.get(type) || [], fn]); }
    removeEventListener(type, fn) { this.handlers.set(type, (this.handlers.get(type) || []).filter(f => f !== fn)); }
    click(shiftKey = false) {
        const event = { target: this, shiftKey, preventDefault() { this.prevented = true; },
            stopImmediatePropagation() { this.stopped = true; }, stopPropagation() { this.stopped = true; } };
        if (this.disabled) return event;
        const path = [];
        for (let n = this; n; n = n.parentNode) path.unshift(n);
        for (const n of path) for (const f of n.handlers.get('click') || []) {
            f(event);
            if (event.stopped) return event;
        }
        this.onclick?.(event);
        return event;
    }
    append(...nodes) {
        for (const node of nodes) {
            node.remove();
            node.parentNode = this;
            this.childNodes.push(node);
        }
    }
    appendChild(node) { this.append(node); }
    prepend(node) { node.parentNode = this; this.childNodes.unshift(node); }
    after(node) {
        node.parentNode = this.parentNode;
        this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this) + 1, 0, node);
    }
    remove() {
        if (this.parentNode) this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1);
        this.parentNode = null;
    }
    contains(node) { return node === this || this.children.some(child => child.contains(node)); }
    matches(selector) {
        return selector.split(', ').some(part => {
            if (part === '[data-nh-pick]') return !!this.dataset.nhPick;
            if (part === '#nh-preview-modal[open]') return this.id === 'nh-preview-modal' && this.open;
            if (part === 'nav a[href^="/users/"]') return this.href?.startsWith('/users/') && !!this.closest('nav');
            if (part === 'nav a[href^="/login"]') return this.href?.startsWith('/login') && this.parentNode?.tag === 'nav';
            if (part === '.menu.right a[href^="/users/"]') {
                return this.href?.startsWith('/users/') && !!this.closest('.menu')?.classList.contains('right');
            }
            if (part.startsWith('#')) return this.id === part.slice(1);
            if (part.endsWith('[href]') && !this.href) return false;
            const [tag, cls] = part.replace('[href]', '').split('.');
            return (!tag || this.tag === tag) && (!cls || this.classList.contains(cls));
        });
    }
    closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest(selector); }
    querySelectorAll(selector) {
        return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
    }
    querySelector(selector) {
        if (selector === '.nh-light-slider span') return this.querySelector('.nh-light-slider').querySelector('span');
        return this.querySelectorAll(selector)[0] || null;
    }
    // 灯箱只需静态骨架，图像请求交给 GalleryMeta 的离线替身。
    set innerHTML(html) {
        if (this.tag !== 'dialog') return;
        const stack = [this];
        for (const [, end, tag, attrs] of html.matchAll(/<(\/?)(\w+)([^>]*)>/g)) {
            if (end) { stack.pop(); continue; }
            const node = new Element(tag, attrs.match(/class="([^"]+)"/)?.[1]);
            node.id = attrs.match(/id="([^"]+)"/)?.[1];
            stack.at(-1).append(node);
            if (!['input', 'img'].includes(tag)) stack.push(node);
        }
    }
    showModal() { this.open = true; }
    close() { this.open = false; }
    focus() {}
}

function fixture(pathname = '/g/42/', gm) {
    const doc = new Element('document'), body = new Element('body'), head = new Element('head');
    const $ = selector => doc.querySelector(selector);
    doc.append(head, body);
    Object.assign(doc, { body, head, cookie: '', documentElement: new Element('html'),
        createElement: tag => new Element(tag), getElementById: id => $('#' + id) });
    const location = new URL(pathname, origin);
    location.assign = href => { location.destination = href; };
    const window = new EventTarget();
    const data = {};
    Object.assign(window, { location, nhentai_data_v1: data, scrollTo() {}, scrollY: 0, scrollX: 0 });
    const calls = [], replies = [], storage = new Map(), toasts = [];
    const clock = { now: Date.now() };
    const config = { settingsLanguage: 'zh', apiKey: '' };
    const env = vm.createContext({
        document: doc, window, location, console, crypto, URL, URLSearchParams, setTimeout, clearTimeout, AbortController, Event,
        Date: class extends Date { static now() { return clock.now; } },
        Config: { get: key => config[key] }, GMCompat: { watchValues() {}, getValue: key => storage.get(key),
            async refreshValues() {}, hasReadError: () => false,
            async updateValue(key, edit) { storage.set(key, edit(storage.get(key))); return true; } },
        async fetch(endpoint, options) {
            const { method, headers, credentials, signal } = options;
            calls.push({ endpoint, method, auth: headers?.Authorization, credentials, signal, mode: options.mode,
                cache: options.cache, body: options.body });
            const reply = replies.shift();
            if (!reply) throw new Error('Unexpected request');
            return await reply;
        },
        MutationObserver: class {
            constructor(fn) { this.fire = fn; }
            observe() { window.observer = this; }
            disconnect() { window.observer = null; }
        },
        ResizeObserver: class { observe() {} unobserve() {} },
        IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
        requestAnimationFrame: fn => fn(),
        getUIText: key => key, getSettingsLanguage: () => config.settingsLanguage,
        GALLERY_SELECTORS: { coverLink: 'a.cover', gallery: '.gallery', listContainer: '.index-container, #favcontainer, .gallery-grid',
            pagination: '.pagination, section.pagination' },
        GALLERY_STATE_CLASSES: { hidden: 'nh-helper-hidden', blacklisted: 'nh-site-blacklisted' },
        API_ENDPOINTS: { blacklist: '/api/v2/blacklist', blacklistIds: '/api/v2/blacklist/ids' },
        LANG_IDS: { CHINESE: 1, ENGLISH: 2, JAPANESE: 3 },
        LANG_CLASS_MAP: { 1: ['lang-cn'], 2: ['lang-gb', 'lang-en'], 3: ['lang-jp'] },
        readerCss: '', previewCss: '', diagnosticsCss: '', exploreCss: read('styles/explore.css'),
        ReadingMode: { isEnabled: () => false, isOpen: () => false },
        supportsPopupPreview: () => true, releasePreviewImages() {}
    });
    if (gm) {
        if (gm.GM_getValue) Object.assign(env, gm);
        else env.GM = gm;
        for (const name of ['gm-compat', 'reader-policy', 'config-foundation']) {
            vm.runInContext(read('modules/' + name + '.js'), env);
        }
    }
    for (const name of ['core-cache', 'dom-utils', 'nhentai-bridge', 'gallery-normalize', 'styles-utils',
        'detail-blacklist', 'search-ui', 'content-translation', 'reader-progress', 'cdn-utils', 'infinite-scroll',
        'gallery-meta-core', 'gallery-meta-transport', 'gallery-meta-queue-policy', 'gallery-meta-resolver',
        'gallery-meta-request-queue', 'gallery-meta-viewport', 'gallery-meta', 'favorite-service', 'detail-explore', 'preview-modal']) {
        const filename = 'modules/' + name + '.js';
        vm.runInContext(read(filename), env, { filename });
    }
    env.showToast = (text, options) => {
        assert.equal(options.type, 'error');
        toasts.push(text);
        return new Element('div', 'nh-toast', text);
    };
    const { service, explore, modal, cache, scroll } = vm.runInContext(
        '({ service: FavoriteService, explore: DetailExplore, modal: PreviewModal, cache: galleryListMetaCache, scroll: InfiniteScroll })', env);
    vm.runInContext('GalleryMeta', env).get = async () => null;
    function login(id = 7) {
        doc.cookie = 'access_token=fixture-' + id;
        data.user = { id };
    }
    function respond(payload, status = 200) {
        replies.push(status === 204 ? new Response(null, { status }) : Response.json(payload, { status }));
    }
    function delay() {
        const deferred = Promise.withResolvers();
        replies.push(deferred.promise);
        return deferred;
    }
    return { doc, $, body, window, data, config, login, env, location, calls, respond, delay, toasts,
        service, explore, modal, cache, storage, clock, replies, scroll };
}

{
    const { body, service, login, respond, delay, calls, cache, storage } = fixture();
    const native = new Element('button'), text = new Element('span', 'text', 'Favorite');
    const count = new Element('span', 'nobold', ' (57)');
    native.id = 'favorite';
    text.append(count);
    native.append(text);
    body.append(native);
    const states = [];
    const off = service.subscribe(42, state => states.push(state));
    const guest = service.mountButton(42);
    assert.ok(guest.disabled && guest.title.includes('登录'));
    assert.equal(guest.getAttribute('aria-pressed'), null);
    assert.equal(service.getState(42), 'unknown');
    guest.dispose();
    assert.equal(calls.length, 0);
    login();
    respond({ id: 7 });
    const read = delay();
    const one = service.mountButton('42', { className: 'reader' });
    const two = service.mountButton(42, { compact: false });
    assert.equal(service.getState(42), 'pending');
    assert.ok(one.disabled && two.disabled);
    const flight = service.refresh(42);
    assert.equal(service.toggle(42), flight);
    await tick();
    assert.deepEqual(calls.map(c => [c.endpoint, c.method, c.auth, c.credentials]),
        [[identity, 'GET', 'User fixture-7', 'same-origin'], [url(42), 'GET', 'User fixture-7', 'same-origin']]);
    read.resolve(Response.json({ favorited: false, num_favorites: null }));
    assert.equal(await flight, 'unfavorited');
    assert.equal(one.getAttribute('aria-pressed'), 'false');
    const third = service.mountButton(42);
    await tick();
    assert.equal(third.dataset.state, 'unfavorited');
    assert.equal(calls.length, 2);
    third.dispose();
    const write = delay();
    const save = one.onclick();
    two.click();
    assert.equal(service.toggle(42), save);
    assert.equal(service.refresh('42'), save);
    await tick();
    assert.deepEqual(calls.map(c => c.method), ['GET', 'GET', 'POST']);
    write.resolve(new Response(null, { status: 204 }));
    assert.equal(await save, 'favorited');
    assert.ok(one.textContent.includes('♥') && two.textContent.includes('取消收藏'));
    assert.equal(native.getAttribute('aria-pressed'), 'true');
    assert.equal(text.textContent, '取消收藏 (57)');
    assert.equal(count.parentNode, text);
    respond({ favorited: false });
    const remove = two.onclick();
    one.click();
    assert.equal(await remove, 'unfavorited');
    assert.deepEqual(calls.map(c => c.method), ['GET', 'GET', 'POST', 'DELETE']);
    assert.equal(text.textContent, '收藏 (57)');
    assert.deepEqual(states, ['unknown', 'unknown', 'pending', 'unfavorited', 'pending', 'favorited', 'pending', 'unfavorited']);
    off();
    one.dispose();
    two.dispose();
    assert.equal(cache.size, 0);
    assert.equal(storage.size, 0);
    console.log('[PASS] 访客零请求，四态、单飞 GET、串行 POST/DELETE、原生计数与多端订阅，公共缓存无写入');
}

{
    const { login, service, delay, calls, respond, toasts } = fixture();
    login();
    respond({ id: 7 });
    const slow = delay();
    respond({}, 401);
    const late = service.mountButton(21);
    const expired = service.mountButton(22);
    await tick();
    assert.equal(expired.dataset.state, 'unknown');
    assert.equal(late.dataset.state, 'unknown');
    slow.resolve(Response.json({ favorited: true }));
    await tick();
    assert.equal(late.dataset.state, 'unknown');
    const other = service.mountButton(23);
    await tick();
    assert.deepEqual(calls.map(c => c.endpoint), [identity, url(21), url(22)]);
    assert.equal(toasts.length, 1);
    respond({ id: 7 });
    respond({ favorited: false });
    await other.onclick();
    assert.equal(other.dataset.state, 'unfavorited');
    assert.deepEqual(calls.slice(-2).map(c => c.endpoint), [identity, url(23)]);
    console.log('[PASS] 401 作废其他在途结果，失效凭据不会因打开另一灯箱自动重试');
}

{
    const { service, config, delay, calls, respond, toasts, clock } = fixture();
    config.apiKey = 'test-key';
    config.settingsLanguage = 'en';
    respond({ id: 9 });
    respond({ favorited: true });
    respond({ favorited: false });
    const a = service.mountButton(1), b = service.mountButton(2);
    await tick();
    assert.equal(calls[0].endpoint, identity);
    assert.equal(calls.filter(c => c.endpoint === identity).length, 1);
    assert.ok(calls.every(c => c.auth === 'Key test-key'));
    assert.equal(a.title, 'Unfavorite');
    respond({}, 401);
    assert.equal(await a.onclick(), 'unknown');
    assert.equal(b.dataset.state, 'unknown');
    assert.match(toasts.at(-1), /Sign in/);
    assert.equal(a.getAttribute('aria-pressed'), null);
    assert.ok(!a.textContent.includes('♡'));
    respond({ id: 9 });
    respond({}, 429);
    await a.onclick();
    assert.match(toasts.at(-1), /Too many/);
    clock.now += 5000;
    respond({}, 403);
    await a.onclick();
    assert.match(toasts.at(-1), /denied/);
    respond({ num_favorites: null });
    await a.onclick();
    assert.equal(service.getState(1), 'unknown');
    respond({ favorited: false });
    await a.onclick();
    const timeout = delay();
    const writing = a.onclick();
    await tick();
    timeout.reject(new Error('API request timeout'));
    assert.equal(await writing, 'unknown');
    assert.match(toasts.at(-1), /timed out/);
    respond({ favorited: true });
    assert.equal(await a.onclick(), 'favorited');
    assert.deepEqual(calls.filter(c => c.endpoint === url(1)).map(c => c.method),
        ['GET', 'DELETE', 'GET', 'GET', 'GET', 'GET', 'POST', 'GET']);
    assert.equal(toasts.length, 5);
    console.log('[PASS] API Key 身份单飞，401/403/429、缺失布尔值、写超时只允许重查');
}

{
    const { env, login, service, doc, config, calls, respond, window, body } = fixture();
    doc.cookie = 'access_token=%';
    const guest = service.mountButton(42);
    assert.ok(guest.hidden && guest.disabled);
    guest.dispose();
    login();
    respond({ id: 7 });
    respond({ favorited: false });
    const button = service.mountButton(42);
    body.append(button);
    await tick();
    env.Config.refreshCredentials = async () => { config.apiKey = 'other-key'; };
    assert.equal(await button.onclick(), 'unknown');
    assert.deepEqual(calls.map(c => c.endpoint), [identity, url(42)], '刷新凭据发现切号时不能在新账号上代发 POST');
    button.remove();
    window.observer.fire([{ target: body, removedNodes: [button], addedNodes: [] }]);
    assert.equal(window.observer, null);
    console.log('[PASS] 损坏的 cookie 安全降级，写前切号不跨账号发请求，移除按钮自动清理订阅');
}

{
    const { doc, body, window, data, login, calls, delay, respond, service, config } = fixture();
    login();
    const nav = new Element('nav'), profile = new Element('a');
    profile.href = '/users/7/foo/';
    nav.append(profile);
    body.append(nav);
    respond({ id: 7 });
    respond({ favorited: true });
    const btn = service.mountButton(42);
    await tick();
    const old = delay();
    const stale = btn.onclick();
    await tick();
    login(8);
    window.dispatchEvent(new Event('nhentai:update'));
    assert.equal(btn.dataset.state, 'unknown');
    assert.ok(calls.at(-1).signal.aborted);
    assert.equal(await service.refresh(42), 'unknown', 'bridge 与导航冲突期间不能读取私人状态');
    assert.deepEqual(calls.map(c => c.endpoint), [identity, url(42), url(42)]);
    profile.href = '/users/8/bar/';
    window.observer.fire([{ target: profile, addedNodes: [], removedNodes: [] }]);
    assert.equal(btn.dataset.state, 'unknown');
    respond({ id: 8 });
    respond({ favorited: true });
    await btn.onclick();
    old.resolve(Response.json({ favorited: false }));
    assert.equal(await stale, 'unknown');
    assert.equal(btn.dataset.state, 'favorited');
    config.apiKey = 'different-key';
    assert.equal(service.getState(42), 'unknown');
    config.apiKey = doc.cookie = '';
    delete data.user;
    profile.href = '/login/';
    window.dispatchEvent(new Event('focus'));
    assert.ok(btn.disabled);
    assert.equal(await service.refresh(42), 'unknown');
    assert.equal(calls.length, 5);
    btn.dispose();
    assert.equal(window.observer, null);
    console.log('[PASS] 切号、导航链接变化、Key 替换与登出清空，旧写响应无法覆盖新账号');
}

function gallery(id) {
    const card = new Element('div', 'gallery'), cover = new Element('a', 'cover');
    cover.href = '/g/' + id + '/';
    cover.append(new Element('img'), new Element('div', 'caption', 'Gallery ' + id));
    card.append(cover);
    return card;
}

const clickEvent = { preventDefault() {}, stopPropagation() {} };

// 走真实 GM4 预读、Config 监听与启动顺序。只在同步 UI 阶段替换无关挂载工作。
function startGm4() {
    const gate = Promise.withResolvers();
    const listeners = new Map();
    const values = new Map([['nh_reading_mode_layout_preset_v2', true]]);
    const f = fixture('/g/42/', {
        async getValue(key) { await gate.promise; return values.get(key); },
        addValueChangeListener(key, listener) { listeners.set(key, listener); }
    });
    f.login();
    f.window._n_app = { options: { blacklisted_tags: [5] } };
    vm.runInContext(read('modules/gallery-runtime-bridge.js'), f.env);
    const bootstrap = read('modules/bootstrap.js');
    Object.assign(f.env, {
        Diagnostics: { sync() {} }, setupSettingsUI() {}, updatePageSettingsButton() {}, setupLanguageFilterUI() {},
        runLanguageFilter() {}, runUITranslation() {}, refreshDetailQuickBlacklistButtons() {}
    });
    f.env.ReadingMode.refresh = () => {};
    vm.runInContext('Styles.inject = () => {};', f.env);
    vm.runInContext(bootstrap.slice(bootstrap.indexOf('    function initCoreUI'), bootstrap.indexOf('    async function initSearchAndTranslation')), f.env);
    vm.runInContext(bootstrap.slice(bootstrap.indexOf('    const Bootstrap ='), bootstrap.indexOf('    async function main')), f.env);
    const { startup, site } = vm.runInContext(`({
        startup: Bootstrap.start.call({ runSyncPhase: initCoreUI, runAsyncPhase() {} }),
        site: SiteBlacklist
    })`, f.env);
    site.scheduleSync = () => {};
    assert.equal(vm.runInContext('pageSession', f.env), null);
    async function remote(key, record) {
        const old = values.get(key);
        values.set(key, JSON.stringify(record));
        await listeners.get(key)(key, old, values.get(key), true);
    }
    return { ...f, gate, startup, site, remote };
}

function addNavigation(parent, hrefs, drawer = false) {
    const root = new Element(drawer ? 'aside' : 'nav');
    if (drawer) root.id = 'site-menu';
    const menu = new Element('ul', 'menu');
    for (const href of hrefs) {
        const link = new Element('a');
        link.href = href;
        menu.append(link);
    }
    root.append(menu);
    parent.append(root);
    return menu;
}

for (const [name, hrefs, drawer, siteId = '7'] of [
    ['协议相对', ['//nhentai.net/users/7/test/']],
    ['独立抽屉', ['/users/7/test/'], true],
    ['目录在前', ['/users/', '/users/7/test/']],
    ['完整同源', ['https://[', 'https://else.invalid/users/8/', '/users/7x/', origin + '/users/7/test/']],
    ['无法解析的主页', ['/users/name/'], false, ''],
    ['仅退出链接', ['/logout/'], true, '']
]) {
    for (const action of ['POST', 'DELETE', 'blacklist', 'appended']) {
        const { data, body, doc, env, gate, startup, respond, calls, service, scroll, window } = startGm4();
        delete data.user;
        delete window._n_app;
        addNavigation(body, hrefs, drawer);
        for (const tag of ['main', 'article', 'div']) {
            const content = new Element(tag);
            if (tag === 'div') content.id = 'content';
            addNavigation(content, ['/users/8/other/']);
            body.append(content);
        }
        const nested = new Element('article');
        addNavigation(nested, ['/users/8/other/']);
        body.querySelector('nav, #site-menu').append(nested);
        doc.cookie = 'access_token=fixture-8';
        gate.resolve();
        await startup;
        const session = env.currentPageSession();
        assert.equal(session.siteId, siteId, name);
        assert.ok(session.loggedIn && !session.conflict, name);
        respond({ id: 8 });
        respond({ favorited: action === 'DELETE' });
        respond(null, 204);
        if (action === 'blacklist') await env.performQuickBlacklistChange(12, true, 'name');
        else if (action === 'appended') {
            const card = gallery(42);
            body.append(card);
            await scroll.createRemoveFavoriteButton(card, '42').onclick(clickEvent);
            assert.ok(card.isConnected);
        } else {
            const button = service.mountButton(42);
            await tick();
            await button.onclick();
            assert.equal(button.dataset.state, 'unknown');
        }
        assert.equal(calls.filter(c => c.method !== 'GET').length, 0, name + ' ' + action);
        assert.ok(calls.every(c => c.endpoint === identity && c.auth === 'User fixture-8'));
        if (siteId) assert.equal(calls.length, 1);
    }
    console.log('[PASS] GM4 无 Bridge ID，' + name + ' 启动切号，收藏、取消、快捷屏蔽和追加取消均零写入');
}

{
    const { env, service, body, calls } = fixture();
    addNavigation(body, ['/users/', '/users/7/test/', '/users/7/']);
    const drawer = addNavigation(body, ['//nhentai.net/users/8/test/'], true);
    assert.ok(env.currentPageSession().conflict);
    await service.remove(42);
    assert.equal(calls.length, 0);
    drawer.children[0].href = '/users/7/';
    assert.equal(env.currentPageSession().conflict, false);
    assert.equal(env.currentPageSession().siteId, '7');
    console.log('[PASS] 桌面导航与抽屉收集全部账号，冲突零请求，同一 ID 去重');
}

for (const action of ['POST', 'DELETE', 'blacklist', 'sync']) {
    const { doc, env, site, gate, startup, respond, calls, service, body, scroll } = startGm4();
    doc.cookie = 'access_token=fixture-8';
    gate.resolve();
    await startup;
    respond({ id: 8, favorited: false });
    if (action === 'POST') {
        const button = service.mountButton(42);
        await tick();
        await button.onclick();
        assert.equal(button.dataset.state, 'unknown');
    } else if (action === 'DELETE') {
        const card = gallery(42);
        body.append(card);
        await scroll.createRemoveFavoriteButton(card, '42').onclick(clickEvent);
        assert.ok(card.isConnected);
    } else if (action === 'blacklist') {
        await env.performQuickBlacklistChange(12, true, 'name');
    } else {
        await site.sync();
    }
    assert.deepEqual(calls.map(c => [c.endpoint, c.method, c.auth, c.cache]), [[identity, 'GET', 'User fixture-8', 'no-store']]);
    assert.ok(!site.hasSyncedOnce && !site.tagSet.size);
    console.log('[PASS] GM4 预读中切换 Cookie，' + action + ' 首次仅查实际用户，零跨账号读写');
}

for (const sync of [true, false]) {
    const values = new Map([['nh_reading_mode_layout_preset_v2', true]]);
    let reject = false;
    const get = key => values.get(key);
    const set = (key, value) => reject && key === 'nh_api_credentials_v1' ? false : values.set(key, value);
    const f = fixture('/g/42/', sync ? { GM_getValue: get, GM_setValue: set }
        : { getValue: async key => get(key), setValue: async (key, value) => set(key, value) });
    const { env, login, respond, service, window, calls } = f;
    login();
    const { Config, GMCompat } = vm.runInContext('({ Config, GMCompat })', env);
    await GMCompat.init();
    Config.load();
    const events = [];
    window.addEventListener('nhentai:credentials-change', event => events.push(event));
    respond({ id: 7 });
    respond({ favorited: true });
    const button = service.mountButton(42);
    await tick();
    for (const [index, key] of ['first', 'second', ''].entries()) {
        assert.equal(button.dataset.state, 'favorited');
        const before = env.currentPageSession();
        const saving = Config.set('apiKey', key);
        assert.equal(button.dataset.state, 'unknown', '保存时无需点击或等待外部通知');
        assert.equal(events.length, index + 1);
        assert.ok(!events.at(-1).detail);
        assert.equal(env.currentPageSession().accountEpoch, before.accountEpoch + 1);
        assert.ok(await saving);
        assert.equal(env.currentPageSession().accountEpoch, before.accountEpoch + 1);
        respond({ id: 7 });
        respond({ favorited: true });
        await button.onclick();
        assert.equal(calls.at(-1).auth, key ? 'Key ' + key : 'User fixture-7');
        assert.ok(await Config.setMany({ apiKey: key, apiKeyTestStatus: 'success' }));
        assert.equal(events.length, index + 1, '相同 Key 或测试状态变化不能重复通知');
        assert.equal(button.dataset.state, 'favorited');
    }
    reject = true;
    assert.equal(await Config.set('apiKey', 'rejected'), false);
    assert.equal(Config.get('apiKey'), '');
    assert.equal(env.currentPageSession().auth, 'User fixture-7');
    assert.equal(events.length, sync ? 3 : 5, '同步拒写从未启用新 Key，异步拒写应撤回预演并通知');
    console.log('[PASS] ' + (sync ? '同步 GM' : 'GM4') + ' 同页设置、替换和清除 Key 即时发布 unknown，每次仅递增一次 accountEpoch');
}

{
    const { gate, startup, remote, respond, service, calls, delay, scroll, body, toasts } = startGm4();
    gate.resolve();
    await startup;
    respond({ id: 7 });
    respond({ favorited: true });
    const button = service.mountButton(42);
    await tick();
    assert.equal(button.dataset.state, 'favorited');
    const card = gallery(42);
    body.append(card);
    const remove = scroll.createRemoveFavoriteButton(card, '42');
    await remote('nh_api_credentials_v1', { apiKey: 'replacement', updatedAt: 10 });
    assert.equal(button.dataset.state, 'unknown', '未点击也应立即刷新已打开按钮');
    await remove.onclick(clickEvent);
    assert.ok(card.isConnected);
    assert.match(toasts.at(-1), /失效/);
    assert.equal(calls.length, 2);
    respond({ id: 7 });
    respond({ favorited: false });
    assert.equal(await button.onclick(), 'unfavorited');
    assert.ok(calls.slice(2).every(c => c.auth === 'Key replacement'));
    const slow = delay();
    const pending = service.refresh(43);
    await tick();
    await remote('nh_api_credentials_cleared_v1', { clearedAt: 11 });
    assert.equal(button.dataset.state, 'unknown');
    assert.ok(calls.at(-1).signal.aborted);
    slow.resolve(Response.json({ favorited: true }));
    assert.equal(await pending, 'unknown');
    assert.deepEqual(calls.map(c => c.endpoint), [identity, url(42), identity, url(42), url(43)]);
    console.log('[PASS] GM4 远端换 Key 与清除墓碑立即发布 unknown、取消在途收藏并使旧卡片失效');
}

function loginWithoutToken({ data, doc, body }, id = 42) {
    data.user = { id };
    doc.cookie = '';
    const nav = new Element('nav'), link = new Element('a');
    link.href = '/users/' + id + '/user/';
    nav.append(link);
    body.append(nav);
}

for (const favorited of [false, true]) {
    const f = fixture();
    loginWithoutToken(f);
    const { service, respond, calls, toasts } = f;
    respond({ id: 42 });
    respond({ favorited });
    const button = service.mountButton(42);
    await tick();
    assert.equal(button.dataset.state, favorited ? 'favorited' : 'unfavorited');
    respond({ id: 43 });
    assert.equal(await button.onclick(), 'unknown');
    assert.equal(button.dataset.state, 'unknown');
    assert.match(toasts.at(-1), /账号.*(失效|不一致)/);
    assert.deepEqual(calls.map(c => [c.endpoint, c.method]), [[identity, 'GET'], [url(42), 'GET'], [identity, 'GET']]);
    assert.ok(calls.every(c => !c.auth && c.credentials === 'same-origin'));
    assert.ok(calls.filter(c => c.endpoint === identity).every(c => c.cache === 'no-store'));
}
console.log('[PASS] HttpOnly 会话与旧页面 ID 冲突，收藏 POST/DELETE 写前重新查身份并作废旧状态');

{
    const f = fixture();
    loginWithoutToken(f);
    const { calls, service, respond } = f;
    for (const result of [{ favorited: false }, null, null]) {
        respond({ id: 42 });
        respond(result, result ? 200 : 204);
    }
    assert.equal(await service.refresh(42), 'unfavorited');
    assert.equal(await service.toggle(42), 'favorited');
    assert.equal(await service.toggle(42), 'unfavorited');
    assert.deepEqual(calls.map(c => [c.endpoint, c.method]), ['GET', 'POST', 'DELETE']
        .flatMap(method => [[identity, 'GET'], [url(42), method]]));
    console.log('[PASS] 无可读令牌的同源账号可正常查询、收藏和取消，每次写入独立核实实际账号');
}

for (const action of ['refresh', 'remove']) {
    const { service, calls, doc, login, respond, toasts } = fixture();
    login();
    respond({ id: 7 });
    respond({ favorited: true });
    await service.refresh(42);
    doc.cookie = 'access_token=new-cookie';
    assert.equal(service.getState(42), 'unknown');
    respond({ id: 8 });
    assert.equal(await service[action](42), 'unknown');
    assert.match(toasts.at(-1), /账号.*不一致/);
    assert.deepEqual(calls.map(c => [c.endpoint, c.method, c.auth]), [
        [identity, 'GET', 'User fixture-7'], [url(42), 'GET', 'User fixture-7'], [identity, 'GET', 'User new-cookie']
    ]);
}
console.log('[PASS] 仅 Cookie 变化时先核对新凭据，旧页面 ID 不能授权首次 GET 或直接 DELETE');

{
    const { login, service, doc, respond, calls, toasts } = fixture();
    login();
    respond({ id: 7 });
    respond({ favorited: false });
    const button = service.mountButton(42);
    await tick();
    doc.cookie = 'access_token=other';
    assert.equal(await button.onclick(), 'unknown');
    assert.equal(button.dataset.state, 'unknown');
    assert.match(toasts.at(-1), /账号.*失效/);
    respond({ id: 8 });
    await button.onclick();
    assert.match(toasts.at(-1), /账号.*不一致/);
    assert.deepEqual(calls.map(c => c.endpoint), [identity, url(42), identity]);
    console.log('[PASS] 仅 Cookie 变化时点击旧收藏按钮会收到失效提示，再次查询仍需核实身份');
}

{
    const { login, doc, service, respond, calls, delay } = fixture();
    login();
    respond({ id: 7 });
    respond({ favorited: true });
    await service.refresh(42);
    doc.cookie = 'access_token=rotated';
    const gate = delay();
    const reading = service.refresh(42), writing = service.remove(43);
    await tick();
    assert.deepEqual(calls.map(c => c.endpoint), [identity, url(42), identity]);
    respond({ favorited: false });
    respond(null, 204);
    gate.resolve(Response.json({ id: 7 }));
    assert.deepEqual(await Promise.all([reading, writing]), ['unfavorited', 'unfavorited']);
    respond(null, 204);
    assert.equal(await service.toggle(42), 'favorited');
    assert.deepEqual(calls.map(c => c.method), ['GET', 'GET', 'GET', 'GET', 'DELETE', 'POST']);
    assert.ok(calls.slice(2).every(c => c.auth === 'User rotated'));
    console.log('[PASS] 同账号 Cookie 轮换后跨作品身份单飞，核实完成后恢复操作');
}

{
    const { login, service, respond, calls, toasts } = fixture();
    login();
    respond({ id: 7 });
    respond({}, 401);
    await service.refresh(42);
    respond({ id: 8 });
    assert.equal(await service.remove(42), 'unknown');
    assert.deepEqual(calls.map(c => c.endpoint), [identity, url(42), identity]);
    assert.match(toasts.at(-1), /账号.*不一致/);
    console.log('[PASS] 收藏凭据过期后不可凭旧页面 ID 直接写入');
}

for (const source of ['bridge', 'nav']) {
    const { service, config, body, calls, respond, login, scroll, toasts } = fixture('/user/favorites/');
    if (source === 'bridge') login(7);
    else {
        const nav = new Element('nav'), link = new Element('a');
        link.href = '/users/7/name/';
        nav.append(link);
        body.append(nav);
    }
    config.apiKey = 'other-user';
    respond({ id: 9 });
    const button = service.mountButton(42);
    const card = gallery(42);
    body.append(card);
    await tick();
    assert.equal(button.dataset.state, 'unknown');
    await button.onclick();
    await scroll.createRemoveFavoriteButton(card, '42').onclick(clickEvent);
    assert.ok(card.isConnected);
    assert.deepEqual(calls.map(c => c.endpoint), [identity]);
    assert.match(toasts.at(-1), /账号.*不一致/);
    console.log('[PASS] ' + source + ' 页面身份与 Key 归属不符，灯箱和追加卡片均不能跨账号写入');
}

{
    const { service, login, scroll, calls, body, respond, toasts, delay } = fixture('/user/favorites/');
    login();
    const container = scroll.buildGalleryListContainerFromEntries([{ id: 42 }, { id: 43 }]);
    body.append(container);
    const [first, second] = container.children;
    const button = first.querySelector('.remove-button');
    const states = [];
    service.subscribe(42, state => states.push(state));
    respond({ id: 7 });
    respond({ error: 'denied' });
    await button.onclick(clickEvent);
    assert.ok(!button.disabled && first.isConnected && toasts.length);
    assert.equal(service.getState(42), 'unknown');
    const write = delay();
    const removal = button.onclick(clickEvent);
    await button.onclick(clickEvent);
    assert.equal(service.getState(42), 'pending');
    write.resolve(new Response(null, { status: 204 }));
    await removal;
    assert.ok(!first.isConnected);
    assert.deepEqual(states, ['unknown', 'pending', 'unknown', 'pending', 'unfavorited']);
    login(8);
    await second.querySelector('.remove-button').onclick(clickEvent);
    assert.ok(second.isConnected);
    assert.match(toasts.at(-1), /切换/);
    assert.deepEqual(calls.map(c => [c.endpoint, c.method]), [[identity, 'GET'], [url(42), 'DELETE'], [url(42), 'DELETE']]);
    console.log('[PASS] 追加卡片显式取消只发 DELETE，失败保留卡片、成功同步订阅，切号后旧按钮失效');
}

for (const switchAccount of [false, true]) {
    const { service, login, scroll, calls, body, respond, delay } = fixture('/user/favorites/');
    login();
    const card = gallery(42);
    body.append(card);
    respond({ id: 7 });
    const pending = delay();
    const read = service.refresh(42);
    await tick();
    const click = scroll.createRemoveFavoriteButton(card, '42').onclick(clickEvent);
    if (switchAccount) login(8);
    else respond(null, 204);
    pending.resolve(Response.json({ favorited: true }));
    await Promise.all([read, click]);
    assert.equal(card.isConnected, switchAccount);
    assert.deepEqual(calls.map(c => c.method), switchAccount ? ['GET', 'GET'] : ['GET', 'GET', 'DELETE']);
}
console.log('[PASS] 取消收藏遇到在途查询时先等待，只对同一账号的已收藏结果发送 DELETE');

for (const on of [false, true]) {
    const { login, service, respond, replies, calls, toasts } = fixture();
    login();
    respond({ id: 7 });
    for (const bad of [Response.json({}), Response.json({ error: 'denied', favorited: !on }),
        Response.json({ favorited: 1 }), new Response('invalid'), new Response(null, { status: 200 })]) {
        respond({ favorited: on });
        await service.refresh(42);
        replies.push(bad);
        assert.equal(await service.toggle(42), 'unknown');
        assert.equal(service.getState(42), 'unknown');
        assert.equal(calls.at(-1).method, on ? 'DELETE' : 'POST');
    }
    assert.equal(toasts.length, 5);
    respond(null, 204);
    assert.equal(await service.toggle(42), 'unknown');
    assert.equal(calls.at(-1).method, 'GET');
    console.log('[PASS] ' + (on ? 'DELETE' : 'POST') + ' 拒绝错误对象、缺字段、非布尔、无效 JSON 与空 200，204 不能确认 GET');
}

for (const [headers, ms] of [[{ 'Retry-After': '3' }, 3000], [{ 'RateLimit-Reset': '7' }, 7000], [{}, 5000]]) {
    const { login, service, respond, replies, calls, clock, toasts } = fixture();
    login();
    respond({ id: 7 });
    respond({ favorited: true });
    await service.refresh(42);
    replies.push(new Response(null, { status: 429, headers }));
    await service.refresh(43);
    clock.now += ms - 1;
    await Promise.all([service.refresh(44), service.remove(42), service.toggle(42)]);
    assert.deepEqual(calls.map(c => c.endpoint), [identity, url(42), url(43)]);
    assert.equal(service.getState(42), 'favorited');
    assert.equal(toasts.length, 4);
    assert.ok(toasts.every(t => t.includes('频繁')));
    clock.now++;
    respond(null, 204);
    assert.equal(await service.toggle(42), 'unfavorited');
    assert.equal(calls.at(-1).method, 'DELETE');
}
console.log('[PASS] 收藏服务跨作品共享 Retry-After、RateLimit-Reset 和默认冷却，截止前 GET/写入均无请求');

{
    const { login, service, respond, delay } = fixture();
    login();
    respond({ id: 7 });
    const pending = delay();
    const first = service.refresh(1);
    await tick();
    for (let id = 2; id <= 200; id++) {
        respond({ favorited: true });
        await service.refresh(id);
    }
    assert.equal(service.getState(2), 'favorited');
    respond({ favorited: false });
    await service.refresh(201);
    assert.equal(service.getState(3), 'unknown');
    assert.equal(service.getState(2), 'favorited');
    assert.equal(service.toggle(1), first);
    pending.resolve(Response.json({ favorited: true }));
    assert.equal(await first, 'favorited');
    console.log('[PASS] 收藏 LRU 只保留 200 项，读取提升顺序、在途操作不被淘汰');
}

function blacklistFixture({ autoSync = false } = {}) {
    const f = fixture();
    const { env, login, window, body, toasts } = f;
    login();
    window._n_app = { options: { blacklisted_tags: [5] } };
    vm.runInContext(read('modules/gallery-runtime-bridge.js'), env);
    const site = vm.runInContext('SiteBlacklist', env);
    if (!autoSync) site.scheduleSync = () => {};
    env.setTimeout = (fn, ms) => ms === 5000 ? 0 : setTimeout(fn, ms);
    env.showToast = (text, options) => {
        const el = new Element('div', 'toast', text);
        body.append(el);
        if (options.type === 'error') toasts.push(text);
        return el;
    };
    env.bindSiteBlacklist();
    return { ...f, site };
}

{
    const { env, site, data, body, window, respond, calls } = blacklistFixture({ autoSync: true });
    const timers = new Map();
    env.setTimeout = (fn, ms) => { timers.set(fn, ms); return fn; };
    env.clearTimeout = fn => timers.delete(fn);
    delete data.user;
    delete window._n_app;
    const menu = addNavigation(body, ['//nhentai.net/users/7/test/'], true);
    site.init();
    const [[run, delay]] = timers;
    assert.equal(delay, 120);
    timers.delete(run);
    respond({ id: 7 });
    respond([5, 9]);
    await run();
    assert.deepEqual([...site.tagSet], [5, 9]);
    assert.deepEqual(calls.map(c => c.endpoint), [identity, origin + '/api/v2/blacklist/ids']);
    const button = new Element('button', 'nh-tag-blacklist-btn');
    body.append(button);
    env.ensureQuickBlacklistButton({ nextElementSibling: button }, { id: 5 });
    menu.children[0].href = '/users/8/other/';
    window.observer.fire([{ target: menu.children[0], addedNodes: [], removedNodes: [] }]);
    assert.ok(!button.isConnected && !site.tagSet.size);
    await env.handleQuickBlacklistToggle({ ...clickEvent, currentTarget: button });
    assert.equal(calls.length, 2);
    console.log('[PASS] 仅抽屉提供账号 ID 时自动验主同步，抽屉切号立即作废旧按钮');
}

{
    const { env, body, config, scroll, site, login } = blacklistFixture();
    config.enableFullBlacklistHide = true;
    scroll.ensureSentinel = scroll.observeOffscreenPage = () => {};
    env.runContentTranslation = env.initPreviewUI = env.applyReadingProgressBadges = () => {};
    vm.runInContext('GalleryMeta', env).refresh = () => {};
    scroll.appendLoadedPage(body, [{ id: 88, blacklisted: true }], null, 2, '/');
    const card = body.querySelector('.gallery');
    assert.equal(card.dataset.nhBlacklistGen, String(env.currentPageSession().generation));
    assert.equal(card.dataset.nhBlacklisted, 'true');
    assert.ok(card.classList.contains('nh-site-blacklisted'));
    card.remove();
    login(8);
    env.currentPageSession();
    body.append(card);
    site.apply();
    assert.equal(card.dataset.nhBlacklistGen, undefined);
    assert.equal(card.dataset.nhBlacklisted, undefined);
    assert.ok(!card.classList.contains('nh-site-blacklisted'));
    console.log('[PASS] 分页追加的屏蔽卡片首次增强即标记代次，脱离 DOM 切号后重新挂载不残留');
}

for (const source of ['gallery', 'user']) {
    const { env, site, calls, service, clock, replies, respond, toasts } = blacklistFixture({ autoSync: true });
    const meta = vm.runInContext('GalleryMeta', env);
    const timers = new Map();
    env.setTimeout = (fn, ms) => { timers.set(fn, clock.now + ms); return fn; };
    env.clearTimeout = fn => timers.delete(fn);
    const start = clock.now;
    async function advance(ms) {
        const target = start + ms;
        while (timers.size) {
            const [fn, due] = [...timers].sort((a, b) => a[1] - b[1])[0];
            if (due > target) break;
            clock.now = due;
            timers.delete(fn);
            await fn();
        }
        clock.now = target;
    }
    const headers = new Headers({ 'Retry-After': '60' });
    if (source === 'gallery') meta.noteRateLimit(headers);
    else replies.push(new Response(null, { status: 429, headers }));
    site.init();
    await advance(120);
    const expected = source === 'gallery' ? [] : [identity];
    const deadline = source === 'gallery' ? 60000 : 60120;
    for (const ms of [440, 960, deadline - 1]) {
        await advance(ms);
        const button = service.mountButton(ms);
        await tick();
        assert.equal(button.dataset.state, 'unknown');
        assert.equal(await site.syncFromApi(), false);
        assert.deepEqual(calls.map(c => c.endpoint), expected);
        assert.equal(meta.getRateLimitRemainingMs(), deadline - ms);
        button.dispose();
    }
    assert.equal(toasts.length, 0);
    assert.equal(timers.size, 1, '共享冷却期间仅保留恢复同步的定时器');
    assert.equal(meta.snapshot().queue.fetch429, 1);
    respond({ id: 7 });
    await advance(deadline);
    assert.ok(site.hasSyncedOnce);
    respond({ favorited: true });
    const resumed = service.mountButton(42);
    await tick();
    assert.equal(resumed.dataset.state, 'favorited');
    assert.deepEqual(calls.map(c => c.endpoint), [...expected, identity, url(42)]);
    console.log('[PASS] ' + source + ' 触发 60s 共享冷却，自动同步和收藏不重复验主，到期立即恢复');
}

{
    const { env, site, service, calls, respond, clock } = blacklistFixture();
    const meta = vm.runInContext('GalleryMeta', env);
    env.Config.refreshCredentials = async () => meta.noteRateLimit(new Headers({ 'Retry-After': '60' }));
    await site.sync();
    assert.equal(calls.length, 0, '刷新凭据期间开始冷却也不能发 user');
    clock.now += 60000;
    env.Config.refreshCredentials = async () => {};
    respond({ id: 7 });
    await site.sync();
    meta.noteRateLimit(new Headers({ 'Retry-After': '60' }));
    service.mountButton(43);
    await tick();
    assert.deepEqual(calls.map(c => c.endpoint), [identity], '已验主时自动收藏也不能直接查 favorite');
    console.log('[PASS] 冷却发生在凭据刷新期间或验主成功之后，实际发送前仍会拦截');
}

{
    const { env, site, respond, calls } = blacklistFixture({ autoSync: true });
    const timers = new Map();
    env.setTimeout = (fn, ms) => { timers.set(fn, ms); return fn; };
    env.clearTimeout = fn => timers.delete(fn);
    respond({}, 401);
    site.init();
    const [[run, delay]] = timers;
    assert.equal(delay, 120);
    timers.delete(run);
    await run();
    assert.equal(timers.size, 0, '401 不能重置自动同步次数并无限重试');
    assert.ok(!site.hasSyncedOnce);
    respond({ id: 7 });
    respond([5, 12]);
    await site.sync();
    assert.deepEqual([...site.tagSet], [5, 12]);
    assert.deepEqual(calls.map(c => c.endpoint), [identity, identity, origin + '/api/v2/blacklist/ids']);
    console.log('[PASS] 黑名单首次自动验主 401 停止定时重试，显式同步可重新验主');
}

{
    const { env, config, doc, body, respond, calls, $ } = blacklistFixture();
    config.enableDetailQuickBlacklist = true;
    env.Node = { TEXT_NODE: 3 };
    env.mapTagHeaders = {};
    const container = new Element('div', 'tag-container'), link = new Element('a', 'tag');
    link.href = '/tag/sky/';
    link.insertAdjacentElement = (_, button) => { link.after(button); link.nextElementSibling = button; };
    container.append(link);
    body.append(container);
    const query = doc.querySelectorAll.bind(doc);
    doc.querySelectorAll = selector => selector === '#tags .tag-container' ? [container] : query(selector);
    vm.runInContext('GalleryMeta', env).get = async () => ({ tags: [{ id: 12, type: 'tag', name: 'sky', url: link.href }] });
    respond({}, 401);
    await env.refreshDetailQuickBlacklistButtons();
    const button = $('.nh-tag-blacklist-btn');
    assert.ok(button?.isConnected && !button.disabled);
    respond({ id: 7 });
    respond([5, 9]);
    respond({});
    await env.handleQuickBlacklistToggle({ ...clickEvent, currentTarget: button });
    assert.equal(button.dataset.blacklisted, 'true');
    assert.deepEqual([...vm.runInContext('SiteBlacklist.tagSet', env)], [5, 9, 12]);
    assert.deepEqual(calls.map(c => c.endpoint), [identity, identity, origin + '/api/v2/blacklist/ids', origin + '/api/v2/blacklist']);
    console.log('[PASS] 详情首次挂载验主 401 后仍有快捷屏蔽入口，首次点击重新验主成功');
}

for (const recovery of ['remove', 'add', 'sync', 'alreadyRemoved', 'offline']) {
    const { env, site, respond, calls, body, window, $ } = blacklistFixture();
    window._n_app.options.blacklisted_tags = [5, 9];
    respond({ id: 7 });
    await site.sync();
    const adding = recovery === 'add' || recovery === 'sync';
    const tagId = adding ? 12 : 5;
    const button = new Element('button', 'nh-tag-blacklist-btn');
    body.append(button);
    env.ensureQuickBlacklistButton({ nextElementSibling: button }, { id: tagId, name: 'tag' });
    const click = () => env.handleQuickBlacklistToggle({ ...clickEvent, currentTarget: button });
    if (recovery === 'add') {
        const before = calls.length;
        let confirmations = 0;
        window.confirm = () => { confirmations++; return false; };
        await click();
        assert.equal(confirmations, 1);
        assert.equal(calls.length, before);
        assert.equal(button.dataset.blacklisted, 'false');
        window.confirm = () => true;
        console.log('[PASS] 取消账号标签屏蔽不会发送账号请求或改变按钮状态');
    }
    const owner = env.currentPageSession();
    respond({}, 401);
    if (recovery === 'sync') await site.syncFromApi();
    else await click();
    assert.equal(env.currentPageSession().accountEpoch, owner.accountEpoch);
    assert.ok(button.isConnected && !button.disabled && !site.hasSyncedOnce);
    assert.deepEqual([...site.tagSet], [5, 9]);
    assert.equal(button.dataset.blacklisted, String(!adding));
    assert.equal(vm.runInContext('DetailQuickBlacklistState.pendingTagIds.size', env), 0);
    respond({ id: 7 });
    if (recovery === 'offline') respond({}, 503);
    else respond(recovery === 'sync' ? [5, 9, 12] : recovery === 'alreadyRemoved' ? [9] : [5, 9]);
    const retry = recovery === 'add' || recovery === 'remove';
    if (retry) respond({});
    if (recovery === 'sync') await site.sync();
    else await click();
    const expected = recovery === 'offline' ? [5, 9] : adding ? [5, 9, 12] : [9];
    assert.deepEqual([...site.tagSet], expected);
    assert.deepEqual([...window._n_app.options.blacklisted_tags], expected);
    assert.equal(button.dataset.blacklisted, String(expected.includes(tagId)));
    assert.ok(button.isConnected && !button.disabled);
    const endpoint = origin + '/api/v2/blacklist';
    assert.deepEqual(calls.map(c => c.endpoint), [identity, recovery === 'sync' ? endpoint + '/ids' : endpoint,
        identity, endpoint + '/ids', ...retry ? [endpoint] : []]);
    const bodySent = adding ? { added: [12], removed: [] } : { added: [], removed: [5] };
    assert.deepEqual(calls.filter(c => c.method === 'POST').map(c => JSON.parse(c.body)),
        recovery === 'sync' ? [] : retry ? [bodySent, bodySent] : [bodySent]);
    assert.equal(!!$('.nh-blacklist-undo'), retry);
    console.log('[PASS] 快捷屏蔽 401 后 ' + recovery + '，保留操作方向，核对完整集合及 POST 请求体');
}

{
    const { env, site, login, window, $, respond, calls, toasts, data, doc } = blacklistFixture();
    respond({ id: 7 });
    await site.sync();
    assert.deepEqual([...site.tagSet], [5]);
    respond({});
    await env.performQuickBlacklistChange(7, true, 'tag');
    const undo = $('.nh-blacklist-undo');
    assert.ok(undo.isConnected && site.tagSet.has(7));
    const oldGeneration = site.accountGeneration;
    login(8);
    window.dispatchEvent(new Event('nhentai:update'));
    assert.ok(!site.hasSyncedOnce && !site.tagSet.size && !undo.isConnected);
    assert.match(toasts.at(-1), /账号.*失效/);
    assert.equal(site.syncFromPage(), false, '不可从旧页面选项恢复上个账号的标签');
    login(7);
    window.dispatchEvent(new Event('focus'));
    site.applyDiff([7]);
    assert.ok(site.accountGeneration > oldGeneration);
    await undo.onclick();
    assert.deepEqual(calls.map(c => c.endpoint), [identity, origin + '/api/v2/blacklist']);
    assert.ok(site.tagSet.has(7));
    delete data.user;
    doc.cookie = '';
    window.dispatchEvent(new Event('nhentai:update'));
    assert.ok(!site.hasSyncedOnce && !site.tagSet.size);
    console.log('[PASS] 账号切换和登出立即清空标签，切回原账号也无法复用旧撤销');
}

{
    const { env, site, body, $, login, window, delay, calls, respond, clock } = blacklistFixture();
    const nav = new Element('nav'), link = new Element('a');
    link.href = '/users/7/name/';
    nav.append(link);
    body.append(nav);
    respond({ id: 7 });
    respond([5]);
    await site.sync();
    assert.ok(site.hasSyncedOnce && site.tagSet.has(5));
    const late = delay();
    const change = env.performQuickBlacklistChange(8, true, 'name');
    await tick();
    link.href = '/users/8/other/';
    window.observer.fire([{ target: link, addedNodes: [], removedNodes: [] }]);
    assert.ok(!site.hasSyncedOnce && !site.tagSet.size);
    late.resolve(Response.json({}));
    await change;
    assert.ok(!site.tagSet.size && !$('.nh-blacklist-undo'));
    login(8);
    respond({ id: 8 });
    const read = delay();
    const oldSync = site.sync();
    await tick();
    login(9);
    window.dispatchEvent(new Event('focus'));
    read.resolve(Response.json([99]));
    await oldSync;
    assert.ok(!site.hasSyncedOnce && !site.tagSet.size);
    login(8);
    respond({ id: 8 });
    respond([5]);
    respond({});
    await env.performQuickBlacklistChange(8, true, 'name');
    const undo = $('.nh-blacklist-undo');
    clock.now += 5000;
    await undo.onclick();
    assert.deepEqual(calls.map(c => c.method), ['GET', 'GET', 'POST', 'GET', 'GET', 'GET', 'GET', 'POST']);
    assert.deepEqual(calls.filter(c => c.endpoint !== identity).map(c => c.method), ['GET', 'POST', 'GET', 'GET', 'POST']);
    assert.ok(site.tagSet.has(8));
    console.log('[PASS] 导航身份变化、迟到的黑名单 GET/POST、超时撤销均不污染新会话');
}

{
    const { env, site, login, calls, respond, $, toasts } = blacklistFixture();
    respond({ id: 7 });
    await site.sync();
    respond({});
    await env.performQuickBlacklistChange(7, true, 'name');
    respond({});
    await $('.nh-blacklist-undo').onclick();
    assert.deepEqual([...site.tagSet], [5]);
    env.Config.refreshCredentials = async () => login(8);
    await env.performQuickBlacklistChange(9, true, 'name');
    assert.deepEqual(calls.map(c => c.method), ['GET', 'POST', 'POST']);
    assert.match(toasts.at(-1), /账号.*失效/);
    console.log('[PASS] 正常撤销仅反转单项，刷新凭据时切号可在 fetch 前中止');
}

{
    const { env, site, data, doc, calls, respond, $, toasts } = blacklistFixture();
    doc.cookie = '';
    delete data.user;
    respond({ id: 7 });
    respond([5]);
    respond({ id: 7 });
    respond({});
    await env.performQuickBlacklistChange(7, true, 'name');
    assert.ok(site.tagSet.has(7));
    respond({ id: 8 });
    await $('.nh-blacklist-undo').onclick();
    assert.deepEqual(calls.map(c => [c.endpoint, c.method]), [
        [identity, 'GET'], [origin + '/api/v2/blacklist/ids', 'GET'],
        [identity, 'GET'], [origin + '/api/v2/blacklist', 'POST'], [identity, 'GET']
    ]);
    assert.ok(!site.hasSyncedOnce && !site.tagSet.size);
    assert.match(toasts.at(-1), /账号.*失效/);
    console.log('[PASS] 无页面 ID 或可读会话令牌时重新核实实际用户，撤销不跨号');
}

function paginationFixture(path = '/list/') {
    const f = fixture(path);
    const { env, scroll, body } = f;
    const root = new Element('div');
    root.id = 'content';
    body.append(root);
    const errors = [];
    const handleLoadError = scroll.handleLoadError.bind(scroll);
    Object.assign(scroll, {
        nextUrl: origin + path + '?page=2', handleLoadError: e => errors.push(e),
        finishLoadWithObserver() {}, syncRouteAfterAppend() {}, ensureSentinel() {}
    });
    env.runUITranslation = env.refreshGalleryEnhancements = () => {};
    return { ...f, root, errors, handleLoadError };
}

for (const [sort, prefix] of [
    ['', ''], ['favorited', ''], ['date', ''], ['invalid', ''],
    ['newest', 'sort=newest&'], ['oldest', 'sort=oldest&'], ['popular', 'sort=popular&']
]) {
    const { env, location, login, respond, calls, scroll } = paginationFixture('/user/favorites/');
    login();
    const query = sort === 'newest' ? 'q=a%20b%26%2B%23&' : '';
    const params = query + (sort ? 'sort=' + sort + '&' : '');
    location.search = '?' + params + 'page=1';
    const resolver = vm.runInContext('PageMetaResolver', env);
    const context = resolver.getContext();
    assert.equal(context.sort, prefix ? sort : 'favorited');
    respond({ id: 7 });
    respond({ result: [{ id: 101 }], num_pages: 3 });
    await resolver.fetchPageEntries(context);
    respond({ result: [{ id: 202 }], num_pages: 3 });
    const page = await scroll.fetchNextPageViaApi('/user/favorites/?' + params + 'page=2');
    assert.equal(page.entries[0].id, 202);
    assert.deepEqual(calls.map(c => c.endpoint), [
        identity, origin + '/api/v2/favorites?' + query + prefix + 'page=1',
        origin + '/api/v2/favorites?' + query + prefix + 'page=2'
    ]);
}
console.log('[PASS] 收藏首屏与翻页共用站点排序规则，保留搜索词并兼容旧版 date 链接');

for (const recovery of ['same', 'rotated', 'other']) {
    const { login, doc, env, scroll, root, calls, errors, respond, service, toasts } = paginationFixture('/user/favorites/');
    login();
    respond({ id: 7 });
    respond({ result: [{ id: 777 }], num_pages: 2 });
    await scroll.loadNextPage();
    assert.deepEqual(errors, []);
    const button = root.querySelector('.remove-button');
    const owner = env.currentPageSession();
    respond({}, 401);
    await button.onclick(clickEvent);
    const expired = env.currentPageSession();
    assert.ok(expired.expired && !expired.verifiedUserId && expired.generation > owner.generation);
    assert.equal(expired.accountEpoch, owner.accountEpoch);
    assert.ok(button.isConnected && !button.disabled);
    assert.equal(service.getState(777), 'unknown');
    if (recovery === 'rotated') doc.cookie = 'access_token=updated';
    respond({ id: recovery === 'other' ? 8 : 7 });
    if (recovery !== 'other') respond(null, 204);
    await button.onclick(clickEvent);
    const expected = [[identity, 'GET'], [origin + '/api/v2/favorites?page=2', 'GET'],
        [url(777), 'DELETE'], [identity, 'GET']];
    if (recovery === 'other') {
        assert.ok(env.currentPageSession().accountEpoch > owner.accountEpoch);
        await button.onclick(clickEvent);
        assert.match(toasts.at(-1), /失效/);
        assert.ok(button.isConnected);
    } else {
        expected.push([url(777), 'DELETE']);
        assert.ok(!button.isConnected);
        assert.equal(service.getState(777), 'unfavorited');
    }
    assert.deepEqual(calls.map(c => [c.endpoint, c.method]), expected);
    console.log('[PASS] 追加取消收藏 401 后 ' + recovery + '，同账号重新验主可删除，异账号旧按钮失效');
}

{
    const { scroll, env, location } = fixture('/');
    const seen = [];
    const initial = location.href, next = origin + '/?page=2';
    env.history = { state: {}, replaceState(state, title, url) { location.href = url; } };
    env.GalleryBlocklist = { syncRoute() { seen.push(location.href); } };
    scroll.hasReadingOverlay = () => true;
    scroll.syncRouteAfterAppend(next, initial);
    assert.deepEqual(seen, []);
    scroll.hasReadingOverlay = () => false;
    scroll.syncRouteAfterAppend(next, initial);
    assert.deepEqual(seen, [next]);
    console.log('[PASS] 分页仅在 replaceState 更新 URL 后通知 GalleryBlocklist.syncRoute');
}

for (const mode of ['cookie', 'key', 'httpOnly']) {
    const f = blacklistFixture();
    const { site, doc, config, env, respond, calls, toasts, $ } = f;
    respond({ id: 7 });
    await site.sync();
    if (mode === 'cookie') doc.cookie = 'access_token=different';
    if (mode === 'key') config.apiKey = 'different';
    if (mode === 'httpOnly') doc.cookie = '';
    respond({ id: 8 });
    await env.performQuickBlacklistChange(11, true, 'name');
    assert.deepEqual(calls.map(c => [c.endpoint, c.method]), [[identity, 'GET'], [identity, 'GET']]);
    assert.ok(!site.tagSet.has(11) && !$('.nh-blacklist-undo'));
    assert.match(toasts.at(-1), /账号.*不一致/);
}
console.log('[PASS] Cookie 单独切换、Key 错配或 HttpOnly 切号时，快捷黑名单零 POST');

for (const auth of ['User fixture-7', 'Key authorized']) {
    const { env, config, service, calls, delay, respond } = blacklistFixture();
    if (auth.startsWith('Key ')) config.apiKey = 'authorized';
    const session = env.currentPageSession();
    const gate = delay();
    const operations = [service.refresh(42), env.verifyPageSessionOwner(session), env.verifyPrivateFavoritesAccess(session)];
    await tick();
    assert.deepEqual(calls.map(c => c.endpoint), [identity]);
    respond({ favorited: false });
    gate.resolve(Response.json({ id: 7 }));
    assert.deepEqual(await Promise.all(operations), ['unfavorited', '7', '7']);
    if (config.apiKey) respond([5]);
    respond({});
    await env.performQuickBlacklistChange(7, true, 'name');
    assert.deepEqual(calls.map(c => c.endpoint), [identity, url(42),
        ...config.apiKey ? [origin + '/api/v2/blacklist/ids'] : [], origin + '/api/v2/blacklist']);
    assert.ok(calls.every(c => c.auth === auth));
    console.log('[PASS] ' + (config.apiKey ? 'Key' : '初始 Cookie') + ' 的收藏、私人分页和黑名单共用同一会话身份单飞');
}

{
    const { env, $, doc, respond, calls, toasts, site } = blacklistFixture();
    doc.cookie = '';
    respond({ id: 7 });
    respond([5]);
    respond({ id: 7 });
    respond({});
    await env.performQuickBlacklistChange(12, true, 'name');
    const undo = $('.nh-blacklist-undo');
    assert.ok(undo && site.tagSet.has(12));
    respond({ id: 8 });
    await undo.onclick();
    await undo.onclick();
    assert.deepEqual(calls.map(c => [c.endpoint, c.method]), [
        [identity, 'GET'], [origin + '/api/v2/blacklist/ids', 'GET'],
        [identity, 'GET'], [origin + '/api/v2/blacklist', 'POST'], [identity, 'GET']
    ]);
    assert.ok(!undo.isConnected && !site.tagSet.size);
    assert.match(toasts.at(-1), /账号.*(失效|不一致)/);
    console.log('[PASS] 页面 ID 不变的 HttpOnly 切号使旧黑名单撤销失效，不发反向写入');
}

for (const mode of ['key', 'cookie', 'httpOnly', 'changed', 'failure']) {
    const f = paginationFixture('/user/favorites/');
    const { scroll, env, config, doc, root, cache, calls, login, respond, toasts } = f;
    login();
    env.currentPageSession();
    if (mode === 'key') config.apiKey = 'foreign';
    if (mode === 'cookie') doc.cookie = 'access_token=foreign';
    if (mode === 'httpOnly') doc.cookie = '';
    if (mode === 'changed') {
        let refreshes = 0;
        env.Config.refreshCredentials = async () => { if (++refreshes === 2) login(8); };
    }
    respond({ id: mode === 'changed' ? 7 : 8 }, mode === 'failure' ? 500 : 200);
    scroll.handleLoadError = f.handleLoadError;
    scroll.sentinel = new Element('button');
    root.append(scroll.sentinel);
    await scroll.loadNextPage();
    assert.deepEqual(calls.map(c => [c.endpoint, c.method]), [[identity, 'GET']]);
    assert.equal(root.querySelectorAll('.gallery').length, 0);
    assert.equal(cache.size, 0);
    assert.equal(scroll.loadedUrls.size, 0);
    if (mode !== 'failure') {
        assert.ok(scroll.manualRetryRequired);
        assert.match(scroll.sentinel.textContent, /账号.*(不一致|失效)/);
        assert.equal(toasts.at(-1), scroll.sentinel.textContent);
    }
    scroll.resetRetryState();
}
console.log('[PASS] 收藏分页身份冲突、发送前切号或校验失败时，零列表请求、零 HTML 回退、零缓存与挂载');

{
    const { login, delay, scroll, calls, errors, service } = paginationFixture('/user/favorites/');
    login();
    const identityCheck = delay();
    const pending = scroll.loadNextPage();
    const removing = service.remove(42);
    await tick();
    assert.deepEqual(calls.map(c => c.endpoint), [identity]);
    identityCheck.resolve(Response.json({ id: 8 }));
    await pending;
    assert.ok(errors[0].accountMismatch);
    assert.equal(await removing, 'unknown');
    assert.equal(calls.length, 1);
    console.log('[PASS] 初始 Cookie 的身份核实在途时，并发取消不能绕过校验使用页面 ID');
}

{
    const { scroll, login, delay, respond, calls, root, errors, cache } = paginationFixture('/user/favorites/');
    login();
    respond({ id: 7 });
    const late = delay();
    const loading = scroll.loadNextPage();
    await tick();
    login(8);
    late.resolve(Response.json({ result: [{ id: 777, blacklisted: false }] }));
    await loading;
    assert.ok(errors[0].accountChanged);
    assert.deepEqual(calls.map(c => c.endpoint), [identity, origin + '/api/v2/favorites?page=2']);
    assert.equal(root.childElementCount, 0);
    assert.equal(cache.size, 0);
    console.log('[PASS] 私人分页响应返回时再验会话，迟到结果不能缓存、挂载或触发 HTML 回退');
}

for (const switched of [true, false]) {
    const f = paginationFixture('/user/favorites');
    loginWithoutToken(f);
    const { calls, scroll, respond, errors, root, toasts } = f;
    respond({ id: 42 });
    respond({ result: [{ id: 777 }], num_pages: 2 });
    await scroll.loadNextPage();
    assert.deepEqual(errors, []);
    const button = root.querySelector('.remove-button');
    assert.ok(button?.isConnected);
    respond({ id: switched ? 43 : 42 });
    if (!switched) respond({}, 403);
    await Promise.all([button.onclick(clickEvent), button.onclick(clickEvent)]);
    assert.ok(button.isConnected && !button.disabled);
    if (switched) {
        await button.onclick(clickEvent);
        assert.match(toasts.at(-1), /账号.*失效/);
        assert.deepEqual(calls.map(c => c.method), ['GET', 'GET', 'GET']);
    } else {
        assert.match(toasts.at(-1), /权限/);
        respond({ id: 42 });
        respond(null, 204);
        await button.onclick(clickEvent);
        assert.ok(!button.isConnected);
        assert.deepEqual(calls.slice(3).map(c => [c.endpoint, c.method]), [
            [url(777), 'DELETE'], [identity, 'GET'], [url(777), 'DELETE']
        ]);
    }
    assert.deepEqual(calls.slice(0, 3).map(c => c.endpoint), [identity, origin + '/api/v2/favorites?page=2', identity]);
}
console.log('[PASS] 无令牌账号 42 追加取消写前逐次验主，403 重试 204 仅移除目标，切号后旧卡片零 DELETE');

{
    const { doc, env, scroll, login, service, respond, calls } = fixture();
    login();
    doc.baseURI = 'https://evil.invalid/hijack/';
    respond({ id: 7 });
    respond({ favorited: false });
    assert.equal(await service.refresh(42), 'unfavorited');
    const cover = scroll.buildGalleryListContainerFromEntries([{ id: 42 }]).querySelector('.cover');
    assert.equal(cover.href, origin + '/g/42/');
    assert.equal(new URL(cover.href, doc.baseURI).origin, origin);
    for (const endpoint of ['//evil.invalid/api/v2/user', 'http://nhentai.net/api/v2/user',
        'https://evil.invalid/api/v2/user', 'blob:https://nhentai.net/unsafe']) {
        await assert.rejects(env.fetchNhentaiJson(endpoint), /same-origin/);
    }
    assert.deepEqual(calls.map(c => [c.endpoint, c.mode]), [[identity, 'same-origin'], [url(42), 'same-origin']]);
    console.log('[PASS] 跨源 base 无法改变站内 API 和作品详情绝对地址，异源端点在 fetch 前拒绝');
}

{
    const { scroll, cache, delay, env, root, errors } = paginationFixture('/');
    env.rememberGalleryListEntries([{ id: 77, tag_ids: [3], blacklisted: true }]);
    const before = cache.get('77');
    const pending = delay();
    let builds = 0;
    scroll.buildGalleryListContainerFromEntries = () => { builds++; };
    const loading = scroll.loadNextPage();
    await tick();
    scroll.nextGeneration();
    pending.resolve(Response.json({ result: [{ id: 77, tag_ids: [], blacklisted: false }, { id: 78 }] }));
    await loading;
    assert.equal(cache.get('77'), before);
    assert.equal(cache.has('78'), false);
    assert.equal(builds, 0);
    assert.equal(root.childElementCount, 0);
    assert.equal(errors.length, 0);
    console.log('[PASS] 过期分页响应不构造卡片、不触碰列表缓存和黑名单证据');
}

{
    const { scroll, root, env, calls, errors } = paginationFixture();
    const pagination = new Element('section', 'pagination'), link = new Element('a', 'next');
    pagination.append(link);
    root.append(pagination);
    const card = gallery(42);
    for (const href of ['https://elsewhere.invalid/g/42/', '//evil.invalid/g/42/', 'javascript:/g/42/',
        'blob:https://nhentai.net/g/42/', 'data:text/html,/g/42/', 'http://nhentai.net/g/42/']) {
        link.href = card.children[0].href = href;
        assert.equal(scroll.getNextUrl(root), '');
        assert.equal(env.getGalleryNodeId(card), '');
    }
    for (const href of ['/other/g/42/', '/g/42/2/', '/g/42', '/g/0/', '/g/42oops/']) {
        card.children[0].href = href;
        assert.equal(env.getGalleryNodeId(card), '');
    }
    card.children[0].href = origin + '/g/42/?from=home';
    assert.equal(env.getGalleryNodeId(card), '42');
    link.href = '?page=2';
    assert.equal(scroll.getNextUrl(root), origin + '/list/?page=2');
    scroll.nextUrl = 'https://elsewhere.invalid/list/?page=2';
    await scroll.loadNextPage();
    assert.equal(calls.length, 0);
    assert.match(errors[0].message, /Invalid pagination URL/);
}

for (const url of ['https://elsewhere.invalid/list/?page=2', 'javascript:alert(1)', '']) {
    const { replies, scroll, errors, root, calls } = paginationFixture();
    let reads = 0;
    replies.push({ ok: true, url, text() { reads++; } });
    await scroll.loadNextPage();
    assert.match(errors[0].message, /response URL/);
    assert.equal(calls[0].mode, 'same-origin');
    assert.equal(reads, 0);
    assert.equal(root.childElementCount, 0);
}
console.log('[PASS] 详情 URL 严格限同源数字路径，跨源分页请求和无效最终 URL 在读取 HTML 前拒绝');

{
    const { doc, scroll, root, replies, errors, cache } = paginationFixture();
    // 模拟 HTML 解析后的惰性片段，检查最终挂载的每个节点和属性。
    const fragment = new Element('fragment'), grid = new Element('div', 'index-container injected');
    const pagination = new Element('section', 'pagination');
    const injected = new Element('script'), evil = new Element('iframe');
    const unsafe = gallery(99);
    unsafe.children[0].href = '//evil.invalid/g/99/';
    const good = gallery(42), invalid = gallery(43), local = gallery(44);
    good.className = 'gallery blacklisted lang-en injected';
    good.setAttribute('data-tags', '2 45');
    good.setAttribute('onclick', 'attack()');
    good.querySelector('.caption').textContent = '<img src=x onerror=attack()>';
    good.querySelector('img').setAttribute('data-src', 'https://t2.nhentai.net/galleries/9/thumb.jpg');
    good.querySelector('img').setAttribute('onerror', 'attack()');
    invalid.querySelector('img').setAttribute('src', 'https://t2.nhentai.net.evil.invalid/tracker');
    invalid.querySelector('img').setAttribute('data-src', 'javascript:alert(1)');
    local.querySelector('img').setAttribute('src', '/assets/thumb.png');
    grid.append(good, injected, unsafe, invalid, local);
    pagination.append(evil);
    for (const href of ['javascript:alert(1)', '//evil.invalid/?page=3', '/logout/?page=3', '?page=oops', '?page=3&x=bad']) {
        const anchor = new Element('a', 'next injected', 'attack');
        anchor.href = href;
        anchor.setAttribute('onclick', 'attack()');
        pagination.append(anchor);
    }
    fragment.append(grid, pagination);
    const create = doc.createElement;
    doc.createElement = tag => tag === 'template'
        ? { set innerHTML(value) { assert.equal(value, 'fixture'); this.content = fragment; } } : create(tag);
    replies.push({ ok: true, url: scroll.nextUrl, text: async () => 'fixture' });
    await scroll.loadNextPage();
    assert.deepEqual(errors, []);
    assert.equal(scroll.nextUrl, origin + '/list/?page=3');
    assert.equal(root.querySelectorAll('.gallery').length, 3);
    assert.equal(root.querySelectorAll('.pagination')[0].childElementCount, 1);
    assert.equal(root.querySelector('.next').textContent, '3');
    assert.equal(root.querySelector('.next').href, origin + '/list/?page=3');
    assert.equal(root.querySelector('.caption').textContent, '<img src=x onerror=attack()>');
    assert.equal(root.querySelector('.caption').childElementCount, 0);
    assert.equal(root.querySelector('.cover').href, origin + '/g/42/');
    assert.ok(root.querySelector('.lang-en') && cache.get('42').blacklisted);
    assert.deepEqual([...cache.get('42').tag_ids], [2, 45]);
    assert.ok(!cache.has('99'));
    assert.deepEqual(root.querySelectorAll('img').map(img => img.src),
        ['https://t2.nhentai.net/galleries/9/thumb.jpg', undefined, origin + '/assets/thumb.png']);
    for (const node of [grid, good, invalid, unsafe, injected, pagination, evil]) assert.ok(!root.contains(node));
    function checkSafe(node) {
        assert.ok(!node.classList.contains('injected'));
        assert.ok(!['script', 'iframe'].includes(node.tag));
        assert.ok(!Object.keys(node.attributes).some(a => a.startsWith('on')));
        node.children.forEach(checkSafe);
    }
    checkSafe(root);
    console.log('[PASS] HTML 回退仅用白名单字段重建卡片、缩略图与分页，不移植脚本、事件或原节点');
}

for (const desktop of [true, false]) {
    const { $, body, env, modal, login, respond, calls, window, storage } = fixture('/');
    login();
    env.supportsPopupPreview = () => desktop;
    const actions = [];
    if (!desktop) {
        env.ReadingLibraryUI = { async toggleReadLater(id, summary) { actions.push([id, summary.title]); return true; } };
        env.GalleryBlocklist = { async block(id, title, context) {
            assert.equal(context.gallery, card);
            assert.equal(context.image, undefined);
            assert.equal(env.blockCoverFromImage(context.gallery.querySelector('img')), cover);
            assert.equal(env.blockCoverFromImage($('.nh-light-stage').querySelector('img')), '');
            actions.push([id, title]);
            return true;
        } };
    } else {
        storage.set('nh_reading_library_v1', JSON.stringify({ entries: {
            55: { galleryId: '55', readLater: true, readLaterAt: 1 }
        } }));
    }
    const card = gallery('55'), controller = new AbortController();
    const cover = 'https://t2.nhentai.net/galleries/55/thumb.jpg';
    card.querySelector('img').setAttribute('src', cover + '?token=fixture');
    body.append(card);
    modal.mount(card, card.querySelector('a.cover'), '55', controller.signal);
    assert.equal(calls.length, 0);
    respond({ id: 7 });
    respond({ favorited: true });
    $('.nh-preview-launch-btn').click();
    await tick();
    const bar = $(desktop ? '.nh-light-top' : '.nh-light-bottom');
    const favorite = bar.querySelector('.nh-light-favorite'), later = bar.querySelector('.nh-light-later');
    assert.ok(favorite && later && $('.nh-light-actions').hidden);
    assert.equal(favorite.dataset.state, 'favorited');
    respond({}, 429);
    await favorite.onclick();
    assert.ok($('#nh-preview-modal').querySelector('.nh-toast').textContent.includes('频繁'));
    assert.equal(later.getAttribute('aria-pressed'), String(desktop));
    await later.onclick();
    assert.equal(later.getAttribute('aria-pressed'), String(!desktop));
    if (desktop) {
        assert.equal($('.nh-light-block'), null);
        assert.equal(JSON.parse(storage.get('nh_reading_library_v1')).entries['55'].readLater, false);
        modal.close();
    } else {
        const block = bar.querySelector('.nh-light-block');
        $('.nh-light-stage').querySelector('img').setAttribute('src', 'https://i1.nhentai.net/galleries/55/7.jpg');
        const save = env.GalleryBlocklist.block;
        env.GalleryBlocklist.block = async () => false;
        await block.onclick();
        assert.ok(!block.disabled && $('#nh-preview-modal').textContent.includes('屏蔽失败'));
        env.GalleryBlocklist.block = save;
        await block.onclick();
        assert.deepEqual(actions, [['55', 'Gallery 55'], ['55', 'Gallery 55']]);
    }
    assert.equal($('#nh-preview-modal'), null);
    assert.equal(window.observer, null);
    assert.deepEqual(calls.map(c => c.method), ['GET', 'GET', 'DELETE']);
    console.log('[PASS] ' + (desktop ? '桌面顶栏与独立阅读库' : '手机底栏拉黑传入原封面卡片并排除灯箱内页') + '，灯箱内提示和关闭退订');
}

function chip(path, name, modern = true) {
    const link = new Element('a', modern ? 'tagchip' : 'tag');
    link.href = path;
    link.append(new Element('span', 'name', name), new Element('span', 'count', '99'));
    return link;
}

{
    const { $, body, env, explore, config, calls } = fixture();
    config.settingsLanguage = 'en';
    delete env.exploreCss;
    const tags = new Element('div');
    tags.id = 'tags';
    body.append(tags);
    explore.refresh(tags);
    assert.equal($('#nh-explore-style'), null);
    assert.equal($('.nh-explore-start').textContent, 'Multi-Tag Search');
    env.exploreCss = read('styles/explore.css');
    explore.refresh(tags);
    assert.ok($('#nh-explore-style'));
    assert.equal(calls.length, 0);
    console.log('[PASS] 英文文案兜底，样式变量缺失时可用、晚到时按需注入');
}

{
    const { doc, body, $, data, location, storage, calls, explore } = fixture();
    const tags = new Element('div'), container = new Element('div');
    tags.id = 'tags';
    container.id = 'related-container';
    const author = chip('/artists/foo-bar/', '译名', false);
    const name = author.querySelector('.name');
    name.title = 'Foo Bar';
    name.dataset.nhTranslated = 'true';
    author.dataset.tagId = '120';
    const parody = chip('/parody/test/', 'a "quote" \\ b');
    const tag = chip('/tag/baz/', 'baz');
    const pages = chip('/search/?q=pages:10', '10');
    tags.append(author, parody, tag, pages);
    const finished = gallery(11), started = gallery(12), unknown = gallery(13);
    finished.dataset.tags = '12 120';
    unknown.classList.add('nh-helper-hidden');
    data.gallery = { id: 42, related: [
        { id: 12, tags: [{ type: 'artist', name: 'foo bar' }] },
        { id: 13, tags: [{ type: 'tag', name: 'foo bar' }] }
    ] };
    storage.set('nh_reading_mode_progress_v1', JSON.stringify({
        11: { page: 5, total: 5 }, 12: { page: 3, total: 5 }, 13: { page: 1, total: 0 }
    }));
    const heading = new Element('h2', '', 'More Like This');
    container.append(heading, finished, started, unknown);
    body.append(tags, container);
    explore.refresh(doc);
    explore.refresh(tags);
    assert.equal(doc.querySelectorAll('#nh-explore-style').length, 1);
    assert.ok($('#nh-explore-style').textContent.includes('data-nh-pick'));
    assert.equal(doc.querySelectorAll('.nh-explore-bar').length, 1);
    assert.equal(doc.querySelectorAll('.nh-related-actions').length, 1);
    assert.ok(!name.click().prevented);
    const quickBlock = new Element('button', 'nh-tag-blacklist-btn');
    tags.append(quickBlock);
    assert.match($('#nh-explore-style').textContent,
        /#tags\.nh-exploring \.nh-tag-blacklist-btn\s*,[^{}]*\{\s*display:\s*none !important/);
    assert.ok(!tags.classList.contains('nh-exploring'));
    $('.nh-explore-start').click();
    assert.ok(tags.classList.contains('nh-exploring') && tags.contains(quickBlock));
    assert.equal($('.nh-explore-search').textContent, '搜索');
    assert.ok($('.nh-explore-search').disabled);
    assert.ok(!pages.click().prevented);
    for (const state of ['include', 'exclude', undefined]) {
        const event = name.click();
        assert.ok(event.stopped && event.prevented);
        assert.equal(author.dataset.nhPick, state);
    }
    name.click();
    parody.click();
    tag.click(true);
    explore.refresh();
    assert.equal(tag.dataset.nhPick, 'exclude');
    assert.match($('.nh-explore-bar').textContent, /已选 2 项 · 排除 1 项/);
    $('.nh-explore-search').click();
    const destination = new URL(location.destination, origin);
    assert.equal(destination.pathname, '/search/');
    assert.equal(destination.searchParams.get('q'), 'artist:"Foo Bar" parody:"a \\"quote\\" \\\\ b" -tag:"baz"');
    $('.nh-explore-clear').click();
    assert.equal(doc.querySelectorAll('[data-nh-pick]').length, 0);
    assert.ok($('.nh-explore-search').disabled);
    name.click();
    $('.nh-explore-exit').click();
    assert.ok(!tags.classList.contains('nh-exploring') && tags.contains(quickBlock));
    assert.ok(!name.click().prevented && !tag.click(true).prevented);
    assert.equal(author.href, '/artists/foo-bar/');
    assert.equal(author.dataset.nhPick, undefined);
    console.log('[PASS] 新旧标签、组合期间隐藏快捷屏蔽、三态、Shift 排除、原文与引号/反斜线、清空及退出后原生跳转');

    $('.nh-related-read').click();
    $('.nh-related-artist').click();
    heading.textContent = '相似推荐';
    explore.refresh();
    assert.ok(finished.classList.contains('nh-explore-read'));
    assert.ok(!started.classList.contains('nh-explore-read') && !unknown.classList.contains('nh-explore-read'));
    assert.ok(finished.querySelector('.nh-related-badge') && started.querySelector('.nh-related-badge'));
    assert.equal(doc.querySelectorAll('.nh-related-badge').length, 2);
    const badgeStyle = read('styles/explore.css').match(/\.nh-related-badge\s*\{([^}]+)\}/)[1];
    assert.match(badgeStyle, /top:\s*auto/);
    assert.match(badgeStyle, /bottom:\s*42px/);
    assert.match(badgeStyle, /left:\s*6px/);
    assert.match(badgeStyle, /pointer-events:\s*none/);
    $('.nh-related-read').click();
    $('.nh-related-artist').click();
    assert.ok(!finished.classList.contains('nh-explore-read') && unknown.classList.contains('nh-helper-hidden'));
    assert.equal($('.nh-related-badge'), null);
    $('.nh-related-read').click();
    $('.nh-explore-start').click();
    name.click();
    location.pathname = '/g/43/';
    explore.refresh();
    assert.ok(!name.click().prevented && !finished.classList.contains('nh-explore-read'));
    $('.nh-explore-start').click();
    tags.remove();
    const replacement = new Element('div');
    replacement.id = 'tags';
    body.append(replacement);
    explore.refresh(replacement);
    assert.ok(!name.click().prevented && !$('.nh-explore-start').hidden);
    location.pathname = '/search/';
    explore.refresh();
    assert.ok(!$('.nh-explore-bar') && !$('.nh-related-actions'));
    assert.equal(calls.length, 0);
    console.log('[PASS] 相似推荐本地进度、作者名/ID、零请求、保留其他过滤，SPA 同节点与换节点重建');
}
