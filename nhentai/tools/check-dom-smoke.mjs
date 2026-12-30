// Optional no-layout smoke test, e.g. node tools/check-dom-smoke.mjs path/to/happy-dom
// This tests the shipped bundle, without launching a browser or accessing the network.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { fixture, exposePagination } from './check-browser-fixture.mjs';

const require = createRequire(import.meta.url);
const { Window } = await import(pathToFileURL(require.resolve(process.argv[2] ? path.resolve(process.argv[2]) : 'happy-dom')));
const mobile=process.argv.includes('--mobile');
const makeWindow = path => new Window({url:'https://offline.invalid'+path,width:mobile?390:1440,height:mobile?844:900,settings:{
    disableJavaScriptFileLoading:true,enableImageFileLoading:false,
    navigation:{disableMainFrameNavigation:true,disableChildFrameNavigation:true,disableChildPageNavigation:true}
}});
const win = makeWindow('/');
const bundle = fs.readFileSync(new URL('../nhentai-pro.user.js',import.meta.url),'utf8');
const doc = win.document;
const $ = selector => doc.querySelector(selector);
const count = selector => doc.querySelectorAll(selector).length;
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
const key = (target,k) => target.dispatchEvent(new win.KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}));
const saveSettings = async () => {
    $('#nh-settings-save').click();
    await pause(0);
    assert.ok(!$('#nh-settings-overlay'));
};
const mode = async value => {
    $('#nh-web-settings-btn a').click();
    $('[name=nh-preview-mode][value='+value+']').click();
    assert.deepEqual([...doc.querySelectorAll('[name=nh-preview-mode]')].filter(el=>el.checked).map(el=>el.value),[value]);
    // happy-dom 21 可能缓存了上一次 :checked 的节点，先验证实际选中值再使缓存失效。
    const group = $('.nh-mode-group');
    if (!group.querySelector(':checked').checked) {
        group.querySelector(':checked').removeAttribute('checked');
    }
    assert.equal(group.querySelector(':checked').value,value);
    await saveSettings();
    assert.equal(JSON.parse(win.lab.gm.user_settings).previewMode,value);
};
function installFixture(win) {
    const doc = win.document;
    // happy-dom 提供 HTMLOptionElement，但部分版本缺少浏览器的 Option 构造器。
    win.Option ??= function Option(text, value) {
        return Object.assign(doc.createElement('option'), { textContent: text, value });
    };
    const html=fixture();
    doc.write(html.split('<script>')[0]+'</body></html>');
    let index=0;
    win.HTMLCanvasElement.prototype.getContext=()=>new Proxy({},{
        get:(_,k)=>k==='createLinearGradient'?()=>({addColorStop(){}}):()=>{}
    });
    win.HTMLCanvasElement.prototype.toDataURL=()=> 'data:image/png;base64,'+Buffer.from(String(++index)).toString('base64');
    win.Response=Response;
    const src=Object.getOwnPropertyDescriptor(win.HTMLImageElement.prototype,'src');
    Object.defineProperty(win.HTMLImageElement.prototype,'src',{...src,set(value){
        if (this.isConnected) src.set.call(this,value);
        queueMicrotask(()=>this.dispatchEvent(new win.Event(value.endsWith('AA==')?'error':'load')));
    }});
    win.eval(html.split('<script>')[1].split('</script>')[0]);
}

async function checkStayStartup() {
    const a = makeWindow('/'), b = makeWindow('/?private-sentinel'), c = makeWindow('/#nh-startup');
    const d = makeWindow('/?private-address'), e = makeWindow('/#nh-startup');
    const pages = [a,b,c,d,e], selectors = ['#nh-web-settings-btn','#nh-library-nav-btn','#nh-lang-filter'];
    const mounts = page => selectors.map(s=>page.document.querySelectorAll(s).length);
    const ready = page => mounts(page).every(n=>n===1);
    const wait = async (fn, label) => {
        const until = performance.now()+5000;
        while (!fn() && performance.now()<until) await pause(20);
        assert.ok(fn(),label);
    };
    try {
        for (const page of pages) {
            installFixture(page);
            page.GM_info = {scriptHandler:'stay'};
            page.GM_registerMenuCommand = () => { page.lab.menus = (page.lab.menus || 0)+1; };
            page.sessionStorage.setItem('nh-tip-v1-preview','1');
        }
        // 同一份 GM 数据，同时有前台页、后台页、迟到的导航栏；后台页丢失 DOMContentLoaded。
        const probe = fs.readFileSync(new URL('./nhentai-stay-check.user.js',import.meta.url),'utf8');
        a.eval(probe);
        a.eval(probe);
        const status = page => page.document.querySelector('#nh-stay-check button');
        assert.equal(a.document.querySelectorAll('#nh-stay-check').length,1);
        assert.match(status(a).textContent,/主脚本未响应/);
        const shared = a.lab.gm;
        shared.nh_reading_mode_layout_preset_v2 = true;
        let hidden = true, reads = 0;
        Object.defineProperty(b.document,'hidden',{configurable:true,get:()=>hidden});
        let progressReads=0;
        b.GM_getValue = async (key,fallback) => {
            reads++;
            if (key==='nh_reading_mode_progress_v1') progressReads++;
            return shared[key] ?? fallback;
        };
        b.GM_setValue = async (key,value) => { shared[key] = value; };
        b.GM_addValueChangeListener = () => Promise.reject(Error('not supported'));
        const nav = b.document.querySelector('nav');
        nav.remove();
        a.eval(bundle);
        b.eval(bundle);
        b.eval(bundle);
        await wait(()=>ready(a),'foreground startup');
        assert.match(status(a).textContent,/主脚本已挂载/);
        b.eval(probe);
        assert.match(status(b).textContent,/已响应，未见菜单/);
        assert.deepEqual(mounts(b),[0,0,0]);
        assert.equal(reads,0,'do not make GM calls in background before activation');
        hidden = false;
        b.document.dispatchEvent(new b.Event('visibilitychange'));
        b.dispatchEvent(new b.Event('focus'));
        await wait(()=>b.lab.menus>=2,'second tab boot without navigation');
        b.document.body.prepend(nav);
        await wait(()=>ready(b),'late navbar on second tab');
        assert.ok(reads>0);
        b.eval(bundle);
        await pause(220);
        const menus = b.lab.menus;
        progressReads=0;
        const style = b.document.querySelector('[data-nh-style-key="critical-base"]');
        style.remove();
        for (const item of nav.querySelectorAll('.nh-nav-item')) item.remove();
        for (let n=0;n<3;n++) {
            b.dispatchEvent(new b.PageTransitionEvent('pageshow',{persisted:true}));
            b.document.dispatchEvent(new b.Event('visibilitychange'));
            b.dispatchEvent(new b.Event('focus'));
        }
        await wait(()=>ready(b) && style.isConnected,'second tab restoration');
        await pause(220);
        assert.equal(b.lab.menus,menus,'no duplicate registration');
        assert.equal(progressReads,1,'foreground event burst refreshes watched progress once');
        for (const page of [a,b]) {
            assert.ok(ready(page));
            assert.equal(page.document.querySelectorAll('[data-nh-style-key="critical-base"]').length,1);
            assert.equal(page.document.querySelector('#nh-startup-btn'),null);
        }
        b.location.hash = 'nh-startup';
        await wait(()=>b.document.querySelector('#nh-startup-panel pre'),'hash entry');
        const info = b.document.querySelector('#nh-startup-panel pre').textContent;
        assert.match(info,/Stay \/ async/);
        assert.match(info,/后台 → 前台/);
        assert.match(info,/1 \/ 1 \/ 1/);
        assert.doesNotMatch(info,/private-sentinel|offline\.invalid|user_settings|https?:/);
        assert.equal(a.document.querySelector('#nh-startup-panel'),null);
        status(a).click();
        const panel=a.document.querySelector('#nh-startup-panel');
        assert.ok(panel);
        panel.remove();
        await wait(()=>panel.isConnected,'restore diagnostics after hydration');
        panel.querySelector('button:last-child').click();
        a.history.replaceState({},'', '/#nh-startup');
        await wait(()=>a.document.querySelector('#nh-startup-panel'),'silent hash update');
        a.document.querySelector('#nh-stay-check button:last-child').click();
        a.dispatchEvent(new a.Event('pageshow'));
        assert.equal(status(a),null);
        console.log('PASS Independent Stay check before and after main, silent hash navigation and hydrated DOM');
        // 页面数据接口异常不能使菜单整体消失，报告中不能泄漏错误正文。
        c.nhentai_userscript_v1 = {onUpdate(){ throw new TypeError('SENSITIVE_ERROR'); }};
        c.eval(bundle);
        await wait(()=>ready(c) && c.document.querySelector('#nh-startup-panel pre')?.textContent.includes('TypeError'),'isolate optional startup errors');
        assert.doesNotMatch(c.document.querySelector('#nh-startup-panel pre').textContent,/SENSITIVE_ERROR/);
        // 检查设置入口根本未挂载时的救援入口，以及超时读取不得覆盖原有设置。
        d.matchMedia = () => { throw new TypeError('PRIVATE_MODULE_DETAILS'); };
        assert.throws(()=>d.eval(bundle),/PRIVATE_MODULE_DETAILS/);
        assert.deepEqual(mounts(d),[0,0,0]);
        const emergency = d.document.querySelector('#nh-startup-btn');
        assert.ok(emergency);
        emergency.click();
        const diagnostic = d.document.querySelector('#nh-startup-panel pre').textContent;
        assert.match(diagnostic,/modules \(TypeError\)/);
        assert.doesNotMatch(diagnostic,/PRIVATE_MODULE_DETAILS|private-address/);
        const settings = e.lab.gm.user_settings;
        e.GM_getValue = (key,fallback) => key==='user_settings' ? new Promise(()=>{}) : Promise.resolve(e.lab.gm[key] ?? fallback);
        e.eval(bundle);
        await wait(()=>e.document.querySelector('#nh-startup-panel pre')?.textContent.includes('读取存储'),'diagnostics during storage wait');
        await wait(()=>ready(e),'storage timeout fallback');
        assert.match(e.document.querySelector('#nh-startup-panel pre').textContent,/启动读取失败数\s+1/);
        assert.equal(e.lab.gm.user_settings,settings);
        console.log('PASS Stay foreground, hidden async GM, late navigation, duplicate injection, BFCache, safe diagnostic panel');
        console.log('PASS Early module failure and stalled GM read are diagnosable without opening settings');
    } finally {
        await Promise.all(pages.map(page=>page.happyDOM.close()));
    }
}

