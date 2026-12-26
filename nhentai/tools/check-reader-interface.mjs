import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

// 无需网络或真实 GM 存储，读取与构建相同的模块。
const store = new Map();
const context = vm.createContext({
    window: { addEventListener() {} },
    GM_getValue: (key, fallback) => store.get(key) ?? fallback,
    GM_setValue: (key, value) => store.set(key, value)
});
for (const module of ['gm-compat', 'reader-policy', 'config-foundation', 'reader-progress', 'settings-modal']) {
    const file = `src/modules/${module}.js`;
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
}
const { Config, ReadingModeStorage, findReadingPage } =
    vm.runInContext('({Config, ReadingModeStorage, findReadingPage})', context);

function load(raw, migrated = false) {
    store.clear();
    store.set('user_settings', JSON.stringify(raw));
    if (migrated) store.set('nh_reading_mode_layout_preset_v2', true);
    Config.load();
    return Config.settings;
}

assert.equal(load({ readingModeImageMaxWidth: 680 }).readingModeImageScalePercent, 50);
assert.equal(load({ readingModeImageScalePercent: 125 }).readingModeImageScalePercent, 125);
assert.equal(load({ readingModeImageMaxWidth: 1120, readingModeImageGap: 18 }).readingModeImageGap, 10);
assert.equal(load({ readingModeImageGap: 18 }, true).readingModeImageGap, 18);
assert.equal(load({ readingModeImageGap: 0 }).readingModeImageGap, 0);
assert.equal(load({ readingModeImageScalePercent: 999 }).readingModeImageScalePercent, 160);
assert.equal(load({ readingModeAutoScrollSpeed: -1 }).readingModeAutoScrollSpeed, 10);
assert.equal(load(null).readingModeFitMode, 'width');
assert.equal(load({ settingsLanguage: 'en' }).settingsLanguage, 'en');

const { readingPreloadCount, nearbyReadingOffsets, exportableSettings, pickImportedSettings } =
    vm.runInContext('({readingPreloadCount, nearbyReadingOffsets, exportableSettings, pickImportedSettings})', context);
for (const [raw, expected] of [[undefined,null],[null,null],['',null],['  ',null],[false,null],['bad',null],
    [-1,0],['0',0],[0,0],[1,1],[14.6,15],[15,15],[99,15]]) {
    const value = load({readingModePreloadAhead: raw}).readingModePreloadAhead;
    assert.equal(value, expected);
    for (const mobile of [false,true]) {
        const count = expected ?? (mobile ? 2 : 3);
        assert.equal(readingPreloadCount(mobile,value),count);
        const offsets = [...nearbyReadingOffsets(mobile,value)];
        assert.deepEqual(offsets.filter(n=>n>=0),Array.from({length:count+1},(_,i)=>i));
        assert.equal(offsets.includes(-1),count>0);
    }
    assert.equal(pickImportedSettings(JSON.parse(JSON.stringify(exportableSettings()))).readingModePreloadAhead,expected);
}
for (const [raw, expected] of [[0,40],[40,40],[42,40],[43,45],[97,95],[100,100],[101,100],['',90],[null,90]]) {
    assert.equal(load({readingModeScrollStepPercent: raw}).readingModeScrollStepPercent,expected);
}
for (const [raw, expected] of [[-1,0],[0,0],['',0],[null,0],['2',2],[6,6],[7,6]]) {
    assert.equal(load({readingModeImageConcurrency:raw}).readingModeImageConcurrency,expected);
}
assert.equal(load({readingModeBackground:'__proto__'}).readingModeBackground,'dark');
assert.equal(load({readingModeShowCornerPage:'true'}).readingModeShowCornerPage,false);

