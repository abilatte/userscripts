// Offline only. Usage: node tools/check-browser-regression.mjs [output-directory]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { fixture, exercise, exposePagination } from './check-browser-fixture.mjs';
import { createServer } from 'node:http';

const require = createRequire(import.meta.url);
const output = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'nhentai-pro-regression-shots'));
const cache = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'npm-cache/_npx');
const packages = [process.env.PLAYWRIGHT_CORE, 'playwright-core',
    ...fs.existsSync(cache) ? fs.readdirSync(cache).map(id => path.join(cache, id, 'node_modules/playwright-core')) : []];
const pw = packages.find(name => {
    if (!name) return false;
    try { return !!require.resolve(name); } catch { return false; }
});

const script = fileURLToPath(new URL('../nhentai-pro.user.js', import.meta.url));
const header = fs.readFileSync(new URL('../src/entry/header.js', import.meta.url), 'utf8');
const expectedVersion = header.match(/^\/\/ @version\s+([0-9.]+)/m)?.[1];
assert.ok(expectedVersion, 'missing userscript header version');

const fixtureBundle = () => exposePagination(fs.readFileSync(script, 'utf8'));

function desktopNavbarFixture() {
    // 原站模拟页默认在 960px 折叠。只在这组用例下移动原站断点，900px 也要走横排布局。
    const promotions = `
        <li class="desktop promo"><a href="/promo/">AI Sluts</a></li>
        <li class="desktop promo"><a href="https://ads.tsyndicate.com/offer">More</a></li>
        <li class="desktop promo"><a href="https://x.com/">X</a></li>`;
    return fixture().replace('@media(max-width:960px)', '@media(max-width:899px)')
        .replace('<ul class="menu left">', '$&' + promotions)
        .replace('<main id="content">', '$&<ul class="menu left" id="content-links">' + promotions + '</ul>');
}

async function takeShot(page, report, name) {
    const {width,height} = page.viewportSize();
    const png = await page.screenshot({path:path.join(output,name),scale:'css'});
    assert.equal(png.readUInt32BE(16),width);
    assert.equal(png.readUInt32BE(20),height);
    report.shots.push(name);
}

