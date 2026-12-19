import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const failures = [];

function pass(message) {
  console.log(`[PASS] ${message}`);
}

function fail(message) {
  failures.push(message);
  console.log(`[FAIL] ${message}`);
}

function containsChinese(text) {
  return /[\u4e00-\u9fff]/.test(String(text || ''));
}

function mergeTranslationEntry(map, enName, cnName, priority = 0, priorityMap = null) {
  const en = String(enName || '').trim().toLowerCase();
  const cn = String(cnName || '').trim();
  if (!en || !cn || cn === '-') return;
  const current = map[en];
  const isNewChinese = containsChinese(cn);
  const isOldChinese = current ? containsChinese(current) : false;
  const nextPriority = Number(priority) || 0;

  if (priorityMap) {
    const prevPriority = Object.prototype.hasOwnProperty.call(priorityMap, en)
      ? priorityMap[en]
      : Number.NEGATIVE_INFINITY;
    if (nextPriority < prevPriority) return;
    if (nextPriority > prevPriority) {
      map[en] = cn;
      priorityMap[en] = nextPriority;
      return;
    }
    if (!current) {
      map[en] = cn;
      priorityMap[en] = nextPriority;
      return;
    }
    if (!isOldChinese && isNewChinese) {
      map[en] = cn;
      priorityMap[en] = nextPriority;
    }
    return;
  }

  if (isNewChinese) {
    if (!current || !isOldChinese) map[en] = cn;
  } else if (!current) {
    map[en] = cn;
  } else if (!isOldChinese) {
    map[en] = cn;
  }
}

// 模拟 EhTag female/male 同名冲突
{
  const map = {};
  const priorityMap = {};
  mergeTranslationEntry(map, 'mesugaki', '雄小鬼', 40, priorityMap);
  mergeTranslationEntry(map, 'mesugaki', '雌小鬼', 100, priorityMap);
  if (map.mesugaki === '雌小鬼') pass('male 先写、female 后写 → mesugaki=雌小鬼');
  else fail(`期望雌小鬼，实际 ${map.mesugaki}`);
}

{
  const map = {};
  const priorityMap = {};
  mergeTranslationEntry(map, 'mesugaki', '雌小鬼', 100, priorityMap);
  mergeTranslationEntry(map, 'mesugaki', '雄小鬼', 40, priorityMap);
  if (map.mesugaki === '雌小鬼') pass('female 先写、male 后写仍保持雌小鬼');
  else fail(`期望雌小鬼，实际 ${map.mesugaki}`);
}

{
  const map = {};
  const priorityMap = {};
  mergeTranslationEntry(map, 'sole male', '唯一男性', 40, priorityMap);
  if (map['sole male'] === '唯一男性') pass('仅 male 存在的词条仍可写入');
  else fail('仅 male 词条写入失败');
}

const config = fs.readFileSync(path.join(rootDir, 'src/modules/config-foundation.js'), 'utf8');
const db = fs.readFileSync(path.join(rootDir, 'src/modules/db.js'), 'utf8');

if (/female:\s*100/.test(config) && /male:\s*40/.test(config)) {
  pass('配置中 female 优先级高于 male');
} else {
  fail('配置缺少正确的 gender 优先级');
}

if (db.includes('priorityMap') && db.includes('nextPriority < prevPriority')) {
  pass('db 合并实现包含优先级比较');
} else {
  fail('db 合并实现未使用优先级比较');
}

if (/DB_VERSION\s*=\s*7/.test(config)) {
  pass('DB_VERSION=7 将触发词库重拉');
} else {
  fail('DB_VERSION 未提升到 7');
}

if (failures.length) {
  console.log(`\n[SUMMARY] ${failures.length} 项 gender 合并检查失败`);
  process.exit(1);
}

console.log('\n[SUMMARY] EhTag gender 合并检查通过');