const key = 'nh_reading_mode_progress_v1';
store.set(key, JSON.stringify({ 123: { page: 7, total: 9, updatedAt: 10 } }));
assert.equal(ReadingModeStorage.get('123').page, 7);
assert.equal(ReadingModeStorage.merge({ 123: { page: 1, updatedAt: 2 } }), 0);
assert.equal(ReadingModeStorage.merge({ 123: { page: 8, updatedAt: 11 } }), 1);
assert.equal(ReadingModeStorage.merge({ 124: { page: 1.5 } }), 0);
assert.equal(ReadingModeStorage.get('123').page, 8);
assert.equal(ReadingModeStorage.merge(Object.fromEntries(Array.from({ length: 210 },
    (_, i) => [1000 + i, { page: 2, updatedAt: i + 100 }]))), 210);
assert.equal(Object.keys(ReadingModeStorage.readAll()).length, 200);
assert.equal(ReadingModeStorage.get('123'), null);

const pages = [
    { offsetTop: 0, offsetHeight: 1500 },
    { offsetTop: 1510, offsetHeight: 200 },
    { offsetTop: 1720, offsetHeight: 900 }
];
for (const [position, page] of [[0, 1], [1050, 1], [1460, 2], [1510, 2], [1650, 3], [1820, 3]]) {
    assert.equal(findReadingPage(pages, position, 800, 2620), page);
}
assert.equal(findReadingPage(pages.slice(0, 1), 0, 900, 900), 1);

// 控制时间以覆盖惯性刹停和长按边界，不依赖真实定时器的调度精度。
let now=10000;
const events=[];
const readerContext=vm.createContext({
    Date:{now:()=>now}, window:{}, document:{body:{contains:()=>true}, getElementById:()=>null},
    setTimeout:(_,delay)=>{events.push(delay);return 1;}, clearTimeout(){}
});
const reader=vm.runInContext(fs.readFileSync('src/modules/reading-mode.js','utf8')+'\nReadingMode',readerContext);
reader.view={
    overlay:{classList:{contains:()=>false}},scrollContainer:{scrollTop:0},
    adjustmentsNode:{hidden:true}
};
reader.setToolsVisible=visible=>events.push(visible);
const touch={pointerId:1,clientX:50,clientY:70,pointerType:'touch',target:{closest:()=>null}};
function tap(duration,delta=0,sinceScroll=1000) {
    reader.lastReaderScrollAt=now-sinceScroll;
    reader.handleReaderPointerDown(touch);
    now+=duration;
    reader.scrollContainer.scrollTop+=delta;
    reader.handleReaderPointerUp(touch);
}
tap(321);
tap(75,3);
tap(200,0,219);
assert.deepEqual(events,[]);
tap(320,2,220);
assert.deepEqual(events,[true,3500]);
reader.view.adjustmentsNode.hidden=false;
reader.hideTools();
assert.deepEqual(events,[true,3500]);
reader.view.adjustButtonNode={focus:()=>events.push('focus')};
reader.setAdjustmentsVisible=visible=>{reader.view.adjustmentsNode.hidden=!visible;};
reader.close=()=>events.push('close');
const escape={key:'Escape',preventDefault(){},stopImmediatePropagation(){}};
reader.handleKeydown(escape);
assert.deepEqual(events.slice(-2),['focus',3500]);
reader.handleKeydown(escape);
assert.equal(events.at(-1),'close');