async function checkNavbar(page, report, prefix) {
    const {width} = page.viewportSize();
    const mobile = width === 390;
    const midWidth = !mobile && width <= 1200;
    const toggle = page.locator('nav .hamburger');
    const settings = page.locator('#nh-web-settings-btn a');
    const library = page.locator('#nh-library-nav-btn');
    const language = page.locator('#nh-lang-filter .nh-lang-btn');
    const layout = mobile ? 'drawer' : 'inline';
    await page.locator('ul.menu.left[data-nh-nav-layout="' + layout + '"]').waitFor({state:'attached'});
    await language.waitFor({state:'attached'});
    await settings.waitFor({state:'attached'});
    await library.waitFor({state:'attached'});
    if (mobile) {
        assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
        assert.ok(await settings.isHidden() && await library.isHidden() && await language.isHidden());
        await toggle.tap();
        assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    } else {
        assert.ok(await toggle.isHidden());
    }
    await settings.waitFor();
    const loginTop = (await page.locator('.menu.right').boundingBox()).y;
    const measure = ({mobile, midWidth, width, loginTop, prefix, open}) => {
        const $ = selector => document.querySelector(selector);
        const all = selector => [...document.querySelectorAll(selector)];
        const box = element => element.getBoundingClientRect();
        const check = (value, message) => { if (!value) throw Error(prefix + ' navbar: ' + message); };
        const reachable = element => {
            const r = box(element);
            return element.checkVisibility({checkOpacity:true, checkVisibilityCSS:true})
                && r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth + 1
                && r.top >= 0 && r.bottom <= innerHeight + 1
                && element.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        };
        const left = $('.menu.left');
        const settings = $('#nh-web-settings-btn a');
        const library = $('#nh-library-nav-btn');
        const native = all('nav .menu.left > li.desktop:not(.promo) > a');
        const account = all('.menu.right a');
        const button = $('.nh-lang-btn');
        const menu = $('.nh-lang-menu');
        const options = all('.nh-lang-item');
        const items = [settings, library, ...native, button, ...account];
        check(innerWidth === width, 'viewport ' + innerWidth);
        check(all('#nh-library-nav-btn').length === 1 && library.getAttribute('aria-label') === '阅读记录', 'library entry');
        check(left.dataset.nhNavLayout === (mobile ? 'drawer' : 'inline'), 'layout after toggle');
        check(native.map(a=>a.textContent).join('/') === '随机/标签/作者/角色/原作/社团', 'six translated links');
        check(account.map(a=>a.textContent).join('/') === '登录/注册', 'account links');
        check(options.length === 3 && items.every(reachable)
            && (open ? options.every(reachable) : !menu.getClientRects().length), 'on-screen hit targets');
        check(document.documentElement.scrollWidth <= innerWidth && $('.collapse').scrollWidth <= $('.collapse').clientWidth + 1,
            'no horizontal overflow');
        if (midWidth) {
            const promos = all('nav .menu.left > li.promo > a');
            const content = all('#content-links a');
            check(promos.length === 3 && promos.every(a => getComputedStyle(a.parentElement).display === 'none'
                && !a.getClientRects().length), 'promotions must take no space');
            check(content.length === 3 && content.every(reachable), 'matching links outside nav remain visible');
        }
        const showLabel = mobile || width >= 1200;
        const libraryLabel = library.querySelector('span');
        check(box(library.querySelector('svg')).width > 0 && (showLabel ? box(libraryLabel).width > 0
            : getComputedStyle(libraryLabel).display === 'none'), 'library icon and 1200px label breakpoint');
        for (const a of [settings, ...(showLabel ? [library] : []), ...native, button, ...account]) {
            const text = document.createRange();
            text.selectNodeContents(a === button ? $('#nh-lang-label') : a.lastChild);
            const r = text.getBoundingClientRect(), parent = box(a);
            check(text.getClientRects().length === 1 && r.left >= parent.left - 1 && r.right <= parent.right + 1
                && r.top >= parent.top - 1 && r.bottom <= parent.bottom + 1, 'single line ' + a.textContent);
        }
        const icon = box(settings.querySelector('i'));
        check(settings.textContent.trim() === '设置' && icon.width > 0 && icon.left >= box(settings).left
            && icon.bottom <= box(settings).bottom + 1, 'gear and label');
        const rowItems = mobile ? items : [$('nav b'), $('nav input[name=q]'), ...items];
        const rows = rowItems.map(box);
        if (mobile) {
            check(rows.every((r,i) => r.height >= 44 && (!i || r.top >= rows[i-1].bottom - 1)), 'stacked rows');
            check(Math.abs(box(button).width - (box(left).width - 20)) < 1
                && $('#nh-lang-label').innerText === (prefix === 'mobile-390' ? '中文' : '全部语言')
                && $('#nh-lang-label').offsetWidth && !$('.nh-lang-short').offsetWidth, 'full label and width');
            check(getComputedStyle(menu).position === 'static' && box(menu).top >= box(button).bottom
                && box(menu).bottom <= box(account[0]).top && box(account[0]).top - loginTop >= box(menu).height - 1
                && options.every(item => box(item).height >= 44), 'inline expansion pushes account links down');
        } else {
            const nav = box($('nav'));
            check(nav.left >= 0 && nav.right <= innerWidth, 'navbar within viewport');
            rows.forEach((r, i) => {
                check(r.width > 0 && r.height > 0 && r.left >= nav.left && r.right <= nav.right
                    && r.top >= nav.top && r.bottom <= nav.bottom && Math.abs(r.top + r.height/2 - (nav.top + nav.height/2)) < 2
                    && (!i || r.left >= rows[i-1].right), 'single row, ' + (rowItems[i].id || rowItems[i].textContent || 'search')
                    + ' at ' + r.left + '..' + r.right + ', previous right ' + rows[i-1]?.right);
            });
            if (open) check(getComputedStyle(menu).position === 'absolute' && box(menu).top >= box(button).bottom
                && Math.abs(box(menu).right - box(button).right) < 1 && box(account[0]).top === loginTop, 'anchored popover');
        }
        return {layout:left.dataset.nhNavLayout, width:box(left).width, accountShift:box(account[0]).top-loginTop,
            scrollWidth:document.documentElement.scrollWidth, right:rows.at(-1).right, libraryLabelWidth:box(libraryLabel).width};
    };
    const args = {mobile, midWidth, width, loginTop, prefix};
    const closed = midWidth && await page.evaluate(measure, {...args, open:false});
    if (mobile) await language.tap();
    else await language.click();
    await page.locator('.nh-lang-menu.show').waitFor();
    const geometry = await page.evaluate(measure, {...args, open:true});
    if (midWidth) assert.deepEqual(geometry, closed, prefix + ' language menu moved the navbar');
    if (prefix === 'mobile-390') await takeShot(page, report, 'mobile-390-nav-drawer.png');
    if (prefix === 'desktop-1440') await takeShot(page, report, 'desktop-1440-nav.png');
    if (mobile) {
        await language.tap();
        await toggle.tap();
        assert.ok(await settings.isHidden() && await library.isHidden() && await language.isHidden());
    } else await language.click();
    return geometry;
}

