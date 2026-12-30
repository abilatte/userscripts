import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const location = new URL('https://local.invalid/user/settings#profile,blacklist');
const storage = new Map();
for (const name of ['config-foundation', 'dom-utils', 'settings-navbar', 'cdn-utils']) {
    assert.doesNotMatch(fs.readFileSync('src/modules/' + name + '.js', 'utf8'), /\r|[ \t]+$/m, name);
}
console.log('[PASS] 配置、DOM、设置文案与 CDN 模块统一 LF，无行尾空白');
assert.match(fs.readFileSync('nhentai Pro.md','utf8'), /快捷屏蔽.*收藏页.*取消收藏.*主动点击.*修改账号数据/);
const requests = [];
const context = vm.createContext({
    window: { location, innerWidth: 1200, scrollX: 0, scrollY: 0, scrollTo() {}, addEventListener() {} },
    requestAnimationFrame: queueMicrotask,
    location, URL, URLSearchParams, Node: { TEXT_NODE: 3 }, document: { cookie: '' },
    AbortController, setTimeout, clearTimeout, ReadingMode: { isOpen: () => false },
    history: { state: { site: 'kept' }, replaceState: assert.fail },
    GM_getValue: (key, value) => storage.get(key) ?? value,
    GM_setValue: (key, value) => storage.set(key, value),
    fetch: async endpoint => {
        requests.push(endpoint);
        const pathname = new URL(endpoint, location.origin).pathname;
        if (pathname === '/api/v2/blacklist') {
            return { ok: true, json: async () => [{ id: 17, type: 'artist', name: 'A B', slug: 'a-b' }] };
        }
        if (pathname === '/api/v2/user') {
            return { ok: true, json: async () => ({ id: 42 }) };
        }
        return { status: 429, ok: false, headers: new Headers({'Retry-After':'4'}), json: async () => ({ detail: 'slow down' }) };
    }
});
for (const name of ['gm-compat', 'reader-policy', 'config-foundation', 'tag-aliases', 'settings-modal', 'dom-utils', 'detail-blacklist',
    'user-settings-blacklist', 'content-translation', 'gallery-meta-queue-policy', 'gallery-meta', 'infinite-scroll']) {
    const filename = `src/modules/${name}.js`;
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
}
const { Config, filter, translate, scroll } = vm.runInContext(`({
    Config, filter: UserSettingsBlacklistFilter, translate: runContentTranslation, scroll: InfiniteScroll
})`, context);
assert.equal(vm.runInContext('DEFAULT_CONFIG.readingModeAutoEnter', context), false);
for (const value of [undefined, true, false, 'false', 'true', 1, null, {}]) {
    storage.set('user_settings', JSON.stringify({ enableReadingMode: true, readingModeAutoEnter: value }));
    Config.load();
    assert.equal(Config.get('readingModeAutoEnter'), value === true);
}
console.log('[PASS] 自动进入卷轴阅读默认关闭，旧配置和非布尔值均不启用');
for (const [raw, mode] of [
    [{}, 'click'],
    [{ enableHoverPreview: false, enablePopupHoverPreview: true }, 'off'],
    [{ enableHoverPreview: true }, 'inline'],
    [{ enablePopupHoverPreview: true }, 'hover'],
    [{ previewMode: 'hover', enableHoverPreview: false }, 'hover'],
    [{ previewMode: 'unknown', enablePopupHoverPreview: false }, 'inline']
]) {
    storage.set('user_settings', JSON.stringify(raw));
    Config.load();
    assert.equal(Config.get('previewMode'), mode);
    assert.equal(Config.get('enableHoverPreview'), ['hover', 'inline'].includes(mode));
    assert.equal(Config.get('enablePopupHoverPreview'), mode === 'hover');
}
for (const value of [undefined, false, 'true', 1, null, true]) {
    assert.equal(Config.normalize({ blocklistBlurCovers: value }).blocklistBlurCovers, value === true);
}
assert.equal(Config.normalize({ popupHoverPreviewWidth: 51 }).popupHoverPreviewImageScalePercent, 150);
assert.equal(Config.normalize({ popupHoverPreviewWidth: 510 }).popupHoverPreviewImageScalePercent, 125);
assert.equal(Config.normalize({ popupHoverPreviewWidth: 510, popupHoverPreviewImageScalePercent: 88 }).popupHoverPreviewImageScalePercent, 88);
Config.set('previewMode', 'click');
Config.setMany({ enableHoverPreview: false, enablePopupHoverPreview: false });
assert.equal(Config.get('previewMode'), 'click');
Config.setMany({ enableHoverPreview: true, enablePopupHoverPreview: true });
assert.equal(Config.get('previewMode'), 'hover');
Config.set('translationMode', 'clean');
assert.equal(Config.get('disableAutoDbUpdate'), true);

