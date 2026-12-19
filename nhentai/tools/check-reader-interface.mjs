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
    Date:{now:()=>now}, window:{}, document:{body:{contains:()=>true}},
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