async function checkLateNavbarBlacklist(page) {
    await page.goto('https://offline.invalid/g/101/?lateNav');
    await page.locator('#nh-reading-mode-btn').waitFor();
    await page.waitForTimeout(350);
    const action = page.locator('#tags .nh-tag-blacklist-btn');
    const card = page.locator('.gallery.blacklisted');
    assert.equal(await action.count(), 0);
    assert.equal(await card.count(), 1);
    assert.ok(await card.isHidden());
    await page.evaluate(() => document.body.prepend(lab.nav));
    await action.waitFor();
    await page.locator('.nh-explore-start').tap();
    assert.equal(await action.evaluate(node => getComputedStyle(node).display), 'none');
    await page.locator('.nh-explore-exit').tap();
    await action.waitFor();
    await page.evaluate(() => {
        window._n_app.options.blacklisted_tags.push(19);
        document.querySelector('#content').insertAdjacentHTML('beforeend',
            '<div class="gallery blacklisted" data-tags="19">Still blocked</div>' +
            '<div class="gallery blacklisted">Pending metadata</div>');
    });
    const related = card.first();
    await card.nth(1).waitFor({state:'attached'});
    assert.equal(await card.count(),3);
    for (const blocked of [true,false,true,false]) {
        await action.tap();
        await page.waitForFunction(state =>
            document.querySelector('#tags .nh-tag-blacklist-btn')?.dataset.blacklisted === String(state), blocked);
        assert.equal(await related.evaluate(node => {
            const style = getComputedStyle(node);
            return style.display !== 'none' && style.visibility === 'visible' && node.getClientRects().length > 0;
        }), !blocked);
        assert.equal(await related.isVisible(), !blocked);
        for (const index of [1,2]) {
            assert.ok(await card.nth(index).isHidden());
            assert.equal(await card.nth(index).getAttribute('data-nh-unblacklisted'), null);
        }
        assert.ok(await page.locator('html.nh-full-blacklist-hide').count());
    }
    assert.deepEqual(await page.evaluate(() => lab.errors), []);
    console.log('PASS late login navbar and native blacklisted card visibility after unblock');
}