const {exportableSettings,pickImportedSettings} = vm.runInContext('({exportableSettings,pickImportedSettings})',context);
for (const [input, expected] of [[undefined,null],[null,null],['',null],[' ',null],[-7,0],[0,0],[15,15],[18,15]]) {
    assert.equal(Config.normalize({readingModePreloadAhead:input}).readingModePreloadAhead,expected);
}
const originalSettings = Config.settings;
for (const [i,background] of ['dark','black','warm','gray'].entries()) {
    const patch = {readingModeAutoEnter:i%2===1,readingModeBackground:background,readingModePreloadAhead:[null,0,1,15][i],
        blocklistBlurCovers:i%2===1,readingModeImageConcurrency:[0,1,4,6][i],readingModeShowCornerPage:i%2===1,readingModeScrollStepPercent:40+i*20};
    Config.setMany({...patch,apiKey:'test-only'});
    const backup=JSON.parse(JSON.stringify(exportableSettings()));
    assert.ok(!('apiKey' in backup));
    Config.setMany({readingModeAutoEnter:i%2===0,readingModePreloadAhead:7,readingModeBackground:'dark',readingModeImageConcurrency:2,
        blocklistBlurCovers:i%2===0,readingModeShowCornerPage:false,readingModeScrollStepPercent:90});
    Config.setMany(pickImportedSettings(backup));
    Config.load();
    for (const [key,value] of Object.entries(patch)) assert.equal(Config.get(key),value);
}
assert.ok(!('readingModePreloadAhead' in pickImportedSettings({readingModePreloadAhead:''})));
Config.setMany(pickImportedSettings({readingModePreloadAhead:99,readingModeImageConcurrency:-1,readingModeScrollStepPercent:41}));
assert.deepEqual([Config.get('readingModePreloadAhead'),Config.get('readingModeImageConcurrency'),Config.get('readingModeScrollStepPercent')],[15,0,40]);
Config.setMany(pickImportedSettings({ settingsLanguage: 'zh-CN', apiKey: 'ignored' }));
Config.load();
assert.equal(Config.get('settingsLanguage'), 'zh');
assert.equal(Config.get('apiKey'), 'test-only');
assert.equal(Config.normalize({ settingsLanguage: 'constructor' }).settingsLanguage, 'zh');
// 无布局 DOM 只提供弹窗初始化和按钮事件所需节点，直接运行生产代码。
{
    const nodes = new Map();
    const node = id => {
        if (!nodes.has(id)) nodes.set(id, {
            dataset: {}, classList: { add() {}, remove() {} }, focus() {}, addEventListener() {}, remove() {},
            querySelector: node, querySelectorAll: () => []
        });
        return nodes.get(id);
    };
    const doc = context.document;
    const fetch = context.fetch;
    context.document = {
        cookie: '', documentElement: node('html'), body: { appendChild() {} }, addEventListener() {}, removeEventListener() {},
        createElement: node, getElementById: id => id === 'nh-settings-overlay' ? null : node(id)
    };
    context.fetch = async () => ({ ok: true, json: async () => ({ id: 1 }) });
    vm.runInContext(fs.readFileSync('src/modules/settings-navbar.js', 'utf8'), context);
    const {zh, en} = vm.runInContext('SettingsUIDict', context);
    assert.deepEqual(Object.keys(zh).sort(),Object.keys(en).sort());
    assert.equal(zh.reading_mode_auto_enter, '进入本子页面自动开启卷轴阅读');
    assert.equal(en.reading_mode_auto_enter, 'Auto-open scroll reader on gallery pages');
    assert.equal(zh.reading_mode_auto_enter_desc, '打开作品详情页时自动进入卷轴阅读；关闭后留在详情页查看标签与评论');
    assert.equal(en.reading_mode_auto_enter_desc, 'Automatically launch scroll reader on gallery detail pages; closing it returns you to the detail page');
    for (const key of Object.keys(zh)) {
        assert.ok(zh[key].trim() && en[key].trim(), key);
        assert.deepEqual(zh[key].match(/{\w+}/g)?.sort(), en[key].match(/{\w+}/g)?.sort(), key);
    }
    console.log('[PASS] SettingsUIDict 中英文对等，共 ' + Object.keys(zh).length + ' 个键');
    vm.runInContext('showSettingsModal()', context);
    const html = node('div').innerHTML;
    assert.match(html, /设置/);
    assert.match(html, /id="cfg-page-btn" checked disabled/);
    assert.ok(html.includes(zh.desc_btn_forced_no_menu));
    const autoEnter = html.indexOf('id="cfg-reading-mode-auto-enter"');
    assert.ok(html.indexOf('id="cfg-reading-mode"') < autoEnter && autoEnter < html.indexOf('id="cfg-reading-mode-background"'));
    assert.match(html, /id="cfg-auto-db-update" (?!checked)/);
    const credentials = storage.get('nh_api_credentials_v1');
    const input = node('cfg-api-key');
    input.value = 'temporary';
    await node('nh-api-key-test').onclick();
    assert.equal(node('cfg-api-key-test-state').textContent, '测试成功');
    assert.equal(storage.get('nh_api_credentials_v1'), credentials);
    assert.equal(Config.get('apiKeyTestStatus'), '');
    input.value = '';
    await node('nh-api-key-test').onclick();
    assert.equal(storage.get('nh_api_credentials_v1'), credentials);
    assert.equal(Config.get('apiKeyTestStatus'), 'success');
    assert.ok(Config.get('apiKeyTestedAt') > 0);
    const errors = [];
    const toast = context.showToast;
    context.showToast = (_, options) => errors.push(options.type);
    storage.set = () => { throw Error('quota'); };
    location.reload = assert.fail;
    await node('nh-api-key-clear').onclick();
    assert.equal(Config.get('apiKey'), 'test-only');
    input.value = 'replacement';
    await node('nh-api-key-save').onclick();
    assert.equal(input.value, 'replacement');
    assert.equal(Config.get('apiKey'), 'test-only');
    vm.runInContext(fs.readFileSync('src/modules/reader-progress.js', 'utf8'), context);
    const file = node('nh-settings-import-file');
    file.files = [{ text: async () => JSON.stringify({ app: 'nhentai-pro', settings: { settingsLanguage: 'en' } }) }];
    await file.onchange();
    const reset = node('nh-settings-reset');
    reset.onclick();
    await reset.onclick();
    assert.deepEqual(errors, Array(4).fill('error'));
    delete storage.set;
    context.GalleryMetaStore = { clear: async () => false };
    file.files = [{ text: async () => JSON.stringify({ app: 'nhentai-pro', settings: { enableMetaPersistentCache:false } }) }];
    await file.onchange();
    assert.equal(errors.length,5);
    node('nh-settings-cancel').onclick();
    assert.equal(vm.runInContext('OverlayScrollLock.isLocked()', context), false);
    delete context.GalleryMetaStore;
    Config.load();
    const original = storage.get('user_settings');
    vm.runInContext('showSettingsModal()',context);
    node('nh-lang-switch').onclick();
    assert.match(node('div').innerHTML,/nHentai Pro Settings/);
    node('nh-settings-cancel').onclick();
    assert.equal(Config.get('settingsLanguage'),'zh');
    assert.equal(storage.get('user_settings'),original);
    vm.runInContext('showSettingsModal()',context);
    node('nh-lang-switch').onclick();
    node('cfg-auto-db-update').checked=true;
    let reloads=0;
    location.reload=()=>reloads++;
    let closed=0, attempts=0;
    node('div').remove=()=>closed++;
    storage.set=(key,value)=>{
        if (key==='user_settings' && ++attempts===1) throw Error('quota');
        return Map.prototype.set.call(storage,key,value);
    };
    const save=node('nh-settings-save');
    await save.onclick();
    assert.equal(errors.length,6);
    assert.equal(errors.at(-1),'error');
    assert.equal(storage.get('user_settings'),original);
    assert.equal(Config.baseline.settingsLanguage,'zh');
    assert.ok(Config.dirty.has('settingsLanguage') && Config.dirty.has('disableAutoDbUpdate'));
    assert.equal(Config.get('settingsLanguage'),'en');
    assert.equal(closed,0);
    assert.equal(reloads,0);
    assert.equal(save.disabled,false);
    await node('nh-settings-save').onclick();
    delete storage.set;
    assert.equal(attempts,2);
    assert.equal(closed,1);
    assert.equal(Config.dirty.size,0);
    assert.equal(Config.baseline.settingsLanguage,'en');
    console.log('[PASS] 设置落盘失败保留弹窗、原基线和待保存字段，同值重试成功才关闭');
    assert.equal(reloads,1);
    const saved=JSON.parse(storage.get('user_settings'));
    assert.equal(saved.settingsLanguage,'en');
    assert.equal(saved.disableAutoDbUpdate,false);
    console.log('[PASS] 界面语言草稿取消、保存刷新、词库后台更新反向绑定、缓存清除失败提示');
    // 按实际渲染的表单初始化控件，确保重试时表单与已提交值确实相同。
    const openSettings = (scope = context) => {
        vm.runInContext('showSettingsModal()',scope);
        const markup = node('div').innerHTML;
        const quickTags = [];
        for (const [input] of markup.matchAll(/<input\b[^>]*>/g)) {
            const id = input.match(/\bid="([^"]+)"/)?.[1];
            const checked = /\bchecked\b/.test(input);
            const value = input.match(/\bvalue="([^"]*)"/)?.[1] ?? '';
            const qtKey = input.match(/data-qt-key="([^"]+)"/)?.[1];
            if (qtKey) quickTags.push({dataset:{qtKey},checked});
            if (id) Object.assign(node(id),{checked,value});
            if (checked && input.includes('nh-preview-mode')) node(':checked').value=value;
        }
        for (const [,id,options] of markup.matchAll(/<select[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
            node(id).value=options.match(/<option value="([^"]*)" selected/)?.[1];
        }
        node('div').querySelectorAll = selector => selector==='input[data-qt-key]' ? quickTags : [];
        return markup;
    };
    const before = storage.get('user_settings');
    storage.set('user_settings',JSON.stringify({settingsLanguage:'zh',enableMetaPersistentCache:true}));
    Config.load();
    openSettings();
    node('nh-lang-switch').onclick();
    storage.set=()=>{throw Error('quota');};
    await save.onclick();
    delete storage.set;
    assert.ok(Config.dirty.has('settingsLanguage'));
    assert.equal(Config.get('settingsLanguage'),'en');
    assert.ok(await Config.set('readingModeImageGap',21));
    node('nh-settings-cancel').onclick();
    assert.equal(Config.get('settingsLanguage'),'zh');
    assert.equal(Config.get('readingModeImageGap'),21);
    assert.equal(Config.dirty.size,0);
    assert.match(openSettings(),/nHentai Pro 设置/);
    node('cfg-auto-db-update').checked=true;
    await save.onclick();
    assert.deepEqual(JSON.parse(storage.get('user_settings')),{
        settingsLanguage:'zh', enableMetaPersistentCache:true, readingModeImageGap:21, disableAutoDbUpdate:false
    });
    console.log('[PASS] 拒写后取消回滚语言草稿，重开保存其他开关保留已提交阅读器设置');

    let clears=0, writes=0;
    context.GalleryMetaStore={clear:async()=>++clears===2};
    storage.set=(key,value)=>{
        if (key==='user_settings') writes++;
        return Map.prototype.set.call(storage,key,value);
    };
    openSettings();
    const initialClosed = closed, initialErrors=errors.length;
    node('cfg-meta-cache').checked=false;
    await save.onclick();
    assert.equal(clears,1);
    assert.equal(writes,1);
    assert.equal(closed,initialClosed);
    assert.equal(errors.length,initialErrors+1);
    assert.equal(Config.committedSettings.enableMetaPersistentCache,false);
    assert.equal(Config.dirty.size,0);
    await save.onclick();
    assert.equal(clears,2);
    assert.equal(writes,1);
    assert.equal(closed,initialClosed+1);
    assert.equal(reloads,1);
    console.log('[PASS] 禁用缓存已落盘但清理失败，原值重试仅重新清理、成功才关闭');
    delete storage.set;
    {
        const writing = Promise.withResolvers(), release = Promise.withResolvers();
        const cleaning = Promise.withResolvers(), finish = Promise.withResolvers();
        let keydown;
        const disk = new Map([['user_settings', JSON.stringify({enableMetaPersistentCache:true})],
            ['nh_reading_mode_layout_preset_v2',true]]);
        const scope = vm.createContext({
            window: context.window, location, setTimeout, clearTimeout, AbortController, requestAnimationFrame: queueMicrotask,
            document: {...context.document, addEventListener(type, fn) {
                if (type === 'keydown') keydown = fn;
            }},
            GalleryMetaStore: { clear() { cleaning.resolve(); return finish.promise; } },
            GM: {
                getValue: async key => disk.get(key),
                async setValue(key, value) {
                    writing.resolve();
                    await release.promise;
                    disk.set(key,value);
                }
            }
        });
        for (const name of ['gm-compat','reader-policy','config-foundation','tag-aliases','settings-modal','settings-navbar','dom-utils','preview-modal']) {
            vm.runInContext(fs.readFileSync('src/modules/'+name+'.js','utf8'), scope);
        }
        const {GMCompat, Config: config} = vm.runInContext('({GMCompat,Config})',scope);
        await GMCompat.init();
        config.load();
        openSettings(scope);
        const cancel = node('nh-settings-cancel'), lang = node('nh-lang-switch'), overlay = node('div');
        const editor = node('nh-tag-aliases-input'), aliasSave = node('nh-tag-alias-save');
        const discard = node('nh-tag-alias-discard');
        const controls = [save, cancel, lang, editor, aliasSave, discard];
        const count = closed;
        node('cfg-meta-cache').checked = false;
        const saving = save.onclick();
        const tryClose = () => {
            cancel.onclick();
            keydown({key:'Escape',target:overlay,preventDefault() {}});
            overlay.onclick({target:overlay});
            lang.onclick();
            assert.equal(closed,count);
            assert.ok(controls.every(control => control.disabled));
            assert.equal(config.get('enableMetaPersistentCache'),false);
        };
        await writing.promise;
        tryClose();
        release.resolve();
        await cleaning.promise;
        tryClose();
        finish.resolve(true);
        await saving;
        assert.equal(closed,count+1);
        assert.ok(controls.every(control => !control.disabled));
        assert.equal(JSON.parse(disk.get('user_settings')).enableMetaPersistentCache,false);
        assert.equal(config.baseline.enableMetaPersistentCache,false);
        assert.equal(config.get('enableMetaPersistentCache'),false);
        console.log('[PASS] GM 写入与缓存清理期间锁定关闭和语言切换，完成后三处状态一致');

        const aliases = Promise.withResolvers(), delayed = Promise.withResolvers();
        const started = Promise.withResolvers();
        const originalWrite = scope.GM.setValue;
        scope.GM.getValue = async key => {
            if (key === 'nh_tag_aliases_v1') await aliases.promise;
            return disk.get(key);
        };
        scope.GM.setValue = async (key, value) => {
            if (key !== 'user_settings') return originalWrite(key, value);
            started.resolve();
            await delayed.promise;
            throw Error('quota');
        };
        const failures = [];
        scope.showToast = msg => failures.push(msg);
        openSettings(scope);
        node('cfg-trans').checked = !config.get('enableTranslation');
        const pending = save.onclick();
        await started.promise;
        assert.ok(controls.every(control => control.disabled));
        aliases.resolve();
        await new Promise(setImmediate);
        assert.ok(controls.every(control => control.disabled), '别名首读完成不能提前解除保存锁');
        delayed.resolve();
        await pending;
        assert.equal(failures.length, 1);
        assert.ok(controls.every(control => !control.disabled));
        assert.equal(closed, count + 1);
        console.log('[PASS] GM4 拒写前别名输入、保存和放弃均锁定，首读不提前解锁，失败后恢复编辑');

        scope.GM.setValue = originalWrite;
        const beforeReload = reloads;
        const retry = save.onclick();
        assert.ok(controls.every(control => control.disabled));
        // 模拟已经排队的最后一次输入，不依赖 input 事件更新 session.aliasDraft。
        editor.value = 'late = 迟到的编辑';
        await retry;
        assert.equal(closed, count + 1);
        assert.equal(reloads, beforeReload);
        assert.equal(editor.value, 'late = 迟到的编辑');
        assert.ok(!discard.hidden && !aliasSave.disabled && !editor.disabled);
        assert.equal(node('nh-tag-alias-message').dataset.state, 'pending');
        discard.onclick();
        await save.onclick();
        assert.equal(closed, count + 2);
        assert.equal(reloads, beforeReload + 1, '解决别名草稿后保留原本需要的刷新');
        console.log('[PASS] 关闭和刷新前再次检查当前别名文本，迟到输入不丢失，处理草稿后再刷新');
    }
    {
        const lock = vm.runInContext('OverlayScrollLock', context);
        const pending = new Set(['preview', 'library']);
        const close = owner => () => {
            assert.ok(pending.delete(owner));
            lock.release(owner);
        };
        let keydown;
        const panel = node('div'), beforeClose = closed;
        const reader = { id: 'nh-reading-overlay', appendChild(el) {
            assert.equal(el, panel);
            assert.equal(pending.size, 0);
        }};
        lock.acquire('reader');
        for (const owner of pending) lock.acquire(owner);
        Object.assign(context, {
            PreviewModal: { close: close('preview') }, ReadingLibraryUI: { close: close('library') },
            trapModalTab() {}
        });
        context.document.fullscreenElement = reader;
        context.document.addEventListener = (type, fn) => { if (type === 'keydown') keydown = fn; };
        openSettings();
        assert.equal(pending.size, 0);
        for (const props of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true },
            { defaultPrevented: true }, { isComposing: true }, { keyCode: 229 }]) {
            keydown({ key: 'Escape', target: panel, preventDefault: assert.fail, stopImmediatePropagation: assert.fail, ...props });
            assert.equal(closed, beforeClose);
        }
        console.log('[PASS] 设置面板忽略带修饰键、输入法和已被处理的 Esc');
        let prevented = false;
        keydown({key:'Escape', target:panel, preventDefault() { prevented = true; }});
        assert.ok(prevented && lock.isLocked());
        assert.equal(closed, beforeClose + 1);
        lock.release('reader');
        assert.equal(lock.isLocked(), false);
        delete context.document.fullscreenElement;
        for (const key of ['PreviewModal','ReadingLibraryUI','trapModalTab']) delete context[key];
        console.log('[PASS] 设置先收起灯箱和阅读中心，全屏阅读器保留，Esc 只释放设置锁');
    }
    {
        // 不让阅读器或另一个窗口的锁掩盖旧窗口释放与设置接管之间的间隙。
        const lock = vm.runInContext('OverlayScrollLock', context);
        const html = context.document.documentElement, previous = html.classList;
        const classes = new Set(), transitions = [];
        html.classList = {
            add(name) {
                if (name === 'nh-scroll-locked' && !classes.has(name)) transitions.push('lock');
                classes.add(name);
            },
            remove(name) {
                if (classes.delete(name) && name === 'nh-scroll-locked') transitions.push('unlock');
            }
        };
        for (const [owner, module, method] of [
            ['preview','PreviewModal','close'], ['library','ReadingLibraryUI','close'],
            ['shortcuts','ShortcutsHelp','close']
        ]) {
            transitions.length = 0;
            lock.acquire(owner);
            let closed = false;
            context[module] = { isOpen: () => !closed, [method]() {
                lock.release(owner);
                closed = true;
                assert.ok(lock.isLocked() && classes.has('nh-scroll-locked'), owner);
            }};
            openSettings();
            assert.ok(closed);
            assert.deepEqual(transitions, ['lock']);
            node('nh-settings-cancel').onclick();
            assert.deepEqual(transitions, ['lock', 'unlock']);
            assert.ok(!lock.isLocked());
            delete context[module];
        }
        context.PreviewModal = { close() { throw Error('close failed'); } };
        assert.throws(() => openSettings(), /close failed/);
        assert.ok(!lock.isLocked() && !classes.has('nh-scroll-locked'));
        delete context.PreviewModal;
        console.log('[PASS] 从灯箱、阅读中心或快捷键总览接管时滚动锁连续，关闭异常不泄漏设置锁');

        transitions.length = 0;
        openSettings();
        assert.deepEqual(transitions, ['lock']);
        for (const english of [true, false]) {
            node('nh-lang-switch').onclick();
            assert.equal(node('div').innerHTML.includes('nHentai Pro Settings'), english);
            assert.deepEqual(transitions, ['lock']);
            assert.ok(lock.isLocked() && classes.has('nh-scroll-locked'));
        }
        node('nh-settings-cancel').onclick();
        assert.deepEqual(transitions, ['lock', 'unlock']);
        assert.ok(!lock.isLocked());

        // 覆盖生成模板前、挂载时和绑定监听器后的失败。
        for (const [target, method] of [
            [context.document, 'createElement'], [context.document.body, 'appendChild'], [node('#nh-settings-modal'), 'focus']
        ]) {
            transitions.length = 0;
            openSettings();
            const previousMethod = target[method];
            target[method] = () => { throw Error('rebuild failed'); };
            assert.throws(() => node('nh-lang-switch').onclick(), /rebuild failed/);
            target[method] = previousMethod;
            assert.deepEqual(transitions, ['lock', 'unlock']);
            assert.ok(!lock.isLocked() && !classes.has('nh-settings-open'));
        }
        html.classList = previous;
        console.log('[PASS] 设置单独打开、中英文往返重建、关闭全程只锁定和解锁各一次，重建异常释放锁');
    }
    {
        const key = 'nh_tag_aliases_v1';
        const disk = new Map([[key, '{"first":"已存在"}']]);
        const initialRead = Promise.withResolvers();
        const page = vm.createContext({
            window: context.window, document: context.document, location, setTimeout, clearTimeout,
            AbortController, requestAnimationFrame: queueMicrotask,
            GM: {
                async getValue(name) {
                    if (name === key) await initialRead.promise;
                    return disk.get(name);
                },
                async setValue(name, value) { disk.set(name, value); }
            }
        });
        for (const name of ['gm-compat','reader-policy','config-foundation','dom-utils','settings-navbar','tag-aliases','settings-modal']) {
            vm.runInContext(fs.readFileSync('src/modules/' + name + '.js','utf8'), page);
        }
        const editor = node('nh-tag-aliases-input'), submit = node('nh-tag-alias-save');
        const discard = node('nh-tag-alias-discard');
        const focused = [];
        for (const control of [submit, discard]) control.focus = () => focused.push(control);
        const settings = vm.runInContext('SettingsModal', page);
        const edit = text => { editor.value = text; editor.oninput(); };
        await vm.runInContext('GMCompat.init()', page);
        vm.runInContext('Config.load()', page);
        const loading = vm.runInContext('TagAliases.init()', page);
        openSettings(page);
        assert.equal(editor.value, '');
        assert.ok(submit.disabled);
        edit('new = 草稿');
        await node('nh-settings-save').onclick();
        assert.ok(settings.isOpen() && !discard.hidden && focused.at(-1) === discard);
        assert.equal(node('nh-tag-alias-message').dataset.state, 'pending');
        assert.equal(disk.get(key), '{"first":"已存在"}');
        initialRead.resolve();
        await loading;
        await new Promise(setImmediate);
        assert.ok(!submit.disabled);
        assert.equal(editor.value, 'new = 草稿');
        await submit.onclick();
        assert.deepEqual(JSON.parse(disk.get(key)), { first: '已存在', new: '草稿' });
        assert.equal(editor.value, 'first = 已存在\nnew = 草稿');
        // 第二次编辑以第一次合并回填的内容为基线，切换语言也不能换掉基线。
        edit('new = 已修改');
        disk.set(key, '{"first":"已存在","new":"草稿","remote":"另一页"}');
        node('nh-lang-switch').onclick();
        await new Promise(setImmediate);
        assert.equal(editor.value, 'new = 已修改');
        await node('nh-settings-save').onclick();
        assert.ok(settings.isOpen() && focused.at(-1) === submit && !discard.hidden);
        assert.equal(editor.value, 'new = 已修改');
        assert.equal(JSON.parse(disk.get(key)).new, '草稿');
        await submit.onclick();
        assert.deepEqual(JSON.parse(disk.get(key)), { new: '已修改', remote: '另一页' });
        assert.equal(editor.value, 'new = 已修改\nremote = 另一页');
        edit('');
        await node('nh-settings-save').onclick();
        assert.ok(settings.isOpen() && !discard.hidden);
        discard.onclick();
        assert.ok(discard.hidden);
        assert.equal(editor.value, 'new = 已修改\nremote = 另一页');
        assert.equal(JSON.parse(disk.get(key)).new, '已修改');
        console.log('[PASS] 别名首读、语言切换和清空草稿均拦截整体保存，单独保存或放弃后解除');
        node('nh-settings-cancel').onclick();
        disk.set(key, '{"another":"重新打开"}');
        openSettings(page);
        await new Promise(setImmediate);
        assert.equal(editor.value, 'another = 重新打开');
        node('nh-settings-cancel').onclick();
        console.log('[PASS] GM4 首读前编辑、合并回填、语言重建保留别名基线，重新打开刷新未编辑表单');
    }
    for (const sync of [true, false]) {
        // 走真实的导出按钮、下载 Blob 和文件导入事件。GM4 首次预读不含扩展数据。
        const progress = 'nh_reading_mode_progress_v1', library = 'nh_reading_library_v1';
        const blocks = 'nh_blocked_galleries_v1', tags = 'nh_preferred_tags_v1';
        const searches = 'nh_saved_searches_v1', covers = 'nh_library_hide_covers_v1';
        const bookmarks = 'nh_page_bookmarks_v1', aliases = 'nh_tag_aliases_v1';
        const secret = 'fixture-key-only', key = 'nh_api_credentials_v1';
        const credentials = JSON.stringify({apiKey:secret, updatedAt:10});
        const entry = query => ({name:query, raw:query, query});
        const disk = new Map([
            [key, credentials], ['user_settings', JSON.stringify({legacy:{apiKey:secret}})],
            ['nh_reading_mode_layout_preset_v2',true], [covers,true],
            [progress, JSON.stringify({1:{page:4, updatedAt:4}, 2:{page:3, updatedAt:8}})],
            [bookmarks, JSON.stringify({1:{pages:[3,5], updatedAt:9}, 2:{deletedAt:8}, 3:{pages:[7], updatedAt:4}})],
            [aliases, JSON.stringify({'artist:hanput':'汉普特', 'sole female':'单女主'})],
            [library, JSON.stringify({paused:true, entries:{
                1:{galleryId:'1', title:'old', lastOpenedAt:5, readLater:true, readLaterAt:12, apiKey:secret}
            }})],
            [blocks, JSON.stringify({
                1:{id:'1', title:'old', blockedAt:3, cover:'https://t2.nhentai.net/galleries/1/cover.jpg?sig=' + secret + '#x'},
                2:{id:'2', blockedAt:2, cover:'https://example.invalid/not-trusted.jpg'}
            })],
            [tags, JSON.stringify(['Blue', 'night'])],
            [searches, JSON.stringify([{...entry('a'),apiKey:secret}, entry('b'), entry('c')])]
        ]);
        let exported, reloadCount = 0, denied, unavailable;
        const errors = [];
        const getValue = k => { if (k === unavailable) throw Error('read'); return disk.get(k); };
        const setValue = (k,v) => { if (k === denied) throw Error('quota'); disk.set(k,v); };
        const page = vm.createContext({
            window: context.window, location: {href:location.href, origin:location.origin, reload() { reloadCount++; }},
            document: {...context.document, querySelectorAll:()=>[]}, getCurrentGalleryIdFromLocation:()=>null,
            setTimeout, clearTimeout, AbortController, requestAnimationFrame:queueMicrotask, Blob,
            URL:class extends URL {
                static createObjectURL(blob) { exported = blob; return 'blob:backup'; }
                static revokeObjectURL() {}
            },
            ...(sync ? {GM_getValue:getValue, GM_setValue:setValue}
                : {GM:{getValue:async k=>getValue(k), setValue:async (k,v)=>setValue(k,v)}})
        });
        for (const name of ['gm-compat','reader-policy','config-foundation','dom-utils','cdn-utils','settings-navbar',
            'tag-aliases','settings-modal','search-ui','gallery-runtime-bridge','reader-progress','page-bookmarks','gallery-blocklist']) {
            vm.runInContext(fs.readFileSync('src/modules/' + name + '.js','utf8'), page);
        }
        page.showToast = text => errors.push(text);
        const {gm, config} = vm.runInContext('({gm:GMCompat, config:Config})',page);
        await gm.init();
        config.load();
        assert.equal(config.get('apiKey'),secret);
        openSettings(page);
        node('a').click = () => {};
        const download = node('nh-settings-export');
        // A 已打开表单且有草稿。B 共享存储，独立的 GM4 缓存，不派发跨窗口通知。
        const other = vm.createContext({
            window: context.window, setTimeout, clearTimeout,
            GM_getValue: page.GM_getValue, GM_setValue: page.GM_setValue, GM: page.GM
        });
        for (const name of ['gm-compat','reader-policy','config-foundation']) {
            vm.runInContext(fs.readFileSync('src/modules/' + name + '.js', 'utf8'), other);
        }
        const remote = vm.runInContext('Config', other);
        await vm.runInContext('GMCompat.init()', other);
        remote.load();
        node('cfg-reading-mode-background').value = 'warm';
        const localSettings = config.snapshot(), baseline = config.baseline;
        assert.ok(await remote.setMany({previewMode:'hover', readingModeBackground:'gray', blocklistBlurCovers:true}));
        assert.equal(config.get('previewMode'), 'click');
        await download.onclick();
        const text = await exported.text();
        assert.ok(!text.includes(secret) && !text.includes('apiKey'));
        const backup = JSON.parse(text);
        assert.equal(backup.settings.previewMode, 'hover');
        assert.equal(backup.settings.readingModeBackground, 'gray');
        assert.equal(node('cfg-reading-mode-background').value, 'warm');
        assert.equal(config.get('blocklistBlurCovers'), true, '独立开关同步最新值');
        assert.deepEqual({ ...config.snapshot() }, { ...localSettings, blocklistBlurCovers: true });
        assert.equal(config.baseline, baseline);
        assert.equal(config.baseline.blocklistBlurCovers, true);
        console.log('[PASS] 窗口 B 保存后窗口 A 直接导出最新 user_settings，保留本地草稿和基线 / ' + (sync ? '同步 GM' : 'GM4'));
        assert.equal(backup.readingLibrary.paused, true);
        assert.equal(backup.readingLibrary.entries[0].title, 'old');
        assert.equal(backup.blockedGalleries['2'].blockedAt, 2);
        assert.equal(backup.settings.blocklistBlurCovers, true);
        assert.equal(backup.blockedGalleries[1].cover, 'https://t2.nhentai.net/galleries/1/cover.jpg');
        assert.ok(!Object.hasOwn(backup.blockedGalleries[2], 'cover'));
        assert.deepEqual(backup.preferredTags,['blue','night']);
        assert.deepEqual(backup.savedSearches,['a','b','c'].map(entry));
        assert.deepEqual(backup.pageBookmarks, {1:{pages:[3,5], updatedAt:9}, 3:{pages:[7], updatedAt:4}});
        assert.deepEqual(backup.tagAliases, {'artist:hanput':'汉普特', 'sole female':'单女主'});
        assert.equal(backup.libraryHideCovers,true);
        const upload = async data => {
            file.files = [{text:async () => JSON.stringify(data)}];
            await file.onchange();
        };
        const read = k => JSON.parse(disk.get(k));
        disk.set(progress, JSON.stringify({1:{page:8,updatedAt:5}}));
        disk.set(bookmarks, JSON.stringify({1:{pages:[2,3],updatedAt:8}, 3:{deletedAt:6}}));
        disk.set(aliases, JSON.stringify({'artist:hanput':'本地', sky:'天空'}));
        disk.set(library, JSON.stringify({entries:{1:{galleryId:'1',title:'new',lastOpenedAt:8,readLaterAt:9}}}));
        disk.set(blocks, JSON.stringify({1:{id:'1',title:'new',blockedAt:7}}));
        disk.set(tags, JSON.stringify(['local','BLUE']));
        const local = [{...entry('a'),name:'local'}, ...Array.from({length:28}, (_,i)=>entry(String(i)))];
        disk.set(searches, JSON.stringify(local));
        disk.set(covers,false);
        backup.settings.apiKey = 'ignored';
        backup.blockedGalleries[2].cover = 'javascript:alert(1)';
        backup.blockedGalleries[3] = { id:'3', blockedAt:3, cover:'/assets/3.jpg?signature=x#hash' };
        assert.ok(await remote.setMany({blocklistBlurCovers:false}));
        await upload(backup);
        assert.equal(reloadCount,1);
        assert.equal(read(progress)[1].page,8);
        assert.equal(read(progress)[2].page,3);
        assert.deepEqual(read(bookmarks), {1:{pages:[2,3,5],updatedAt:9}, 3:{deletedAt:6}});
        assert.deepEqual(read(aliases), {'artist:hanput':'本地', sky:'天空', 'sole female':'单女主'});
        assert.equal(read(library).entries[1].title,'new');
        assert.ok(read(library).entries[1].readLater && read(library).paused);
        assert.equal(read(blocks)[1].title,'new');
        assert.equal(read(blocks)[2].id,'2');
        assert.equal(read('user_settings').blocklistBlurCovers, true);
        assert.equal(read(blocks)[1].cover, backup.blockedGalleries[1].cover, '旧记录只能补封面');
        assert.ok(!Object.hasOwn(read(blocks)[2], 'cover'));
        assert.equal(read(blocks)[3].cover, location.origin + '/assets/3.jpg');
        console.log('[PASS] 模糊开关与封面备份往返，移除签名、片段和不可信 URL / ' + (sync ? '同步 GM' : 'GM4'));
        assert.deepEqual(read(tags),['local','blue','night']);
        assert.deepEqual(read(searches),[...local,entry('b')]);
        assert.equal(disk.get(covers),true);
        assert.equal(disk.get(key),credentials);
        const extra = [library,blocks,tags,searches,covers,bookmarks,aliases];
        const values = extra.map(k=>disk.get(k));
        const legacy = {app:'nhentai-pro',settings:{enableHoverPreview:true},readingProgress:{3:{page:'2'}}};
        await upload(legacy);
        assert.equal(reloadCount,2);
        assert.equal(read(progress)[3].page,2);
        assert.equal(config.get('previewMode'),'inline');
        assert.deepEqual(extra.map(k=>disk.get(k)),values);
        for (const invalid of [{pageBookmarks:[]}, {pageBookmarks:{1:{pages:[0]}}}, {tagAliases:null}, {tagAliases:{sky:3}}]) {
            await upload({app:legacy.app,settings:{previewMode:'off'}, ...invalid});
            assert.equal(node('nh-data-message').dataset.state,'failure');
            assert.equal(config.get('previewMode'),'inline');
            assert.equal(reloadCount,2);
            assert.deepEqual(extra.map(k=>disk.get(k)),values);
        }
        await upload({...legacy,savedSearches:[{query:'missing fields'}]});
        assert.equal(node('nh-data-message').dataset.state,'failure');
        denied = covers;
        await upload({...legacy,libraryHideCovers:false});
        assert.equal(errors.length,1);
        assert.match(node('nh-data-message').textContent,/部分数据未能导入/);
        assert.equal(reloadCount,2);
        assert.equal(disk.get(covers),true);
        denied = undefined;
        await upload({...legacy,libraryHideCovers:false});
        assert.equal(disk.get(covers),false);
        assert.equal(reloadCount,3);
        for (const [field, storeKey, snapshot] of [
            ['pageBookmarks', bookmarks, {4:{pages:[2], updatedAt:12}}],
            ['tagAliases', aliases, {cloud:'云'}]
        ]) {
            const before = disk.get(storeKey);
            denied = storeKey;
            await upload({...legacy, [field]:snapshot});
            assert.equal(reloadCount,3);
            assert.match(node('nh-data-message').textContent,/部分数据未能导入/);
            assert.equal(disk.get(storeKey),before);
        }
        denied = undefined;
        for (unavailable of [tags, 'user_settings', bookmarks, aliases]) {
            exported = null;
            await download.onclick();
            assert.equal(exported,null);
            assert.equal(node('nh-data-message').dataset.state,'failure');
        }
        unavailable = undefined;
        for (const k of [bookmarks, aliases]) {
            const saved = disk.get(k);
            disk.set(k,'{');
            await download.onclick();
            assert.equal(exported,null);
            disk.set(k,saved);
        }
        const originalBookmarks = disk.get(bookmarks);
        disk.set(bookmarks, JSON.stringify({ 1: { pages: 'broken', updatedAt: 1 } }));
        await download.onclick();
        assert.equal(exported, null);
        assert.equal(node('nh-data-message').dataset.state, 'failure');
        disk.set(bookmarks, originalBookmarks);
        disk.set('user_settings', '{');
        await download.onclick();
        assert.equal(exported, null);
        disk.set('user_settings', JSON.stringify({enableHoverPreview:true, readingModePreloadAhead:100}));
        await download.onclick();
        const normalized = JSON.parse(await exported.text()).settings;
        assert.equal(normalized.previewMode, 'inline');
        assert.equal(normalized.readingModePreloadAhead, 15);
        node('nh-settings-cancel').onclick();
        console.log('[PASS] 全量备份排除凭据，合并书签、别名和搜索，兼容旧格式，读写失败不下载或刷新 / ' + (sync ? '同步 GM' : 'GM4'));
    }
    delete context.GalleryMetaStore;
    storage.set('user_settings',before);
    Config.load();
    delete location.reload;
    context.showToast = toast;
    context.document = doc;
    context.fetch = fetch;
    console.log('[PASS] 非法语言导入后打开设置、临时 Key 隔离、四类保存失败提示且不刷新');
}
Config.settings = originalSettings;
Config.save();
assert.equal(JSON.parse(storage.get('user_settings')).previewMode, originalSettings.previewMode);
assert.equal(JSON.parse(storage.get('nh_api_credentials_v1')).apiKey, 'test-only');