readerContext.window.matchMedia = () => ({matches:true});
readerContext.Config = { get: () => 90 };
readerContext.isEditableKeyTarget = () => false;
reader.view.fullscreenButtonNode = {hidden:false};
reader.toggleFullscreen = () => events.push('fullscreen');
reader.toggleAutoScroll = () => events.push('auto');
reader.getFitMode = () => 'height';
reader.scrollToPage = () => events.push('turn');
reader.scrollContainer.scrollTo = () => events.push('jump');
const press = (key, options, consumed) => {
    const actions = [];
    reader.handleKeydown({key, target:{}, ...options, preventDefault:()=>actions.push('prevent'),
        stopImmediatePropagation:()=>actions.push('stop')});
    assert.deepEqual(actions, consumed ? ['prevent','stop'] : [], key);
};
events.length = 0;
readerContext.document.getElementById = id => id === 'nh-settings-overlay' ? {} : null;
press('Escape',{},false);
press('ArrowRight',{},false);
assert.deepEqual(events, []);
readerContext.document.getElementById = () => null;
console.log('[PASS] 设置面板打开时阅读器不消费 Esc 和翻页键');
press('Escape', {isComposing:true}, false);
press('Escape', {keyCode:229}, false);
for (const key of ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End']) {
    for (const mod of ['altKey','metaKey','ctrlKey','shiftKey']) press(key,{[mod]:true},false);
}
for (const key of ['A','F','a','f']) press(key,{repeat:true},true);
reader.view.fullscreenButtonNode.hidden = true;
press('f',{repeat:true},false);
reader.view.fullscreenButtonNode.hidden = false;
assert.deepEqual(events, []);
for (const key of ['a','F','ArrowRight','Home','Escape']) press(key,{},true);
assert.deepEqual(events.filter(v=>typeof v==='string'),['auto','fullscreen','turn','jump','close']);
console.log('[PASS] 阅读快捷键避让输入法和修饰键、长按过滤、仅消费时阻断传播');
const bindings=new Map();
const target=()=>({
    addEventListener(name,handler){bindings.set(name,handler);},
    removeEventListener(name,handler){assert.equal(bindings.get(name),handler);bindings.delete(name);}
});
readerContext.window.visualViewport={...target(),height:500,offsetTop:30};
readerContext.document.activeElement={matches:()=>true};
let offset;
Object.assign(reader.view,{
    compact:{...target(),matches:true},toolRoot:{...target(),contains:()=>true},
    overlay:{getBoundingClientRect:()=>({bottom:844}),style:{
        setProperty:(_,value)=>{offset=value;},removeProperty:()=>{offset=null;}
    }},
    syncToolLayout(){}
});
reader.bindToolLayout();
assert.equal(offset,'314px');
readerContext.window.visualViewport.offsetTop=50;
bindings.get('scroll')();
assert.equal(offset,'294px');
readerContext.window.visualViewport.height=800;
bindings.get('resize')();
assert.equal(offset,'0px');
bindings.get('focusout')();
assert.equal(offset,null);
reader.unbindToolLayout();
assert.equal(bindings.size,0);
console.log('[PASS] 轻触、刹停、长按、分层退出、键盘避让和监听清理');
console.log('[PASS] 阅读设置迁移、进度合并、容量上限与横竖页定位');