async function checkUserscripts(page, report, prefix) {
    await page.goto('https://offline.invalid/g/101/');
    assert.deepEqual(await page.evaluate(() => Object.getOwnPropertyNames(window).filter(k => k.startsWith('GM_'))), []);
    assert.deepEqual(await page.evaluate(() => Object.keys(window.GM).sort()),
        ['deleteValue','getValue','setValue','xmlHttpRequest']);
    await page.waitForFunction(() => document.querySelector('#content h2')?.textContent === '当前热门'
        && document.querySelector('#tags .nh-translated-tag')?.textContent === '星空');
    const entry = page.locator('#nh-reading-mode-btn');
    assert.equal(await entry.locator('.text').textContent(), '卷轴阅读');
    const navbar = await checkNavbar(page, report, prefix);
    await page.locator('nav .hamburger').tap();
    const settings = page.locator('#nh-web-settings-btn a');
    await settings.tap();
    assert.equal(await page.locator('#cfg-page-btn').isChecked(), true);
    assert.equal(await page.locator('#cfg-page-btn').isDisabled(), true);
    assert.equal(await page.locator('#cfg-reading-mode-fit').inputValue(), 'height');
    assert.equal(await page.locator('#cfg-page-numbers').isChecked(), false);
    await page.locator('#cfg-page-numbers + .nh-slider').tap();
    await page.locator('#nh-settings-save').tap();
    await page.waitForFunction(() => JSON.parse(lab.gm.user_settings).showPageNumbers === true);
    await page.locator('#nh-settings-overlay').waitFor({state:'detached'});
    assert.ok(await settings.isVisible());
    await page.locator('nav .hamburger').tap();
    await entry.tap();
    await page.locator('#nh-reading-overlay').waitFor();
    await page.locator('.nh-reading-next').tap();
    await page.waitForFunction(() => JSON.parse(lab.gm.nh_reading_mode_progress_v1)[101]?.page === 2);
    await page.keyboard.press('Escape');
    await page.locator('#nh-reading-overlay').waitFor({state:'detached'});
    assert.equal(await entry.locator('.text').textContent(), '继续阅读 2/500');
    const state = await page.evaluate(() => ({
        settings: JSON.parse(lab.gm.user_settings),
        progress: JSON.parse(lab.gm.nh_reading_mode_progress_v1),
        errors: lab.errors
    }));
    assert.equal(state.settings.showPageSettingsButton, false);
    assert.equal(state.settings.readingModeImageGap, 18);
    assert.equal(state.progress[101].total, 500);
    assert.equal(state.progress[102].page, 7);
    assert.deepEqual(state.errors, []);
    return { navbar, translated:true, settingsSaved:true, page:state.progress[101].page, errors:state.errors };
}