context.DB = { data: { tag: {}, artist: { 'a b': '作者甲' } }, findKeyBySlug: () => null };
assert.equal(context.isUserLoggedIn(), false);
context.window.nhentai_data_v1 = {user:{id:42}};
assert.equal(context.isUserLoggedIn(), true);
assert.equal(await filter.loadBlacklistMeta(), true);
assert.deepEqual(requests, [location.origin + '/api/v2/user', location.origin + '/api/v2/blacklist']);
function makeRow(nested) {
    const text = { nodeType: 3, data: 'A B' };
    const label = { dataset: {}, childNodes: [text], get textContent() { return text.data; } };
    const action = { onclick: () => 'native' };
    const chip = nested ? { dataset: {} } : label;
    chip.querySelector = sel => nested && sel.includes('.name') ? label : null;
    const row = {
        action, dataset: {}, querySelector: sel => sel === '.tagchip' ? chip : null,
        classList: { toggle(key, hidden) { assert.equal(key, 'nh-helper-hidden'); row.hidden = hidden; } }
    };
    chip.closest = () => row;
    return { row, chip, text };
}
const rows = [makeRow(true), makeRow(false)];
const section = {
    querySelectorAll(sel) {
        if (sel === '.tag-list .bl-row') return rows.map(item => item.row);
        if (sel === '.bl-row .tagchip') return rows.map(item => item.chip);
        return [];
    },
    querySelector: sel => sel === '.tag-list' ? {} : null
};
translate(section);
translate(section);
for (const { row, text } of rows) {
    assert.equal(text.data, '作者甲');
    assert.equal(row.action.onclick(), 'native');
    assert.equal(filter.resolveChipType(row), 'artist');
}
const legacy = { dataset: {}, querySelector: sel => sel === 'a[href]' ? { getAttribute: () => '/group/test/' } : null };
assert.equal(filter.resolveChipType(legacy), 'group');
assert.equal(filter.getRows({ querySelectorAll: sel => sel === '.tag-list .tag' ? [legacy] : [] })[0], legacy);
assert.equal(filter.resolveChipType({ dataset: { tagId: '17' } }), 'artist');
assert.equal(filter.resolveChipType({ dataset: { slug: 'a-b' } }), 'artist');
const count = {};
filter.ensureFilterBar = () => ({ querySelectorAll: () => [{ dataset: { filterType: 'artist' }, querySelector: () => count }] });
filter.ensureEmptyState = () => ({ classList: { toggle() {} } });
filter.activeType = 'group';
filter.apply(section);
assert.equal(count.textContent, '2');
assert.ok(rows.every(({ row }) => row.hidden));

