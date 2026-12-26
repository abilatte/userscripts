// 无依赖、无网络。执行源模块和真实的认证/响应解析，fetch 只接收下列预设请求。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = path => fs.readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const origin = 'https://nhentai.net';
const url = id => '/api/v2/galleries/' + id + '/favorite';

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
            if (part === 'nav a[href^="/users/"]') return this.href?.startsWith('/users/') && this.parentNode?.tag === 'nav';
            if (part === 'nav a[href^="/login"]') return this.href?.startsWith('/login') && this.parentNode?.tag === 'nav';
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

function fixture(pathname = '/g/42/') {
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
    const config = { settingsLanguage: 'zh', apiKey: '' };
    const env = vm.createContext({
        document: doc, window, location, console, crypto, URL, setTimeout, clearTimeout, AbortController,
        Config: { get: key => config[key] }, GMCompat: { watchValues() {}, getValue: key => storage.get(key),
            async refreshValues() {}, hasReadError: () => false,
            async updateValue(key, edit) { storage.set(key, edit(storage.get(key))); return true; } },
        async fetch(endpoint, options) {
            const { method, headers, credentials, signal } = options;
            calls.push({ endpoint, method, auth: headers.Authorization, credentials, signal });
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
        requestAnimationFrame: fn => fn(),
        getUIText: key => key, getSettingsLanguage: () => config.settingsLanguage,
        GALLERY_SELECTORS: { coverLink: 'a.cover' },
        readerCss: '', previewCss: '', diagnosticsCss: '', exploreCss: read('styles/explore.css'),
        ReadingMode: { isEnabled: () => false, isOpen: () => false },
        GalleryMeta: { get: async () => null }, supportsPopupPreview: () => true, releasePreviewImages() {}
    });
    for (const name of ['core-cache', 'dom-utils', 'nhentai-bridge', 'gallery-normalize', 'styles-utils',
        'detail-blacklist', 'search-ui', 'content-translation', 'reader-progress', 'favorite-service', 'detail-explore', 'preview-modal']) {
        const filename = 'modules/' + name + '.js';
        vm.runInContext(read(filename), env, { filename });
    }
    env.showToast = (text, options) => {
        assert.equal(options.type, 'error');
        toasts.push(text);
        return new Element('div', 'nh-toast', text);
    };
    const { service, explore, modal, cache } = vm.runInContext(
        '({ service: FavoriteService, explore: DetailExplore, modal: PreviewModal, cache: galleryListMetaCache })', env);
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
        service, explore, modal, cache, storage };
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
    const read = delay();
    const one = service.mountButton('42', { className: 'reader' });
    const two = service.mountButton(42, { compact: false });
    assert.equal(service.getState(42), 'pending');
    assert.ok(one.disabled && two.disabled);
    const flight = service.refresh(42);
    assert.equal(service.toggle(42), flight);
    await tick();
    assert.deepEqual(calls.map(c => [c.endpoint, c.method, c.auth, c.credentials]),
        [[url(42), 'GET', 'User fixture-7', 'same-origin']]);
    read.resolve(Response.json({ favorited: false, num_favorites: null }));
    assert.equal(await flight, 'unfavorited');
    assert.equal(one.getAttribute('aria-pressed'), 'false');
    const third = service.mountButton(42);
    await tick();
    assert.equal(third.dataset.state, 'unfavorited');
    assert.equal(calls.length, 1);
    third.dispose();
    const write = delay();
    const save = one.onclick();
    two.click();
    assert.equal(service.toggle(42), save);
    assert.equal(service.refresh('42'), save);
    await tick();
    assert.deepEqual(calls.map(c => c.method), ['GET', 'POST']);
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
    assert.deepEqual(calls.map(c => c.method), ['GET', 'POST', 'DELETE']);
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
    assert.equal(calls.length, 2);
    assert.equal(toasts.length, 1);
    respond({ id: 7 });
    respond({ favorited: false });
    await other.onclick();
    assert.equal(other.dataset.state, 'unfavorited');
    assert.deepEqual(calls.slice(-2).map(c => c.endpoint), ['/api/v2/user', url(23)]);
    console.log('[PASS] 401 作废其他在途结果，失效凭据不会因打开另一灯箱自动重试');
}

