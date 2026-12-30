// Same local document for Playwright and interactive inspection. No network assets.
// 仅在离线模拟页暴露闭包引用，直接调用产物的 init，不替换分页实现。
export function exposePagination(source) {
    const marker = 'const InfiniteScroll = {';
    if (source.split(marker).length !== 2) throw Error('Expected one InfiniteScroll declaration');
    return source.replace(marker, 'const InfiniteScroll = window.lab.infinite = {');
}

export function fixture({ gm4 = false } = {}) {
    const names = ['星野列车', '海边的风', '群山之间', '月落之前', '夏日来信', '北岸灯塔', '远行日记', '橘色海湾', '归途', '乘风'];
    return `<!doctype html><html lang="zh"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; script-src 'self' 'unsafe-inline'; worker-src blob:; style-src 'unsafe-inline'">
    <title>Wave 2 · Offline</title>
    <style>
    input:not([type="file"]):not([type="checkbox"]),textarea,select{background:#1e2833;border:1px solid #3c4f63;color:#111}
    input:not([type="file"]):not([type="checkbox"]):hover,textarea:hover,select:hover{background:#35485c}
    button,[type="button"],[type="reset"],[type="submit"]{appearance:button}
    a{background-color:transparent;color:#111}
    *{box-sizing:border-box}html,body{height:100%}body{margin:0;background:#10161e;color:#edf1f5;font:14px/1.45 "Microsoft YaHei",sans-serif}
    nav{position:relative;display:flex;align-items:center;height:50px;background:#2a3744;padding:0 max(12px,calc((100vw - 1180px)/2));gap:14px}
    nav b{font:italic 900 24px Arial;letter-spacing:-1px}nav b span{color:#ff3767}
    nav .hamburger{display:none;width:40px;height:38px;border:0;border-radius:4px;background:#494949;color:white;font-size:22px}
    nav .collapse{display:flex;flex:1 0 auto;height:100%;gap:12px}
    nav .menu{display:flex;align-items:center;padding:0;margin:0;list-style:none}
    nav .left{flex:1}nav .desktop,nav .right li{height:100%}
    nav .desktop a,nav .right a{display:flex;height:100%;align-items:center;justify-content:center;padding:0 10px;color:inherit;text-decoration:none}
    nav .right a{background:#ffffff12}nav .right li:last-child a{background:#d93e59;color:white}
    form{position:relative;width:30%;min-width:0}
    nav form[action] input[name=q]:not([type=file]){font:inherit;width:100%;height:34px;background:#fff;color:#18181b;border:0;border-radius:4px;padding:0 10px}
    @media(max-width:${gm4 ? 1000 : 960}px){
        nav{gap:10px}nav form{flex:1}nav .hamburger{display:block}
        nav .collapse{display:none;position:absolute;top:100%;right:12px;width:min(248px,calc(100vw - 24px));height:auto;
            max-height:calc(100dvh - 58px);overflow-y:auto;background:#232323;box-shadow:0 10px 24px #0007;z-index:2000}
        nav .collapse.open{display:block}
        nav .menu{display:block}
        nav .desktop,nav .right li{height:44px}
        nav .desktop a{border-top:1px solid #ffffff0d}
    }
    #content{max-width:1200px;margin:auto;padding:12px}
    .index-container{display:grid;grid-template-columns:repeat(5,1fr);gap:56px 18px;margin-bottom:52px}
    .gallery{position:relative;aspect-ratio:5/7;background:#1c252e}
    .cover{position:static;display:block;width:100%;height:100%;color:inherit}
    .cover img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
    .caption{position:absolute;bottom:-34px;height:34px;line-height:34px;background:#2a3744;width:100%;text-align:center}
    .remove-button{position:absolute;bottom:5px;right:4px;width:32px;height:32px}
    .fa-cog:before{content:'⚙'}.tag,.tagchip{display:inline-block;padding:5px}
    @media(max-width:900px){body{background:#0d0d0d}nav,.caption{background:#242424}nav{gap:6px}nav b{font-size:18px}
    nav b em{display:none}form{width:43%}.index-container{grid-template-columns:repeat(2,1fr);column-gap:10px}h1{font-size:19px}}
    </style><body><nav><b><span>n</span>H<em>entai</em></b><form action="/search/"><input name="q" placeholder="搜索"></form>
    <button type="button" class="hamburger" aria-controls="site-menu" aria-expanded="false" aria-label="菜单">☰</button>
    <div class="collapse" id="site-menu">
        <ul class="menu left">${['Random','Tags','Artists','Characters','Parodies','Groups'].map(name =>
            `<li class="desktop"><a href="/${name.toLowerCase()}/">${name}</a></li>`).join('')}</ul>
        <ul class="menu right"><li><a href="/login/">Login</a></li><li><a href="/register/">Register</a></li></ul>
    </div></nav>
    <main id="content"><h1>最新上传</h1><div class="index-container">${names.map((name,i) =>
        `<div class="gallery lang-cn"><a class="cover" href="/g/${101+i}/"><img alt=""><div class="caption">${name} · Vol. 0${i%9+1}</div></a>${i===4?'<button class="remove-button">×</button>':''}</div>`).join('')}</div></main>
    <script>(${install.toString()})(${Boolean(gm4)});</script><script src="/bundle.js"></script></body></html>`;
}