{
    const originalFetch = context.fetch, originalGetSection = filter.getSection;
    const originalUrl = location.href;
    // 正式站点域名才会在 fetch 前刷新 GM 凭据。下方 fetch 仍只返回离线夹具。
    location.href = 'https://nhentai.net/user/settings';
    const section = { dataset: {}, isConnected: true, querySelectorAll: () => [], querySelector: () => null };
    filter.getSection = () => section;
    const login = id => {
        context.window.nhentai_data_v1 = { user: { id } };
        context.document.cookie = 'access_token=fixture-' + id;
        context.currentPageSession();
    };
    const calls = [];
    let owner, response;
    context.fetch = async (url, init) => {
        const path = new URL(url).pathname;
        calls.push([path, init.method]);
        return path === '/api/v2/user' ? Response.json({ id: owner }) : response;
    };
    const empty = () => {
        assert.equal(section.dataset.nhBlacklistReady, undefined);
        assert.deepEqual([filter.idTypeCache.size, filter.pathTypeCache.size, filter.nameTypeCache.size], [0, 0, 0]);
    };
    login(7);
    empty();
    context.window._n_app = { user: { id: 8 } };
    await filter.init();
    assert.deepEqual(calls, []);
    empty();
    delete context.window._n_app;
    owner = 8;
    await filter.init();
    assert.deepEqual(calls, [['/api/v2/user', 'GET']]);
    empty();
    console.log('[PASS] 设置黑名单页面身份冲突零请求，实际账号错配只查 user，三类缓存和就绪标记均为空');

    login(9);
    owner = 9;
    const refresh = Config.refreshCredentials;
    let refreshes = 0;
    Config.refreshCredentials = async () => { if (++refreshes === 2) login(10); };
    await filter.init();
    Config.refreshCredentials = refresh;
    assert.equal(refreshes, 2);
    assert.deepEqual(calls.splice(0), Array(2).fill(['/api/v2/user', 'GET']));
    empty();

    owner = 10;
    const slow = Promise.withResolvers(), fresh = Promise.withResolvers();
    response = slow.promise;
    const old = filter.init();
    await new Promise(resolve => setImmediate(resolve));
    login(11);
    owner = 11;
    response = fresh.promise;
    const current = filter.init();
    await new Promise(resolve => setImmediate(resolve));
    const pending = filter.pendingLoad;
    assert.ok(pending);
    const pair = [['/api/v2/user', 'GET'], ['/api/v2/blacklist', 'GET']];
    assert.deepEqual(calls, [...pair, ...pair]);
    slow.resolve(Response.json([{ id: 10, type: 'tag', name: 'old', url: '/tag/old/' }]));
    await old;
    assert.equal(filter.pendingLoad, pending, '旧请求不能释放新账号的在途请求');
    empty();
    const duplicate = filter.init();
    fresh.resolve(Response.json([{ id: 11, type: 'artist', name: 'new', url: '/artist/new/' }]));
    await Promise.all([current, duplicate]);
    assert.deepEqual(calls, [...pair, ...pair]);
    assert.deepEqual(Object.fromEntries(filter.idTypeCache), { 11: 'artist' });
    assert.equal(section.dataset.nhBlacklistReady, '1');
    delete context.window.nhentai_data_v1.user;
    context.document.cookie = '';
    context.currentPageSession();
    empty();
    await filter.init();
    assert.equal(calls.length, 4);
    empty();
    context.fetch = originalFetch;
    filter.getSection = originalGetSection;
    location.href = originalUrl;
    context.window.nhentai_data_v1 = { user: { id: 42 } };
    console.log('[PASS] 设置黑名单发送前和响应后均隔离切号，旧结果不覆盖新单飞，登出清空三类缓存及就绪标记');
}

const gridParent = {};
context.document.getElementById = id => id !== 'content' ? null : ({
    querySelector: sel => sel === ':scope > div.container > .gallery-grid' ? { parentElement: gridParent } : null
});
assert.equal(scroll.getContentRoot(), gridParent);
assert.equal(await scroll.fetchNextPageViaApi('/users/123/favorites?page=2'), null);
assert.equal(await scroll.fetchNextPageViaApi('/user/favorites/other?page=2'), null);
scroll.nextUrl = '/user/favorites/?q=a%20b&sort=date&page=2';
const handleError = scroll.handleLoadError;
let failure;
scroll.handleLoadError = error => { failure = error; };
await scroll.loadNextPage();
assert.equal(failure?.status, 429);
assert.deepEqual(requests, [
    'https://local.invalid/api/v2/user',
    'https://local.invalid/api/v2/blacklist',
    'https://local.invalid/api/v2/user',
    'https://local.invalid/api/v2/favorites?q=a%20b&page=2'
]);
assert.equal(failure.headers.get('Retry-After'), '4');
const sentinel = { classList: {add(){},remove(){}}, isConnected:true, getBoundingClientRect:()=>({top:200}) };
const list = Object.assign(Object.create(scroll), {handleLoadError:handleError, sentinel, status:'idle',
    loadedUrls:new Set(), lastAttemptAt:0, visibilityCheckTimers:[], nextUrlRecoveryTimers:[]});
for (const [headers,ms] of [[failure.headers,4000],[new Headers({'RateLimit-Reset':'7'}),7000]]) {
    const start = Date.now();
    list.handleLoadError({status:429,headers});
    assert.ok(list.retryNotBefore >= start+ms && list.retryNotBefore <= Date.now()+ms);
    assert.match(sentinel.textContent,/429/);
    assert.ok(sentinel.disabled);
    list.handleSentinelClick();
    assert.equal(list.status,'error');
    list.resetRetryState();
}
vm.runInContext('fallbackRateLimitedUntil = 0', context);
list.handleLoadError({status:400});
assert.equal(list.manualRetryRequired,true);
assert.match(sentinel.textContent,/400/);
assert.equal(list.retryTimer,null);
list.resetRetryState();
for (const status of [401,403,0]) {
    list.handleLoadError({status});
    assert.equal(list.manualRetryRequired,!!status);
    assert.match(sentinel.textContent,status ? /登录/ : /网络/);
    list.resetRetryState();
}
list.syncStatusByNextUrl();
const loads=[];
list.loadNextPage = opts => loads.push(opts?.manual ? 'manual' : 'auto');
context.window.innerHeight=800;
context.document.scrollingElement={scrollHeight:800};
list.checkSentinelVisibility();
list.loadedUrls=new Set([1,2,3,4,5]);
list.checkSentinelVisibility();
assert.equal(sentinel.disabled,false);
list.handleSentinelClick();
assert.deepEqual(loads,['auto','manual']);
list.inputIntentSinceInit=false;
list.ensureFallbackListener();
list.touchHandler({type:'touchstart',touches:[{clientY:100}]});
list.touchHandler({type:'touchmove',touches:[{clientY:70}]});
assert.deepEqual(loads,['auto','manual','auto']);
for (let i=0;i<5;i++) list.trackEmptyPage({querySelectorAll:()=>[{offsetParent:null}]});
assert.equal(list.pausedForEmptyPages,true);
delete list.loadNextPage;
await list.loadNextPage();
assert.equal(list.lastAttemptAt,0);
console.log('[PASS] 首屏自动补载上限、哨兵点击、触摸和五页熔断、收藏分页与限流响应头');