{
    const { service, config, delay, calls, respond, toasts } = fixture();
    config.apiKey = 'test-key';
    config.settingsLanguage = 'en';
    respond({ id: 9 });
    respond({ favorited: true });
    respond({ favorited: false });
    const a = service.mountButton(1), b = service.mountButton(2);
    await tick();
    assert.equal(calls[0].endpoint, '/api/v2/user');
    assert.equal(calls.filter(c => c.endpoint === '/api/v2/user').length, 1);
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
    respond({ favorited: false });
    const button = service.mountButton(42);
    body.append(button);
    await tick();
    env.Config.refreshCredentials = async () => { config.apiKey = 'other-key'; };
    assert.equal(await button.onclick(), 'unknown');
    assert.equal(calls.length, 1, '刷新凭据发现切号时不能在新账号上代发 POST');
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
    respond({ favorited: true });
    await service.refresh(42);
    old.resolve(Response.json({ favorited: false }));
    assert.equal(await stale, 'unknown');
    assert.equal(btn.dataset.state, 'favorited');
    profile.href = '/users/8/bar/';
    window.observer.fire([{ target: profile, addedNodes: [], removedNodes: [] }]);
    assert.equal(btn.dataset.state, 'unknown');
    respond({ favorited: true });
    await btn.onclick();
    config.apiKey = 'different-key';
    assert.equal(service.getState(42), 'unknown');
    config.apiKey = doc.cookie = '';
    delete data.user;
    profile.href = '/login/';
    window.dispatchEvent(new Event('focus'));
    assert.ok(btn.disabled);
    assert.equal(await service.refresh(42), 'unknown');
    assert.equal(calls.length, 4);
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

for (const desktop of [true, false]) {
    const { $, body, env, modal, login, respond, calls, window, storage } = fixture('/');
    login();
    env.supportsPopupPreview = () => desktop;
    const actions = [];
    if (!desktop) {
        env.ReadingLibraryUI = { async toggleReadLater(id, summary) { actions.push([id, summary.title]); return true; } };
        env.GalleryBlocklist = { async block(id, title) { actions.push([id, title]); return true; } };
    } else {
        storage.set('nh_reading_library_v1', JSON.stringify({ entries: {
            55: { galleryId: '55', readLater: true, readLaterAt: 1 }
        } }));
    }
    const card = gallery('55'), controller = new AbortController();
    body.append(card);
    modal.mount(card, card.querySelector('a.cover'), '55', controller.signal);
    assert.equal(calls.length, 0);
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
    assert.deepEqual(calls.map(c => c.method), ['GET', 'DELETE']);
    console.log('[PASS] ' + (desktop ? '桌面顶栏与独立阅读库' : '手机底栏与屏蔽操作') + '，灯箱内提示和关闭退订');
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
    $('.nh-explore-start').click();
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
    assert.ok(!name.click().prevented && !tag.click(true).prevented);
    assert.equal(author.href, '/artists/foo-bar/');
    assert.equal(author.dataset.nhPick, undefined);
    console.log('[PASS] 新旧标签、三态、Shift 排除、原文与引号/反斜线、清空及退出后原生跳转');

    $('.nh-related-read').click();
    $('.nh-related-artist').click();
    heading.textContent = '相似推荐';
    explore.refresh();
    assert.ok(finished.classList.contains('nh-explore-read'));
    assert.ok(!started.classList.contains('nh-explore-read') && !unknown.classList.contains('nh-explore-read'));
    assert.ok(finished.querySelector('.nh-related-badge') && started.querySelector('.nh-related-badge'));
    assert.equal(doc.querySelectorAll('.nh-related-badge').length, 2);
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
