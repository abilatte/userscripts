import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// 两条生产路径共用同一组优先级。直接运行模块，避免在测试中复制合并逻辑。
const context = vm.createContext({ window: { addEventListener() {} }, GMCompat: { watchValues() {} } });
for (const name of ['reader-policy', 'config-foundation', 'db']) {
    const filename = `src/modules/${name}.js`;
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
}
const { DB, DB_VERSION, priority } = vm.runInContext('({ DB, DB_VERSION, priority: EHTAG_TAG_FILE_PRIORITY })', context);
assert.equal(DB_VERSION, 7);
assert.equal(priority.female, 100);
assert.equal(priority.male, 40);
console.log('[PASS] 生产配置 DB_VERSION=7，female=100，male=40');

const names = { female: '雌小鬼', male: '雄小鬼' };
for (const order of [['male', 'female'], ['female', 'male']]) {
    const map = {}, priorities = {};
    for (const ns of order) {
        DB.mergeTranslationEntry(map, ' Mesugaki ', names[ns], priority[ns], priorities);
    }
    assert.equal(map.mesugaki, names.female);
    assert.equal(priorities.mesugaki, priority.female);
    const data = order.map(namespace => ({ namespace, data: {
        mesugaki: { name: names[namespace] },
        ...(namespace === 'male' ? { 'sole male': { name: '唯一男性' } } : {})
    } }));
    const { tag } = DB.convertReleaseDatabase({ data });
    assert.equal(tag.mesugaki, names.female);
    assert.equal(tag['sole male'], '唯一男性');
    console.log('[PASS] DB.mergeTranslationEntry 与 DB.convertReleaseDatabase', order.join(' → '));
}

const map = {}, priorities = {};
DB.mergeTranslationEntry(map, 'sole male', '唯一男性', priority.male, priorities);
assert.equal(map['sole male'], '唯一男性');
for (const name of ['First', '中文名', '其他中文名', 'Last']) {
    DB.mergeTranslationEntry(map, 'sample', name, priority.male, priorities);
}
DB.mergeTranslationEntry(map, 'sample', '-', priority.female, priorities);
assert.equal(map.sample, '中文名');
assert.equal(priorities.sample, priority.male);
console.log('[PASS] 独有词条保留，同优先级使用首个中文译名，无效译名不覆盖');

DB.fetchText = async ns => ({ ok: true, text: '| mesugaki | ' + names[ns] + ' |' });
const merged = await DB.fetchAndParseNamespace('tag', ['female', 'male'].map(ns => ({ url: ns, priority: priority[ns] })));
assert.equal(merged.data.mesugaki, names.female);
console.log('[PASS] 兜底 Markdown 合并与主源规则一致');