const scrollLock = vm.runInContext('OverlayScrollLock', context);
context.document.documentElement = { clientWidth: context.window.innerWidth, classList: { add() {}, remove() {} } };
for (const mode of ['preview', 'reader', 'settings', 'library', 'route']) {
    const list = Object.create(scroll);
    let resolvePage;
    let appended = false;
    let open = false;
    const initial = location.href;
    const overlayId = { preview: 'nh-preview-modal', settings: 'nh-settings-overlay' }[mode];
    context.document.getElementById = id => open && id === overlayId ? {} : null;
    context.ReadingMode.isOpen = () => open && mode === 'reader';
    Object.assign(list, {
        status: 'idle', lastAttemptAt: 0, loadedUrls: new Set(), getContentRoot: () => gridParent,
        fetchNextPageViaApi: () => new Promise(resolve => { resolvePage = resolve; }),
        appendLoadedPage() { appended = true; }, handleLoadError: assert.fail
    });
    const loading = list.loadNextPage();
    open = true;
    if (mode === 'library') scrollLock.acquire(mode);
    if (mode === 'route') location.hash = 'changed';
    const before = location.href;
    const state = context.history.state;
    resolvePage({ container: {}, entries: [] });
    await loading;
    assert.ok(appended);
    assert.equal(location.href, before);
    assert.equal(context.history.state, state);
    assert.equal(list.deferredRouteSyncFromUrl, mode === 'route' ? '' : location.pathname + location.search);
    if (mode !== 'route') {
        list.nextUrl = '/?page=3';
        list.lastAttemptAt = 0;
        list.fetchNextPageViaApi = assert.fail;
        await list.loadNextPage();
        assert.equal(list.lastAttemptAt, 0);
    }
    if (mode === 'library') {
        scrollLock.release(mode, { restore: false });
        assert.equal(list.hasReadingOverlay(), false);
    }
    location.href = initial;
}
context.ReadingMode.isOpen = () => false;
console.log('[PASS] 灯箱、阅读器、设置（含黑名单）和阅读中心阻止在途分页改写路由，真实导航不记录延迟同步');
{
    // 执行真实 init/resetForList/cleanup，模拟站点替换列表和延迟挂载分页控件。
    const route = n => '/search/?q=sky' + (n === 1 ? '' : '&page=' + n);
    const url = n => 'https://local.invalid' + route(n);
    const address = new URL(url(1));
    let preview = false, appended = false, next = '';
    const subscriptions = new Set();
    let subscribed = 0, unsubscribed = 0;
    const history = { state: { site: 'kept' }, replaceState(state, _, href) {
        assert.equal(state, history.state);
        address.href = href;
    } };
    const env = vm.createContext({
        URL, history, location: address, clearTimeout,
        queryAll: () => [],
        OverlayScrollLock: scrollLock,
        document: { getElementById: id => preview && id === 'nh-preview-modal' ? {} : null },
        ReadingMode: { isOpen: () => false },
        NhentaiUserscriptBridge: {
            onPagination(fn) {
                subscribed++;
                subscriptions.add(fn);
                return () => { unsubscribed++; subscriptions.delete(fn); };
            },
            getData: () => null, buildPageUrl: url
        }
    });
    const { pages, syncObservedUrl, isRouteRefreshSuppressed } = vm.runInContext(
        fs.readFileSync('src/modules/infinite-scroll.js', 'utf8') +
        '\n({pages:InfiniteScroll, syncObservedUrl, isRouteRefreshSuppressed})', env);
    Object.assign(pages, {
        isListPage: () => true, getContentRoot: () => gridParent,
        getTailPagination: () => null, getNextUrl: () => next, hasAppendedPageNodes: () => appended,
        removeAppendedPageNodes() { appended = false; }, clearPageMarkers() {}, ensureInitialPageMarker() {},
        ensureFallbackListener() {}, ensureSentinel() {}, scheduleNextUrlRecoveryChecks() {}, observe() {}
    });
    function append(n, blocked) {
        appended = true;
        preview = blocked;
        pages.loadedUrls.add(url(n));
        pages.lastLoadedPageUrl = url(n);
        pages.syncRouteAfterAppend(url(n), address.href);
    }
    next = url(2);
    pages.init();
    assert.equal(subscriptions.size, 1);
    const [notify] = subscriptions;
    notify({ page: 2, numPages: 5 });
    assert.equal(pages.nextUrl, url(3));
    pages.init(true);
    assert.equal(pages.nextUrl, url(2));
    next = '';
    const generation = pages.generation;
    for (const [page, blocked, synced] of [[2,true,1],[3,false,3],[4,false,4],[5,false,5],[6,false,6],[7,true,6]]) {
        append(page, blocked);
        assert.equal(pages.lastSyncedRouteUrl, route(synced));
        assert.equal(pages.deferredRouteSyncFromUrl, blocked ? route(synced) : '');
        pages.init();
        preview = false;
        pages.init();
        assert.equal(pages.generation, generation);
        assert.equal(pages.loadedUrls.size, page-1);
        assert.ok(appended);
    }
    address.href = url(7);
    pages.init();
    assert.equal(pages.deferredRouteSyncFromUrl, '');
    assert.equal(pages.generation, generation);
    address.href = url(6);
    pages.init();
    assert.equal(pages.generation, generation + 1);
    assert.equal(pages.loadedUrls.size, 0);
    assert.ok(!appended);
    assert.equal(pages.originRouteUrl, route(6));
    console.log('[PASS] 遮罩跳过首次及后续同步保留追加页，切到第 7 页再返回第 6 页重置');

    // 两次导航在下一轮 init 前完成，先前 replaceState 的抑制窗口也不能吞掉返回。
    append(7, false);
    append(8, true);
    preview = false;
    assert.equal(pages.deferredRouteSyncFromUrl, route(7));
    address.href = url(3);
    syncObservedUrl(address.href);
    address.href = url(7);
    assert.equal(isRouteRefreshSuppressed(), false);
    syncObservedUrl(address.href);
    pages.init();
    assert.equal(pages.generation, generation + 2);
    assert.equal(pages.deferredRouteSyncFromUrl, '');
    assert.ok(!appended);

    for (const latePagination of [true, false]) {
        const start = pages.generation;
        append(8, false);
        append(9, true);
        preview = false;
        appended = false;
        address.href = url(latePagination ? 8 : 7);
        next = latePagination ? '' : url(8);
        pages.init();
        assert.equal(pages.generation, start + 1);
        assert.equal(pages.loadedUrls.size, 0);
        assert.equal(pages.deferredRouteSyncFromUrl, '');
        if (latePagination) {
            next = url(9);
            pages.init();
        }
        assert.equal(pages.nextUrl, next);
        assert.ok(!pages.loadedUrls.has(next));
    }
    console.log('[PASS] 快速往返、SPA 替换列表及分页控件晚挂载均清理旧去重记录');
    assert.deepEqual([subscribed, unsubscribed, subscriptions.has(notify)], [1, 0, true]);
    pages.isListPage = () => false;
    pages.init();
    pages.cleanup();
    assert.deepEqual([subscriptions.size, unsubscribed, pages.userscriptPaginationUnsubscribe], [0, 1, null]);
    console.log('[PASS] 无限滚动首次初始化及跨页重置保留同一分页订阅，关闭只退订一次');
}
const { testKey, request } = vm.runInContext('({testKey:testConfiguredApiKey, request:requestNhentaiApiJson})',context);
const originalFetch = context.fetch;
context.fetch = async () => ({ ok: true, status: 200, json: async () => { throw SyntaxError('HTML'); } });
assert.equal((await testKey('temporary')).ok, false);
context.fetch = async () => new Response('<html>login</html>', {headers:{'Content-Type':'text/html'}});
await assert.rejects(request('/api/v2/galleries/123/favorite',{method:'DELETE'}));
context.fetch = async (_, { headers }) => ({ ok: true, json: async () => ({ auth: headers.Authorization }) });
const result = await testKey('temporary');
assert.equal(result.ok, true);
assert.equal(result.payload.auth, 'Key temporary');
for (const call of [testKey, request]) {
    let signal;
    context.fetch = async (_, init) => {
        signal = init.signal;
        return { ok: true, json: () => new Promise(() => {}) };
    };
    await assert.rejects(call('offline', { timeoutMs: 10 }), /timeout/);
    assert.ok(signal.aborted);
}
context.fetch = originalFetch;
console.log('[PASS] 覆盖层和路由切换隔离分页、API Key JSON 校验与响应体超时');
{
    const makeCard = (id, tags) => {
        const classes = new Set(['blacklisted']);
        return { id, classes, dataset: {tags,nhBlacklisted:'true'}, classList: {
            changes: 0, contains: key => classes.has(key),
            toggle(key,on) { this.changes++; if (on) classes.add(key); else classes.delete(key); }
        } };
    };
    const gallery = makeCard('101','17'), retained = makeCard('103','19'), unknown = makeCard('104','');
    const {classes} = gallery;
    const html = new Set();
    let enabled = true;
    const page = vm.createContext({
        document: {documentElement:{classList:{toggle(key,on){ if(on)html.add(key); else html.delete(key); }}},
            querySelectorAll:()=>[gallery,retained,unknown]},
        GALLERY_SELECTORS:{gallery:'.gallery'}, GALLERY_STATE_CLASSES:{blacklisted:'nh-site-blacklisted',hidden:'hidden'},
        Config:{get:()=>enabled}, currentPageSession:()=>({generation:1}),
        syncGalleryNodeMetaState(){}, getGalleryNodeId:()=>gallery.id
    });
    vm.runInContext(fs.readFileSync('src/modules/gallery-runtime-bridge.js','utf8'),page);
    const site = vm.runInContext('SiteBlacklist',page);
    // 将实际 CSS 的隐藏选择器与节点状态一起检查。浏览器用计算样式和布局矩形进一步验证。
    const css = fs.readFileSync('src/styles/base.css','utf8');
    const hide = css.match(/html\.nh-full-blacklist-hide \.gallery\.blacklisted([^,]*)\s*,\s*\.gallery\.nh-site-blacklisted\s*\{\s*display:\s*none !important;\s*\}/);
    assert.equal(hide?.[1], ':not([data-nh-unblacklisted="1"])');
    const visible = (card=gallery) => !card.classes.has('nh-site-blacklisted') && !(html.has('nh-full-blacklist-hide')
        && card.classes.has('blacklisted') && card.dataset.nhUnblacklisted !== '1');
    site.apply();
    assert.equal(visible(),false);
    assert.ok(html.has('nh-full-blacklist-hide') && classes.has('nh-site-blacklisted'));
    page.resolveGalleryLanguageMatch = () => false;
    page.applyGalleryVisibility([gallery], ['17']);
    page.applyGalleryVisibility([gallery], ['17']);
    assert.equal(gallery.classList.changes, 2);
    assert.ok(classes.has('hidden'));
    page.applyGalleryVisibility([gallery], []);
    assert.equal(gallery.classList.changes, 3);
    assert.ok(!classes.has('hidden'));
    enabled=false;
    site.apply();
    assert.ok(!html.size && !classes.has('nh-site-blacklisted') && classes.has('blacklisted'));
    enabled=true;
    page.syncBlacklistAppOptions=()=>{};
    site.applyDiff([17,19]);
    site.applyDiff([],[17]);
    assert.deepEqual([gallery,retained,unknown].map(visible),[true,false,false]);
    assert.equal(retained.dataset.nhUnblacklisted,undefined);
    assert.equal(unknown.dataset.nhUnblacklisted,undefined);
    assert.equal(unknown.dataset.nhBlacklisted,'true');
    unknown.dataset.nhTagIds='17';
    site.apply();
    assert.ok(visible(unknown));
    delete unknown.dataset.nhTagIds;
    site.apply();
    assert.equal(visible(unknown),false);
    console.log('[PASS] 同时解除 17、保留 19、缺失标签继续隐藏，元数据补齐后重新判断');
    assert.ok(classes.has('blacklisted') && visible());
    gallery.dataset.nhBlacklisted='true';
    site.apply();
    assert.ok(!classes.has('nh-site-blacklisted'));
    assert.equal(visible(),true);
    site.applyDiff([17]);
    site.apply();
    assert.equal(gallery.dataset.nhUnblacklisted,undefined);
    assert.equal(visible(),false);
    site.applyDiff([],[17]);
    assert.equal(visible(),true);
    gallery.id='102';
    gallery.dataset.nhBlacklisted='true';
    site.apply();
    assert.ok(classes.has('nh-site-blacklisted'));
    assert.equal(gallery.dataset.nhUnblacklisted,undefined);
    const comment={dateTime:'2020-06-20',dataset:{},closest:()=>true,textContent:'original'};
    const upload={...comment,dataset:{},closest:()=>false};
    Object.assign(page,{isGalleryDetailRoute:()=>enabled,queryAll:()=>[comment,upload],escapeHtml:String});
    vm.runInContext(fs.readFileSync('src/modules/ui-translation.js','utf8'),page);
    enabled=false;
    page.translateGalleryUploadTime(page.document);
    assert.equal(upload.innerHTML,undefined);
    enabled=true;
    page.translateGalleryUploadTime(page.document);
    assert.match(upload.innerHTML,/2020/);
    assert.equal(comment.innerHTML,undefined);
    console.log('[PASS] 原站黑名单占位恢复、解除后旧标记失效、仅翻译详情上传时间');
}
{
    const messages = [];
    const toast = context.showToast;
    context.showToast = msg => messages.push(msg);
    context.SiteBlacklist = { accountGeneration: 1, hasSyncedOnce: true, tagSet: new Set() };
    const event = { preventDefault(){}, stopPropagation(){}, currentTarget:{dataset:{tagId:1}} };
    for (const status of [401,403,429,0]) {
        context.fetch = async () => {
            if (!status) throw Error('offline');
            return {ok:false,status,json:async()=>({})};
        };
        await context.handleQuickBlacklistToggle(event);
        assert.match(messages.at(-1),status === 429 ? /频繁/ : status ? /权限/ : /网络/);
        if (status === 429) vm.runInContext('fallbackRateLimitedUntil = 0', context);
    }
    delete context.SiteBlacklist;
    const calls = [];
    context.document.createElement = () => ({setAttribute(){},dataset:{},style:{},classList:{add(){}},
        children:[],appendChild(el){this.children.push(el);},remove(){this.removed=true;}});
    context.buildThumbCandidateUrls = () => [];
    const make = path => scroll.buildGalleryListContainerFromEntries([{id:123}],path).children[0];
    assert.equal(make('/users/1/favorites').children.length,1);
    const gallery = make('/user/favorites/');
    const button = gallery.children[1];
    assert.match(button.className,/remove-button/);
    context.fetch = async (endpoint,init) => {
        if (new URL(endpoint, location.origin).pathname === '/api/v2/user') {
            return {ok:true,json:async()=>({id:42})};
        }
        calls.push([endpoint,init.method,init.credentials]);
        return calls.length===1 ? {ok:false,status:403,json:async()=>({})} : new Response(null,{status:204});
    };
    await Promise.all([button.onclick(event),button.onclick(event)]);
    assert.deepEqual(calls,[['https://local.invalid/api/v2/galleries/123/favorite','DELETE','same-origin']]);
    assert.ok(!button.disabled && !gallery.removed);
    assert.match(messages.at(-1),/权限/);
    await button.onclick(event);
    assert.ok(gallery.removed);
    context.showToast = toast;
    context.fetch = originalFetch;
    console.log('[PASS] 取消收藏防重复与失败恢复、快捷屏蔽错误分类');
}

// 故意让旧请求晚于路由、清理和新种子返回。
for (const name of ['core-cache', 'gallery-normalize', 'gallery-meta-core', 'gallery-meta-resolver']) {
    vm.runInContext(fs.readFileSync('src/modules/' + name + '.js', 'utf8'), context);
}
const { valid, normalize, store, resolver } = vm.runInContext(`({
    valid: isCompleteMeta, normalize: normalizeGalleryMeta, store: GalleryMetaStore, resolver: PageMetaResolver
})`, context);
const rawMeta = { id: 23, media_id: '100', num_pages: 1, images: { pages: [{ t: 'j' }] } };
const meta = normalize(rawMeta);
assert.ok(valid(meta, '23'));
assert.ok(!valid(meta, '24'));
assert.ok(!valid(normalize({ ...rawMeta, num_pages: 3 })));
assert.ok(!valid(normalize({ ...rawMeta, pages: [{}] })));
assert.ok(!valid(normalize({ ...rawMeta, pages: [{ path: ' ' }] })));
location.pathname = '/search/';
location.search = '?q=first';
const signature = resolver.getContext().signature;
const generation = resolver.generation;
resolver.storeEntries(signature, [rawMeta]);
assert.equal(resolver.storeEntries(signature, [], generation), null);
location.search = '?q=second';
assert.equal(resolver.storeEntries(signature, [], resolver.generation), null);
assert.equal(resolver.activeEntry.byId.size, 1);

let writes = 0;
let connect;
store.dbPromise = new Promise(resolve => { connect = resolve; });
context.indexedDB = {
    deleteDatabase() {
        const req = {};
        queueMicrotask(() => req.onsuccess());
        return req;
    }
};
const write = store.put('23', meta);
const clearing = store.clear();
connect({ close() {}, transaction() { writes++; } });
assert.equal(await clearing, true);
await write;
assert.equal(writes, 0);
context.indexedDB.deleteDatabase = () => { throw new Error('blocked'); };
assert.equal(await store.clear(), false);

const timers = new Map();
const revoked = [];
let workerBlob;
const sandbox = vm.createContext({
    Blob, document: {}, console: { warn() {} },
    URL: { createObjectURL: blob => { workerBlob=blob; return 'blob:local'; }, revokeObjectURL: url => revoked.push(url) },
    Worker: class { postMessage() {} terminate() { this.closed = true; } },
    indexedDB: { open: () => ({}) },
    setTimeout(fn, ms) { timers.set(ms, fn); return ms; },
    clearTimeout(id) { timers.delete(id); }
});
vm.runInContext(fs.readFileSync('src/modules/db.js', 'utf8'), sandbox);
const { DB, helper } = vm.runInContext('({DB, helper: IDB_Helper})', sandbox);
const opening = helper.open();
timers.get(3000)();
assert.equal(await opening, null);
await helper.set('db_meta', { sourceProvider: 'legacy' });
const now = Date.now();
let probes = 0;
DB.fetchReleaseSha = async () => { probes++; return ''; };
await Promise.all([DB.probePrimary(now), DB.probePrimary(now)]);
await DB.probePrimary(now + 86399999);
assert.equal(probes, 1);
await DB.probePrimary(now + 86400000);
assert.equal(probes, 2);
DB.data = { tag: { sky:'星空', special:'__proto__', reserved:'constructor' }, artist: { north:'北方' } };
DB.rebuildCnIndex();
assert.equal(Object.getPrototypeOf(DB.cnByNs.tag),null);
assert.equal(Object.getPrototypeOf(DB.cnToItem),null);
assert.equal(DB.lookupCnItem('__proto__').value,'special');
assert.equal(DB.lookupCnItem('constructor').value,'reserved');
assert.equal(DB.lookupCnItem('星空','artist',true),null);
assert.equal(DB.lookupCnItem('星空','tag',true).value,'sky');
vm.runInContext(fs.readFileSync('src/modules/search-ui.js','utf8'),sandbox);
assert.equal(sandbox.normalizeSearchNamespace('__proto__'),'');
assert.equal(sandbox.normalizeSearchNamespace('constructor'),'');
assert.equal(sandbox.normalizeSearchNamespace('artists'),'artist');
{
    const input = {dataset:{}, isConnected:true, getAttribute(){}, addEventListener(k,fn){this[k]=fn;}};
    const form = {style:{}, children:[], classList:{remove(){},toggle(){}}, querySelector:()=>input,
        addEventListener(k,fn){this[k]=fn;},appendChild(box){this.box=box;}};
    input.parentNode=form;
    const document = {addEventListener(){}, querySelector:()=>form, querySelectorAll:()=>[],
        createElement:()=>({dataset:{},addEventListener(){},setAttribute(){},appendChild(item){this.item=item;}})};
    let run;
    Object.assign(sandbox,{document,window:{addEventListener(){}},AbortController,
        getSettingsLanguage:()=>'zh',Config:{get:key=>key==='enableSuggestions'},
        NS_PLURAL_MAP:{tag:'tags'}, TOKEN_REGEX:vm.runInContext('TOKEN_REGEX',context),
        debounce:fn=>token=>{run=()=>fn(token);}});
    sandbox.setupSearchUI();
    input.value='artist: 星空 __proto__:星空 tag:星空';
    form.submit();
    assert.equal(input.value,'artist:星空 __proto__:星空 tags:"sky"');
    const search=DB.search;
    DB.indexReady=true;
    DB.search=async()=>[{display:'sky',originalMatch:'星',finalValue:'tags:"sky"'}];
    document.activeElement=input;
    input.value='星';
    input.selectionStart=input.selectionEnd=1;
    input.input();
    await run();
    const stale=form.box.item;
    input.value='星图新字';
    input.input();
    stale.onclick({});
    assert.equal(input.value,'星图新字');
    DB.indexReady=false;
    DB.search=search;
    console.log('[PASS] 搜索旧联想不吞字、无原型索引和严格命名空间');
}
DB.ensureWorker();
{
    let reply;
    const self = { postMessage(message) { reply = message; } };
    vm.runInNewContext(await workerBlob.text(), { self });
    self.onmessage({data:{type:'init',data:DB.data}});
    const suggestions = query => {
        self.onmessage({data:{type:'search',query}});
        return Array.from(reply.results, item => item.finalValue);
    };
    for (const query of ['artist:星空','artist: 星空','-artists: 星空','artist: "星空','artist:"星空"','artist: "星空"',
        'tags:"sky" artist:星空','artist:other 星空','all:星空','constructor:星空','__proto__:星空']) {
        assert.deepEqual(suggestions(query),[],query);
    }
    assert.deepEqual(suggestions('星空'),['tags:"sky"']);
    assert.deepEqual(suggestions('artists: 北方'),['artists:"north"']);
    assert.deepEqual(suggestions('-tag:星空'),['-tags:"sky"']);
    console.log('[PASS] 执行实际 Worker，显式命名空间与冒号后空格均不跨类别');
}
timers.get(15000)();
assert.equal(DB.worker, null);
DB.ensureWorker();
DB.worker.onmessage({ data: { type: 'initReady' } });
const pending = DB.search('term');
DB.worker.onerror();
assert.equal((await pending).length, 0);
assert.equal(DB.pendingSearches.size, 0);
assert.equal(timers.size, 0);
assert.deepEqual(revoked, ['blob:local', 'blob:local']);
console.log('[PASS] 完整元数据、代次和清理竞态、内存降级、24 小时探测与 Worker 失败释放');