async function checkBlocklist(page, report, width) {
    const mobile = width < 768;
    await page.setViewportSize({ width, height: mobile ? 844 : 900 });
    await page.goto('https://offline.invalid/?blocklist');
    const key = 'nh_blocked_galleries_v1';
    const first = page.locator('.gallery:has(a.cover[href="/g/101/"])');
    await first.locator('.nh-block-gallery-btn').waitFor({state:'attached'});
    assert.ok(await first.isHidden());
    await page.locator('.nh-filter-toggle').click();
    await page.locator('.nh-filter-manage').click();
    const tabs = page.locator('.nh-tab-btn');
    assert.deepEqual(await tabs.evaluateAll(nodes => nodes.map(node => node.dataset.tab)),
        ['browse','reading','blocklist','translate','search','data']);
    await page.locator('#nh-tab-blocklist[aria-selected="true"]').waitFor({state:'attached'});
    await page.locator('.nh-block-done').waitFor();
    assert.ok(await page.locator('#nh-settings-save').isHidden());
    const bar = page.locator('#tab-blocklist .nh-block-sync');
    assert.equal(await bar.count(), 1);
    const configure = bar.getByRole('button', {name:'配置云同步', exact:true});
    await configure.waitFor();
    assert.equal(await bar.locator('.nh-sync-status').innerText(), '本地保存');
    assert.ok(await bar.evaluate(node => {
        const [label, button] = [...node.children].map(el => el.getBoundingClientRect());
        const rect = node.getBoundingClientRect();
        return rect.left >= 0 && rect.right <= innerWidth && rect.left <= label.left && button.right <= rect.right
            && label.width > 0 && button.width > 0 && label.right <= button.left
            && Math.abs(label.top + label.height / 2 - button.top - button.height / 2) < 1
            && [node, ...node.children].every(el => el.scrollWidth <= el.clientWidth);
    }), 'single-row sync bar at ' + width);
    const cards = page.locator('#tab-blocklist .nh-block-card');
    await cards.first().waitFor();
    assert.equal(await cards.count(), 4);
    for (const id of [101,102,103]) {
        const frame = page.locator('.nh-block-card[data-id="' + id + '"] .nh-block-cover');
        await frame.scrollIntoViewIfNeeded();
        await frame.locator('img').waitFor();
        assert.ok(await frame.evaluate(el => {
            const img = el.querySelector('img');
            return img.complete && img.naturalWidth > 0 && img.naturalHeight > 0 && !el.textContent;
        }));
    }
    const missing = page.locator('.nh-block-card[data-id="999"] .nh-block-cover');
    assert.equal(await missing.locator('strong').textContent(), '#999');
    assert.equal(await missing.locator('span').textContent(), '暂无封面');
    assert.equal(await missing.locator('img').count(), 0);
    assert.deepEqual(await page.evaluate(() => [...new Set(lab.coverLoads)].sort()),
        [101,102,103].map(id => 'https://t1.nhentai.net/galleries/' + id + '/thumb.png'));
    const layout = await page.evaluate(() => {
        const grid = document.querySelector('.nh-block-grid');
        const rects = [...grid.children].map(card => card.getBoundingClientRect());
        const columns = rects.filter(rect => rect.top === rects[0].top).length;
        const boxes = [document.documentElement, ...document.querySelectorAll(
            '#nh-settings-overlay, #nh-settings-modal, .nh-modal-body, #tab-blocklist, .nh-block-sync, .nh-block-toolbar, .nh-block-grid, .nh-block-card')];
        const overflow = boxes.filter(node => node.scrollWidth > node.clientWidth).map(node => node.id || node.className || node.tagName);
        return { width:innerWidth, columns, overflow, inside:rects.every(r => r.width > 0 && r.left >= 0 && r.right <= innerWidth) };
    });
    assert.deepEqual(layout, { width, columns:mobile ? 1 : 3, overflow:[], inside:true });
    const image = cards.first().locator('.nh-block-cover img');
    const filter = () => image.evaluate(img => getComputedStyle(img).filter);
    assert.equal(await filter(), 'none');
    const blur = page.locator('.nh-block-blur .nh-slider');
    await blur.click();
    await page.waitForFunction(() => JSON.parse(lab.gm.user_settings).blocklistBlurCovers === true);
    assert.match(await filter(), /^blur\([1-9][\d.]*px\)$/);
    await blur.click();
    await page.waitForFunction(() => JSON.parse(lab.gm.user_settings).blocklistBlurCovers === false);
    assert.equal(await filter(), 'none');
    await page.locator('.nh-modal-body').evaluate(body => { body.scrollTop = 0; });
    await takeShot(page, report, (mobile ? 'mobile-' : 'desktop-') + width + '-blocklist.png');
    await configure.click();
    await page.locator('#nh-tab-data[aria-selected="true"]').waitFor();
    await page.waitForFunction(() => {
        const section = document.querySelector('#tab-data.active #nh-github-sync');
        const body = document.querySelector('.nh-modal-body').getBoundingClientRect();
        const focus = document.activeElement;
        if (!section?.contains(focus) || !focus.matches('#nh-gh-sync-repo, #nh-gh-sync-enabled')) return false;
        const input = focus.getBoundingClientRect();
        return section.getBoundingClientRect().top >= body.top - 1 && input.bottom <= body.bottom
            && input.left >= 0 && input.right <= innerWidth;
    });
    assert.equal(await page.locator('#nh-gh-sync-token').inputValue(), '');
    assert.equal(await page.locator('#nh-gh-sync-token-state').innerText(), '已配置');
    assert.equal(await page.locator('.nh-select-trigger').count(), 7);
    const token = page.locator('#nh-gh-sync-token');
    await token.fill('offline-temporary');
    assert.ok(await page.locator('#nh-gh-sync-now').isDisabled());
    assert.ok(await page.locator('#nh-gh-sync-test').isEnabled());
    assert.match(await page.locator('#nh-gh-sync-status').innerText(), /保存新令牌或清空输入框/);
    await token.fill('');
    assert.equal(await page.locator('#nh-gh-sync-status').innerText(), '云同步已关闭');
    assert.equal(await page.evaluate(() => lab.githubRequests), 0);
    await page.locator('#nh-tab-blocklist').click();
    await cards.first().waitFor();
    await cards.first().locator('.nh-block-restore').click();
    await page.waitForFunction(key => !JSON.parse(lab.gm[key])[101] && document.querySelectorAll('.nh-block-card').length === 3, key);
    await page.keyboard.press('Escape');
    await page.locator('#nh-settings-overlay').waitFor({state:'detached'});
    assert.ok(await first.isVisible());
    assert.equal(await page.locator('html.nh-scroll-locked').count(), 0);
    assert.deepEqual(await page.evaluate(() => lab.errors), []);
    console.log('PASS blocklist grid, covers, blur, sync bar, settings focus, restore and unlock', JSON.stringify(layout));
    return layout;
}