async function checkNumericPreferences() {
    const page = makeWindow('/?numeric');
    try {
        installFixture(page);
        page.eval(exposePagination(bundle));
        const doc = page.document;
        const end = performance.now() + 4000;
        while (!doc.querySelector('.nh-preferred-badge') && performance.now() < end) await pause(20);
        assert.equal(doc.querySelector('.nh-preferred-badge')?.textContent, '★');
        // 模拟 1024×900 两行卡片不足一屏，哨兵先于用户点击触发。
        const scroll = page.lab.infinite;
        Object.defineProperty(doc.scrollingElement || doc.documentElement, 'scrollHeight', { value: page.innerHeight });
        assert.ok(scroll.hasUserScrollActivation());
        scroll.checkSentinelVisibility('short-page');
        while (scroll.isLoadingState() && performance.now() < end) await pause(10);
        assert.ok(!scroll.isLoadingState());
        doc.querySelector('.nh-filter-toggle').click();
        const only = [...doc.querySelectorAll('#nh-filter-panel label')].find(el => el.textContent === '仅看命中');
        only.querySelector('input').click();
        const visible = doc.querySelectorAll('.gallery:not(.nh-helper-hidden)');
        assert.equal(visible.length, 1, JSON.stringify({ requests: page.lab.requests,
            visible: [...visible].map(card => card.querySelector('a.cover').getAttribute('href')) }));
        assert.equal(visible[0].querySelector('a.cover').getAttribute('href'), '/g/102/');
        assert.equal(doc.querySelectorAll('.nh-page-number').length, 0);
        assert.deepEqual([...page.lab.requests].filter(r => /\/(galleries|gallery|tags)[/?]/.test(r)),
            ['/api/v2/galleries?page=1', '/api/v2/tags/tag/big-breasts']);
        assert.deepEqual([...page.lab.errors], []);
        console.log('PASS numeric preferences, one list, one tag, zero detail requests');
    } finally {
        await page.happyDOM.close();
    }
}