function install(gm4) {
    document.addEventListener('click', event => {
        const toggle = event.target.closest('nav .hamburger');
        if (!toggle) return;
        const drawer = document.getElementById(toggle.getAttribute('aria-controls'));
        toggle.setAttribute('aria-expanded', String(drawer.classList.toggle('open')));
    });
    const dict = { tag: { sky: '星空', 'star map': '星图', 'starry night over the mountain railway': '星光下的山间铁路' },
        artist: { north: '北方' }, group: { studio: '画室' }, parody: { train: '星野列车' },
        character: { luna: '露娜' }, language: { chinese: '中文' } };
    const tags = Object.entries(dict).flatMap(([type, bucket]) => Object.keys(bucket).map(name => ({ name, type })))
        .map((tag,i) => ({ ...tag, id: i+1, url: '/' + tag.type + '/' + tag.name + '/', count: 1500 }));
    const gm = { user_settings: JSON.stringify({ enableMetaPersistentCache:false, langFilter:['29963'] }),
        nh_reading_mode_progress_v1:JSON.stringify({102:{page:7,total:500,updatedAt:1}}),
        tag_db:JSON.stringify(dict) };
    const stats = window.lab = { gm, requests:[], githubRequests:0, images:[], readerMounts:[], errors:[], retry:false, attempts:[] };
    function rejectExternalRequest(request) {
        if (new URL(request.url, location.href).hostname === 'api.github.com') stats.githubRequests++;
        request.onerror?.({status:503});
    }
    history.replaceState({ site:'kept' }, '', location.href);
    stats.popstateCount = 0;
    stats.historyCalls = [];
    // 模拟先于用户脚本注册的站点路由器。即使事后纠偏，错误的 popstate 也会留下证据。
    addEventListener('popstate', () => {
        stats.popstateCount++;
        window.scrollTo(0, 0);
        document.documentElement.dataset.siteReset = '1';
    }, true);
    const proto = Object.getPrototypeOf(history);
    for (const method of ['pushState','replaceState','back']) {
        const native = proto[method];
        proto[method] = function(...args) {
            stats.historyCalls.push(method);
            return native.apply(this, args);
        };
    }
    addEventListener('error', e => stats.errors.push(e.message));
    addEventListener('unhandledrejection', e => stats.errors.push(String(e.reason)));
    const entries = [...document.querySelectorAll('.caption')].map((el,i) => ({
        id:101+i, media_id:String(101+i), english_title:el.textContent, num_pages:500, tag_ids:[29963], tags
    }));
    if (location.search === '?numeric') {
        gm.user_settings = JSON.stringify({ enableMetaPersistentCache:false, showPageNumbers:false, previewMode:'off' });
        gm.nh_preferred_tags_v1 = JSON.stringify(['big breasts']);
        for (const entry of entries) delete entry.tags;
        entries[1].tag_ids = [2937, 29963];
    }
    const landscape = page => page % 7 === 0;
    const pages = Array.from({length:500},(_,i) => ({
        t:'p', w:landscape(i+1)?2100:1500, h:landscape(i+1)?1500:2100
    }));
    if (gm4) {
        gm.user_settings = JSON.stringify({ enableMetaPersistentCache:false, showPageSettingsButton:false,
            showPageNumbers:false, readingModeFitMode:'height', readingModeImageGap:18 });
        gm.nh_reading_mode_layout_preset_v2 = true;
        const wait = () => new Promise(resolve => setTimeout(resolve, 25));
        // 独立页面只注入点号版 API，模拟扩展存储往返延迟。
        window.GM = {
            async getValue(k,d) { await wait(); return gm[k] ?? d; },
            async setValue(k,v) { await wait(); gm[k]=v; },
            async deleteValue(k) { await wait(); delete gm[k]; },
            async xmlHttpRequest(r) { await wait(); rejectExternalRequest(r); }
        };
        document.querySelector('#content').innerHTML = '<h2>Popular Now</h2>' +
            '<div id="bigcontainer"><div id="info"><h1 class="title">North Line</h1>' +
            '<div class="buttons btn-group"><button>Download</button></div></div>' +
            '<div id="tags"><a class="tagchip" href="/tag/sky/"><span class="name">sky</span></a></div></div>';
        if (location.search === '?lateNav') {
            window._n_app = {options:{blacklisted_tags:[]}};
            stats.nav = document.querySelector('nav');
            stats.nav.remove();
            stats.nav.querySelector('.menu.right').innerHTML = '<li><a href="/users/42/user/">User</a></li><li><a href="/logout/">Log out</a></li>';
            document.querySelector('#tags').innerHTML = '<div class="tag-container">Tags: ' +
                '<a class="tagchip" href="/tag/sky/"><span class="name">sky</span></a></div>';
            document.querySelector('#content').insertAdjacentHTML('beforeend',
                '<div class="gallery blacklisted" data-tags="1 29963"><a class="cover" href="/g/102/">Related</a></div>');
        }
    } else Object.assign(window, {
        GM_getValue:(k,d) => gm[k] ?? d, GM_setValue:(k,v) => {
            if (stats.rejectKey === k) throw Error('fixture quota');
            gm[k]=v;
        },
        GM_deleteValue:k => { delete gm[k]; }, GM_registerMenuCommand(){},
        GM_xmlhttpRequest:r => queueMicrotask(() => rejectExternalRequest(r))
    });
    Object.assign(window, {
        fetch: async (input,init={}) => {
            const url = new URL(input.url || input, location.href);
            const route = url.pathname;
            stats.requests.push(route + url.search);
            if (route === '/api/v2/tags/tag/big-breasts') return Response.json({ id:2937 });
            if(route==='/api/v2/galleries/777/favorite'){
                if(init.method!=='DELETE' || init.credentials!=='same-origin') throw Error('unexpected favorite request');
                stats.removals=(stats.removals||0)+1;
                if(stats.removals===1) return Response.json({}, {status:403});
                return new Response(null,{status:204});
            }
            const match = route.match(/^\/api\/(?:v2\/galleries|gallery)\/(\d+)/);
            if (match) {
                const id = Number(match[1]);
                return Response.json({ ...entries[0], ...entries.find(x=>x.id===id), id, media_id:String(id), images:{pages} });
            }
            if (stats.deepList && route === '/api/v2/galleries') {
                const page = Number(url.searchParams.get('page'));
                if (page === 7) await new Promise(resolve => { stats.releaseList = resolve; });
                const result = entries.map((entry,i) => {
                    const id = page * 100 + i + 1;
                    return { ...entry, id, media_id:String(id) };
                });
                return Response.json({ result, num_pages:7 });
            }
            if (route === '/api/v2/favorites' && url.searchParams.get('sort') === 'date') {
                return Response.json({error:'invalid sort'}, {status:400});
            }
            if (route === '/api/v2/favorites' && url.searchParams.get('page') === '2') {
                stats.favoriteQuery = url.search;
                stats.attempts.push(performance.now());
                if (stats.attempts.length === 1) return Response.json({}, {
                    status:429, headers:stats.holdFavorites ? {'Retry-After':'2'} : {}
                });
                if (stats.holdFavorites) await new Promise(resolve => { stats.releaseFavorites = resolve; });
                return Response.json({ result:[{ ...entries[0], id:777 }], num_pages:2 });
            }
            if (route === '/api/v2/user') return Response.json({id:42});
            if (route.endsWith('/blacklist')) return Response.json(tags);
            if (route.endsWith('/ids')) return Response.json([]);
            if (route.endsWith('/cdn')) return Response.json({});
            return Response.json({ result:entries, num_pages:1 });
        }
    });

    // Original, deterministic illustrated panels. Encode real lossless bitmaps for both orientations.
    function draw(seed, w, h, cover) {
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const c = canvas.getContext('2d');
        c.scale(w/500,h/700);
        const palette = [['#19335e','#fa9781'],['#145466','#f6d9a1'],['#513765','#ec8669'],['#364567','#8aafbe'],['#78372d','#f0b860']];
        const [dark,light] = palette[seed%palette.length];
        const rect = (x,y,width,height,color) => { c.fillStyle=color; c.fillRect(x,y,width,height); };
        rect(0,0,500,700,'#fffdf4');
        function scene(y,height,n) {
            c.save(); c.translate(0,y);
            c.beginPath(); c.rect(10,0,480,height); c.clip();
            const sky = c.createLinearGradient(0,0,0,height*.78);
            sky.addColorStop(0,dark); sky.addColorStop(1,light);
            rect(0,0,500,height,sky);
            let r = seed*127+n+17;
            const rand = () => (r = r*16807%2147483647)/2147483647;
            for (let i=0;i<220;i++) rect(rand()*500,rand()*height*.56,rand()*2,1.6,'#ffffffba');
            c.fillStyle='#fff3cc'; c.beginPath(); c.arc(100+rand()*300,height*.37,height*.16,0,Math.PI*2); c.fill();
            for(let j=0;j<4;j++) {
                c.beginPath(); c.moveTo(0,height);
                for(let x=0;x<=500;x+=5) c.lineTo(x,height*(.52+.095*j+.08*Math.sin(x/59+seed+j*2)+.04*Math.cos(x/31+n)+rand()*.025));
                c.lineTo(500,height); c.fillStyle=[dark+'72',dark+'ba',dark,'#10172a'][j]; c.fill();
            }
            const base=height*.8;
            for(let i=0;i<5;i++) {
                const x=-90+140*i+seed%4*20;
                rect(x,base-43,138,43,'#182338');rect(x,base-37,137,3,light);
                for(let j=0;j<6;j++) rect(x+6+j*22,base-29,15,17,rand()>.3?'#ffe6a4':'#344563');
                rect(x,base-8,137,4,light);
            }
            for(let x=40;x<500;x+=290) {
                rect(x,base-137,5,160,'#10172a');rect(x-14,base-127,35,4,'#10172a');
                c.beginPath();c.moveTo(x-290,base-125);c.quadraticCurveTo(x-110,base-45,x,base-125);c.strokeStyle='#10172a';c.lineWidth=2;c.stroke();
            }
            c.restore();
        }
        if (cover) {
            scene(10,680,0);
            c.fillStyle='white'; c.font='bold 45px Microsoft YaHei';
            c.fillText(entries[seed].english_title.split(' ')[0],38,108);
            c.font='16px Arial'; c.fillText('N O R T H    L I N E     /     '+ String(seed+1).padStart(2,'0'),40,144);
        } else {
            scene(10,400,0); scene(420,270,3);
            c.fillStyle='white'; c.font='bold 14px monospace'; c.fillText('NORTH LINE    /    '+seed,29,670);
        }
        return canvas;
    }
    // 页面保留真实格式的懒加载地址。所有受信任的封面候选只解码本地生成的位图。
    const covers = new Map();
    stats.coverLoads = [];
    document.querySelectorAll('.cover img').forEach((img,i) => {
        const id = entries[i].id;
        const url = 'https://t1.nhentai.net/galleries/' + id + '/thumb.png';
        const bitmap = draw(i,500,700,true).toDataURL();
        covers.set(url, bitmap);
        img.dataset.src = url;
        img.src = bitmap;
    });
    if (location.search === '?blocklist') {
        // 即使本机已有令牌，默认关闭的同步也不能联网或回填令牌。
        gm.nh_github_sync_token_v1 = 'synthetic-offline-fixture';
        const records = entries.slice(0,3).map(({id, english_title}, i) => ({
            id:String(id), title:english_title, blockedAt:10-i, cover:[...covers.keys()][i]
        }));
        records.push({ id:'999', title:'Missing cover', blockedAt:1 });
        gm.nh_blocked_galleries_v1 = JSON.stringify(Object.fromEntries(records.map(item => [item.id, item])));
    }
    const bitmaps = new Map();
    const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,'src');
    // Record every original candidate before redirecting it to a local PNG (including retry attempts).
    Object.defineProperty(HTMLImageElement.prototype,'src',{ ...src, set(value) {
        if (covers.has(value)) {
            stats.coverLoads.push(value);
            return src.set.call(this, covers.get(value));
        }
        const match = String(value).match(/galleries\/(\d+)\/(\d+)\.png/);
        if (!match) return src.set.call(this,value);
        const page = Number(match[2]);
        const attempt = !this.isConnected;
        if (!attempt && this.closest('.nh-reading-page')) stats.readerMounts.push(page);
        // 仅延迟指定请求的完成，滚动条状态由实际阅读会话生成。
        if (attempt && stats.holdPage===page) {
            stats.releasePage=()=>{ stats.holdPage=null; this.src=value; delete stats.releasePage; };
            return;
        }
        if (attempt) stats.images.push({page,url:value,at:performance.now()});
        if ((page === 500 && !stats.retry) || (page === 499 && stats.images.filter(x=>x.page===499).length===1 && attempt)) {
            return src.set.call(this,'data:image/png;base64,AA==');
        }
        if (!bitmaps.has(page)) {
            const {w,h}=pages[page-1];
            const data=draw(page,w,h,false).toDataURL('image/png');
            bitmaps.set(page,data);
        }
        src.set.call(this,bitmaps.get(page));
    }});
}