async function regression() {
    assert(pw, 'Set PLAYWRIGHT_CORE to a local playwright-core installation');
    fs.mkdirSync(output, {recursive:true});
    const browser = await require(pw).chromium.launch({
        executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
        args:['--host-resolver-rules=MAP * ~NOTFOUND','--disable-background-networking']
    });
    const report = {chrome:browser.version(),shots:[],pageerror:[]};
    try {
        for (const prefix of ['desktop-1440','mobile-390','userscripts-gm4-390']) {
            const mobile = prefix !== 'desktop-1440';
            const gm4 = prefix === 'userscripts-gm4-390';
            const viewport = mobile ? {width:390,height:844} : {width:1440,height:900};
            const page = await browser.newPage({viewport,offline:true,hasTouch:mobile,isMobile:mobile,serviceWorkers:'block'});
            page.on('pageerror',e=>report.pageerror.push(e.stack));
            await page.route('**/*',route=>{
                const url=new URL(route.request().url());
                if (url.hostname !== 'offline.invalid') return route.abort();
                if (url.pathname==='/bundle.js') return route.fulfill({body:fixtureBundle(),contentType:'application/javascript'});
                if (url.search === '?desktop-nav') return route.fulfill({contentType:'text/html; charset=utf-8',body:desktopNavbarFixture()});
                return route.fulfill({contentType:'text/html; charset=utf-8',body:fixture({gm4})});
            });
            if (gm4) {
                await checkLateNavbarBlacklist(page);
                report[prefix] = await checkUserscripts(page, report, prefix);
                console.log(prefix, JSON.stringify(report[prefix]));
                await page.close();
                continue;
            }
            for (const width of mobile ? [390,320] : [1440,1024]) {
                report['blocklist-' + width] = await checkBlocklist(page, report, width);
            }
            await page.setViewportSize(viewport);
            if (!mobile) {
                for (const width of [900, 1100, 1200]) {
                    await page.setViewportSize({...viewport, width});
                    await page.goto('https://offline.invalid/?desktop-nav');
                    const name = 'desktop-' + width;
                    report[name] = {navbar:await checkNavbar(page, report, name)};
                    console.log(name, JSON.stringify(report[name]));
                }
                await page.setViewportSize(viewport);
            }
            const cdp=await page.context().newCDPSession(page);
            await page.exposeFunction('driver',async (method,arg)=>{
                if(method==='shot'){
                    const landscape=arg==='reader-landscape';
                    const name=(landscape?'mobile-844':prefix)+'-'+arg+'.png';
                    const expected=landscape?{width:844,height:390}:viewport;
                    assert.deepEqual(page.viewportSize(), expected);
                    await takeShot(page, report, name);
                } else if(method==='readerSize'){
                    await page.setViewportSize(arg);
                } else if(method==='launch'){
                    const cover = page.locator('.gallery').first();
                    if (!mobile) await cover.hover();
                    const button=cover.locator('.nh-preview-launch-btn');
                    if (mobile) await button.tap();
                    else await button.click();
                } else if(method==='previewWheel'){
                    await page.mouse.move(viewport.width / 2, viewport.height / 2);
                    await page.mouse.wheel(0,120);
                } else if(method==='hover'){
                    await page.locator('.gallery').nth(3).hover();
                } else if(method==='hoverControl'){
                    await page.locator(arg).hover();
                } else if(method==='edgePointer'){
                    await page.mouse.move(arg.x,arg.y,{steps:arg.steps || 1});
                    if(arg.action==='down') await page.mouse.down();
                    if(arg.action==='click') {
                        await page.mouse.down();
                        await page.mouse.up();
                    }
                } else if(method==='rangePixels'){
                    const input=page.locator(arg.selector);
                    if (arg.hover) await input.hover();
                    else await page.mouse.move(1,1);
                    const png=await input.screenshot({scale:'css'});
                    return png.toString('base64');
                } else if(method==='drag'){
                    const box=await page.locator(arg.selector).boundingBox();
                    const y=box.y+box.height/2;
                    await page.mouse.move(box.x+6,y);
                    await page.mouse.down();
                    await page.mouse.move(box.x+box.width*arg.value/500-1,y,{steps:25});
                    await page.waitForTimeout(140);
                } else if(method==='release') {
                    await page.mouse.up();
                } else if(method==='resize') {
                    await page.setViewportSize({width:890,height:900});
                    await page.waitForSelector('.inline-preview-ui',{state:'attached'});
                    await page.waitForSelector('.menu.left[data-nh-nav-layout="drawer"]',{state:'attached'});
                    assert.ok(await page.locator('#nh-web-settings-btn').isHidden());
                    assert.equal(await page.locator('.nh-preview-popup').count(),0);
                    await page.setViewportSize(viewport);
                    await page.waitForSelector('.nh-preview-popup',{state:'attached'});
                    await page.waitForSelector('.menu.left[data-nh-nav-layout="inline"]');
                    assert.equal(await page.locator('#nh-lang-label').innerText(), 'CN');
                } else if(method==='heap') {
                    await cdp.send('HeapProfiler.collectGarbage');
                    const {usedSize:heap}=await cdp.send('Runtime.getHeapUsage');
                    const {nodes:domNodes,jsEventListeners}=await cdp.send('Memory.getDOMCounters');
                    return {heap,domNodes,jsEventListeners};
                }
            });
            await page.goto('https://offline.invalid/');
            // Exercise the actual anchor with a trusted click on a separate local navigation.
            await page.locator('.cover').first().click();
            await page.waitForURL('https://offline.invalid/g/101/');
            await page.goto('https://offline.invalid/');
            try {
                const navbar = await checkNavbar(page, report, prefix);
                report[prefix]=await page.evaluate(exercise, expectedVersion);
                report[prefix].navbar = navbar;
                if (!mobile) {
                    const {initial,hidden,samples}=report[prefix].rail;
                    for(const box of [initial,hidden,report[prefix].displayRail,report[prefix].behaviorRail]){
                        assert.deepEqual(box,{top:10,height:880,width:8});
                    }
                    assert.ok(samples[0]<samples[1] && samples[1]<samples[2]);
                }
                console.log(prefix, JSON.stringify(report[prefix]));
            } catch(e) {
                console.error(await page.evaluate(()=>({result:window.result,errors:window.lab?.errors})),report.pageerror);
                throw e;
            }
            await page.close();
        }
        assert.deepEqual(report.pageerror,[]);
        assert.equal(report.shots.filter(name => !name.endsWith('-blocklist.png')).length, 16);
        assert.equal(report.shots.length, 20);
        for (const prefix of ['desktop-1440','desktop-1024','mobile-390','mobile-320']) {
            assert.ok(report.shots.includes(prefix + '-blocklist.png'));
        }
        assert.ok(report.shots.includes('mobile-390-nav-drawer.png'));
        assert.ok(report.shots.includes('desktop-1440-nav.png'));
        for (const file of ['desktop-1440-reader.png','mobile-390-reader-adjust.png','desktop-1440-reader-behavior.png',
            'mobile-390-reader-dock.png','mobile-844-reader-landscape.png']) {
            assert.ok(report.shots.includes(file),file);
        }
        assert.ok(report.shots.includes('desktop-1440-reader-scrollbar.png'));
        for (const prefix of ['desktop-1440','mobile-390']) {
            assert.ok(report.shots.includes(prefix+'-settings-select.png'));
        }
        fs.writeFileSync(path.join(output,'regression.json'),JSON.stringify(report,null,2));
        console.log('PASS',output);
    } finally { await browser.close(); }
}

