// Offline only. Usage: node tools/check-browser-regression.mjs [output-directory]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { fixture, exercise } from './check-browser-fixture.mjs';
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

async function checkUserscripts(page) {
    await page.goto('https://offline.invalid/g/101/');
    assert.deepEqual(await page.evaluate(() => Object.getOwnPropertyNames(window).filter(k => k.startsWith('GM_'))), []);
    assert.deepEqual(await page.evaluate(() => Object.keys(window.GM).sort()),
        ['deleteValue','getValue','setValue','xmlHttpRequest']);
    await page.waitForFunction(() => document.querySelector('#content h2')?.textContent === '当前热门'
        && document.querySelector('#tags .nh-translated-tag')?.textContent === '星空');
    const entry = page.locator('#nh-reading-mode-btn');
    assert.equal(await entry.locator('.text').textContent(), '卷轴阅读');
    const settings = page.locator('#nh-web-settings-btn a');
    await settings.tap();
    assert.equal(await page.locator('#cfg-page-btn').isChecked(), false);
    assert.equal(await page.locator('#cfg-reading-mode-fit').inputValue(), 'height');
    assert.equal(await page.locator('#cfg-page-numbers').isChecked(), false);
    await page.locator('#cfg-page-numbers + .nh-slider').tap();
    await page.locator('#nh-settings-save').tap();
    await page.waitForFunction(() => JSON.parse(lab.gm.user_settings).showPageNumbers === true);
    assert.ok(await settings.isVisible());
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
    return { translated:true, settingsSaved:true, page:state.progress[101].page, errors:state.errors };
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
                if (url.pathname==='/bundle.js') return route.fulfill({path:script,contentType:'application/javascript'});
                return route.fulfill({contentType:'text/html; charset=utf-8',body:fixture({gm4})});
            });
            if (gm4) {
                report[prefix] = await checkUserscripts(page);
                console.log(prefix, JSON.stringify(report[prefix]));
                await page.close();
                continue;
            }
            const cdp=await page.context().newCDPSession(page);
            await page.exposeFunction('driver',async (method,arg)=>{
                if(method==='shot'){
                    const landscape=arg==='reader-landscape';
                    const name=(landscape?'mobile-844':prefix)+'-'+arg+'.png';
                    const expected=landscape?{width:844,height:390}:viewport;
                    const png=await page.screenshot({path:path.join(output,name),scale:'css'});
                    assert.equal(png.readUInt32BE(16),expected.width);
                    assert.equal(png.readUInt32BE(20),expected.height);
                    report.shots.push(name);
                } else if(method==='readerSize'){
                    await page.setViewportSize(arg);
                } else if(method==='launch'){
                    const cover = page.locator('.gallery').first();
                    if (!mobile) await cover.hover();
                    const button=cover.locator('.nh-preview-launch-btn');
                    if (mobile) await button.tap();
                    else await button.click();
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
                    assert.equal(await page.locator('.nh-preview-popup').count(),0);
                    await page.setViewportSize(viewport);
                    await page.waitForSelector('.nh-preview-popup',{state:'attached'});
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
                report[prefix]=await page.evaluate(exercise);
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
        assert.equal(report.shots.length, 14);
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
        if(req.url==='/bundle.js') {
            res.setHeader('Content-Type','application/javascript; charset=utf-8');
            return res.end(fs.readFileSync(script));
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
        if(!req.url.startsWith('/simulate?')) return res.writeHead(404).end();
        res.end(fixture().replace('</body>',`<script>
        addEventListener('load',async()=>{
            const notify=msg=>parent.postMessage(msg,location.origin);
            const timer=setInterval(()=>notify(JSON.stringify(window.result?.passed.slice(-2))+' '+lab.errors.join()),500);
            try { const result=await (${exercise.toString()})();notify(JSON.stringify(result)); }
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