// Runs in the browser. The optional driver supplies real pointer drags, PNG capture and CDP GC.
export async function exercise(expectedVersion) {
    const $ = s => document.querySelector(s);
    const all = s => [...document.querySelectorAll(s)];
    const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
    const result = window.result = { width:innerWidth, passed:[], cycles:[], errors:lab.errors };
    const check = (condition, message) => {
        if (!condition) throw Error(message);
        result.passed.push(message);
    };
    const wait = async (predicate,label) => {
        const start = performance.now();
        while (!predicate()) {
            if (performance.now()-start>6500) throw Error(label+' timeout '+JSON.stringify(lab.errors));
            await sleep(40);
        }
    };
    const driver = window.driver;
    const mobile = innerWidth <= 900;
    const click = selector => $(selector).click();
    const saveSettings = async () => {
        click('#nh-settings-save');
        await wait(()=>!$('#nh-settings-overlay'),'settings saved and closed');
    };
    const key = (k,target=document.activeElement,shiftKey=false) =>
        target.dispatchEvent(new KeyboardEvent('keydown',{key:k,shiftKey,bubbles:true,cancelable:true}));
    const shot = async name => {
        await sleep(210);
        if (driver) await driver('shot',name);
        else if (location.hash === '#'+name) await new Promise(()=>{});
    };
    // Chromium 无法可靠读取原生轨道伪元素的计算样式，直接采样实际绘制的未填充区。
    const checkTrack = async selector => {
        const input=$(selector);
        for (const hover of driver && !mobile ? [false,true] : [false]) {
            const png=driver && await driver('rangePixels',{selector,hover});
            const state=selector+(hover?' hover':' normal');
            const css=getComputedStyle(input);
            check((!driver || input.matches(':hover')===hover) && css.backgroundColor==='rgba(0, 0, 0, 0)'
                && css.backgroundImage==='none' && css.borderTopWidth==='0px',state+' transparent');
            if (!png) continue;
            const bytes=Uint8Array.from(atob(png),c=>c.charCodeAt(0));
            const image=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
            const canvas=document.createElement('canvas');
            canvas.width=image.width;
            canvas.height=image.height;
            const ctx=canvas.getContext('2d');
            ctx.drawImage(image,0,0);
            image.close();
            const x=Math.floor(canvas.width*.75), y=Math.floor(canvas.height/2);
            const brightness=row=>{
                const [r,g,b]=ctx.getImageData(x,row,1,1).data;
                return (r+g+b)/3;
            };
            const base=Math.max(brightness(y-8),brightness(y+8));
            const rows=Array.from({length:15},(_,i)=>brightness(y+i-7)-base);
            check(rows[7]>40 && Math.abs(rows.filter(v=>v>32).length-6)<=1,state+' visible 6px track');
        }
    };
    const seek = async (selector,value) => {
        const input = $(selector);
        const count = lab.images.length;
        if (driver) await driver('drag',{selector,value});
        else {
            for (let i=1;i<=value;i++) {
                input.value=i;
                input.dispatchEvent(new Event('input',{bubbles:true}));
            }
            await sleep(120);
        }
        const during = lab.images.length-count;
        if (driver) await driver('release');
        else input.dispatchEvent(new Event('change',{bubbles:true}));
        return during;
    };
    const launch = '.nh-preview-launch-btn';
    const modal = '#nh-preview-modal';
    const page = () => Number($('.nh-light-slider input')?.value);
    const loaded = () => $('.nh-light-stage img:not([hidden])')?.naturalWidth;
    const reader = '#nh-reading-overlay';
    const readPage = () => Number($('.nh-reading-tool-page-input')?.value);
    const close = async () => {
        key('Escape',$(reader) || $(modal));
        await wait(()=>!$(modal) && !$(reader) && !$('.nh-scroll-locked'),'overlay closed');
    };
    const open = async (trusted=false) => {
        if (trusted && driver) await driver('launch');
        else click(launch);
        await wait(loaded,'preview PNG');
    };
    await wait(()=>$(launch),'startup');
    await sleep(450);
    const initialProgress=lab.gm.nh_reading_mode_progress_v1;
    check($('a[href="/g/102/"] .nh-read-progress')?.textContent==='7/500','initial progress badge');
    const first = $('.gallery');
    const original = $('.cover img').src;
    const cfg = '#nh-web-settings-btn a';
    const baseStyle = $('style[data-nh-style-key="critical-base"]');
    baseStyle.remove();
    for (const n of all('nav .nh-nav-item')) n.remove();
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
    await wait(()=>baseStyle.isConnected && $(cfg) && $('#nh-library-nav-btn') && $('#nh-lang-filter'), 'resume UI');
    check(all('nav .nh-nav-item').length===3 && all('style[data-nh-style-key="critical-base"]').length===1,
        'single navigation and styles after resume');
    click('.nh-filter-toggle');
    const laterFilter = $('#nh-filter-panel input[type=checkbox]');
    laterFilter.click();
    await wait(()=>!$('.nh-filter-empty').hidden,'empty after filter');
    check(!$('.nh-filter-reasons').hidden && $('.nh-filter-empty').textContent.includes('已检查')
        && $('.nh-filter-reasons').textContent.includes('稍后阅读'), 'empty explanation and first reason');
    $('.nh-preset-tools input').value='待看';
    click('.nh-preset-save');
    await wait(()=>$('.nh-preset-tools select').value==='待看','preset saved');
    click('.nh-filter-reset');
    check($('.nh-filter-empty').hidden && !laterFilter.checked,'clear transient filters');
    click('.nh-preset-use');
    await wait(()=>!$('.nh-filter-empty').hidden && laterFilter.checked,'preset reapplied');
    check(JSON.parse(lab.gm.nh_filter_presets_v1)[0].later,'named preset persisted');
    click('.nh-filter-reset');
    if(!$('#nh-filter-panel').hidden) click('.nh-filter-toggle');
    const historySnapshot = () => JSON.stringify([location.href, history.length, history.state,
        lab.historyCalls.length, lab.popstateCount, document.documentElement.dataset.siteReset]);
    const settingsHistory = historySnapshot();
    if (mobile) click('nav .hamburger');
    $(cfg).focus();
    click(cfg);
    await shot('settings');
    const bounds=$('#nh-settings-modal').getBoundingClientRect();
    check(bounds.width<=(mobile?390:761) && bounds.bottom<=innerHeight+1 && bounds.top>=0,'settings bounds');
    check(expectedVersion && $('#nh-settings-modal .version').textContent==='v'+expectedVersion,'version');
    const settingsTabs = ['browse','reading','blocklist','translate','search','data'];
    check(all('.nh-tab-btn').map(tab=>tab.dataset.tab).join()===settingsTabs.join(),'six settings tabs in order');
    const originalLanguage=JSON.parse(lab.gm.user_settings).settingsLanguage;
    for(const cancel of ['button','escape']){
        click('#nh-lang-switch');
        check($('#nh-settings-title').textContent.endsWith('Settings'),'English draft '+cancel);
        if(cancel==='button') click('#nh-settings-cancel');
        else key('Escape');
        check(JSON.parse(lab.gm.user_settings).settingsLanguage===originalLanguage,'language not persisted '+cancel);
        check(!$('.nh-scroll-locked') && historySnapshot()===settingsHistory,'settings unlock without history '+cancel);
        click(cfg);
        check($('#nh-settings-title').textContent.endsWith('设置'),'language restored '+cancel);
    }
    click('#nh-tab-reading');
    const master=$('#cfg-reading-mode');
    const children=all('[id^="cfg-reading-mode-"]');
    check(children.length===10 && children[0].id==='cfg-reading-mode-auto-enter'
        && children.every(el=>master.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING),
        'reader master first');
    master.click();
    check(children.every(el=>el.disabled && el.closest('.nh-setting-item').classList.contains('nh-disabled'))
        && $('#cfg-reading-mode-fit + .nh-select-trigger').disabled,'reader dependent controls disabled');
    master.click();
    check(children.every(el=>!el.disabled),'reader dependent controls restored');
    click('#nh-tab-search');
    click('#cfg-suggestions');
    check($('#cfg-suggestion-mode').disabled && $('#cfg-suggestion-mode + .nh-select-trigger').disabled,
        'search dependent controls disabled');
    click('#cfg-suggestions');
    click('#nh-tab-reading');
    check(all('.nh-tab-btn').every(tab=>mobile ? tab.offsetTop===$('.nh-tab-btn').offsetTop : tab.offsetLeft===$('.nh-tab-btn').offsetLeft),'tab alignment');
    const fit = '#cfg-reading-mode-fit';
    const fitButton = fit + ' + .nh-select-trigger';
    const popover = '.nh-select-menu';
    const aligned = button => {
        const anchor = button.getBoundingClientRect();
        const box = $(popover).getBoundingClientRect();
        return box.width >= anchor.width - .5 && box.left >= 7.5 && box.top >= 7.5
            && box.right <= innerWidth - 7.5 && box.bottom <= innerHeight - 7.5
            && Math.abs(box.left - Math.min(anchor.left, innerWidth - 8 - box.width)) < 1
            && Math.min(Math.abs(box.top-anchor.bottom-6), Math.abs(anchor.top-box.bottom-6)) < 1;
    };
    check(all('.nh-select-trigger').length===7 && all('select.nh-select').every(el=>el.hidden && el.tabIndex===-1),
        'seven enhanced selects');
    for (const id of ['background','concurrency']) {
        check(!!$('#cfg-reading-mode-'+id+' + .nh-select-trigger'),'custom reader select '+id);
    }
    for (const id of ['preload','step']) {
        const input=$('#cfg-reading-mode-'+id);
        check(input.matches('.nh-number-input') && getComputedStyle(input).color!=='rgb(17, 17, 17)','reader numeric style '+id);
    }
    check(!!$('.nh-switch #cfg-reading-mode-corner'),'reader switch');
    $(fitButton).scrollIntoView({block:'center',behavior:'instant'});
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    click(fitButton);
    await shot('settings-select');
    check($(fitButton).offsetHeight===(mobile?44:36) && aligned($(fitButton))
        && $(popover).parentNode.id==='nh-settings-overlay' && all('.nh-select-option').every(el=>el.offsetHeight===(mobile?40:34)),
        'select anchored and within viewport');
    key('ArrowDown');
    key('Escape');
    check(!$(popover) && $('#nh-settings-modal') && document.activeElement===$(fitButton)
        && $(fit).value==='width' && $(fitButton).getAttribute('aria-expanded')==='false','select Escape restores focus');
    // 将真实按钮临时移到视口底边，两个视口都强制走上弹路径。
    $(fitButton).style.cssText='position:fixed;right:12px;bottom:12px;width:148px';
    click(fitButton);
    check(aligned($(fitButton)) && $(popover).getBoundingClientRect().bottom < $(fitButton).getBoundingClientRect().top,
        'select flips above');
    key('Tab');
    $(fitButton).removeAttribute('style');
    check(!$(popover),'select Tab dismisses');
    for (const [node,type] of [[$('.nh-modal-body'),'scroll'],[window,'resize'],[$('#nh-settings-title'),'click']]) {
        click(fitButton);
        node.dispatchEvent(new Event(type,{bubbles:true}));
        check(!$(popover),'select dismiss '+type);
    }
    let changes=0;
    $(fit).addEventListener('change',()=>changes++);
    key(' ', $(fitButton));
    key('End');
    key('Enter');
    check(changes===1 && $(fit).value==='height' && $(fitButton).textContent===$(fit).options[1].textContent,
        'keyboard commits native select once');
    click('#nh-settings-cancel');
    click(cfg);
    click('#nh-tab-reading');
    check($(fit).value==='width','select cancel discards draft');
    click(fitButton);
    all('.nh-select-option')[1].click();
    $('#cfg-reading-mode-background').value='warm';
    $('#cfg-reading-mode-concurrency').value='6';
    $('#cfg-reading-mode-preload').value='0';
    $('#cfg-reading-mode-step').value='55';
    $('#cfg-reading-mode-corner').checked=true;
    click('#nh-tab-data');
    check(!$('#cfg-auto-db-update').checked,'background update defaults off');
    click('#cfg-auto-db-update');
    await saveSettings();
    click(cfg);
    check($('#cfg-auto-db-update').checked && JSON.parse(lab.gm.user_settings).disableAutoDbUpdate===false,
        'background update preference saved');
    click('#cfg-auto-db-update');
    click('#nh-tab-reading');
    check($(fit).value==='height' && JSON.parse(lab.gm.user_settings).readingModeFitMode==='height',
        'select save persists');
    check($('#cfg-reading-mode-background').value==='warm' && $('#cfg-reading-mode-concurrency').value==='6'
        && $('#cfg-reading-mode-preload').value==='0' && $('#cfg-reading-mode-step').value==='55'
        && $('#cfg-reading-mode-corner').checked,'global reader settings round trip');
    $('#cfg-reading-mode-background').value='dark';
    $('#cfg-reading-mode-concurrency').value='0';
    $('#cfg-reading-mode-preload').value='';
    $('#cfg-reading-mode-step').value='90';
    $('#cfg-reading-mode-corner').checked=false;
    click(fitButton);
    key('Home');
    key(' ');
    await saveSettings();
    click(cfg);
    check($(fit).value==='width','restore fit after save');
    key('ArrowRight');
    check($('.nh-tab-btn.active').dataset.tab==='reading','settings arrow');
    for (const tab of settingsTabs.slice(2)) {
        key('ArrowRight');
        check($('.nh-tab-btn.active').dataset.tab===tab && document.activeElement.id==='nh-tab-'+tab,
            'settings keyboard order '+tab);
    }
    key('Home');
    check($('.nh-tab-btn.active').dataset.tab==='browse','settings Home');
    key('ArrowRight');
    click('#nh-lang-switch');
    check($('#nh-settings-title').textContent.endsWith('Settings'),'English');
    click('#nh-tab-search');
    const english=$('#cfg-suggestion-mode + .nh-select-trigger');
    english.click();
    check(aligned(english) && $(popover).textContent.includes('Disable Helper Suggestions')
        && $(popover).scrollWidth <= $(popover).clientWidth
        && all('.nh-select-option').every(item=>item.scrollWidth<=item.clientWidth),'English select fits');
    click('#nh-tab-translate');
    check(!$(popover),'tab switch closes select');
    click('#nh-lang-switch');
    check($('#nh-settings-title').textContent.endsWith('设置'),'Chinese');
    check(all('#nh-settings-modal button').every(btn=>getComputedStyle(btn).appearance==='none'),'settings button reset');
    click('#nh-tab-data');
    check(!$('#nh-gh-sync-enabled').checked && !$('#nh-gh-sync-token').value
        && $('#nh-gh-sync-token').type==='password' && all('.nh-gh-sync-scopes input').length===5
        && $('#nh-gh-sync-now').disabled,'cloud sync opt-in and empty token');
    const secret=$('#cfg-api-key');
    check(all('.nh-data-fold').length===6 && !$('.nh-data-fold[open]') && $('.nh-build-badge small').textContent.match(/^[a-f0-9]{8,}$/i), 'compact data and build ID');
    click('.nh-diag-refresh');
    const bootReport=$('.nh-safe-report').textContent;
    check(bootReport.includes('已注入') && bootReport.includes('启动触发') && bootReport.includes('1 / 1 / 1')
        && !bootReport.includes(location.hostname) && !$('#nh-startup-btn'),'current tab startup diagnostics');
    secret.closest('details').querySelector('summary').click();
    const protectedField=()=>{
        const css=getComputedStyle(secret);
        return css.appearance==='none' && css.backgroundColor==='rgba(0, 0, 0, 0.28)'
            && css.color==='rgb(241, 241, 241)' && css.borderTopColor!=='rgb(60, 79, 99)';
    };
    check(protectedField(),'password style');
    if(driver && !mobile){
        await driver('hoverControl','#cfg-api-key');
        check(secret.matches(':hover') && protectedField(),'password hover');
    }
    secret.focus();
    check(protectedField(),'password focus');
    secret.value='fixture-saved';
    click('#nh-api-key-save');
    await wait(()=>!secret.disabled,'key saved');
    const credentials=lab.gm.nh_api_credentials_v1;
    check(JSON.parse(credentials).apiKey==='fixture-saved' && !('apiKey' in JSON.parse(lab.gm.user_settings)),
        'credentials stored separately');
    secret.value='fixture-temporary';
    click('#nh-api-key-test');
    await wait(()=>!secret.disabled,'temporary key tested');
    check($('#cfg-api-key-test-state').textContent==='测试成功' && lab.gm.nh_api_credentials_v1===credentials,
        'temporary test is local');
    secret.value='';
    click('#nh-api-key-test');
    await wait(()=>!secret.disabled,'saved key tested');
    check(lab.gm.nh_api_credentials_v1===credentials && JSON.parse(lab.gm.nh_api_credentials_test_v1).apiKeyTestStatus==='success','saved test persists separately');
    lab.rejectKey='nh_api_credentials_v1';
    click('#nh-api-key-clear');
    await wait(()=>!secret.disabled,'failed clear');
    check($('.nh-toast-error') && JSON.parse(lab.gm.nh_api_credentials_v1).apiKey==='fixture-saved','clear failure reported');
    lab.rejectKey=null;
    click('#nh-api-key-clear');
    await wait(()=>!secret.disabled,'key cleared');
    check(JSON.parse(lab.gm.nh_api_credentials_v1).apiKey==='','clear persisted');
    check(JSON.parse(lab.gm.nh_api_credentials_cleared_v1).clearedAt ===
        JSON.parse(lab.gm.nh_api_credentials_v1).updatedAt,'separate clear marker persisted');

    // 配置导入成功而进度落盘失败时保留页面，检查错误提示和再次打开设置。
    const files=new DataTransfer();
    files.items.add(new File([JSON.stringify({app:'nhentai-pro',settings:{settingsLanguage:'zh-CN'},
        readingProgress:{999:{page:2,updatedAt:1}}})],'settings.json'));
    const fileInput=$('#nh-settings-import-file');
    fileInput.files=files.files;
    lab.rejectKey='nh_reading_mode_progress_v1';
    const errorsBefore=all('.nh-toast-error').length;
    await fileInput.onchange();
    lab.rejectKey=null;
    check(all('.nh-toast-error').length>errorsBefore && JSON.parse(lab.gm.user_settings).settingsLanguage==='zh',
        'partial import failure keeps modal and normalizes language');
    secret.focus();
    key('Escape');
    check(document.activeElement===$(cfg),'restore settings focus');
    click(cfg);
    check($('#nh-settings-title').textContent.endsWith('设置'),'settings reopen after invalid language import');
    const nativeCard=all('.gallery').at(-1);
    nativeCard.classList.add('blacklisted');
    check(!nativeCard.getClientRects().length,'native blacklist hidden');
    click('#cfg-blacklist-hide');
    lab.rejectKey='user_settings';
    const saveErrors=all('.nh-toast-error').length;
    click('#nh-settings-save');
    await wait(()=>all('.nh-toast-error').length>saveErrors,'settings failure toast');
    check(Number(getComputedStyle($('#nh-toast-root')).zIndex) > Number(getComputedStyle($('#nh-settings-overlay')).zIndex),
        'failure toast above open dialog');
    check($('#nh-settings-overlay') && !$('#nh-settings-save').disabled && !nativeCard.getClientRects().length,
        'failed hot update keeps dialog and old visibility');
    lab.rejectKey=null;
    await saveSettings();
    check(nativeCard.classList.contains('blacklisted') && nativeCard.getClientRects().length,
        'native blacklist placeholder restored');
    click(cfg);
    click('#cfg-blacklist-hide');
    await saveSettings();
    nativeCard.classList.remove('blacklisted');
    $('.nh-lang-btn').focus();
    key('ArrowDown');
    check(document.activeElement.matches('.nh-lang-item'),'filter keyboard');
    if (mobile) {
        const drawer = $('nav .collapse');
        const extra = document.createElement('li');
        extra.style.height = '380px';
        drawer.querySelector('.menu.right').prepend(extra);
        const last = drawer.querySelector('.menu.right li:last-child a');
        drawer.scrollTop = drawer.scrollHeight;
        const rect = last.getBoundingClientRect();
        check(drawer.scrollTop>0 && getComputedStyle(drawer).overflowY==='auto'
            && rect.bottom<=innerHeight+1 && rect.top>=drawer.getBoundingClientRect().top,
            'long language drawer can reach last account entry');
        extra.remove();
        drawer.scrollTop = 0;
    }
    const englishFilter=all('.nh-lang-item')[1];
    englishFilter.click();
    check(all('.nh-lang-item[aria-checked=true]').length===2 && document.activeElement===all('.nh-lang-item')[1],
        'filter retains multiselect and focus');
    all('.nh-lang-item')[1].click();
    key('Escape');
    if (mobile) click('nav .hamburger');
    const input = $('[name=q]');
    const search = q => {
        input.focus(); input.value=q; input.setSelectionRange(q.length,q.length);
        input.dispatchEvent(new Event('input',{bubbles:true}));
    };
    input.focus();
    const quick=getComputedStyle($('#nh-helper-quick-tags .nh-helper-tag-btn'));
    check(quick.appearance==='none' && quick.color==='rgb(221, 221, 221)' && quick.backgroundColor==='rgb(43, 43, 43)',
        'quick tag contrast');
    check(all('#nh-lang-filter button').every(btn=>getComputedStyle(btn).appearance==='none'),'language button reset');
    input.value='artist: 星空 unknown:星空 __proto__:星空 tag:星空';
    input.form.dispatchEvent(new Event('submit',{cancelable:true}));
    check(input.value==='artist:星空 unknown:星空 __proto__:星空 tags:"sky"','strict explicit namespaces');
    const official=document.createElement('div');
    official.setAttribute('role','listbox');
    official.style.cssText='position:absolute;width:120px;height:30px';
    input.form.appendChild(official);
    search('星');
    await wait(()=>$('.nh-helper-suggestion-item'),'suggestions');
    const stale=$('.nh-helper-suggestion-item');
    check(stale.getClientRects().length && !official.getClientRects().length,'helper list does not hide itself');
    search('星空新输入');
    stale.click();
    check(input.value==='星空新输入','stale click preserves typing');
    let nativeKeys = 0;
    const siteKeys = e => {
        nativeKeys++;
        if (e.key === 'Enter') input.value = 'title:"星空"';
    };
    input.addEventListener('keydown', siteKeys);
    search('星空');
    await wait(()=>$('.nh-helper-suggestion-item'),'keyboard suggestions');
    key('ArrowDown', input);
    key('Enter', input);
    check(nativeKeys===0 && input.value==='tags:"sky" ', 'only visible list handles arrows and Enter');
    input.removeEventListener('keydown',siteKeys);
    search('星空');
    await wait(()=>$('.nh-helper-suggestion-item'),'caret suggestions');
    const originalRow = $('.nh-helper-suggestion-item');
    input.setSelectionRange(1,1);
    await wait(()=>!originalRow.isConnected && $('.nh-helper-suggestion-item'),'refresh after caret movement');
    check(input.value==='星空','caret movement preserves input');
    all('.nh-helper-suggestion-item').find(n=>n.textContent.includes('星空')).click();
    check(input.value==='tags:"sky" ', 'completion inside matching token consumes its suffix');
    input.click();
    const shortcuts=all('.nh-quick-scroll button');
    check(input.form.classList.contains('nh-quick-open') && shortcuts[0].textContent==='语言'
        && shortcuts[1].textContent==='页数' && shortcuts.slice(0,2).every(b=>b.offsetWidth && b.scrollWidth<=b.clientWidth+1),
        'reopen quick conditions with pinned language and pages');
    click('.nh-quick-more');
    check(shortcuts.every(b=>b.offsetWidth && b.getBoundingClientRect().right<=innerWidth+1),'all quick conditions fit expanded menu');
    click('.nh-quick-more');
    const exclude = $('#nh-helper-quick-tags [aria-pressed]');
    exclude.click();
    exclude.focus();
    check(exclude.ariaPressed==='true','focus inside quick bar keeps exclusion');
    const outside = first.querySelector('.cover');
    outside.focus({preventScroll:true});
    check(document.activeElement===outside && exclude.ariaPressed==='false'
        && !input.form.classList.contains('nh-quick-open'),'leaving form resets exclusion');
    official.remove();
    const head = 'star ma -star   ma';
    search(head + ' pages:>30');
    input.setSelectionRange(head.length, head.length);
    await wait(()=>$('.nh-helper-suggestion-item'),'multi-space suggestion');
    key('Tab',input);
    check(input.value==='star ma -tags:"star map" pages:>30','replace only the fragment before the caret');
    search('-"星空" pages:>30');
    input.setSelectionRange(4,4);
    await wait(()=>$('.nh-helper-suggestion-item'),'quoted exclusion suggestion');
    key('Tab',input);
    check(input.value==='-tags:"sky" pages:>30','preserve exclusion and consume closing quote');
    search('星');
    await wait(()=>$('.nh-helper-suggestion-item'),'suggestions after typing');
    input.setSelectionRange(0,0);
    key('Tab',input);
    check(input.value==='星' && !$('.nh-helper-suggestion-box'),'stale caret skips completion');
    search('星');
    await wait(()=>$('.nh-helper-suggestion-item'),'suggestions after caret');
    const counts = () => [lab.requests.filter(r=>/\/(galleries|gallery)\/\d+/.test(r)).length,lab.images.length].join('/');
    const before = counts();
    if (driver) await driver('hover');
    first.dispatchEvent(new MouseEvent('mouseenter'));
    await shot('list-click-entry');
    await sleep(300);
    check(before===counts(),'hover 0 requests');
    const menuBox=$('.nh-helper-suggestion-box').getBoundingClientRect();
    check(menuBox.left>=0 && menuBox.right<=innerWidth+1,'suggestion bounds');
    check(all(launch).every(b=>{
        const r=b.getBoundingClientRect(), g=b.parentElement.querySelector('img').getBoundingClientRect();
        return r.width>=36 && r.height>=36 && r.bottom<=g.bottom-7 && r.right<=g.right-7;
    }),'cover geometry');
    const remove=$('.remove-button');
    const favorite=remove.parentElement.querySelector(launch);
    check(getComputedStyle(favorite).appearance==='none' && getComputedStyle(favorite).color==='rgb(255, 255, 255)'
        && favorite.getBoundingClientRect().right+7<=remove.getBoundingClientRect().left,'favorite preview avoids remove');
    $('.nh-helper-suggestion-item').dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}));
    check(input.value.startsWith('-'),'Shift exclusion');
    for(const blur of [false,true]){
        search('星图');
        if(blur) input.blur(); else key('Escape',input);
        await sleep(340);
        check(!$('.nh-helper-suggestion-box'),blur?'blur race':'Esc race');
    }
    for(const [type,opts] of [['click',{}],['click',{ctrlKey:true}],['click',{metaKey:true}],['click',{shiftKey:true}],['auxclick',{button:1}],['contextmenu',{button:2}]]){
        let native=false;
        window.addEventListener(type,e=>{native=!e.defaultPrevented; e.preventDefault();},{once:true});
        $('.cover img').dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,...opts}));
        check(native && !$(modal),'native '+type+' '+JSON.stringify(opts));
    }
    const initialHistory = historySnapshot();
    await open(true);
    check(all('#nh-preview-modal button, #nh-preview-modal a').every(el=>{
        const css=getComputedStyle(el);
        return css.appearance==='none' && css.color!=='rgb(17, 17, 17)' && css.backgroundColor!=='rgba(0, 0, 0, 0)';
    }) && getComputedStyle($('.nh-light-detail')).color==='rgb(250, 250, 250)','lightbox controls ignore global button/link styles');
    check(history.state.site==='kept' && historySnapshot()===initialHistory,'preview preserves site history');
    key('Tab',$('.nh-light-close'),true);
    check($(modal).contains(document.activeElement),'focus stays in modal');
    $('.nh-light-close').focus();
    for(let i=0;i<8;i++) $(modal).dispatchEvent(new WheelEvent('wheel',{deltaY:15,bubbles:true,cancelable:true}));
    check(page()===2,'wheel accumulation');
    key('ArrowRight'); check(page()===3,'next');
    key('ArrowLeft'); check(page()===2,'previous');
    key('d'); check(page()===3,'D');
    key('a'); check(page()===2,'A');
    if(mobile) {
        const stage=$('.nh-light-stage');
        const touch = x => new Touch({identifier:1,target:stage,clientX:x,clientY:200});
        stage.dispatchEvent(new TouchEvent('touchstart',{touches:[touch(300)]}));
        stage.dispatchEvent(new TouchEvent('touchend',{changedTouches:[touch(100)]}));
        check(page()===3,'swipe');
    }
    await sleep(250);
    const drag = await seek('.nh-light-slider input',180);
    check(drag===0 && page()>130 && page()<240,'preview seek on release');
    await wait(loaded,'preview jump');
    await checkTrack('.nh-light-slider input');
    const target = page();
    click('.nh-light-tags');
    check($('#nh-light-drawer').innerText.includes('星空'),'translated tags');
    if(mobile) click('.nh-light-tags');
    await shot('lightbox');
    check(lab.gm.nh_reading_mode_progress_v1===initialProgress,'preview never saves');
    const previewState=JSON.stringify(history.state), listUrl=location.href;
    const firstReaderVisit = !sessionStorage.getItem('nh-tip-v1-reader');
    click('.nh-light-read');
    check($(modal)?.open && $('.nh-light-read').disabled && JSON.stringify(history.state)===previewState,
        'handoff waits with preview visible');
    await wait(()=>$(reader) && !$(modal),'handoff');
    check(readPage()===target && historySnapshot()===initialHistory
        && location.href===listUrl,'reader page and history');
    if (firstReaderVisit) {
        const hint=$('#nh-reading-overlay > .nh-first-tip');
        const dock=$('.nh-reading-dock');
        const header=$('.nh-reading-topbar');
        check(hint && getComputedStyle(hint).visibility==='visible'
            && getComputedStyle(hint).transitionDuration===getComputedStyle(dock).transitionDuration,
            'first reader hint shares toolbar transition');
        await wait(()=>!$(reader).classList.contains('is-tools-visible'),'first reader auto-hide');
        check(hint.classList.contains('nh-tip-dismissed'),'first reader hint dismissed in same frame');
        await wait(()=>getComputedStyle(dock).visibility==='hidden','toolbar fade');
        check([hint,header,dock].every(el=>getComputedStyle(el).visibility==='hidden'),'reader hint and both toolbars hidden together');
    }
    await close();
    check($('.nh-read-progress')?.textContent===target+'/500' && document.activeElement===$(launch),'badge and focus');
    await wait(()=>JSON.parse(lab.gm.nh_reading_mode_progress_v1||'{}')[101]?.page===target,'progress committed');
    const previousProgress=lab.gm.nh_reading_mode_progress_v1;
    await open();
    click('.nh-light-read');
    await wait(()=>$(reader) && !$(modal),'reopen from preview');
    check(readPage()===1,'preview starts at first page');
    check(!$('#nh-reading-overlay > .nh-first-tip'),'reader hint stays dismissed on reopen');
    $('.nh-reading-scroller').scrollTop+=1;
    await sleep(180);
    check(readPage()===1,'one pixel stays on first page');
    await close();
    if(navigator.locks?.request) await navigator.locks.request('nh-pro:nh_reading_mode_progress_v1',()=>{});
    check(lab.gm.nh_reading_mode_progress_v1===previousProgress && $('.nh-read-progress')?.textContent===target+'/500',
        'one-pixel scroll keeps prior progress and badge');
    await open();
    click('.nh-light-close');
    check(!$(modal),'close button');
    await open(); await close();
    await open(); click('.nh-light-stage');
    check(!$(modal) && historySnapshot()===initialHistory,'backdrop and no history writes');
    const mode = async value => {
        click(cfg);
        click('[name=nh-preview-mode][value='+value+']');
        check(($('#cfg-hover-popup-settings').offsetHeight>0)===(value==='hover'),'options '+value);
        await saveSettings();
        const config=JSON.parse(lab.gm.user_settings);
        check(config.previewMode===value && config.enableHoverPreview===['inline','hover'].includes(value)
            && config.enablePopupHoverPreview===(value==='hover'),'persist '+value);
    };
    await mode('inline');
    click('.hotzone-right');
    await wait(()=>$('.cover img').src!==original,'inline');
    // 实站收藏按钮位于封面链接的兄弟层中，内联预览右侧的热区不能截走点击。
    const overlayButton = document.createElement('div');
    overlayButton.className='card-overlay';
    overlayButton.style.cssText='position:absolute;right:6px;top:6px';
    overlayButton.innerHTML='<button class="fb-remove" style="width:28px;height:26px">×</button>';
    const styleForOverlay = document.createElement('style');
    styleForOverlay.textContent='.card-overlay { z-index:1 }';
    document.head.append(styleForOverlay);
    first.append(overlayButton);
    const oldTop=scrollY;
    first.scrollIntoView({block:'center',behavior:'instant'});
    const hit=(node,x=.5,y=.5)=>{
        const r=node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(r.left+x*r.width,r.top+y*r.height));
    };
    check(first.classList.contains('is-previewing') && [.1,.5,.9].every(x=>hit(overlayButton.firstChild,x))
        && hit(first.querySelector('.hotzone-right'),.5,.65), 'native favorite control and adjacent preview both clickable');
    overlayButton.remove();
    styleForOverlay.remove();
    const addedRemove=document.createElement('button');
    addedRemove.className='remove-button nh-unfavorite';
    first.append(addedRemove);
    check([.1,.5,.9].every(y=>hit(addedRemove,.5,y)) && hit(first.querySelector('.hotzone-right'),.5,.65)
        && addedRemove.getBoundingClientRect().bottom < first.querySelector('.seek-container').getBoundingClientRect().top,
        'appended favorite control stays above preview without blocking the seek bar');
    addedRemove.remove();
    scrollTo({top:oldTop,behavior:'instant'});
    await mode('hover');
    check($('.cover img').src===original && !$(launch),'restore cover');
    if(!mobile && matchMedia('(hover:hover) and (pointer:fine)').matches) {
        first.dispatchEvent(new MouseEvent('mouseenter'));
        await wait(()=>$('.nh-preview-popup.is-visible .nh-preview-image')?.naturalWidth,'popup');
        click('.nh-preview-hotzone-right');
        await sleep(180);
        check($('.nh-preview-popup .seek-fill').style.width==='0.4%','popup next');
        if(driver) await driver('resize');
    } else check(!!$('.inline-preview-ui'),'hover fallback');
    await mode('off');
    check(!$('.nh-preview-popup,.inline-preview-ui,.nh-preview-launch-btn'),'off clean');
    await mode('click');
    for(let i=0;i<22;i++){
        history.pushState({site:'kept'},'', '/search/?q=route'+i);
        await sleep(35);
        if(all(launch).length!==10 || all('#nh-lang-filter').length!==1 || $(modal)) throw Error('SPA '+i);
    }
    check(true,'22 SPA routes');
    await sleep(1300);
    await open();
    // 只在这一轮移动端打开时模拟缺少普通元素全屏能力的浏览器。
    if(mobile) Object.defineProperty(document,'fullscreenEnabled',{value:false,configurable:true});
    const start=performance.now();
    click('.nh-light-read');
    await new Promise(resolve=>requestAnimationFrame(resolve));
    if(!$(reader)) await wait(()=>$(reader),'500 reader');
    if(mobile) delete document.fullscreenEnabled;
    $(reader).getBoundingClientRect();
    result.initMs=+(performance.now()-start).toFixed(1);
    result.readerNodes=$(reader).querySelectorAll('*').length+1;
    result.segments=all('.nh-reading-scrollbar-item').length;
    check(all('.nh-reading-page').length===500 && result.segments===(mobile?0:100),'500 pages and segments');
    if (mobile) check(getComputedStyle($('.nh-reading-scrollbar')).display==='none','no mobile edge hit area');
    await wait(()=>$('.nh-reading-page img').naturalWidth===1500,'reader PNG');
    const railBox=()=>{
        const {top,height,width}=$('.nh-reading-scrollbar-track').getBoundingClientRect();
        return {top,height,width};
    };
    const initialRail=railBox();
    const fixedRail=()=>JSON.stringify(railBox())===JSON.stringify(initialRail);
    const dock=$('.nh-reading-dock'), nav=$('.nh-reading-navigation'), actionRow=$('.nh-reading-actions');
    const header=$('.nh-reading-topbar'), readerTitle=$('.nh-reading-title');
    const closeButton=$('.nh-reading-close');
    const visibleActions=()=>[...actionRow.children].filter(el=>el.getClientRects().length);
    const toolsVisible=()=>$(reader).classList.contains('is-tools-visible');
    const rowFits=()=>[dock,nav,actionRow].every(el=>el.scrollWidth<=el.clientWidth+1)
        && dock.getBoundingClientRect().left>=0 && dock.getBoundingClientRect().right<=innerWidth
        && $('.nh-reading-seek').offsetWidth>50;
    const singleRow=()=>{
        const mid=node=>node.getBoundingClientRect().top+node.offsetHeight/2;
        return Math.abs(mid(nav)-mid(actionRow))<1 && rowFits();
    };
    const resizeReader=async(width,height)=>{
        await driver('readerSize',{width,height});
        await wait(()=>innerWidth===width && innerHeight===height,'reader viewport');
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    };
    check(all('.nh-reading-close').length===1 && readerTitle.title===readerTitle.querySelector('.nh-reading-title-text').textContent
        && all('.nh-reading-favorite > .nh-favorite-btn').length===1
        && !!readerTitle.title && ['prev','counter','next','seek','thumbnails'].every(k=>nav.querySelector('.nh-reading-'+k))
        && ['fit','autoscroll','fullscreen','adjust'].every(k=>actionRow.querySelector('.nh-reading-'+k)),
        'one reader control set');
    if(mobile){
        check(header.offsetHeight && header.contains(readerTitle) && header.querySelector('.nh-reading-favorite > button').hidden && actionRow.firstElementChild===closeButton && rowFits()
            && nav.getBoundingClientRect().bottom<=actionRow.getBoundingClientRect().top,'portrait two rows');
        const buttons=visibleActions();
        check($('.nh-reading-fullscreen').hidden && buttons.length===4
            && buttons.every(b=>b.offsetHeight>=44 && b.offsetWidth>=44
                && Math.abs(b.offsetWidth-buttons[0].offsetWidth)<=1 && b.querySelector('.nh-reading-short').offsetHeight),
            'four equal touch buttons without fullscreen');
        await shot('reader-dock');
        if(driver){
            await resizeReader(844,390);
            check(header.offsetHeight && header.contains(readerTitle) && !$('.nh-reading-scrollbar').offsetWidth && singleRow()
                && dock.offsetHeight===52 && buttons.every(b=>!b.querySelector('.nh-reading-short').offsetHeight
                    && b.getAttribute('aria-label')),'landscape single row');
            await shot('reader-landscape');
            click('.nh-reading-adjust');
            check($('.nh-reading-adjustments').getBoundingClientRect().top>=0
                && getComputedStyle($('.nh-reading-adjustments')).overflowY==='auto','landscape drawer fits');
            click('.nh-reading-adjust');
            await resizeReader(390,844);
            check($('.nh-reading-close')===closeButton && rowFits() && readPage()===1,'portrait restores same session');
        }
    } else {
        const box=header.getBoundingClientRect();
        check(initialRail.top===10 && initialRail.height===880 && initialRail.width===8,'full height rail');
        check(box.left===16 && box.top===14 && box.width<=460 && box.height===44
            && header.children.length===2 && header.contains(closeButton) && header.contains(readerTitle),'compact header');
        check(singleRow() && dock.offsetWidth===820 && dock.offsetHeight<=60,'desktop unified dock');
        if(driver){
            for(const width of [721,960]){
                await resizeReader(width,900);
                check(singleRow() && visibleActions().every(b=>b.title && b.getAttribute('aria-label')
                    && !b.querySelector('.nh-reading-long').offsetHeight),'compact desktop '+width);
            }
            await resizeReader(1440,900);
        }
    }
    await checkTrack('.nh-reading-seek');
    click('.nh-reading-adjust');
    const choose=(name,value)=>click('[data-choice="'+name+'"][data-value="'+value+'"]');
    const tool=(name,value)=>{
        const input=$('[data-tool="'+name+'"]');
        input.value=value;
        input.dispatchEvent(new Event('input',{bubbles:true}));
    };
    const corner=$('.nh-reading-corner');
    check(corner.hidden && !$('[data-panel="display"]').hidden && $('[data-panel="behavior"]').hidden,'default display panel');
    for (const [theme,color] of Object.entries({black:'0, 0, 0',warm:'26, 24, 21',gray:'34, 36, 40',dark:'14, 14, 16'})) {
        choose('background',theme);
        check(getComputedStyle($(reader)).backgroundColor==='rgb('+color+')','reader background '+theme);
    }
    choose('corner','toggle');
    check(!corner.hidden && getComputedStyle(corner).display==='none','toolbar suppresses corner badge');
    choose('corner','toggle');
    check(corner.hidden,'disable corner badge');
    choose('corner','toggle');
    await shot(mobile?'reader-adjust':'reader');
    if (mobile) {
        await wait(()=>getComputedStyle(header).visibility==='hidden','portrait settings transition');
        check(!nav.offsetHeight && actionRow.offsetHeight && getComputedStyle(header).visibility==='hidden'
            && header.contains(readerTitle),'portrait settings keep title mounted and collapse navigation');
    } else {
        const edgeBox=$('.nh-reading-scrollbar').getBoundingClientRect();
        check(edgeBox.left>header.getBoundingClientRect().right && edgeBox.left>dock.getBoundingClientRect().right
            && fixedRail(),'fixed edge with display panel');
        result.displayRail=railBox();
    }
    const checkFields=async()=>{
        const panel=$('.nh-reading-adjustments');
        check(panel.scrollWidth<=panel.clientWidth+1 && panel.getBoundingClientRect().top>0,'adjustments fit');
        for (const control of all('[data-panel]:not([hidden]) .nh-reading-range')) {
            await checkTrack('.nh-reading-range[data-tool="'+control.dataset.tool+'"]');
        }
    };
    await checkFields();
    choose('panel','behavior');
    check($('[data-panel="display"]').hidden && !$('[data-panel="behavior"]').hidden
        && !$('.nh-reading-adjustments select') && all('[data-choice="concurrency"]').length===7,'behavior buttons');
    tool('step',55);
    for (let n=1;n<=6;n++) {
        choose('concurrency',n);
        await wait(()=>JSON.parse(lab.gm.user_settings).readingModeImageConcurrency===n,'concurrency '+n);
    }
    choose('concurrency',0);
    await checkFields();
    if (!mobile) await shot('reader-behavior');
    if (!mobile) {
        result.behaviorRail=railBox();
        check(fixedRail(),'behavior panel keeps track fixed');
    }
    key('Escape',$(reader));
    check($(reader) && $('.nh-reading-adjustments').hidden && document.activeElement===$('.nh-reading-adjust')
        && nav.offsetHeight,'Escape closes only the drawer');
    const scroller=$('.nh-reading-scroller');
    if(mobile){
        const press=async duration=>{
            const send=type=>scroller.dispatchEvent(new PointerEvent(type,{
                pointerId:12,pointerType:'touch',isPrimary:true,bubbles:true,clientX:150,clientY:200
            }));
            send('pointerdown');
            if(duration) await sleep(duration);
            send('pointerup');
        };
        scroller.scrollTop=32;
        await wait(()=>!toolsVisible(),'manual scroll dismisses tools');
        await press(235);
        check(!toolsVisible(),'braking tap stays hidden after momentum ends');
        await press(360);
        check(!toolsVisible(),'long press stays hidden');
        await press(0);
        check(toolsVisible(),'fresh tap opens controls');
        scroller.scrollTop=0;
        await wait(()=>!toolsVisible(),'scroll back dismisses controls');
        await sleep(250);
        await press(0);
    }
    click('.nh-reading-adjust');
    const jumpTo=n=>{
        const input=$('.nh-reading-seek');
        input.value=n;
        input.dispatchEvent(new Event('change',{bubbles:true}));
    };
    tool('preload',0);
    click('.nh-reading-adjust');
    jumpTo(80);
    await wait(()=>$('.nh-reading-page[data-page-number="80"].is-loaded'),'zero preload target');
    check([79,83].every(n=>all('.nh-reading-page')[n-1].dataset.loadState==='wait'),'zero preload excludes offscreen pages');
    click('.nh-reading-adjust');
    tool('preload',3);
    await wait(()=>[79,83].every(n=>all('.nh-reading-page')[n-1].dataset.loadState==='loaded'),'increased preload');
    click('.nh-reading-adjust');
    jumpTo(1);
    key('PageDown',$(reader));
    await wait(()=>Math.abs(scroller.scrollTop-Math.round(scroller.clientHeight*.55))<2,'55% page down');
    key('PageUp',$(reader));
    await wait(()=>scroller.scrollTop===0,'55% page up');
    check(getComputedStyle(corner).display!=='none' && getComputedStyle(corner).pointerEvents==='none','corner badge visible');
    let figure=$('.nh-reading-page');
    const y=Math.min(240,figure.offsetHeight/2);
    const ratio=(y-figure.getBoundingClientRect().top)/figure.offsetHeight;
    const width=figure.offsetWidth;
    $('.nh-reading-scroller').dispatchEvent(new WheelEvent('wheel',{clientX:innerWidth/2,clientY:y,ctrlKey:true,deltaY:-80,cancelable:true}));
    await sleep(320);
    result.anchorErrorPx=+Math.abs(figure.getBoundingClientRect().top+ratio*figure.offsetHeight-y).toFixed(2);
    check(figure.offsetWidth!==width && result.anchorErrorPx<3,'zoom anchor');
    figure=null;
    const from=lab.images.length;
    result.dragLoads=await seek('.nh-reading-seek',500);
    await wait(()=>$('.nh-reading-page:last-child.is-error'),'failure at 500');
    result.afterReleaseLoads=lab.images.length-from-result.dragLoads;
    check(result.dragLoads===0 && result.afterReleaseLoads<30,'bounded 1→500');
    const attempts=n=>new Set(lab.images.filter(x=>x.page===n).map(x=>x.url)).size;
    await wait(()=>$('.nh-reading-page[data-page-number="499"].is-loaded'),'fallback');
    result.sources=[attempts(499),attempts(500)];
    check(result.sources.every(n=>n>1),'multi-source');
    if (!mobile) {
        const bar=$('.nh-reading-scrollbar'), track=$('.nh-reading-scrollbar-track');
        const bubble=$('.nh-reading-scrollbar-popper');
        const segment=n=>all('.nh-reading-scrollbar-item')[Math.floor((n-1)/5)];
        const color=n=>getComputedStyle(segment(n)).backgroundColor;
        const thumb=$('.nh-reading-scrollbar-thumb');
        const samples=[];
        for (const top of [0,60,120]) {
            scroller.scrollTop=top;
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            samples.push(new DOMMatrix(getComputedStyle(thumb).transform).m42);
            check(readPage()===1,'small scroll within first page');
        }
        const delta=samples[1]-samples[0];
        check(delta>0 && Math.abs(samples[2]-samples[1]-delta)<0.0001,'continuous linear thumb');
        result.rail={initial:initialRail,hidden:railBox(),samples};
        const edge=async(n,action,steps)=>{
            const rect=track.getBoundingClientRect();
            const pageNode=all('.nh-reading-page')[n-1];
            // 分段与滑块都只映射正文。500 页中横页在轨道上可能不足 1px，给驱动明确的整数坐标。
            const max=$('.nh-reading-pages').offsetHeight-scroller.clientHeight;
            const target=n===500 ? max : pageNode.offsetTop+pageNode.offsetHeight/2-scroller.clientHeight/3;
            const h=thumb.getBoundingClientRect().height;
            const x=innerWidth-1, y=Math.round(rect.top+h/2+(rect.height-h)*target/max);
            if (driver) return driver('edgePointer',{x,y,action,steps});
            if(action==='click'){
                scroller.scrollTop=target;
                await wait(()=>readPage()===n,'manual jump');
            }
            bar.dispatchEvent(new PointerEvent('pointermove',{clientX:x,clientY:y,isPrimary:true,pointerType:'mouse'}));
        };
        key('End',$(reader));
        await wait(() => readPage() === 500 && segment(500).classList.contains('is-active'), 'end key');
        const box=bar.getBoundingClientRect();
        check(!$(reader).classList.contains('is-tools-visible') && getComputedStyle(bar).visibility==='visible'
            && getComputedStyle(bar).opacity==='1' && box.width===20 && box.right===innerWidth
            && box.top===10 && box.bottom===innerHeight-10 && track.offsetWidth===8 && fixedRail(),'fixed edge without tools');
        check(segment(500).classList.contains('is-active') && color(500)==='rgb(239, 68, 68)','active error stays red');
        await edge(500);
        const shown=()=>getComputedStyle(bubble).opacity==='1';
        check(getComputedStyle(thumb).backgroundColor==='rgb(255, 255, 255)' && getComputedStyle(thumb).opacity==='1'
            && thumb.offsetWidth===track.offsetWidth && getComputedStyle(thumb).backgroundImage==='none','solid full-width white thumb');
        check(shown() && bubble.textContent==='500 / 500'
            && bubble.getBoundingClientRect().bottom<=track.getBoundingClientRect().bottom+1,'current page only');
        await edge(102);
        await sleep(200);
        check(!shown() && readPage()===500 && fixedRail(),'plain hover never expands or shows bubble');
        await edge(102,'click');
        await wait(()=>segment(102).dataset.state==='loaded','first complete segment');
        check(readPage()===102 && shown() && bubble.textContent==='102 / 500','edge click and current page');
        scroller.scrollTop=all('.nh-reading-page')[149].offsetTop;
        await wait(()=>readPage()===150 && !shown(),'stationary mouse loses thumb');
        await edge(102,'click');
        await wait(()=>readPage()===102 && shown(),'return to thumb');
        // 第 150 页会回收原图。先等第 102 页重新载入，避免把按下前的旧窗口补位算作拖动请求。
        await wait(()=>[101,102,103,104,105].every(n=>all('.nh-reading-page')[n-1].dataset.loadState==='loaded'),
            'settled drag origin');
        lab.holdPage=203;
        if(driver){
            const beforeDrag=lab.images.length;
            const beforeMounts=lab.readerMounts.length;
            await edge(102,'down');
            await edge(203,'move',18);
            result.rail.drag={page:readPage(),label:bubble.textContent,top:scroller.scrollTop,
                loads:lab.images.slice(beforeDrag).map(image=>image.page),held:!!lab.releasePage,
                mounts:lab.readerMounts.slice(beforeMounts)};
            check(readPage()===203 && shown() && bubble.textContent==='203 / 500','edge drag targets page 203');
            check(fixedRail() && bar.classList.contains('is-dragging'),'fixed rail during pointer capture');
            check(lab.images.length===beforeDrag && !lab.releasePage,'fixed edge drag no intermediate loads');
            check(lab.readerMounts.length===beforeMounts,'fixed edge drag no intermediate DOM mounts');
            await driver('release');
        } else await edge(203,'click');
        await wait(()=>lab.releasePage && segment(203).dataset.state==='loading','held page');
        await edge(307,'click');
        await wait(()=>$('.nh-reading-page[data-page-number="307"].is-loaded'),'edge destination');
        await edge(307);
        const center=node=>node.getBoundingClientRect().top+node.getBoundingClientRect().height/2;
        check(Math.abs(center(thumb)-center(bubble))<2 && shown() && corner.textContent==='307 / 500','centered bubble and badge');
        await wait(()=>segment(307).dataset.state==='loaded','current segment complete');
        check(!$(reader).classList.contains('is-tools-visible') && readPage()===307
            && bubble.textContent==='307 / 500' && color(102)==='rgba(255, 255, 255, 0.36)'
            && color(203)==='rgba(56, 189, 248, 0.78)' && color(307)===color(102)
            && color(500)==='rgb(239, 68, 68)' && color(400)==='rgba(255, 255, 255, 0.12)','four load states without active tint');
        await shot('reader-scrollbar');
        check(fixedRail() && thumb.offsetWidth===8,'fixed track and thumb while hovering');
        lab.releasePage();
        await wait(()=>$('.nh-reading-page[data-page-number="203"].is-loaded'),'held page released');
        check(bubble.textContent==='307 / 500' && shown(),'background loads preserve page label');
        await edge(500,'click');
        if(driver){
            await driver('edgePointer',{x:innerWidth-50,y:300});
            check(getComputedStyle(bubble).opacity==='0','edge leave hides bubble');
        }
    }
    lab.retry=true;
    click('.nh-reading-page:last-child');
    await wait(()=>$('.nh-reading-page:last-child.is-loaded'),'retry');
    await close();
    for(let i=0;i<=10;i++){
        if(i) {
            await open(); click('.nh-light-read');
            await wait(()=>$(reader),'cycle '+i);
            await close();
        }
        await sleep(60);
        if($(reader) || $('.nh-reading-page')) throw Error('stale reader');
        result.cycles.push({i,nodes:all('*').length,badges:all('.nh-read-progress').length,...(driver?await driver('heap'):{heap:performance.memory?.usedJSHeapSize})});
    }
    check(new Set(result.cycles.map(s=>s.nodes-s.badges)).size===1,'10 clean closes');
    const content=$('#content');
    const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const appendedNodes = () => all('[data-nh-infinite-appended="1"], [data-nh-infinite-appended="1"] .gallery');
    const capturePosition = anchor => {
        const y = scrollY, top = anchor.getBoundingClientRect().top;
        const refs = appendedNodes(), historyBefore = historySnapshot();
        check(y > innerHeight && top >= 0 && top < innerHeight, 'deep visible anchor at ' + y);
        return (label, locked) => {
            const dy = scrollY - y, dt = anchor.getBoundingClientRect().top - top;
            const root = document.documentElement;
            if (Math.abs(dy) > 1 || Math.abs(dt) > 2) throw Error(label + ' drift ' + JSON.stringify({dy,dt}));
            check(anchor.isConnected && refs.every(node => content.contains(node))
                && historySnapshot() === historyBefore && lab.popstateCount === 0 && !root.dataset.siteReset
                && root.classList.contains('nh-scroll-locked') === locked
                && (!locked || (getComputedStyle(root).overflowY === 'hidden' && getComputedStyle(document.body).overflowY !== 'hidden')), label);
        };
    };
    const verifyExit = async (label, verify, dismiss) => {
        dismiss();
        check(!$(modal) && !$(reader), label + ' dismissed');
        verify(label + ' immediate', false);
        await nextFrame();
        verify(label + ' next frame', false);
        await sleep(300);
        verify(label + ' 300ms', false);
    };
    {
        lab.deepList = true;
        window.scrollTo(0,0);
        history.pushState({site:'kept'}, '', '/');
        const infinite = lab.infinite;
        const writes = lab.historyCalls.length;
        await wait(()=>infinite.currentListKey === infinite.getListKey() && infinite.nextUrl,'deep list init');
        const grids = () => all('.index-container[data-nh-infinite-appended="1"]');
        for (let n=2; n<=6; n++) {
            if (grids().length < n-1 && !infinite.loading) click('#nh-infinite-sentinel');
            await wait(()=>grids().length === n-1 && !infinite.loading,'append page '+n);
            check(!new URL(location.href).searchParams.has('page')
                && infinite.getPageNumberFromUrl(infinite.lastLoadedPageUrl) === n
                && grids().at(-1).querySelectorAll('.gallery').length === 10,'real page '+n);
        }
        check(lab.historyCalls.length === writes,'prefetch keeps the visible first page');
        for (const [index, expected] of [[2,'4'],[1,'3']]) {
            grids()[index].scrollIntoView({block:'start',behavior:'instant'});
            await wait(()=>new URL(location.href).searchParams.get('page')===expected,'visible page '+expected);
        }
        window.scrollTo({top:0,behavior:'instant'});
        await wait(()=>!location.search,'back to first page');
        check(lab.historyCalls.slice(writes).join(',') === Array(3).fill('replaceState').join(',')
            && infinite.loadedUrls.size===5 && grids().length===5, 'viewport history preserves all five appended pages');
        const card = grids()[2].querySelector('.gallery');
        await wait(()=>card.querySelector(launch),'deep preview trigger');
        card.scrollIntoView({block:'center', behavior:'instant'});
        await sleep(350);
        card.scrollIntoView({block:'center', behavior:'instant'});
        await nextFrame();
        const openDeep = async label => {
            const verify = capturePosition(card);
            card.querySelector(launch).click();
            check($(modal)?.open, label + ' dialog opened');
            verify(label + ' open', true);
            await nextFrame();
            await wait(loaded, 'deep preview loaded');
            verify(label + ' loaded', true);
            return verify;
        };
        for (const [label,dismiss] of [
            ['cross',()=>click('.nh-light-close')], ['escape',()=>key('Escape',$(modal))],
            ['backdrop',()=>click('.nh-light-stage')]
        ]) {
            const verify = await openDeep(label);
            if (driver && !mobile) {
                await driver('previewWheel');
                await wait(()=>page()===2, label + ' native wheel turns page');
            } else {
                const wheel = new WheelEvent('wheel',{deltaY:120,bubbles:true,cancelable:true});
                $('.nh-light-stage').dispatchEvent(wheel);
                check(wheel.defaultPrevented && page()===2, label + ' wheel turns page');
            }
            await nextFrame();
            verify(label + ' wheel', true);
            await verifyExit(label, verify, dismiss);
        }
        const handoff = await openDeep('handoff');
        click('.nh-light-read');
        await wait(()=>$(reader) && !$(modal),'deep handoff');
        handoff('deep reader', true);
        await verifyExit('deep reader', handoff, ()=>click('.nh-reading-close'));

        click('#nh-infinite-sentinel');
        await wait(()=>lab.releaseList && infinite.loading,'page seven pending');
        const race = await openDeep('in-flight');
        const generation = infinite.generation;
        lab.releaseList();
        await wait(()=>grids().length===6 && !infinite.loading,'page seven appended behind dialog');
        race('append preserves route', true);
        const refs = appendedNodes();
        infinite.init();
        check(infinite.getStats().lastResetReason==='same_context_sync'
            && infinite.generation===generation && refs.every(node=>content.contains(node))
            && grids().length===6 && infinite.loadedUrls.size===6,'init keeps all six appended pages');
        await verifyExit('in-flight', race, ()=>click('.nh-light-close'));
        infinite.init();
        check(infinite.generation===generation && refs.every(node=>content.contains(node)),
            'init after close keeps appended DOM');
        lab.deepList = false;
    }
    for(const modern of [false,true]){
        history.pushState({},'',modern?'/g/102/':'/g/101/');
        const actions = '<button class="secondary" style="background:transparent">Read</button>' +
            (modern ? '<style>.btn.secondary.svelte-test-download{background:rgb(71,93,115);color:white;height:38px;padding:0 16px;border:0;border-radius:5px;font-size:15px;font-weight:600}</style>' +
                '<div class="download-wrapper"><button class="btn secondary svelte-test-download">Download ▾</button></div>'
                : '<button class="btn secondary" style="background:rgb(239,239,239)">Read</button>');
        content.innerHTML='<div id="bigcontainer"><div id="info"><div class="buttons '+(modern?'svelte-iec8wt':'btn-group')+'">'+actions+'</div></div><div id="tags">'+
            ('<a class="'+(modern?'tagchip':'tag')+'" href="/tag/sky/"><span class="name">sky</span></a>').repeat(150)+'</div></div>';
        await wait(()=>all('#tags .nh-translated-tag').length===150 && $('#nh-reading-mode-btn'),'detail');
        await sleep(1450);
        const entry=$('#nh-reading-mode-btn');
        const entryStyle=getComputedStyle(entry);
        if (modern) {
            const download=getComputedStyle($('.download-wrapper button'));
            check(entryStyle.backgroundColor==='rgb(71, 93, 115)' && entryStyle.color==='rgb(255, 255, 255)'
                && ['backgroundColor','color','height','borderRadius','paddingLeft','fontSize','fontWeight']
                    .every(prop=>entryStyle[prop]===download[prop]),'scoped Blue download theme with third-party Read');
        } else {
            check(entryStyle.backgroundColor==='rgb(77, 77, 77)' && entryStyle.color==='rgb(255, 255, 255)'
                && entryStyle.height==='40px','entry ignores transparent and default gray buttons');
        }
        const icon=entry.querySelector('i'), label=entry.querySelector('.text');
        check(entryStyle.display==='inline-flex' && entryStyle.columnGap==='7px' && icon.nextSibling===label
            && Math.abs(label.getBoundingClientRect().left-icon.getBoundingClientRect().right-7)<.5,
            'reader entry icon gap '+(modern?'modern':'legacy'));
        let changes=0;
        const observer=new MutationObserver(records=>{ changes+=records.length; });
        observer.observe($('#bigcontainer'),{childList:true,subtree:true,characterData:true});
        await sleep(450); observer.disconnect();
        check(changes===0 && all('#nh-reading-mode-btn').length===1,'stable 150 '+(modern?'modern':'legacy'));
        if (modern) {
            $('#info').style.paddingBlock = '180vh';
            entry.scrollIntoView({block:'center', behavior:'instant'});
            await nextFrame();
            const verify = capturePosition(entry);
            entry.click();
            await wait(()=>$(reader),'deep detail reader');
            verify('deep detail open', true);
            await verifyExit('deep detail', verify, ()=>click('.nh-reading-close'));
        }
    }
    window.nhentai_data_v1={user:{id:42}};
    $('nav .menu.right').innerHTML='<li><a href="/users/42/user/">User</a></li><li><a href="/logout/">Log out</a></li>';
    history.pushState({},'', '/user/settings');
    content.innerHTML='<section class="acc-page"><div class="acc-body"><input class="bl-search"><div class="tag-list">'+
        ['sky','north'].map((name,i)=>'<span class="bl-row"><span class="tagchip" data-tag-id="'+(i?4:1)+'">'+name+'</span><button class="bl-action">×</button></span>').join('')+'</div></div></section>';
    await wait(()=>$('.bl-row').innerText.includes('星空') && $('[data-filter-type=artist]'),'blacklist');
    check(getComputedStyle($('.nh-blacklist-filter-btn')).appearance==='none','blacklist filter button reset');
    await sleep(450);
    click('[data-filter-type=artist]');
    check($('.bl-row').classList.contains('nh-helper-hidden') && all('.bl-row')[1].innerText.includes('北方'),'blacklist filter');
    lab.holdFavorites=true;
    history.pushState({},'', '/user/favorites');
    content.innerHTML='<div id="favcontainer" style="height:190px"><div class="gallery lang-cn" style="width:120px"><a class="cover" href="/g/101/"><img></a></div></div><section class="pagination"><a class="next" href="/user/favorites?page=2">Next</a></section>';
    await wait(()=>$('#nh-infinite-sentinel')?.textContent.includes('429'),'rate limit feedback');
    check(document.scrollingElement.scrollHeight<=innerHeight+1 && $('#nh-infinite-sentinel').disabled,
        'short viewport loads first page without scrolling');
    click('#nh-infinite-sentinel');
    check(lab.attempts.length===1,'click cannot bypass rate limit');
    await wait(()=>lab.releaseFavorites && $(launch),'favorites request in flight');
    await open();
    click('.nh-light-read');
    await wait(()=>$(reader) && !$(modal),'favorites reader');
    const heart=$('.nh-reading-topbar .nh-reading-favorite button');
    check(heart && !heart.hidden && heart.offsetWidth>=(mobile?44:1)
        && (!mobile || heart.offsetHeight>=44) && heart.getBoundingClientRect().right<=innerWidth,'account favorite visible in reader title row');
    const readerUrl=location.href, readerState=JSON.stringify(history.state);
    lab.releaseFavorites();
    await wait(()=>$('a.cover[href$="/g/777/"]'),'favorites pagination');
    check(lab.favoriteQuery==='?page=2','default favorites parameters');
    check(location.href===readerUrl && JSON.stringify(history.state)===readerState,'pagination preserves reader history');
    await close();
    check(location.href===readerUrl,'favorites back stack');
    result.backoffMs=Math.round(lab.attempts[1]-lab.attempts[0]);
    check(lab.attempts.length===2 && result.backoffMs>=1990,'429 Retry-After backoff');
    const appended=$('a.cover[href$="/g/777/"]').parentElement;
    const removeFavorite=appended.querySelector('.remove-button');
    await wait(()=>appended.querySelector(launch),'favorite preview');
    await sleep(100);
    check(appended.querySelector(launch).getBoundingClientRect().right+7<=removeFavorite.getBoundingClientRect().left,
        'appended preview avoids remove button');
    removeFavorite.click();
    removeFavorite.click();
    await wait(()=>!removeFavorite.disabled,'failed favorite delete');
    check(appended.isConnected && lab.removals===1 && all('.nh-toast-error').some(t=>t.textContent.includes('权限')),
        'favorite failure reported without duplicate');
    removeFavorite.click();
    await wait(()=>!appended.isConnected,'favorite removed');
    check(lab.removals===2 && !!$('a.cover[href="/g/101/"]'),'remove only selected favorite');
    {
        const pager = content.querySelector('.pagination');
        const oldGrid = content.querySelector('.index-container[data-nh-infinite-appended]');
        const list = lab.infinite;
        check(pager && !pager.offsetHeight && oldGrid && !list.nextUrl, 'keep native favorites pager without repeating the last page');
        check(list.getListKey('/user/favorites/?sort=favorited&page=2')===list.getListKey('/user/favorites'),
            'canonical default favorites link');
        lab.holdFavorites=false;
        $('#favcontainer').style.height='220vh';
        window.scrollTo(0,0);
        history.pushState({},'', '/user/favorites?sort=newest');
        await wait(()=>!oldGrid.isConnected && list.currentListKey===list.getListKey(),'clear previous favorites page before pager refresh');
        check(pager.isConnected && !list.nextUrl && !list.loadedUrls.size,'ignore stale sort while waiting for new favorites');
        pager.querySelector('.next').href='/user/favorites/?sort=newest&page=2';
        await wait(()=>list.nextUrl && !$('#nh-infinite-sentinel')?.disabled, 'recover reused favorites pager');
        click('#nh-infinite-sentinel');
        await wait(()=>$('a.cover[href$="/g/777/"]'),'new sort favorites pagination');
        check(lab.favoriteQuery==='?sort=newest&page=2' && lab.attempts.length===3,'reuse updated sort exactly once');
        $('#favcontainer').style.height='190px';
    }
    await open();
    click('.nh-light-read');
    await wait(()=>$('.nh-reading-bookmark') && !$('.nh-reading-bookmark').hidden,'page bookmark ready');
    jumpTo(37);
    await wait(()=>readPage()===37,'choose bookmark target page');
    const markedPage=readPage();
    click('.nh-reading-bookmark');
    await wait(()=>$('.nh-reading-bookmark').getAttribute('aria-pressed')==='true','bookmark added');
    jumpTo(15);
    await wait(()=>readPage()===15,'move away from bookmark');
    await close();
    click('#nh-library-nav-btn');
    await wait(()=>$('#nh-library-tab-bookmarks') && !$('.nh-library-search').disabled,'library ready');
    click('#nh-library-tab-bookmarks');
    await wait(()=>$('.nh-library-edit'),'bookmark group');
    check($('.nh-library-clear').hidden && $('.nh-library-jump').textContent.includes(markedPage),'bookmark page offered without bulk clear');
    click('.nh-library-edit');
    $('.nh-library-note-value').value='QA-定位';
    click('.nh-library-note-save');
    await wait(()=>$('.nh-library-edit')?.textContent==='QA-定位','note saved');
    const query=$('.nh-library-search');
    query.value='no such note'; query.dispatchEvent(new Event('input'));
    check(!$('.nh-library-jump'),'bookmark hides on mismatch');
    query.value='qa-定位'; query.dispatchEvent(new Event('input'));
    check($('.nh-library-jump') && $('.nh-library-edit').textContent==='QA-定位','find by note');
    click('.nh-library-jump');
    await wait(()=>$(reader) && !$('#nh-library-overlay'),'bookmark jump to reader');
    check(readPage()===markedPage,'bookmark jump position');
    const oldScroller=$('.nh-reading-scroller');
    jumpTo(84);
    await close();
    oldScroller.dispatchEvent(new Event('scroll'));
    check(!lab.errors.length && !$(reader),'late scroll from retired reader ignored');
    const anchor = $('a.cover[href="/g/101/"]');
    anchor.addEventListener('click', event=>event.preventDefault(), {once:true});
    anchor.click();
    window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
    await wait(()=>!$('.nh-return-book').hidden && document.activeElement===anchor,'restore cached gallery');
    click('.nh-return-book');
    check($('.nh-return-book').hidden && anchor.closest('.gallery').classList.contains('nh-returned-card'),'locate previous card');
    click('.nh-block-gallery-btn');
    if($('#nh-filter-panel').hidden) click('.nh-filter-toggle');
    click('.nh-filter-manage');
    await wait(()=>$('.nh-block-restore'),'block manager ready');
    check(!$('#nh-settings-save').offsetHeight && $('.nh-block-done').offsetWidth &&
        (!mobile || $('.nh-block-panel').classList.contains('nh-compact') && $('.nh-block-restore').getBoundingClientRect().bottom<innerHeight),
        'dedicated block manager with immediate save and reachable restore');
    click('.nh-block-restore');
    await wait(()=>!$('.nh-block-card'),'removed local block');
    click('.nh-block-done');
    check(!$('#nh-settings-modal'),'close local manager');
    check(lab.githubRequests===0,'disabled sync made no GitHub requests');
    check(!lab.errors.length,'no page errors');
    return result;
}