// Optional manual inspection in an already running browser. Only serve fixture and build on loopback.
function inspect() {
    const server=createServer((req,res)=>{
        if(req.headers.host!=='127.0.0.1:41763') return res.writeHead(403).end();
        res.setHeader('Cache-Control','no-store');
        if(req.url==='/stay-check.js') {
            res.setHeader('Content-Type','application/javascript; charset=utf-8');
            return res.end(fs.readFileSync(new URL('./nhentai-stay-check.user.js', import.meta.url),'utf8'));
        }
        if(req.url==='/stay-check-only') {
            res.setHeader('Content-Type','text/html; charset=utf-8');
            return res.end('<!doctype html><meta name="viewport" content="width=device-width"><title>Probe only</title><body><script src="/stay-check.js"></script></body>');
        }
        if(req.url==='/stay.js') {
            res.setHeader('Content-Type','application/javascript; charset=utf-8');
            return res.end(fs.readFileSync(script,'utf8'));
        }
        if(req.url==='/bundle.js') {
            res.setHeader('Content-Type','application/javascript; charset=utf-8');
            return res.end(fixtureBundle());
        }
        res.setHeader('Content-Type','text/html; charset=utf-8');
        if(req.url==='/') return res.end(`<!doctype html><meta charset="utf-8"><title>Offline QA</title>
        <style>body{background:#222;color:white;font:16px monospace}iframe{border:none;transform-origin:top left;display:block}pre{white-space:pre-wrap}</style>
        <button onclick="run(1440)">Desktop</button> <button onclick="run(390)">Mobile</button>
        ${['settings','settings-select','list-click-entry','lightbox','reader','reader-dock','reader-adjust','reader-behavior','reader-scrollbar'].map(n=>`<button onclick="run(w,'${n}')">${n}</button>`).join(' ')}
        <pre>Offline</pre><iframe></iframe><script>
        let w=1440;const frame=document.querySelector('iframe');
        function run(width,step=''){w=width;frame.width=w;frame.height=w===1440?900:844;frame.style.transform='scale('+Math.min(1,(innerWidth-20)/w,(innerHeight-100)/frame.height)+')';
        frame.src='/simulate?'+Date.now()+'#'+step;}
        onmessage=e=>{if(e.source===frame.contentWindow)document.querySelector('pre').textContent=e.data};run(w);
        </script>`);
        // 在解析 body 之前运行原始产物，便于同时打开几个真实标签页，检查早注入及 GM 延迟。
        if (req.url==='/stay' || req.url==='/stay-async') {
            const early = `<script>
                window.GM_info={scriptHandler:'stay'};
                const read=(key,def)=>window.lab?.gm[key] ?? def;
                window.GM_getValue=${req.url==='/stay' ? 'read' : 'async (...args)=>{await new Promise(r=>setTimeout(r,80));return read(...args)}'};
                window.GM_setValue=(key,v)=>{window.lab.gm[key]=v};
                window.GM_deleteValue=key=>{delete window.lab.gm[key]};
                window.GM_registerMenuCommand=()=>{};
                window.GM_xmlhttpRequest=req=>queueMicrotask(()=>req.onerror?.({status:503}));
            </script><script src="/stay.js"></script>`;
            return res.end(fixture().replace('<script src="/bundle.js"></script>', '<script src="/stay-check.js"></script>').replace('<body>', early + '<body>'));
        }
        if(!req.url.startsWith('/simulate?')) return res.writeHead(404).end();
        res.end(fixture().replace('</body>',`<script>
        addEventListener('load',async()=>{
            const notify=msg=>parent.postMessage(msg,location.origin);
            const timer=setInterval(()=>notify(JSON.stringify(window.result?.passed.slice(-2))+' '+lab.errors.join()),500);
            try { const result=await (${exercise.toString()})(${JSON.stringify(expectedVersion)});notify(JSON.stringify(result)); }
            catch(e){notify(e.stack+' '+JSON.stringify(window.result)+' '+JSON.stringify(lab.attempts));}
            finally{clearInterval(timer);}
        });</script></body>`));
    });
    server.listen(41763,'127.0.0.1',()=>console.log('http://127.0.0.1:41763/'));
    setTimeout(()=>server.close(),900000).unref();
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
    if(process.argv.includes('--inspect-offline')) inspect();
    else await regression();
}