{
    const frames = [], classes = new Set();
    const style = {
        paddingRight: '4px', priority: 'important',
        getPropertyPriority: () => style.priority,
        setProperty(name, value, priority) {
            assert.equal(name, 'padding-right');
            this.paddingRight = value;
            this.priority = priority;
        }
    };
    const root = { clientWidth: 980, clientHeight: 600, scrollHeight: 3000, style,
        classList: { add: name => classes.add(name), remove: name => classes.delete(name) } };
    const scroller = { scrollLeft: 6, scrollTop: 81, scrollHeight: 3000 };
    const win = Object.assign(new EventTarget(), {
        innerWidth: 1000, scrollX: 12, scrollY: 780,
        scrollTo({ left, top, behavior }) {
            assert.equal(behavior, 'instant');
            this.scrollX = left;
            this.scrollY = top;
        }
    });
    const location = { href: '/list' };
    const lock = vm.runInNewContext(fs.readFileSync('src/modules/dom-utils.js','utf8')+'\nOverlayScrollLock', {
        window: win, location, document: { documentElement: root, scrollingElement: scroller },
        getComputedStyle: () => style, AbortController, requestAnimationFrame: fn => frames.push(fn)
    });
    let offset = 850;
    const anchor = { isConnected: true, getBoundingClientRect: () => ({ top: offset - win.scrollY, width: 150, height: 210 }) };
    lock.acquire('preview', { anchor });
    lock.acquire('reader');
    lock.acquire('reader');
    lock.acquire('settings');
    win.scrollX = win.scrollY = scroller.scrollLeft = scroller.scrollTop = 0;
    lock.ensurePosition();
    assert.deepEqual([win.scrollX,win.scrollY,scroller.scrollLeft,scroller.scrollTop],[12,780,6,81]);
    lock.release('preview', { restore: false });
    lock.release('reader');
    lock.release('settings');
    lock.release('settings');
    assert.ok(lock.isLocked() && classes.has('nh-scroll-locked'));
    assert.equal(style.paddingRight, '24px');
    assert.equal(frames.length, 0);
    win.scrollY = 0;
    lock.release('reader');
    assert.equal(win.scrollY, 780);
    assert.ok(!lock.isLocked() && !classes.size);
    assert.deepEqual([style.paddingRight, style.priority], ['4px','important']);
    offset += 15;
    win.scrollY = 0;
    frames.shift()();
    assert.equal(win.scrollY, 795);
    for (const hiddenAt of ['capture','review']) {
        for (const geometry of ['display-none','no-rects','zero-size']) {
            let hidden = hiddenAt === 'capture';
            const card = {
                isConnected: true,
                getClientRects: () => hidden && geometry !== 'zero-size' ? [] : [{}],
                getBoundingClientRect: () => hidden
                    ? { top: 0, width: geometry === 'no-rects' ? 150 : 0, height: 0 }
                    : { top: 120, width: 150, height: 210 }
            };
            lock.acquire('preview', { anchor: card });
            win.scrollY = 0;
            lock.release('preview');
            assert.equal(win.scrollY, 795);
            hidden = !hidden;
            win.scrollY = 35;
            frames.shift()();
            assert.equal(win.scrollY, 795, hiddenAt + ' ' + geometry);
        }
    }
    console.log('[PASS] 采集或复核时隐藏但仍连接的卡片仅恢复坐标，不按零尺寸锚点误滚动');
    lock.acquire('preview', { anchor });
    lock.release('preview');
    offset += 3000;
    frames.shift()();
    assert.equal(win.scrollY, 2400);
    root.clientWidth = win.innerWidth;
    style.setProperty = assert.fail;
    for (const type of ['wheel','touchstart','pointerdown','keydown','popstate','new lock','navigation']) {
        lock.acquire('preview', { anchor });
        lock.release('preview');
        if (type === 'new lock') {
            lock.acquire('reader');
            lock.release('reader', { restore: false });
        } else if (type === 'navigation') location.href = '/other';
        else win.dispatchEvent(new Event(type));
        const intended = win.scrollY += 50;
        frames.shift()();
        assert.equal(win.scrollY, intended, type);
    }
    lock.acquire('reader');
    location.href = '/next';
    win.scrollY = 4;
    lock.ensurePosition();
    lock.release('reader');
    assert.equal(win.scrollY, 4);
    assert.equal(frames.length, 0);
    console.log('[PASS] 多层锁、滚动条补偿、独立滚动容器、锚点漂移和主动滚动取消复核');
}

{
    const watchers = [];
    readerContext.CloseWatcher = class {
        constructor() { watchers.push(this); }
        destroy() { this.destroyed = true; }
    };
    reader.view.adjustmentsNode.hidden = false;
    reader.close = () => { reader.view = null; reader.unbindCloseHandlers(); };
    reader.bindCloseWatcher();
    const focus = reader.view.adjustButtonNode.focus;
    reader.view.adjustButtonNode.focus = () => { throw Error('injected focus failure'); };
    assert.throws(() => watchers[0].onclose(), /injected focus failure/);
    reader.view.adjustButtonNode.focus = focus;
    assert.ok(reader.view.adjustmentsNode.hidden && watchers.length === 2);
    watchers[0].onclose();
    assert.ok(reader.isOpen());
    reader.view.adjustmentsNode.hidden = false;
    watchers[1].onclose();
    assert.ok(reader.view.adjustmentsNode.hidden && watchers.length === 3);
    watchers[2].onclose();
    assert.ok(!reader.isOpen() && !reader.closeWatcher);
    reader.bindCloseWatcher();
    reader.unbindCloseHandlers();
    assert.ok(watchers[3].destroyed);
    console.log('[PASS] CloseWatcher 分层关闭、异常后重建、过期事件隔离与销毁');
}
