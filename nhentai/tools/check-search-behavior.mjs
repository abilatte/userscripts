import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// 直接运行源码和实际的 Worker 脚本，检查联想与表单提交是否使用同一种查询语义。
class TestWorker {
    postMessage(message) {
        if (!this.scope) {
            this.scope = { postMessage: data => this.onmessage({ data }) };
            vm.runInNewContext(context.workerSource, { self: this.scope });
        }
        this.scope.onmessage({ data: message });
    }
    terminate() {}
}
const input = {
    dataset: {}, isConnected: true, getAttribute() {},
    addEventListener(name, fn) { this[name] = fn; }
};
const form = {
    style: {}, children: [], classList: { remove() {}, toggle() {} },
    addEventListener(name, fn) { this[name] = fn; }, querySelector: () => input
};
input.parentNode = form;
const context = vm.createContext({
    Blob: class { constructor(parts) { context.workerSource = parts.join(''); } },
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    AbortController, setTimeout, clearTimeout, Worker: TestWorker,
    GMCompat: { watchValues() {} },
    window: { addEventListener() {} },
    document: { addEventListener() {}, querySelector: () => form, querySelectorAll: () => [] },
    getSettingsLanguage: () => 'zh',
    debounce: fn => token => { context.scheduled = () => fn(token); }
});
for (const name of ['reader-policy', 'config-foundation', 'db', 'search-ui', 'ui-translation']) {
    const filename = `src/modules/${name}.js`;
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
}
const { DB, Config } = vm.runInContext('({ DB, Config })', context);
Config.get = key => key === 'enableSuggestions';
DB.data = { tag: { sky: '星空', 'night sky': '夜 空' }, artist: { north: '北方' } };
DB.rebuildCnIndex();
context.setupSearchUI();
for (const [raw, expected] of [
    ['-"星空"', '-tags:"sky"'],
    ['-"夜 空" 星空', '-tags:"night sky" tags:"sky"'],
    ['-artists: "北方" -tag:星空', '-artists:"north" -tags:"sky"'],
    ['artist: 星空 -"unknown title" pages:>30', 'artist:星空 -"unknown title" pages:>30'],
    ['"星空" tags:"night sky"', 'tags:"sky" tags:"night sky"']
]) {
    input.value = raw;
    form.submit();
    assert.equal(input.value, expected, raw);
}
assert.equal(DB.worker, null);
DB.ensureWorker();
for (const [raw, expected, fragment = raw] of [
    ['-星空', '-tags:"sky"'],
    ['-"星空"', '-tags:"sky"'],
    ['-"夜 空', '-tags:"night sky"'],
    ['pages:>10 -tag: "星空', '-tags:"sky"', '-tag: "星空'],
    ['tags:"sky" night   sk', 'tags:"night sky"', 'night   sk'],
    ['tags:"sky" -night   sk', '-tags:"night sky"', '-night   sk'],
    ['artist:星空', null], ['-artists: "星空"', null], ['-tags:"sky" ', null]
]) {
    const items = await DB.search(raw);
    assert.equal(items[0]?.finalValue ?? null, expected, raw);
    if (expected) assert.equal(items[0].originalMatch, fragment);
}
DB.terminateWorker();
console.log('[PASS] 负号、带空格的引号词、多空格片段与限定分类在表单和 Worker 中保持一致');