// 只装载观察器定义，不运行整页启动逻辑。
const observers = vm.createContext({
    Node: class {}, document: { contains: () => true },
    MutationObserver: class { constructor(callback) { this.fire = callback; } },
    clearTimeout() {}, setTimeout(callback) { observers.flush = callback; return 1; },
    GALLERY_SELECTORS: { coverLink: 'a.cover', gallery: '.gallery' },
    resetSingleGalleryEnhancementState() {}, disposeGalleryPreview: assert.fail,
    runUITranslation() {}, runContentTranslation() {}, ReadingMode: { refresh() {} },
    refreshGalleryEnhancements(nodes) { observers.refreshed = nodes; }
});
const bootstrap = fs.readFileSync('src/modules/bootstrap.js', 'utf8');
{
    // 关闭汉化、没有左侧语言菜单时，桌面和移动下拉仍须各自净化。
    const hidden = 'nh-helper-hidden', rows = [];
    // 按实际祖先匹配选择器，既能区分同名菜单，也能模拟 SPA 将菜单行搬入正文。
    function container(name, parent = null) {
        return {
            closest(selector) {
                return selector.split(/,\s*/).includes(name) ? this : parent?.closest(selector);
            },
            querySelectorAll(selector) {
                const candidates = rows.filter(row => row.closest(name) === this);
                if (selector === 'li[data-nh-promo-hidden="1"]') return candidates.filter(row => row.dataset.nhPromoHidden === '1');
                const match = /^:is\(([^)]+)\) :is\(a, button\)$/.exec(selector);
                assert.ok(match, selector);
                return candidates.filter(row => row.closest(match[1])).flatMap(row => row.links);
            }
        };
    }
    const document = container('#document');
    const nav = container('nav', container('header', document));
    const menu = container('.dropdown-menu', nav);
    const drawer = container('#site-menu', document);
    const content = container('#content', document), contentMenu = container('.menu', content);
    const css = fs.readFileSync('src/styles/base.css', 'utf8');
    const dropdown = css.split(/\r?\n/).filter(line => line.includes('.fa-bars'));
    assert.equal(dropdown.length, 1);
    const guard = /^:is\(([^)]+)\) ul\.menu\.left > li\.dropdown:has\(> a \.fa-bars, > button \.fa-bars\):has\(> \.dropdown-menu\):not\(:is\(([^)]+)\) \*\) \{ display: none !important; \}$/.exec(dropdown[0]);
    assert.ok(guard, dropdown[0]);
    const hidesDropdown = parent => !!parent.closest(guard[1]) && !parent.closest(guard[2]);
    assert.ok(hidesDropdown(nav) && hidesDropdown(drawer));
    for (const root of [content, container('main', document), container('article', document)]) {
        assert.ok(!hidesDropdown(container('ul.menu.left', root)));
        assert.ok(!hidesDropdown(container('nav', root)));
        assert.ok(!hidesDropdown(container('#site-menu', root)));
    }
    assert.ok(!hidesDropdown(container('ul.menu.left', document)));
    console.log('[PASS] 下拉隐藏选择器仅匹配站点导航和抽屉，正文菜单及内嵌导航排除');
    function makeLink(textContent, href, parent = menu) {
        const classes = new Set();
        const li = {
            dataset:{}, parent, matches: () => false,
            closest: selector => li.parent?.closest(selector),
            classList: {
                add: name => classes.add(name), remove: name => classes.delete(name),
                contains: name => classes.has(name)
            },
            get hidden() { return classes.has(hidden); },
            remove: assert.fail
        };
        const link = {
            textContent, href, li, get hostname() { return new URL(this.href, location).hostname; },
            closest: selector => selector === 'li' ? li : li.closest(selector)
        };
        li.links = [link];
        rows.push(li);
        return link;
    }
    const desktop = makeLink('AI Sluts😈', '/promo', nav);
    const mobile = makeLink('aISlUtS😈', '/more', container('.menu', drawer));
    const domain = makeLink('More', 'https://ads.tsyndicate.com./offer');
    const promotions = [desktop, mobile, domain,
        makeLink('More', 'https://tsyndicate.com', nav),
        makeLink('More', 'https://tsyndicate.com', container('.dropdown-menu', drawer)),
        makeLink('AI Sluts😈', '/offer', menu)];
    const ordinary = makeLink('More', 'https://tsyndicate.com.example.org');
    const body = makeLink('AI Sluts', 'https://tsyndicate.com', document);
    const editorial = [
        container('header', content), contentMenu, container('.dropdown-menu', content),
        container('header', document), container('.menu', document), container('.dropdown-menu', document),
        ...[content, container('main', document), container('article', document)].map(root => container('nav', root))
    ].map(parent => makeLink('AI Sluts😈', 'https://tsyndicate.com', parent));
    const about = makeLink('About AI Sluts filters', '/help?q=tsyndicate.com');
    const help = makeLink('AI Porn filter', '/faq');
    const alreadyHidden = makeLink('AI Sluts', '/');
    alreadyHidden.li.classList.add(hidden);
    const page = vm.createContext({document, Config:{get:()=>false}, LANG_IDS:{},
        GALLERY_STATE_CLASSES:{hidden:'nh-helper-hidden'},
        MutationObserver:class {constructor(fn) { this.fire = fn; }}});
    for (const name of ['settings-navbar','ui-translation']) {
        vm.runInContext(fs.readFileSync('src/modules/'+name+'.js','utf8'),page);
    }
    page.runUITranslation();
    assert.ok(promotions.every(link => link.li.hidden && link.li.dataset.nhPromoHidden === '1'));
    assert.ok([ordinary, body, about, help, ...editorial].every(link => !link.li.hidden));
    vm.runInContext(bootstrap.slice(0,bootstrap.indexOf('    function initCoreUI')),page);
    const late = makeLink('🔥 A.I. —  Sluts😈!', '/new');
    const observer = page.createContentObserver();
    const updateMenu = (target = menu) => observer.fire([{type:'childList',target,addedNodes:[],removedNodes:[]}]);
    updateMenu();
    assert.ok(late.li.hidden);
    domain.href = '/news?from=tsyndicate.com';
    observer.fire([{type:'attributes', attributeName:'href', target:domain}]);
    assert.ok(!domain.li.hidden && !('nhPromoHidden' in domain.li.dataset));
    desktop.textContent = 'About AI Sluts filters';
    observer.fire([{type:'characterData',target:{parentElement:desktop}}]);
    assert.ok(!desktop.li.hidden && !('nhPromoHidden' in desktop.li.dataset));
    late.li.links = [];
    alreadyHidden.textContent = 'Home';
    mobile.li.links.push({ ...about, closest: mobile.closest });
    updateMenu();
    updateMenu(drawer);
    assert.ok(!late.li.hidden && mobile.li.hidden && alreadyHidden.li.hidden);
    assert.ok(!('nhPromoHidden' in alreadyHidden.li.dataset));
    mobile.li.parent = contentMenu;
    page.runUITranslation();
    assert.ok(!mobile.li.hidden && !('nhPromoHidden' in mobile.li.dataset));
    assert.ok([body, ...editorial].every(link => !link.li.hidden));
    console.log('[PASS] 仅隐藏站点导航和移动抽屉内的推广，正文 header、菜单和局部导航不受影响，SPA 复用恢复');
}
// 首次详情页没有任何登录线索，直到黑名单重试结束后才插入右侧账号链接。
for (const hasApp of [false,true]) {
    const timers = new Map();
    let nav = null, loggedIn = false, requests = 0;
    const buttons = [];
    const link = {
        getAttribute: () => '/tag/sky/',
        insertAdjacentElement(position,button) { buttons.push(button); this.nextElementSibling=button; }
    };
    const container = {isConnected:true, querySelectorAll: selector => selector.startsWith('a.tag') ? [link] : []};
    const document = {
        querySelector: selector => selector === 'nav' ? nav : loggedIn && selector.includes('/logout') ? link : null,
        querySelectorAll: selector => selector === '#tags .tag-container' ? [container] : [],
        documentElement:{classList:{toggle(){}}}, getElementById:()=>null,
        createElement:()=>({dataset:{},classList:{toggle(){},contains:()=>true},addEventListener(){},setAttribute(){}})
    };
    const env = vm.createContext({
        document, URL, window:{location:new URL('https://local.invalid/g/101/'),
            _n_app:hasApp ? {options:{blacklisted_tags:[]}} : null},
        MutationObserver:class {constructor(fn){this.fire=fn;} disconnect(){}},
        setTimeout(fn,ms){timers.set(ms,fn);return ms;}, clearTimeout(ms){timers.delete(ms);},
        requestAnimationFrame:()=>1, NAVBAR_TOGGLE_SELECTOR:'.toggle',
        Config:{get:()=>true}, GALLERY_SELECTORS:{gallery:'.gallery'}, API_ENDPOINTS:{blacklistIds:'/ids'},
        NhentaiUserscriptBridge:{getData:()=>({})}, mapTagHeaders:{}, getUIText:key=>key,
        setupSearchUI(){}, updatePageSettingsButton(){}, setupLanguageFilterUI(){},runUITranslation(){},
        GalleryMeta:{get:async()=>({tags:[{id:17,type:'tag',url:'/tag/sky/'}]})}
    });
    for (const name of ['dom-utils','gallery-runtime-bridge','detail-blacklist']) {
        vm.runInContext(fs.readFileSync('src/modules/'+name+'.js','utf8'),env);
    }
    vm.runInContext(bootstrap.slice(0, bootstrap.indexOf('    function initDynamicObservers')),env);
    env.requestNhentaiApiJson=async endpoint=>{
        if (String(endpoint).includes('/api/v2/user')) return { id: 42 };
        requests++;
        return [];
    };
    const site=vm.runInContext('SiteBlacklist',env);
    site.maxSyncAttempts=1;
    site.init();
    const observer=env.createNavbarObserver();
    await env.refreshDetailQuickBlacklistButtons();
    await timers.get(120)();
    assert.equal(site.hasSyncedOnce,false);
    assert.equal(buttons.length,0);
    assert.equal(requests,0);
    const menu={textContent:'Home',childElementCount:1};
    nav={querySelector:()=>menu,querySelectorAll:()=>[]};
    timers.get(80)();
    timers.delete(80);
    loggedIn=true;
    observer.fire([{target:{matches:()=>true},addedNodes:[link],removedNodes:[]}]);
    timers.get(80)();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(site.hasSyncedOnce,true);
    assert.equal(requests,hasApp ? 0 : 1);
    assert.equal(buttons.length,1);
    assert.equal(buttons[0].className,'nh-tag-blacklist-btn');
    assert.equal(buttons[0].dataset.tagId,'17');
}
console.log('[PASS] 空黑名单和无应用数据两种详情页，导航晚挂载后同步并补挂快捷屏蔽');
observers.LANG_IDS = vm.runInContext('LANG_IDS', context);
vm.runInContext(fs.readFileSync('src/modules/settings-navbar.js','utf8'), observers);
vm.runInContext(bootstrap.slice(0, bootstrap.indexOf('    function initDynamicObservers')), observers);
let badgeContext;
Object.assign(observers,{CDN:{ensure(){}},GalleryMeta:{refresh(){}},InfiniteScroll:{init(){}},
    initPreviewUI(){},queryAll:()=>[],applyReadingProgressBadges:root=>{badgeContext=root;}});
observers.initPageMetaFeatures();
assert.equal(badgeContext,observers.document);
const gallery = new observers.Node();
gallery.matches = () => false;
const leaf = { matches: () => true, parentElement: gallery };
observers.processObservedNodes([leaf, leaf]);
assert.equal(observers.refreshed.length, 1);
const observer = observers.createContentObserver();
{
    let pruned = 0;
    const detached = { nodeType:1, isConnected:false, matches:()=>false, querySelectorAll:()=>[] };
    const mutation = {type:'childList', target:gallery, addedNodes:[], removedNodes:[detached]};
    observer.fire([mutation]); // W4-A 尚未提供清理接口时仍可工作
    observers.GalleryMeta.pruneDetached = () => pruned++;
    observer.fire([mutation, mutation]);
    assert.equal(pruned, 1);
    observer.fire([{...mutation, removedNodes:[{...detached, isConnected:true}]}]);
    assert.equal(pruned, 1);
    assert.equal(observers.flush, undefined);
    console.log('[PASS] 仅移除节点的批次同步清理一次预取索引，已重新挂载的节点不触发清理');
}
const managed = { closest: sel => sel.includes('.nh-tag-blacklist-btn') };
observer.fire([{ target: managed, type: 'childList', addedNodes: [{}] }]);
assert.equal(observers.flush, undefined);
const cover = { closest: sel => sel === '.gallery' ? gallery : null, matches: sel => sel === 'a.cover' };
observer.fire([{ target: cover, type: 'attributes', attributeName: 'href' }]);
observers.refreshed = null;
observers.flush();
assert.equal(observers.refreshed[0], gallery);
const nav = observers.createNavbarObserver();
observers.flush = null;
nav.fire([{ target: managed, addedNodes: [gallery], removedNodes: [] }]);
assert.equal(observers.flush, null);
console.log('[PASS] 观察器过滤、父节点去重和单画廊刷新');