async function checkAutoEnter() {
    const page = makeWindow('/g/111/');
    try {
        installFixture(page);
        const doc = page.document;
        const $ = selector => doc.querySelector(selector);
        const { lab } = page;
        const related = $('.gallery');
        const detail = '<div id="bigcontainer"><div id="info"><div class="buttons '
            + (mobile ? 'svelte-abc' : 'btn-group') + '"></div></div></div>';
        $('#content').innerHTML = detail;
        $('#content').append(related);
        lab.gm.user_settings = JSON.stringify({ readingModeAutoEnter:true, enableMetaPersistentCache:false });
        lab.gm.nh_reading_mode_progress_v1 = JSON.stringify({111:{page:7,total:500,updatedAt:1}});
        const wait = async predicate => {
            const end = performance.now()+4000;
            while (!predicate() && performance.now()<end) await pause(20);
            assert.ok(predicate(), String(predicate)+' at '+page.location.pathname);
        };
        const navigate = pathname => page.history.pushState({},'',pathname);
        const overlay = () => $('#nh-reading-overlay');
        const mounted = [];
        new page.MutationObserver(records => {
            for (const record of records) for (const node of record.addedNodes) {
                if (node.id==='nh-reading-overlay') mounted.push(page.location.pathname);
            }
        }).observe(doc.body,{childList:true,subtree:true});
        page.nhentai_data_v1 = {page:'galleryDetail'};
        page.eval(bundle.replace('const Bootstrap = {',
            'Object.assign(window.lab,{ReadingMode,GalleryMeta,OverlayScrollLock}); const Bootstrap = {'));
        const reader = lab.ReadingMode;
        await wait(overlay);
        assert.equal($('.nh-reading-tool-page-input').value,'7');
        const tip=overlay().querySelector('.nh-first-tip');
        assert.ok(tip && !tip.classList.contains('nh-tip-dismissed'));
        reader.scheduleToolsAutoHide(30);
        await wait(()=>!overlay().classList.contains('is-tools-visible'));
        assert.ok(tip.classList.contains('nh-tip-dismissed'));
        reader.showTools();
        assert.ok(tip.classList.contains('nh-tip-dismissed'));
        console.log('PASS One-time reader hint follows toolbar auto-hide and stays dismissed');
        overlay().dispatchEvent(new page.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
        assert.ok(!overlay() && doc.activeElement===$('#nh-reading-mode-btn'));
        $('#bigcontainer').outerHTML = detail;
        for (let i=0;i<5;i++) reader.refresh();
        await pause(350);
        assert.ok(!overlay() && $('#nh-reading-mode-btn'));
        assert.deepEqual(mounted,['/g/111/']);
        console.log('PASS direct gallery auto-enter once, saved page, Esc focus, DOM rebuild and refresh');

        const updatePage = name => {
            page.nhentai_data_v1 = {page:name};
            page.dispatchEvent(new page.Event('nhentai:update'));
        };
        updatePage('gallery');
        assert.ok(!$('#nh-reading-mode-btn'), 'bridge unmounted detail controls');
        updatePage('galleryDetail');
        assert.ok($('#nh-reading-mode-btn'), 'bridge remounted detail controls');
        await pause(150);
        assert.equal(page.location.pathname,'/g/111/');
        assert.ok(!overlay() && !reader.pendingOpen);
        assert.deepEqual(mounted,['/g/111/']);
        console.log('PASS same-URL galleryDetail → gallery → galleryDetail does not re-enter after Esc');

        navigate('/g/222/');
        await wait(()=>overlay() && reader.currentGalleryId==='222');
        const active = overlay();
        updatePage('gallery');
        assert.ok(overlay()===active && !$('#nh-reading-mode-btn'));
        updatePage('galleryDetail');
        assert.ok(overlay()===active && $('#nh-reading-mode-btn') && lab.OverlayScrollLock.isLocked());
        $('.nh-reading-close').click();
        reader.refresh();
        assert.ok(!overlay() && doc.activeElement===$('#nh-reading-mode-btn'));
        console.log('PASS active reader survives same-URL bridge remount and returns focus to the new button');
        navigate('/g/111/');
        await wait(overlay);
        navigate('/');
        navigate('/g/111/');
        await wait(()=>overlay() && mounted.length===4);
        assert.deepEqual(mounted,['/g/111/','/g/222/','/g/111/','/g/111/']);
        for (const path of ['/g/111/1/','/search/?q=test','/user/favorites','/user/settings','/']) {
            navigate(path);
            await pause(60);
            assert.ok(!overlay() && !reader.pendingOpen, path);
        }
        console.log('PASS related galleries, immediate leave and re-entry, single page and non-detail exclusions');

        const blocked = async (path,selector,close) => {
            await wait(()=>$(selector));
            navigate(path);
            await pause(80);
            if ($(selector)) close();
            reader.refresh();
            await pause(60);
            assert.ok(!overlay() && !reader.pendingOpen && !$(selector),path);
        };
        $('#nh-web-settings-btn a').click();
        await blocked('/g/301/','#nh-settings-overlay',()=>$('#nh-settings-cancel').click());
        $('#nh-library-nav-btn').click();
        await blocked('/g/302/','#nh-library-overlay',()=>doc.activeElement.dispatchEvent(
            new page.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})));
        const modal = doc.createElement('div');
        modal.setAttribute('aria-modal','true');
        doc.body.append(modal);
        await blocked('/g/303/','div[aria-modal="true"]',()=>modal.remove());
        $('.nh-preview-launch-btn').click();
        await blocked('/g/304/','#nh-preview-modal',()=>$('.nh-light-close').click());
        const dialog = doc.createElement('dialog');
        doc.body.append(dialog);
        dialog.show();
        await blocked('/g/305/','dialog[open]',()=>dialog.close());
        dialog.setAttribute('aria-hidden','true');
        dialog.show();
        await blocked('/g/306/','dialog[open]',()=>dialog.close());
        assert.equal(mounted.length,4);
        console.log('PASS settings, library, visible ARIA modal, lightbox and non-modal dialog block the entire visit');

        const get = lab.GalleryMeta.get.bind(lab.GalleryMeta);
        const requests = [];
        let release, rejectRequest;
        lab.GalleryMeta.get = (id,options) => {
            if (options?.priority!=='interactive') return get(id,options);
            requests.push(id);
            return new Promise((resolve,reject)=>{ release=resolve; rejectRequest=reject; });
        };
        navigate('/g/333/');
        await wait(()=>requests.length===1);
        navigate('/');
        release({pages:[{w:100,h:200,t:'p'}]});
        await pause(80);
        assert.ok(!overlay() && !reader.pendingOpen);
        navigate('/g/404/');
        await wait(()=>requests.length===2);
        release(null);
        await wait(()=>!reader.pendingOpen);
        reader.refresh();
        $('#bigcontainer').outerHTML = detail;
        await pause(400);
        assert.deepEqual(requests,['333','404']);
        assert.ok(!overlay() && !reader.pendingOpen && mounted.length===4);
        assert.equal(lab.errors.length,0);
        console.log('PASS stale metadata ignored on leave, failed metadata never retried');

        navigate('/g/503/');
        await wait(()=>requests.length===3);
        const error = new Error('fixture metadata failure');
        const logError = page.console.error;
        const errors = [];
        page.console.error = (...args)=>errors.push(args);
        try {
            rejectRequest(error);
            await wait(()=>!reader.pendingOpen);
        } finally {
            page.console.error = logError;
        }
        assert.equal(errors.length,1);
        assert.equal(errors[0].at(-1),error);
        reader.refresh();
        updatePage('gallery');
        updatePage('galleryDetail');
        await pause(400);
        assert.deepEqual(requests,['333','404','503']);
        assert.ok(!overlay() && !reader.pendingOpen && !reader.sessionId && mounted.length===4);
        assert.ok(!$('#nh-reading-mode-btn').classList.contains('is-loading'));
        assert.ok(!lab.OverlayScrollLock.isLocked() && !doc.documentElement.classList.contains('nh-scroll-locked'));
        assert.equal(lab.errors.length,0);
        console.log('PASS rejected metadata clears pending state and scroll lock without retry on refresh or remount');
    } finally {
        await page.happyDOM.close();
    }
}