// 用可控矩形模拟导航切换，验证尺寸和属性回调不依赖文本指纹变化。
const frames = [];
const watchers = [];
class Watcher {
    targets = new Set();
    constructor(callback) { this.fire = callback; watchers.push(this); }
    observe(node) { this.targets.add(node); }
    disconnect() { this.targets.clear(); }
}
function makeNavbar() {
    const item = (left, top, height = 44) => ({
        rect: { left, top, width: 60, height },
        getBoundingClientRect() { return this.rect; },
        matches: () => true, closest: () => null
    });
    const toggle = { ...item(0,0), getAttribute: () => 'drawer' };
    const own = { ...item(0,0), matches: () => false };
    const first = item(0,44), second = item(60,44);
    const left = {
        ...item(0,0), children:[own, item(0,0,0), first, second], dataset:{},
        textContent:'相同菜单', querySelector: () => null, closest: () => root
    };
    const drawer = { closest: () => null, contains: node => node === left };
    const root = {
        nodeType:1, isConnected:true, matches: () => true, closest: () => null,
        querySelector: () => left,
        querySelectorAll: selector => selector.includes('.collapse,') ? [toggle,drawer] : [toggle]
    };
    return {root, left, second, toggle, drawer};
}
let bar = makeNavbar();
let refreshes = 0;
Object.assign(observers, {
    getComputedStyle: node => ({visibility:'visible', flexDirection:node.direction || 'row'}),
    ResizeObserver:Watcher, MutationObserver:Watcher,
    requestAnimationFrame(fn) { return frames.push(fn); },
    setupSearchUI() {}, isUserLoggedIn: () => false, refreshNavbarUI() { refreshes++; }
});
observers.document.querySelector = () => bar.root;
observers.document.getElementById = id => id === 'drawer' ? bar.drawer : null;
const changes = observers.createNavbarObserver();
const [resize, attributes] = watchers;
observers.flush();
assert.deepEqual([...resize.targets], [bar.root,bar.left]);
assert.deepEqual([...attributes.targets], [bar.toggle,bar.drawer]);
frames.shift()();
assert.equal(bar.left.dataset.nhNavLayout,'inline'); // 原站几何优先于可见开关
bar.second.rect = {left:1,top:88,width:60,height:44};
resize.fire();
attributes.fire();
assert.equal(frames.length,1);
frames.shift()();
assert.equal(bar.left.dataset.nhNavLayout,'drawer');
bar.left.rect.height = 0;
bar.toggle.rect.height = 0;
assert.equal(observers.detectNavbarLayout(bar.left),'drawer');
const old = bar;
bar = makeNavbar();
bar.left.rect.height = 0;
old.root.isConnected = false;
changes.fire([{target:{},addedNodes:[bar.root],removedNodes:[old.root]}]);
observers.flush();
frames.shift()();
assert.equal(refreshes,2);
assert.deepEqual([...resize.targets],[bar.root,bar.left]);
assert.deepEqual([...attributes.targets],[bar.toggle,bar.drawer]);
assert.equal(bar.left.dataset.nhNavLayout,'drawer');
bar.left.rect.height = 44;
bar.left.children = [];
bar.toggle.rect.height = 0;
bar.left.direction = 'column';
assert.equal(observers.detectNavbarLayout(bar.left),'drawer');
bar.left.direction = 'row';
attributes.fire();
frames.shift()();
assert.equal(bar.left.dataset.nhNavLayout,'inline');
console.log('[PASS] 导航几何优先、收起状态、帧合并、同内容节点替换与观察器重绑');

// 走实际 GalleryMeta.refresh，统计追加页是否再次查询旧列表。
{
    let scans = 0, flush;
    const card = () => ({
        isConnected: true, classList: { contains: () => false },
        querySelector() { this.queries++; return {}; }, queries: 0
    });
    const old = Array.from({ length: 500 }, card);
    const doc = { galleries: [...old], hidden: true };
    const env = vm.createContext({
        document: doc, window: { addEventListener() {}, removeEventListener() {} },
        Config: { get: () => false }, GALLERY_STATE_CLASSES: {}, GALLERY_SELECTORS: {},
        PageMetaResolver: { getContext() {}, seedFromUserscriptContext() {}, rememberUserscriptCurrentGallery() {} },
        getGalleryNodes(root) {
            if (root === doc) scans++;
            return root.galleries;
        },
        debounce: fn => fn, setTimeout(fn) { flush = fn; return 1; }, clearTimeout() {},
        IntersectionObserver: class extends Watcher {
            calls = 0;
            observe(node) { this.calls++; super.observe(node); }
            unobserve(node) { this.targets.delete(node); }
        }
    });
    for (const name of ['gallery-meta-viewport', 'gallery-meta']) {
        vm.runInContext(fs.readFileSync('src/modules/' + name + '.js', 'utf8'), env);
    }
    const { GalleryMeta, prefetch } = vm.runInContext('({ GalleryMeta, prefetch: PrefetchManager })', env);
    GalleryMeta.refresh(doc, {});
    flush();
    const io = prefetch.observer;
    const more = [card(), card(), card()];
    const append = galleries => GalleryMeta.refresh({ dataset: { nhInfiniteAppended: '1' }, galleries }, {});
    doc.galleries.push(...more);
    append(more.slice(0, 2));
    append(more.slice(1));
    more[1].classList.contains = () => true;
    flush();
    assert.equal(scans, 1);
    assert.ok(old.every(gallery => gallery.queries === 1));
    assert.equal(io.calls, 502);
    assert.deepEqual([...io.targets], [...old, more[0], more[2]]);
    io.fire([more[2], more[0]].map(target => ({ target, isIntersecting: true })));
    assert.equal(prefetch.getAnchorIndex(), 500);
    doc.galleries = [more[2]];
    GalleryMeta.refresh(doc, {});
    flush();
    assert.deepEqual([...io.targets], [more[2]]);
    assert.equal(prefetch.getAnchorIndex(), 0);
    prefetch.teardown();
    assert.equal(io.targets.size, 0);
    console.log('[PASS] 关闭页数时仍增量注册预取，追加去重且不重扫 500 张旧卡，整页替换释放旧观察');
}