try {
    // Layout, drawing and network are deliberately unavailable. Simulate only bitmap load completion.
    await checkStayStartup();
    await checkNumericPreferences();
    await checkAutoEnter();
    installFixture(win);
    let index=0;
    const media=new Map();
    win.matchMedia=query=>{
        if(!media.has(query)) {
            const listener=new win.EventTarget();
            listener.matches=query.includes('hover: hover') || query.includes('width >') ? !mobile
                : mobile && (query.includes('max-width') || query.includes('pointer: coarse'));
            media.set(query,listener);
        }
        return media.get(query);
    };
    // happy-dom 21.0.4 在解析 selected 时可能返回 -1 或错选第二项。
    // 只在模拟器复现缺陷时，按 HTML 的 selected 属性初始化单选框。
    const probe=doc.createElement('div');
    probe.innerHTML='<select><option></option><option></option><option selected></option></select>';
    if (probe.firstElementChild.selectedIndex!==2) {
        const htmlProp=Object.getOwnPropertyDescriptor(win.Element.prototype,'innerHTML');
        Object.defineProperty(win.HTMLDivElement.prototype,'innerHTML',{...htmlProp,set(markup){
            htmlProp.set.call(this,markup);
            if(this.id!=='nh-settings-overlay') return;
            for(const select of this.querySelectorAll('select:not([multiple])')){
                const options=Array.from(select.options);
                const index=options.findLastIndex(o=>o.hasAttribute('selected'));
                if(index>=0) select.selectedIndex=index;
            }
        }});
    }
    // Run the actual search Worker source asynchronously in a separate VM context.
    const blobs = new Map();
    win.URL.createObjectURL=blob=>{const id='blob:'+index++;blobs.set(id,blob);return id;};
    win.URL.revokeObjectURL=id=>blobs.delete(id);
    win.Worker=class {
        constructor(url) {
            this.ready=blobs.get(url).text().then(code=>{
                const self={postMessage:data=>setTimeout(()=>this.onmessage?.({data}),15)};
                vm.runInNewContext(code,{self,postMessage:self.postMessage});
                return self;
            });
        }
        postMessage(data){ this.ready.then(self=>self.onmessage({data})); }
        terminate(){ this.onmessage=null; }
    };
    // happy-dom 不排版，只给原站菜单提供方向和可见性，新增按钮仍使用产物中的 CSS。
    const menuLeft = $('.menu.left'), hamburger = $('.hamburger');
    const nativeLinks = [...menuLeft.children];
    for (const el of [hamburger,menuLeft,...nativeLinks]) {
        if (!win.getComputedStyle(el).visibility) el.style.visibility = 'visible';
    }
    const openMenu = () => !mobile || $('.collapse').classList.contains('open');
    const nativeRect = i => ({ width: 50, height: 44, left: mobile ? 0 : 50*i, top: mobile ? 44*i : 0 });
    hamburger.getBoundingClientRect = () => mobile ? nativeRect(0) : {};
    menuLeft.getBoundingClientRect = () => openMenu() ? nativeRect(0) : {};
    nativeLinks.forEach((item,i) => { item.getBoundingClientRect = () => openMenu() ? nativeRect(i) : {}; });
    win.eval(exposePagination(bundle));
    await pause(450);
    const settings=$('#nh-web-settings-btn a');
    const navLibrary = $('#nh-library-nav-btn');
    assert.equal(menuLeft.dataset.nhNavLayout, mobile ? 'drawer' : 'inline');
    assert.ok(settings.parentElement.nextElementSibling === navLibrary.parentElement);
    assert.equal(navLibrary.getAttribute('aria-label'),'阅读记录');
    if (mobile) hamburger.click();
    $('.nh-lang-btn').click();
    assert.ok($('.nh-lang-menu.show'));
    assert.equal(win.getComputedStyle($('.nh-lang-menu')).position,mobile ? 'static' : 'absolute');
    if (mobile) {
        assert.equal(win.getComputedStyle(navLibrary).minHeight,'44px');
        assert.equal($('#nh-lang-label').textContent,'中文');
    }
    $('.nh-lang-btn').click();
    if (mobile) hamburger.click();
    console.log('PASS navigation order, library label and language menu CSS /',menuLeft.dataset.nhNavLayout);
    settings.focus();
    settings.click();
    assert.ok(doc.documentElement.classList.contains('nh-scroll-locked'));
    const fit = () => $('#cfg-reading-mode-fit');
    const fitButton = () => $('#cfg-reading-mode-fit + .nh-select-trigger');
    assert.equal(count('.nh-select-trigger'),7);
    assert.ok($('#cfg-reading-mode-background + .nh-select-trigger'));
    assert.ok($('#cfg-reading-mode-concurrency + .nh-select-trigger'));
    assert.equal($('#cfg-reading-mode-step').step,'5');
    assert.equal($('#cfg-reading-mode-preload').value,'');
    assert.equal($('#cfg-reading-mode-corner').checked,false);
    const autoEnter = () => $('#cfg-reading-mode-auto-enter');
    const master = $('#cfg-reading-mode');
    const dependent = [...doc.querySelectorAll('#tab-reading [id^="cfg-reading-mode-"]')];
    assert.equal(dependent.length,10);
    assert.ok(dependent[0]===autoEnter() && master.closest('.nh-setting-item').nextElementSibling.contains(autoEnter()));
    assert.equal(autoEnter().checked,false);
    autoEnter().click();
    master.click();
    assert.ok(dependent.every(el=>el.disabled) && fitButton().disabled && autoEnter().checked);
    master.click();
    assert.ok(dependent.every(el=>!el.disabled) && !fitButton().disabled && autoEnter().checked);
    for (const native of doc.querySelectorAll('.nh-setting-control-select select')) {
        const trigger = native.nextElementSibling;
        assert.ok(native.hidden && native.tabIndex===-1);
        assert.ok(native.options[native.selectedIndex],native.id);
        assert.equal(trigger.textContent,native.options[native.selectedIndex].textContent);
        assert.equal(trigger.getAttribute('aria-label'),native.getAttribute('aria-label'));
    }
    fit().disabled=true;
    await pause(10);
    assert.ok(fitButton().disabled);
    fitButton().disabled=false;
    await pause(10);
    assert.ok(!fit().disabled);
    fit().value='height';
    assert.equal(fitButton().textContent,fit().options[1].textContent);
    fit().selectedIndex=0;
    fit().dispatchEvent(new win.Event('change',{bubbles:true}));
    assert.equal(fitButton().textContent,fit().options[0].textContent);
    fitButton().click();
    assert.equal(count('#nh-settings-overlay > .nh-select-menu[role=listbox]'),1);
    key(doc.activeElement,'End');
    key(doc.activeElement,'Escape');
    assert.ok(doc.activeElement===fitButton() && $('#nh-settings-modal') && !$('.nh-select-menu'));
    assert.equal(fit().value,'width');
    key(fitButton(),'ArrowDown');
    key(doc.activeElement,'ArrowDown');
    key(doc.activeElement,'Enter');
    assert.equal(fit().value,'height');
    $('#nh-lang-switch').click();
    assert.equal(fitButton().textContent,'Fit height');
    assert.ok(autoEnter().checked);
    assert.match(autoEnter().closest('.nh-setting-item').textContent,/Auto-open scroll reader on gallery pages/);
    $('#nh-lang-switch').click();
    assert.ok(autoEnter().checked);
    $('#nh-settings-cancel').click();
    settings.click();
    assert.equal(fit().value,'width');
    assert.equal(autoEnter().checked,false);
    autoEnter().click();
    fitButton().click();
    doc.querySelectorAll('.nh-select-option')[1].click();
    $('#cfg-reading-mode-background').value='warm';
    $('#cfg-reading-mode-concurrency').value='6';
    $('#cfg-reading-mode-preload').value='0';
    $('#cfg-reading-mode-step').value='55';
    $('#cfg-reading-mode-corner').checked=true;
    await saveSettings();
    assert.equal(JSON.parse(win.lab.gm.user_settings).readingModeFitMode,'height');
    assert.equal(JSON.parse(win.lab.gm.user_settings).readingModeAutoEnter,true);
    settings.click();
    assert.ok(autoEnter().checked);
    autoEnter().click();
    assert.equal(fit().value,'height');
    assert.equal($('#cfg-reading-mode-background').value,'warm');
    assert.equal($('#cfg-reading-mode-concurrency').value,'6');
    assert.equal($('#cfg-reading-mode-preload').value,'0');
    assert.equal($('#cfg-reading-mode-step').value,'55');
    assert.equal($('#cfg-reading-mode-corner').checked,true);
    $('#cfg-reading-mode-background').value='dark';
    $('#cfg-reading-mode-concurrency').value='0';
    $('#cfg-reading-mode-preload').value='';
    $('#cfg-reading-mode-step').value='90';
    $('#cfg-reading-mode-corner').checked=false;
    fitButton().click();
    key(doc.activeElement,'ArrowUp');
    key(doc.activeElement,' ');
    await saveSettings();
    assert.equal(JSON.parse(win.lab.gm.user_settings).readingModeFitMode,'width');
    assert.equal(JSON.parse(win.lab.gm.user_settings).readingModeAutoEnter,false);
    console.log('PASS auto-enter switch order, dependency, draft language rebuild, cancel and save');
    assert.equal(JSON.parse(win.lab.gm.user_settings).readingModePreloadAhead,null);
    settings.click();
    console.log('PASS custom selects, native sync, keyboard, language rebuild, save and cancel');
    const tabs = ['browse','reading','blocklist','translate','search','data'];
    assert.deepEqual([...doc.querySelectorAll('.nh-tab-btn')].map(el => el.dataset.tab),tabs);
    $('#nh-tab-blocklist').click();
    const configure = $('.nh-block-sync button');
    assert.equal(configure.textContent,'配置云同步');
    configure.click();
    assert.equal($('.nh-tab-btn.active').dataset.tab,'data');
    assert.ok($('#nh-github-sync').contains(doc.activeElement) && doc.activeElement.id==='nh-gh-sync-repo');
    assert.equal($('#nh-gh-sync-token').value,'');
    assert.equal(count('.nh-gh-sync-scopes input'),5);
    assert.equal(win.lab.githubRequests,0);
    $('#nh-tab-browse').click();
    $('#nh-tab-browse').focus();
    console.log('PASS blocklist → sync settings focus, five scopes, blank token and offline default');
    for (const tab of tabs.slice(1)) {
        key(doc.activeElement,'ArrowRight');
        assert.equal($('.nh-tab-btn.active').dataset.tab,tab);
        assert.equal(doc.activeElement.id,'nh-tab-'+tab);
        if (tab==='blocklist') assert.ok($('#tab-blocklist .nh-block-grid'));
    }
    key(doc.activeElement,'Home');
    assert.equal($('.nh-tab-btn.active').dataset.tab,'browse');
    key(doc.activeElement,'End');
    for (const tab of ['search','translate']) {
        key(doc.activeElement,'ArrowLeft');
        assert.equal($('.nh-tab-btn.active').dataset.tab,tab);
    }
    const aliases = () => $('#nh-tag-aliases-input');
    const editAliases = text => {
        aliases().value = text;
        aliases().dispatchEvent(new win.Event('input',{bubbles:true}));
    };
    const aliasText = 'artist:hanput = 汉普特\nsole female = 单女主';
    assert.equal(aliases().placeholder,aliasText);
    aliases().focus();
    key(aliases(),'?');
    assert.ok(!$('#nh-shortcuts-modal'));
    editAliases(aliasText);
    $('#nh-lang-switch').click();
    assert.match($('#nh-settings-title').textContent,/Settings$/);
    await pause(0);
    assert.equal(aliases().value,aliasText);
    const helpButton = $('#nh-settings-shortcuts');
    helpButton.focus();
    helpButton.click();
    assert.equal($('#nh-shortcuts-title')?.textContent,'Keyboard shortcuts');
    assert.equal(count('#nh-shortcuts-modal .nh-shortcuts-row'),13);
    key(doc.activeElement,'Escape');
    assert.ok(!$('#nh-shortcuts-modal') && $('#nh-settings-modal') && doc.activeElement === helpButton);
    assert.ok(doc.documentElement.classList.contains('nh-scroll-locked'));
    $('#nh-lang-switch').click();
    await pause(0);
    assert.equal(aliases().value,aliasText);
    $('#nh-tab-blocklist').click();
    $('#nh-settings-save').click();
    assert.equal($('.nh-tab-btn.active').dataset.tab,'translate');
    assert.equal(aliases().value,aliasText);
    assert.equal(doc.activeElement.id,'nh-tag-alias-save');
    assert.equal(win.lab.gm.nh_tag_aliases_v1,undefined);
    editAliases(aliasText+'\ninvalid');
    $('#nh-tag-alias-save').click();
    assert.match($('#nh-tag-alias-message').textContent,/第 3 行/);
    assert.equal(win.lab.gm.nh_tag_aliases_v1,undefined);
    editAliases(Array.from({length:501},(_,i)=>'tag'+i+' = 译名').join('\n'));
    $('#nh-tag-alias-save').click();
    assert.match($('#nh-tag-alias-message').textContent,/500/);
    assert.equal(win.lab.gm.nh_tag_aliases_v1,undefined);
    editAliases(aliasText);
    win.lab.rejectKey = 'nh_tag_aliases_v1';
    $('#nh-tag-alias-save').click();
    await pause(0);
    assert.equal($('#nh-tag-alias-message').dataset.state,'failure');
    assert.equal(aliases().value,aliasText);
    assert.equal(win.lab.gm.nh_tag_aliases_v1,undefined);
    win.lab.rejectKey = null;
    $('#nh-tag-alias-save').click();
    await pause(0);
    assert.match($('#nh-tag-alias-message').textContent,/已保存 2 条别名/);
    assert.equal(JSON.parse(win.lab.gm.nh_tag_aliases_v1)['artist:hanput'],'汉普特');
    editAliases('unsaved = 草稿');
    key(doc.activeElement,'Escape');
    assert.equal(doc.activeElement===settings,true);
    assert.ok(!doc.documentElement.classList.contains('nh-scroll-locked'));
    key(settings,'?');
    assert.equal($('#nh-shortcuts-title')?.textContent,'快捷键总览');
    settings.click();
    assert.ok(!$('#nh-shortcuts-modal') && $('#nh-settings-modal'));
    assert.equal(aliases().value,aliasText);
    $('#nh-settings-cancel').click();
    assert.ok(!doc.documentElement.classList.contains('nh-scroll-locked'));
    const input=$('[name=q]');
    key(settings,'/');
    assert.ok(doc.activeElement===input);
    console.log('PASS alias editor, language draft, isolated save, shortcuts handoff and search focus');
    const search=()=>{
        input.focus();
        input.value='星';
        input.setSelectionRange(1,1);
        input.dispatchEvent(new win.Event('input',{bubbles:true}));
    };
    search();
    await pause(900);
    assert.ok($('.nh-helper-suggestion-item'));
    $('.nh-helper-suggestion-item').dispatchEvent(new win.MouseEvent('click',{shiftKey:true,bubbles:true}));
    assert.ok(input.value.startsWith('-'));
    for (const blur of [false,true]) {
        search();
        await pause(205);
        if(blur) input.blur(); else key(input,'Escape');
        await pause(180);
        assert.equal(count('.nh-helper-suggestion-box'),0);
    }
    console.log('PASS settings focus, bilingual tabs, search Worker, Shift, Esc and blur');
    const button='.nh-preview-launch-btn';
    const modal='#nh-preview-modal';
    assert.equal(count(button),10);
    const favoritePreview = $('.remove-button').parentElement.querySelector(button);
    assert.match(win.getComputedStyle(favoritePreview).color, /^(?:white|rgb\(255, 255, 255\))$/);
    console.log('PASS favorite preview uses pure white in the built userscript');
    const first=$('.gallery');
    const before=win.lab.images.length;
    first.dispatchEvent(new win.MouseEvent('mouseenter'));
    await pause(350);
    assert.equal(win.lab.images.length,before);
    const original=$('.cover img').src;
    const historySnapshot = () => JSON.stringify([win.history.length,win.history.state,win.lab.historyCalls,win.lab.popstateCount]);
    const beforePreview = historySnapshot();
    $(button).click();
    await pause(300);
    assert.equal(count(modal),1);
    assert.equal($('.nh-light-slider input').max,'500');
    assert.equal(win.lab.images.map(x=>x.page).join(','),mobile?'1,2':'1,2,3');
    for(let i=0;i<8;i++) $(modal).dispatchEvent(new win.WheelEvent('wheel',{deltaY:14,bubbles:true,cancelable:true}));
    assert.equal($('.nh-light-slider input').value,'2');
    key($(modal),'ArrowLeft');
    assert.equal($('.nh-light-slider input').value,'1');
    key($(modal),'ArrowRight');
    await pause(60);
    assert.equal($('.nh-light-slider input').value,'2');
    const seek=$('.nh-light-slider input');
    const n=win.lab.images.length;
    for(let i=3;i<180;i++){
        seek.value=i;
        seek.dispatchEvent(new win.Event('input',{bubbles:true}));
    }
    assert.equal(win.lab.images.length,n);
    seek.dispatchEvent(new win.Event('change',{bubbles:true}));
    await pause(40);
    assert.equal($('.nh-light-bottom output').textContent,'179 / 500');
    assert.deepEqual(Object.keys(JSON.parse(win.lab.gm.nh_reading_mode_progress_v1)),['102']);
    $('.nh-light-tags').click();
    assert.equal($('#nh-light-drawer').hidden,false);
    $('.nh-light-read').click();
    await pause(350);
    assert.equal(count(modal),0);
    assert.equal(count('.nh-reading-page'),500);
    const activeReader = $('#nh-reading-overlay');
    key(activeReader,'?');
    assert.ok($('#nh-shortcuts-modal'));
    key(doc.activeElement,'Escape');
    assert.ok(!$('#nh-shortcuts-modal') && $('#nh-reading-overlay') === activeReader);
    $('#nh-web-settings-btn a').click();
    assert.ok($('#nh-settings-overlay'));
    key($('#nh-settings-modal'),'Escape');
    assert.ok(!$('#nh-settings-overlay'));
    assert.ok(activeReader && activeReader === $('#nh-reading-overlay'));
    assert.ok(doc.documentElement.classList.contains('nh-scroll-locked'));
    console.log('PASS Esc closes only settings above the reader');
    assert.equal(count('.nh-reading-scrollbar-item'),mobile?0:100);
    assert.equal($('.nh-reading-tool-page-input').value,'179');
    assert.equal(count('.nh-reading-close'),1);
    assert.equal(count('.nh-reading-title'),1);
    assert.ok($(mobile?'.nh-reading-actions > .nh-reading-close:first-child':'.nh-reading-topbar > .nh-reading-close'));
    const readerTitle=$('.nh-reading-topbar > .nh-reading-title');
    const titleText = readerTitle.querySelector('.nh-reading-title-text').textContent;
    assert.ok(titleText && readerTitle.title===titleText);
    assert.equal(count('.nh-reading-favorite > .nh-favorite-btn'), 1);
    assert.equal(count('.nh-reading-actions button'),mobile?5:4);
    assert.equal($('.nh-reading-fullscreen').hidden,!doc.fullscreenEnabled || typeof $('#nh-reading-overlay').requestFullscreen!=='function');
    assert.equal($('.nh-reading-fit .nh-reading-short').textContent,'适宽');
    assert.equal(count('.nh-reading-navigation .nh-reading-seek'),1);
    if (!mobile) {
        // 模拟器没有布局，注入固定尺寸，验证真实滚动监听与同页内的位移。
        const track=$('.nh-reading-scrollbar-track');
        const thumb=$('.nh-reading-scrollbar-thumb');
        const scroller=$('.nh-reading-scroller');
        assert.equal(win.getComputedStyle(track).width,'8px');
        assert.equal(win.getComputedStyle(thumb).width,'100%');
        Object.defineProperty(track,'clientHeight',{configurable:true,value:800});
        Object.defineProperty(scroller,'scrollHeight',{configurable:true,value:78000});
        const figures=Array.from(doc.querySelectorAll('.nh-reading-page'));
        figures.forEach((figure,i)=>Object.defineProperty(figure,'offsetTop',{configurable:true,value:(i-178)*150}));
        const offsets=[];
        for(const top of [10,20,30]){
            scroller.scrollTop=top;
            scroller.dispatchEvent(new win.Event('scroll'));
            await pause(45);
            offsets.push(parseFloat(thumb.style.transform.slice(11)));
            assert.equal($('.nh-reading-tool-page-input').value,'179');
        }
        assert.ok(offsets[0]<offsets[1] && offsets[1]<offsets[2],JSON.stringify(offsets));
        // 移除模拟尺寸前回到同一页的起点，避免零高度 DOM 把 30px 算成尾页。
        scroller.scrollTop=0;
        delete track.clientHeight;
        delete scroller.scrollHeight;
        figures.forEach(figure=>delete figure.offsetTop);
        $('.nh-reading-seek').dispatchEvent(new win.Event('change',{bubbles:true}));
    }
    assert.equal(win.history.state.site,'kept');
    assert.equal(historySnapshot(),beforePreview);
    assert.ok(doc.documentElement.classList.contains('nh-scroll-locked'));
    console.log('reader elements',count('#nh-reading-overlay *')+1);
    $('.nh-reading-adjust').click();
    assert.ok($('.nh-reading-dock').classList.contains('is-adjusting'));
    key($('.nh-reading-adjust'),'Escape');
    assert.ok($('#nh-reading-overlay') && $('.nh-reading-adjustments').hidden);
    assert.equal(doc.activeElement,$('.nh-reading-adjust'));
    assert.ok(!$('.nh-reading-dock').classList.contains('is-adjusting'));
    $('.nh-reading-adjust').click();
    const choose=(name,value)=>$('[data-choice="'+name+'"][data-value="'+value+'"]').click();
    assert.ok(!$('[data-panel="display"]').hidden && $('[data-panel="behavior"]').hidden);
    for(const [name,color] of Object.entries({black:'#000000',warm:'#1a1815',gray:'#222428',dark:'#0e0e10'})){
        choose('background',name);
        assert.equal($('#nh-reading-overlay').style.getPropertyValue('--nh-cinema'),color);
    }
    choose('corner','toggle');
    assert.equal($('.nh-reading-corner').hidden,false);
    assert.equal($('.nh-reading-corner').textContent,'179 / 500');
    choose('panel','behavior');
    assert.ok($('[data-panel="display"]').hidden && !$('[data-panel="behavior"]').hidden);
    assert.equal(count('.nh-reading-adjustments select'),0);
    assert.equal(count('[data-choice="concurrency"]'),7);
    const setTool=(name,value)=>{
        const input=$('[data-tool="'+name+'"]');
        input.value=value;
        input.dispatchEvent(new win.Event('input',{bubbles:true}));
    };
    setTool('step',55);
    setTool('preload',0);
    choose('concurrency',1);
    // 步长与预载采用 400ms 延迟写入，并发设置只立即保存自己的字段。
    await pause(450);
    const readerSettings=JSON.parse(win.lab.gm.user_settings);
    assert.equal(readerSettings.readingModeImageConcurrency,1);
    assert.equal(readerSettings.readingModeScrollStepPercent,55);
    assert.equal(readerSettings.readingModePreloadAhead,0);
    const range=$('.nh-reading-seek');
    range.value=80;
    range.dispatchEvent(new win.Event('change',{bubbles:true}));
    await pause(100);
    assert.equal($('.nh-reading-page[data-page-number="83"]').dataset.loadState,'wait');
    setTool('preload',3);
    choose('concurrency',6);
    await pause(100);
    assert.equal($('.nh-reading-page[data-page-number="83"]').dataset.loadState,'loaded');
    choose('concurrency',0);
    choose('panel','display');
    $('.nh-reading-adjust').click();
    range.value=1;
    range.dispatchEvent(new win.Event('change',{bubbles:true}));
    await pause(100);
    assert.equal($('.nh-reading-tool-page-input').value,'1');
    const images=win.lab.images;
    const baseline=images.length;
    for(let i=1;i<=500;i++) {
        range.value=i;
        range.dispatchEvent(new win.Event('input',{bubbles:true}));
    }
    assert.equal(images.length,baseline);
    range.dispatchEvent(new win.Event('change',{bubbles:true}));
    await pause(150);
    assert.equal(count('.nh-reading-page:last-child.is-error'),1);
    assert.equal(count('.nh-reading-page[data-page-number="499"].is-loaded'),1);
    console.log('500 seek events, during 0, on release',images.length-baseline,'requests',images.slice(baseline).map(x=>x.page));
    assert.equal(new Set(images.slice(baseline).filter(x=>x.page===500).map(x=>x.url)).size,5);
    assert.equal(new Set(images.slice(baseline).filter(x=>x.page===499).map(x=>x.url)).size,2);
    win.lab.retry=true;
    $('.nh-reading-page:last-child').click();
    await pause(60);
    assert.equal(count('.nh-reading-page:last-child.is-loaded'),1);
    $('.nh-reading-close').click();
    await pause(100);
    assert.equal(count('.nh-reading-page'),0);
    assert.equal(historySnapshot(),beforePreview);
    assert.ok(!doc.documentElement.classList.contains('nh-scroll-locked'));
    console.log('PASS click, seek, history unchanged, 500 reader figures, fallback, retry, close');
    assert.equal(count('#nh-library-nav-btn'),1);
    assert.equal(count('#nh-library-style'),1);
    assert.equal(count('#nh-filters-style'),1);
    assert.equal(count('#nh-gallery-filters'),1);
    win.lab.gm.nh_page_bookmarks_v1 = JSON.stringify({102:{pages:[3,7],updatedAt:1}});
    navLibrary.click();
    await pause(60);
    assert.ok($('#nh-library-overlay') && win.lab.infinite.hasReadingOverlay());
    const resume = $('.nh-library-card[data-gallery-id="102"] .nh-library-read');
    assert.equal($('.nh-library-card[data-gallery-id="102"] .nh-library-bookmarks')?.textContent, '★ 2');
    resume.click();
    await pause(220);
    assert.ok(!$('#nh-library-overlay') && $('#nh-reading-overlay'));
    assert.equal($('.nh-reading-tool-page-input').value,'7');
    assert.equal($('.nh-reading-bookmark').getAttribute('aria-pressed'),'true');
    key($('#nh-reading-overlay'),'g');
    assert.equal($('#nh-reading-thumbnails').hidden,false);
    assert.equal($('.nh-reading-thumb-filter[data-filter="bookmarked"]').textContent,'★ 书签 (2)');
    settings.click();
    $('#nh-settings-shortcuts').click();
    assert.ok($('#nh-shortcuts-modal'));
    key(doc.activeElement,'Escape');
    assert.ok($('#nh-settings-modal') && !$('#nh-shortcuts-modal'));
    key(doc.activeElement,'Escape');
    assert.ok(!$('#nh-settings-modal') && !$('#nh-reading-thumbnails').hidden);
    key(doc.activeElement,'Escape');
    assert.equal($('#nh-reading-thumbnails').hidden,true);
    const favorite=$('.nh-reading-favorite .nh-favorite-btn');
    assert.ok(favorite.hidden && favorite.disabled);
    assert.equal(JSON.parse(win.lab.gm.nh_reading_library_v1).entries[102].total,500);
    $('.nh-reading-close').click();
    assert.equal(favorite.onclick,null);
    assert.ok(doc.activeElement===navLibrary && !win.lab.infinite.hasReadingOverlay());
    $(button).click();
    await pause(80);
    $('.nh-light-later').click();
    await pause(30);
    assert.equal($('.nh-light-later').getAttribute('aria-pressed'),'true');
    $('.nh-light-block').click();
    await pause(40);
    assert.ok(!$(modal) && first.classList.contains('nh-helper-hidden'));
    const blocked = () => JSON.parse(win.lab.gm.nh_blocked_galleries_v1);
    assert.match(blocked()[101].title,/星野列车/);
    assert.equal(blocked()[101].cover,'https://t1.nhentai.net/galleries/101/thumb.png');
    assert.ok($('.nh-filter-manage').hidden && !$('.nh-filter-reveal').hidden);
    $('.nh-filter-toggle').click();
    assert.ok(!$('.nh-filter-manage').hidden);
    $('.nh-filter-manage').click();
    await pause(40);
    assert.ok($('#nh-settings-modal') && win.lab.infinite.hasReadingOverlay());
    assert.equal($('.nh-tab-btn.active').dataset.tab,'blocklist');
    assert.equal($('#tab-blocklist .nh-block-card').dataset.id,'101');
    assert.equal(count('style[data-nh-style-key="feature-blocklist"]'),1);
    $('.nh-block-blur input').click();
    await pause(0);
    assert.ok($('#tab-blocklist').classList.contains('is-cover-blurred'));
    assert.equal(JSON.parse(win.lab.gm.user_settings).blocklistBlurCovers,true);
    $('.nh-block-more').click();
    assert.equal($('.nh-block-reveal input').disabled, false);
    $('.nh-block-clear').click();
    assert.ok(!$('.nh-block-confirm').hidden);
    key(doc.activeElement,'Escape');
    assert.ok($('.nh-block-confirm').hidden && $('#nh-settings-overlay') && blocked()[101]);
    $('.nh-block-restore').click();
    await pause(60);
    assert.ok(!blocked()[101] && !$('.nh-block-card') && !first.classList.contains('nh-helper-hidden'));
    assert.equal($('.nh-block-reveal input').disabled, true);
    key(doc.activeElement,'Escape');
    assert.ok(!$('#nh-settings-overlay') && !win.lab.infinite.hasReadingOverlay());
    assert.ok(!doc.documentElement.classList.contains('nh-scroll-locked') && $('.nh-filter-reveal').hidden);
    $('.nh-filter-toggle').click();
    console.log('PASS library → reader at page 7, favorite cleanup, preview → read later, block → Settings → restore → Esc and unlock');
    // 等前序操作的限时提示自行消失，避免在十轮节点计数中途改变基线。
    const toastDeadline = performance.now()+5000;
    while ($('#nh-toast-root .nh-toast') && performance.now()<toastDeadline) await pause(50);
    assert.equal(count('#nh-toast-root .nh-toast'),0);
    const cycles=[];
    const snapshot = () => ({
        elements:count('*'),badge:count('.nh-read-progress'),heapKiB:Math.round(process.memoryUsage().heapUsed/1024)
    });
    for(let i=0;i<=10;i++){
        if(i){
            $(button).click();
            await pause(25);
            const start=performance.now();
            $('.nh-light-read').click();
            await pause(0);
            assert.equal(count('.nh-reading-page'),500);
            if(i===1) console.log('DOM only, warm reader create ms',Math.round(performance.now()-start));
            $('.nh-reading-close').click();
            await pause(50);
        }
        assert.equal(count('.nh-reading-page,#nh-reading-overlay'),0);
        global.gc?.();
        cycles.push(snapshot());
    }
    console.log('cycles [document elements, Node heap KiB]',JSON.stringify(cycles));
    assert.equal(new Set(cycles.map(s=>s.elements-s.badge)).size,1);
    await mode('inline');
    $('.hotzone-right').click();
    await pause(150);
    assert.notEqual($('.cover img').src,original);
    await mode('hover');
    assert.equal($('.cover img').src,original);
    assert.equal(count('.inline-preview-ui'),mobile?10:0);
    if(!mobile){
        first.dispatchEvent(new win.MouseEvent('mouseenter'));
        await pause(150);
        assert.equal(count('.nh-preview-popup.is-visible'),1);
        for(const query of ['(width > 900px)','(hover: hover) and (pointer: fine)']) {
            const m=media.get(query);
            for(const matches of [false,true]) {
                m.matches=matches;
                m.dispatchEvent(new win.Event('change'));
                await pause(110);
                assert.equal(count('.inline-preview-ui'),matches?0:10);
                assert.equal(count('.nh-preview-popup'),matches?1:0);
            }
        }
    }
    await mode('off');
    assert.equal(count('.inline-preview-ui,.nh-preview-popup,'+button),0);
    await mode('click');
    $(button).click();
    key($(modal),'Escape');
    await pause(80);
    assert.equal(count(modal),0);
    assert.equal(historySnapshot(),beforePreview);
    doc.querySelectorAll(button)[1].click();
    await pause(600);
    assert.match($('#nh-preview-title').textContent,/海边的风/);
    win.dispatchEvent(new win.Event('popstate'));
    assert.equal(count(modal),1);
    win.history.pushState({site:'kept'},'', '/search/?q=navigation');
    win.dispatchEvent(new win.Event('popstate'));
    await pause(100);
    assert.equal(count(modal),0);
    assert.equal(win.history.state.site,'kept');
    for(let i=0;i<22;i++){
        win.history.pushState({},'', '/search/?q='+i);
        await pause(30);
        assert.equal(count(button),10);
        assert.equal(count('#nh-lang-filter'),1);
    }
    console.log('PASS hot switching, cover restoration, hover, off, 22 SPA routes');
    {
        const infinite = win.lab.infinite;
        win.lab.deepList = true;
        win.history.pushState({site:'kept'}, '', '/');
        await pause(100);
        const grids = () => Array.from(doc.querySelectorAll('.index-container[data-nh-infinite-appended="1"]'));
        for (let page=2;page<=6;page++) {
            await infinite.handleSentinelClick();
            assert.equal(grids().length,page-1);
            assert.equal(win.location.search,'');
            assert.equal(infinite.getPageNumberFromUrl(infinite.lastLoadedPageUrl),page);
        }
        const before = historySnapshot();
        const loading = infinite.handleSentinelClick();
        await pause(20);
        assert.ok(infinite.loading && win.lab.releaseList);
        grids()[2].querySelector(button).click();
        assert.ok($(modal).open);
        win.lab.releaseList();
        await loading;
        const nodes = grids();
        assert.equal(nodes.length,6);
        const generation = infinite.generation;
        for (const close of [false,true]) {
            if (close) $('.nh-light-close').click();
            infinite.init();
            assert.equal(infinite.getStats().lastResetReason,'same_context_sync');
            assert.equal(infinite.generation,generation);
            assert.ok(nodes.every(node=>node.isConnected));
            assert.equal(historySnapshot(),before);
            assert.equal(win.location.search,'');
        }
        win.lab.deepList = false;
        console.log('PASS six appended grids retained across in-flight preview and repeated init');
        assert.equal(infinite.deferredRouteSyncFromUrl,'/');
        win.history.pushState({}, '', '/?page=7');
        assert.equal(infinite.deferredRouteSyncFromUrl,'');
        win.history.pushState({}, '', '/?page=6');
        await pause(100);
        assert.ok(infinite.generation > generation);
        assert.equal(infinite.loadedUrls.size,0);
        assert.ok(nodes.every(node=>!node.isConnected));
        console.log('PASS rapid page 6 -> 7 -> 6 invalidates skipped sync and resets the list');
    }
    for(const modern of [false,true]){
        win.history.pushState({},'',modern?'/g/102/':'/g/101/');
        $('#content').innerHTML='<div id="bigcontainer"><div class="buttons '+(modern?'svelte-iec8wt':'btn-group')+'"></div><div id="tags">'+
            ('<a class="'+(modern?'tagchip':'tag')+'" href="/tag/sky/"><span class="name">sky</span></a>').repeat(150)+'</div></div>';
        await pause(1500);
        assert.equal(count('#nh-reading-mode-btn'),1);
        assert.equal(count('#tags .nh-translated-tag'),150);
        assert.equal(count('#nh-block-detail'),1);
        assert.equal(count('#tags .nh-explore-bar'),1);
        assert.equal(count('#nh-explore-style'),1);
        $('.nh-explore-start').click();
        const tag = $('#tags a');
        tag.dispatchEvent(new win.MouseEvent('click',{bubbles:true,cancelable:true,shiftKey:true}));
        assert.equal(tag.dataset.nhPick,'exclude');
        $('.nh-explore-exit').click();
        assert.equal(count('[data-nh-pick]'),0);
        let changes=0;
        const obs=new win.MutationObserver(records=>{changes+=records.length;});
        obs.observe($('#bigcontainer'),{childList:true,subtree:true,characterData:true});
        await pause(450);
        obs.disconnect();
        assert.equal(changes,0);
    }
    console.log('PASS both detail variants, 150 translations stable');
    settings.click();
    $('#nh-tab-reading').click();
    autoEnter().click();
    await saveSettings();
    assert.equal(JSON.parse(win.lab.gm.user_settings).readingModeAutoEnter,true);
    await pause(200);
    assert.ok(!$('#nh-reading-overlay') && !$('#nh-reading-mode-btn').classList.contains('is-loading'));
    console.log('PASS enabling auto-enter on a visited gallery leaves the detail page open');
    // 与 fixture() 的 /api/v2/user 响应保持一致，切页前同时替换访客导航。
    win.nhentai_data_v1={user:{id:42}};
    $('nav .menu.right').innerHTML='<li><a href="/users/42/user/">User</a></li><li><a href="/logout/">Log out</a></li>';
    win.history.pushState({},'', '/user/settings');
    $('#content').innerHTML='<section class="acc-page"><div class="acc-body"><input class="bl-search"><div class="tag-list">'+
        ['sky','north'].map((name,i)=>'<span class="bl-row"><span class="tagchip" data-tag-id="'+(i?4:1)+'">'+name+'</span><button class="bl-action">×</button></span>').join('')+'</div></div></section>';
    await pause(520);
    assert.match($('.bl-row').textContent,/星空/);
    $('[data-filter-type=artist]').click();
    assert.equal(count('.bl-row.nh-helper-hidden'),1);
    assert.match($('.bl-row:not(.nh-helper-hidden)').textContent,/北方/);
    console.log('PASS blacklist row translation and filter');
    win.history.pushState({},'', '/user/favorites');
    $('#content').innerHTML='<div id="favcontainer"><div class="gallery lang-cn"><a class="cover" href="/g/101/"><img></a></div></div><section class="pagination"><a class="next" href="/user/favorites?page=2">Next</a></section>';
    await pause(450);
    win.dispatchEvent(new win.WheelEvent('wheel',{deltaY:120}));
    // 无 Retry-After 时共享冷却为 5 秒，等到重试完成并插入封面再检查。
    const cover777='a.cover[href$="/g/777/"]';
    const deadline=performance.now()+8000;
    while (!$(cover777) && performance.now()<deadline) await pause(50);
    assert.equal(win.lab.attempts.length,2);
    const backoff=Math.round(win.lab.attempts[1]-win.lab.attempts[0]);
    assert.ok(backoff>=4990, 'favorites 429 backoff ms: '+backoff);
    assert.equal(count(cover777),1);
    assert.equal($(cover777).getAttribute('href'),new URL('/g/777/',win.location.origin).href);
    assert.equal(win.lab.errors.length,0);
    console.log('PASS favorites 429 backoff ms',backoff);

    // 在最后一轮启用模拟同步。设置和快捷栏都走产物的真实控制器，任何联网尝试均算失败。
    settings.click();
    $('#nh-tab-data').click();
    const gh = name => $('#nh-gh-sync-'+name);
    const typeSync = (name,value) => {
        gh(name).value = value;
        gh(name).dispatchEvent(new win.Event('input',{bubbles:true}));
    };
    typeSync('repo','offline/synthetic');
    typeSync('token','offline-saved');
    await gh('token-save').onclick();
    gh('enabled').click();
    gh('blocklist').click();
    gh('aliases').click();
    win.lab.rejectKey = 'nh_github_sync_state_v1';
    await gh('save').onclick();
    assert.equal(gh('message').dataset.state,'failure');
    assert.ok(!JSON.parse(win.lab.gm.user_settings).githubSync?.enabled);
    win.lab.rejectKey = null;
    await gh('save').onclick();
    assert.ok(!gh('now').disabled);
    typeSync('token','offline-temporary');
    assert.ok(gh('now').disabled && !gh('test').disabled);
    assert.match(gh('status').textContent,/保存新令牌或清空输入框/);
    $('#nh-tab-blocklist').click();
    assert.ok($('.nh-block-sync button').disabled);
    assert.equal($('.nh-block-sync .nh-sync-status').textContent,gh('status').textContent);
    $('#nh-tab-data').click();
    typeSync('token','');
    assert.ok(!gh('now').disabled);
    $('#nh-tab-translate').click();
    win.lab.rejectKey = 'nh_github_sync_state_v1';
    editAliases('tag:sky = 天空');
    $('#nh-tag-alias-save').click();
    await pause(0);
    win.lab.rejectKey = null;
    assert.match(gh('status').textContent,/本地存储失败/);
    $('#nh-tab-blocklist').click();
    assert.equal($('.nh-block-sync .nh-sync-status').textContent,'尚未同步');
    assert.ok(!$('.nh-block-sync button').disabled);
    $('#nh-tab-data').click();
    const external = JSON.parse(win.lab.gm.user_settings);
    external.githubSync.blocklistPath = 'another/path.json';
    win.lab.gm.user_settings = JSON.stringify(external);
    await gh('now').onclick();
    assert.equal(gh('status').textContent,'请先保存同步设置');
    assert.ok(gh('now').disabled);
    assert.equal(win.lab.githubRequests,0);
    assert.equal(win.lab.errors.length,0);
    $('#nh-settings-cancel').click();
    console.log('PASS sync save failure, token draft, scoped storage error and stale Settings, zero requests');
} catch(error) {
    console.error(win.lab?.errors,win.lab?.requests.slice(-5));
    throw error;
} finally {
    await win.happyDOM.close();
}