// 用独立的帧、展示图片事件和真实滚动锁验证灯箱。图片订阅成功和 img.onload 分开驱动。
{
    const tick = () => new Promise(resolve => setImmediate(resolve));
    const layout = [], raf = [], resize = [], images = [], starts = [];
    const controls = new Map();
    let root, enabled = true, saved = 7, lang = 'zh';
    let mode = 'click', scans = 0, refresh;
    const media = [], cancelled = [];
    const control = () => ({
        style: { setProperty() {} }, isConnected: true, hidden: false,
        setAttribute(key, value) { this[key] = value; },
        removeAttribute(key) { delete this[key]; },
        addEventListener(type, fn) { this[type] = fn; },
        append(node) { node.parentElement = this; controls.set('.' + node.className, node); },
        focus(options) { this.focused = options?.preventScroll; },
        replaceWith(node) {
            assert.equal(controls.get('img'), this);
            controls.set('img', node);
        }
    });
    const $ = key => controls.get(key);
    const doc = {
        baseURI: 'https://outside.invalid/redirect/',
        addEventListener() {},
        documentElement: { clientWidth: 1600, classList: { add() {}, remove() {} } },
        body: { append(node) { root = node; } },
        createElement(type) {
            const el = control();
            if (type === 'img') images.push(el);
            if (type !== 'dialog') return el;
            controls.clear();
            controls.set('.nh-light-detail', {
                set href(value) { this.targetUrl = new URL(value, doc.baseURI).href; },
                get href() { return this.targetUrl; }
            });
            controls.set('img', { ...control(), hidden: true });
            controls.set('aside', { ...control(), hidden: true, id: 'nh-light-drawer', contains: () => false });
            controls.set('.nh-light-slider span', { ...control(), hidden: true });
            // 监听 close 不应覆盖原生 close() 方法，事件在关闭之后单独派发。
            return Object.assign(el, {
                addEventListener(type, fn, { signal } = {}) {
                    if (type === 'close') {
                        this.closed = fn;
                        this.signal = signal;
                    } else this[type] = fn;
                },
                querySelector(key) {
                    if (!controls.has(key)) controls.set(key, control());
                    return $(key);
                },
                showModal() { this.open = true; },
                close() {
                    if (!this.open) return;
                    this.open = false;
                    queueMicrotask(() => { if (!this.signal?.aborted) this.closed?.(); });
                },
                remove() { this.isConnected = false; }
            });
        }
    };
    const win = {
        location: new URL('https://local.invalid/'),
        addEventListener() {}, innerWidth: 1600, innerHeight: 720, scrollY: 421, scrollX: 0,
        scrollTo({ top }) { this.scrollY = top; }
    };
    const meta = { pages: Array.from({ length: 9 }, (_, i) => ({ path: 'p' + (i + 1) })), total: 9 };
    const env = vm.createContext({
        document: doc, window: win, location: win.location, URL, crypto,
        history: { replaceState: assert.fail, pushState: assert.fail, back: assert.fail },
        AbortController, clearTimeout,
        setTimeout(fn, ms) {
            if (ms === 40) { refresh = fn; return; }
            return setTimeout(fn, ms);
        },
        matchMedia(query) {
            const mq = { query, matches: true, addEventListener(type, fn) { this[type] = fn; } };
            media.push(mq);
            return mq;
        },
        getGalleryNodes() { scans++; return []; },
        requestAnimationFrame(fn) { return raf.push(fn); },
        ResizeObserver: class {
            targets = new Set();
            constructor(fn) { this.fire = fn; resize.push(this); }
            observe(node) { this.targets.add(node); }
            unobserve(node) { assert.ok(this.targets.delete(node)); }
        },
        getUIText: key => key, getSettingsLanguage: () => lang, getGalleryNodeId: g => g.id,
        Config: { get: key => key === 'previewMode' ? mode : 'inline' }, GalleryMeta: { get: async () => meta },
        buildImageCandidateUrls: path => [path], Styles: { ensureFeatureStyles() {} },
        ImageLoader: { mobile: () => false, subscribe: ([url], priority) => ({
            promise: priority === 'preload' ? new Promise(() => {}) : Promise.resolve(url),
            cancel() { cancelled.push(url); }
        }) },
        ReadingModeStorage: { get(id) { assert.equal(id, '1'); return { page: saved }; } },
        ReadingMode: {
            isEnabled: () => enabled, isOpen: () => false,
            async openGallery(request) { starts.push(request); return false; }
        },
        console: { error: assert.fail, warn: assert.fail }
    });
    for (const name of ['dom-utils','preview-session','preview-seek','preview-modal','preview']) {
        const filename = 'src/modules/' + name + '.js';
        vm.runInContext(fs.readFileSync(filename, 'utf8'), env, { filename });
    }
    const { modal, lock } = vm.runInContext('({ modal: PreviewModal, lock: OverlayScrollLock })', env);
    vm.runInContext(bootstrap.slice(bootstrap.indexOf('    function handlePreviewKeyNavigation'),
        bootstrap.indexOf('    function isUserscriptPageName')), env);
    env.bindGlobalInteractions();
    const state = env.getPreviewState('1');
    const popup = control();
    env.applyPopupFrameSize(popup, state);
    const placeholder = popup.style.width;
    env.applyPopupFrameSize(popup, state, { pages: [{ width: 0, height: 1 }] });
    assert.deepEqual([state.popupFrameWidth, state.popupFrameHeight, state.popupFrameRatio], [null, null, null]);
    env.applyPopupFrameSize(popup, state, { pages: [{ width: 1600, height: 900 }] });
    assert.deepEqual([state.popupFrameWidth, state.popupFrameHeight], [1600, 900]);
    assert.equal(state.popupFrameRatio, 1600 / 900);
    assert.notEqual(popup.style.width, placeholder);
    console.log('[PASS] 悬停占位和无效尺寸不污染缓存，元数据到达后按横图重算');

    function mount(id) {
        const controller = new AbortController();
        const rect = bottom => () => { layout.push('read'); return { bottom, right: 160, width: 160, top: 50 }; };
        const img = { getBoundingClientRect: rect(200) };
        const remove = id === '1' ? { getBoundingClientRect: rect(50) } : null;
        const gallery = {
            isConnected: true, id, getBoundingClientRect: rect(216),
            querySelector: key => key === '.remove-button' ? remove : null,
            append(btn) {
                this.button = btn;
                btn.closest = () => this;
                btn.style = new Proxy({}, {
                    set(target, key, value) { layout.push('write'); target[key] = value; return true; }
                });
            }
        };
        const link = { href: 'https://outside.invalid/g/' + id + '/?tracker', closest: () => gallery, querySelector: () => img };
        modal.mount(gallery, link, id, controller.signal);
        return { gallery, img, controller, button: gallery.button };
    }
    const a = mount('1'), b = mount('2'), c = mount('3');
    assert.equal(resize.length, 1);
    const [observer] = resize;
    assert.equal(observer.targets.size, 7);
    observer.fire([...observer.targets].map(target => ({ target })));
    observer.fire([{ target: a.img }]);
    c.controller.abort();
    assert.equal(raf.length, 1);
    raf.shift()();
    assert.deepEqual(layout, [...Array(5).fill('read'), ...Array(4).fill('write')]);
    assert.equal(a.button.style.bottom, '24px');
    b.gallery.isConnected = false;
    observer.fire([{ target: b.img }]);
    raf.shift()();
    b.controller.abort();
    assert.equal(observer.targets.size, 3);
    assert.ok(observer.targets.has(a.img) && observer.targets.has(a.gallery));
    console.log('[PASS] 三张卡片共用一个 ResizeObserver，一帧内先读后写，移除和中止只释放对应目标');

    const launch = async () => {
        a.button.onclick({ stopPropagation() {} });
        await tick();
        assert.ok(root.open && lock.isLocked());
        while (raf.length) raf.shift()();
    };
    await launch();
    assert.equal($('.nh-light-detail').href, 'https://local.invalid/g/1/');
    console.log('[PASS] 跨源 <base> 与站外封面链接不会改变灯箱详情链接的来源');
    const previous = root, sessionId = modal.sessionId;
    const pending = $('img');
    const actions = $('.nh-light-actions');
    assert.equal(actions.parentElement, $('.nh-light-top'));
    assert.equal(media.length, 2);
    assert.match(media[0].query, /900px/);
    for (const mq of media) {
        mq.matches = false;
        mq.change();
        refresh();
        assert.equal(modal.sessionId, sessionId);
        assert.equal(actions.parentElement, $('.nh-light-bottom'));
        assert.ok(root.open && lock.isLocked());
    }
    assert.equal(scans, 0);
    root.close();
    await tick();
    assert.ok(!lock.isLocked() && !previous.isConnected && previous.signal.aborted);
    assert.deepEqual([previous.oncancel, previous.onclick, previous.onkeydown], [null, null, null]);
    assert.equal(modal.sessionId, undefined);
    assert.equal(pending.onload, null);
    assert.deepEqual(cancelled, ['p2', 'p3']);
    await launch();
    previous.closed();
    assert.ok(modal.sessionId !== sessionId && root.open && lock.isLocked());
    assert.equal(cancelled.length, 2);
    console.log('[PASS] 详情使用站内数字 ID，跨 900px 和指针切换保留灯箱，原生 close 释放锁和预取，重开不受旧事件影响');
    const first = $('img');
    assert.equal(first.src, 'p1');
    assert.ok(first.hidden && !$('.nh-light-wait').hidden);
    first.onload();
    assert.ok(!first.hidden && $('.nh-light-wait').hidden);
    for (const modifier of ['ctrlKey','metaKey']) {
        root.wheel({ [modifier]: true, deltaY: 100, preventDefault: assert.fail, stopPropagation: assert.fail });
    }
    assert.equal($('input').value, 1);
    $('.nh-light-next').onclick();
    assert.ok(!first.hidden && first.src === 'p1' && !$('.nh-light-wait').hidden);
    await tick();
    assert.equal($('img'), first);
    images.at(-1).onerror();
    assert.ok(!$('.nh-light-retry').hidden && !first.hidden && first.src === 'p1');
    $('.nh-light-retry').onclick();
    await tick();
    const stale = images.at(-1);
    const lateLoad = stale.onload;
    $('.nh-light-next').onclick();
    await tick();
    assert.equal(stale.onload, null);
    lateLoad();
    assert.equal($('img'), first);
    images.at(-1).onload();
    assert.equal($('img').src, 'p3');
    assert.ok(!$('img').hidden && $('.nh-light-wait').hidden && $('.nh-light-retry').hidden);
    console.log('[PASS] 修饰键滚轮放行，灯箱换页保留旧图，真实图片报错可重试且迟到事件不覆盖新页');

    const read = $('.nh-light-read'), resume = $('.nh-light-resume');
    assert.equal(read.textContent, '从当前预览页读');
    assert.equal(resume.textContent, '继续第 7 页');
    const opening = read.onclick();
    assert.ok(read.disabled && resume.disabled);
    await resume.onclick();
    await opening;
    await resume.onclick();
    assert.deepEqual(starts.map(r => [r.galleryId, r.source, r.startPage]), [['1','preview',3], ['1','preview',7]]);
    assert.ok(starts.every(r => r.previewSessionId === modal.sessionId && r.returnFocus === a.button));
    const tags = $('.nh-light-tags');
    const esc = { key: 'Escape', stopPropagation() {}, preventDefault() {} };
    tags.onclick();
    assert.ok(!$('aside').hidden);
    root.onkeydown(esc);
    assert.ok($('aside').hidden && tags.focused && root.open && lock.isLocked());
    assert.equal(tags['aria-expanded'], 'false');
    root.onkeydown({ ...esc, repeat: true });
    assert.ok(root.open);
    win.scrollY = 0;
    root.onkeydown(esc);
    assert.ok(!root.open && !lock.isLocked());
    assert.equal(win.scrollY, 421);
    lang = 'en';
    saved = 17;
    await launch();
    assert.equal($('.nh-light-resume').textContent, 'Resume at page 9');
    $('.nh-light-tags').onclick();
    root.oncancel(esc);
    assert.ok(root.open && $('aside').hidden);
    root.oncancel(esc);
    saved = 1;
    await launch();
    assert.ok(!$('.nh-light-resume') && !$('.nh-light-actions').hidden);
    modal.close();
    enabled = false;
    saved = 7;
    await launch();
    assert.ok(!$('.nh-light-resume') && $('.nh-light-actions').hidden);
    a.controller.abort();
    assert.equal(observer.targets.size, 0);
    assert.ok(!root.open && !lock.isLocked());
    console.log('[PASS] Esc 与 cancel 优先关闭标签抽屉，续读与当前页分流，单按钮、禁用和滚动恢复正常');

    for (const nextMode of ['off', 'inline', 'hover']) {
        mode = nextMode;
        for (const mq of media) mq.change();
        refresh();
        assert.equal(scans, mode === 'hover' ? 1 : 0);
    }
    mode = 'inline';

    // 复用真实 seek 控制器，区分丢失捕获与正常松手后的隐式释放。
    const seek = {
        getBoundingClientRect: () => ({ left: 0, width: 90 }),
        setPointerCapture(id) { this.captured = id; },
        hasPointerCapture(id) { return id === this.captured; },
        releasePointerCapture() { this.captured = null; }
    };
    const makeClasses = () => {
        const names = new Set();
        return {
            contains: name => names.has(name), add: name => names.add(name), remove: name => names.delete(name),
            toggle: (name, on) => on ? names.add(name) : names.delete(name)
        };
    };
    const trigger = control(), inlineTags = {...control(), classList:makeClasses(), contains:()=>false};
    const fill = control(), tip = control();
    const parts = {'.tag-trigger':trigger, '.tag-popup':inlineTags, '.seek-container':seek, '.seek-fill':fill, '.seek-tooltip':tip};
    const ui = { ...control(), dataset: {}, classList: makeClasses(), contains: node => Object.values(parts).includes(node),
        get dragging() { return this.classList.contains('is-dragging'); },
        remove() { this.isConnected = false; },
        querySelector: key => parts[key] || control() };
    seek.parentElement = ui;
    env.bindPreviewOwnership();
    doc.createElement = () => ui;
    const link = { href: '/g/12/', style: {}, appendChild(node) { assert.equal(node, ui); node.parentElement = this; } };
    const written = [], subscriptions = [];
    const cover = { ...control(), clientWidth:100, classList:makeClasses(),
        getAttribute: name => name === 'src' ? cover.src : null,
        set src(value) { written.push(value); }, get src() { return written.at(-1) || '/cover.png'; }
    };
    const foreign = { className: 'inline-preview-ui', matches: selector => selector === '.inline-preview-ui', remove: assert.fail };
    const host = {'.inline-preview-ui':foreign, '.tag-popup':{innerHTML:'host',classList:{add:assert.fail}},
        '.seek-fill':{style:{width:'17%'}}, '.seek-tooltip':{textContent:'host tip'}};
    const gallery = { ...control(), classList:makeClasses(), dataset:{nhThumbOrigin:'https://outside.invalid'}, id:'12',
        querySelector: key => key === 'a.cover' ? link
            : key === 'a.cover img:not(.inline-preview-ui *, .tag-popup *)' ? cover : host[key] };
    env.GALLERY_SELECTORS = { coverLink: 'a.cover', coverImage:'a.cover img' };
    env.GALLERY_STATE_CLASSES = { previewing: 'is-previewing' };
    const jumps = [];
    const update = env.updatePreview;
    env.updatePreview = (_, page) => jumps.push(page);
    env.initPreviewUI(gallery);
    assert.equal(ui.dataset.nhOwned, '1');
    const pointer = (pointerId, clientX) => ({ pointerId, clientX, button: 0, preventDefault() {}, stopPropagation() {} });
    const down = pointer(8, 12), up = pointer(8, 89);
    for (const cancel of ['onpointercancel','onlostpointercapture']) {
        seek.onpointerdown(down);
        assert.ok(ui.dragging && seek.hasPointerCapture(8));
        seek[cancel](down);
        seek.onpointerup(up);
        await tick();
        assert.ok(!ui.dragging && !seek.hasPointerCapture(8));
        assert.deepEqual(jumps, []);
    }
    seek.onpointerdown(down);
    seek.onpointerup(pointer(9, 50));
    assert.ok(ui.dragging);
    seek.onpointermove(pointer(8, 60));
    seek.onpointerup(up);
    seek.onlostpointercapture(up);
    await tick();
    assert.deepEqual(jumps, [9]);
    assert.ok(!ui.dragging && !seek.hasPointerCapture(8));
    console.log('[PASS] 内联拖动区分多指、取消、丢失捕获与正常松手，元数据晚返回时只提交有效跳页');
    env.updatePreview = update;
    vm.runInContext(fs.readFileSync('src/modules/cdn-utils.js', 'utf8'), env);
    env.NhentaiUserscriptBridge = {
        getThumbUrl: () => 'https://outside.invalid/bridge-thumb',
        getImageUrl: () => 'https://outside.invalid/bridge-image'
    };
    const cdn = vm.runInContext('CDN', env);
    cdn.thumbServers = ['https://outside.invalid','https://thumbs.nhentai.net/'];
    env.ImageLoader.subscribe = urls => {
        subscriptions.push(...urls);
        return {promise: Promise.resolve(urls[0]), cancel() {}};
    };
    const rejected = ['https://outside.invalid/p', 'https://t1.nhentai.net.example.org/p', 'https://other.nhentai.net/p',
        'https://user:pw@t1.nhentai.net/p', 'https://user@local.invalid/p', 'http://i1.nhentai.net/p',
        'https://t2.nhentai.net:8443/p', 'https://t1.nhentai.net:bad/p', '//outside.invalid/p', '/\\outside.invalid/p',
        'https://@t2.nhentai.net/p', 'https://t2.nhentai.net:/p', 'https://t2.nhentai.net:65536/p',
        'data:image/png;base64,AA==', 'blob:https://local.invalid/id', 'javascript:void(0)', 'https://[', null, {}];
    for (const thumbnail of rejected) {
        const page = {thumbnail,thumbnailWidth:200};
        assert.equal(env.buildInlineThumbnailUrl(gallery,cover,page),'');
        meta.pages[0] = page;
        await update(gallery, 1, true);
    }
    assert.deepEqual(subscriptions, []);
    assert.deepEqual(written, []);
    for (const value of ['/img.jpg', 'https://local.invalid/img.jpg','https://t.nhentai.net/p',
        'https://i2.nhentai.net/p','https://thumbs.nhentai.net/p']) {
        assert.equal(env.buildInlineThumbnailUrl(gallery,cover,{thumbnail:value,thumbnailWidth:200}),new URL(value,win.location).href);
    }
    meta.pages[1] = {thumbnail:'galleries/12/2t.jpg',thumbnailWidth:200,path:'galleries/12/2.jpg'};
    await update(gallery, 2, true);
    assert.deepEqual(written, ['https://thumbs.nhentai.net/galleries/12/2t.jpg']);
    meta.pages[1].thumbnail = rejected[0];
    await update(gallery, 2, true);
    assert.equal(written.at(-1),'https://i1.nhentai.net/galleries/12/2.jpg');
    assert.ok(subscriptions.every(url => new URL(url).hostname.endsWith('.nhentai.net')));
    console.log('[PASS] 站外、非法端口、用户信息、非 HTTP(S) 和恶意 CDN 候选不订阅、不写入 img.src，正常缩略图和原图回退可用');
    assert.ok(inlineTags.classList.contains('is-loaded') && inlineTags.innerHTML.includes('preview_no_tags'));
    assert.equal(fill.style.width, (2 / 9 * 100) + '%');
    assert.equal(tip.textContent, 'preview_page_prefix9');
    assert.equal(host['.tag-popup'].innerHTML, 'host');
    assert.equal(host['.seek-fill'].style.width, '17%');
    assert.equal(host['.seek-tooltip'].textContent, 'host tip');
    console.log('[PASS] 宿主同名 inline-preview-ui、tag-popup、seek-fill、seek-tooltip 保持原样');
    assert.match(ui.innerHTML, /<button type="button" class="tag-trigger" aria-expanded="false">/);
    const activate = (fn, key) => {
        let prevented = false, stopped = false;
        fn({key, preventDefault() { prevented = true; }, stopPropagation() { stopped = true; }});
        assert.ok(prevented && stopped);
    };
    const expanded = open => {
        assert.equal(trigger['aria-expanded'], String(open));
        assert.equal(ui.classList.contains('is-tags-open'), open);
    };
    trigger.onpointerenter({pointerType:'touch'});
    assert.ok(!ui.classList.contains('is-tags-open'));
    for (const key of [undefined, 'Enter', ' ']) {
        const fn = key ? trigger.onkeydown : trigger.onclick;
        activate(fn, key);
        expanded(true);
        activate(inlineTags.onclick);
        activate(fn, key);
        expanded(false);
    }
    trigger.onpointerenter({pointerType:'mouse'});
    expanded(true);
    trigger.onpointerleave({relatedTarget:null});
    expanded(false);
    activate(trigger.onclick);
    ui.onfocusout({relatedTarget:inlineTags});
    expanded(true);
    activate(inlineTags.onkeydown, 'Escape');
    expanded(false);
    activate(trigger.onclick);
    ui.onfocusout({relatedTarget:null});
    expanded(false);
    activate(trigger.onclick);
    activate(trigger.onkeydown, 'Escape');
    expanded(false);
    await tick();
    const previewCss = fs.readFileSync('src/styles/preview.css','utf8');
    assert.doesNotMatch(previewCss, /^\.gallery\s*\{/m);
    assert.match(previewCss, /\.is-tags-open \.tag-popup\s*\{[^}]*display: block/);
    console.log('[PASS] 标签按钮轻触、Enter、Space 切换并阻止封面跳转，支持鼠标悬停与 Esc 收起');
    vm.runInContext(fs.readFileSync('src/modules/gallery-runtime-bridge.js', 'utf8'), env);
    link.dataset = {};
    link.querySelectorAll = gallery.querySelectorAll = selector => {
        if (!selector.includes('.inline-preview-ui')) return [];
        assert.ok(selector.includes('.inline-preview-ui[data-nh-owned="1"]'), selector);
        return ui.isConnected ? [ui] : [];
    };
    env.resetSingleGalleryEnhancementState(gallery);
    assert.ok(!ui.isConnected);
    const css = fs.readFileSync('src/styles/base.css','utf8');
    assert.match(css, /@keyframes nh-fade-in\b/);
    assert.doesNotMatch(css, /\bfadeIn\b/);
    assert.match(css, /\.inline-preview-ui\[data-nh-owned="1"\] \.tag-popup\s*\{[^}]*border-box[^}]*min\([^)]*100% - 10px[^)]*100vw - 20px/);
    console.log('[PASS] 复用封面时仅移除带归属标记的内联预览，保留宿主同名元素');
}
