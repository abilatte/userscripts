import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const rootDir = process.cwd();
const failures = [];

function pass(message) {
  console.log(`[PASS] ${message}`);
}

function fail(message) {
  failures.push(message);
  console.log(`[FAIL] ${message}`);
}

function assert(condition, message) {
  if (condition) pass(message);
  else fail(message);
}

function loadPolicy() {
  const source = fs.readFileSync(
    path.join(rootDir, 'src/modules/gallery-meta-queue-policy.js'),
    'utf8'
  );
  const sandbox = {
    console,
    Date,
    Number,
    String,
    Math,
    Map,
    Array,
    Object,
    Boolean,
    Promise
  };
  vm.createContext(sandbox);
  vm.runInContext(`${source}\nthis.__policy = GalleryMetaQueuePolicy;`, sandbox);
  return sandbox.__policy;
}

function createHeaders(map = {}) {
  return {
    get(name) {
      const key = String(name).toLowerCase();
      for (const [k, v] of Object.entries(map)) {
        if (String(k).toLowerCase() === key) return v;
      }
      return null;
    }
  };
}

const policy = loadPolicy();
assert(policy && typeof policy.decideEnqueue === 'function', '成功加载 GalleryMetaQueuePolicy');

// --- 429 / Retry-After 解析 ---
{
  const now = Date.parse('2026-07-24T00:00:00.000Z');
  assert(policy.parseRetryAfterMs('2', now) === 2000, 'Retry-After 秒数解析为毫秒');
  assert(
    policy.parseRetryAfterMs('Thu, 24 Jul 2026 00:00:05 GMT', now) === 5000,
    'Retry-After HTTP-date 解析为相对毫秒'
  );
  assert(policy.parseRetryAfterMs('', now) === 0, '空 Retry-After 返回 0');
  assert(policy.parseRateLimitResetMs('3', now) === 3000, 'RateLimit-Reset 相对秒数');
  assert(
    policy.parseRateLimitResetMs(String(Math.floor(now / 1000) + 4), now) === 4000,
    'RateLimit-Reset epoch 秒'
  );
  assert(
    policy.clampHeaderBackoffMs(999999999, 10 * 60 * 1000) === 10 * 60 * 1000,
    'header backoff 上限钳制'
  );

  const headerBackoff = policy.getRateLimitBackoffMs(
    createHeaders({ 'Retry-After': '5' }),
    now,
    10 * 60 * 1000
  );
  assert(headerBackoff === 5000, '优先使用 Retry-After 计算 backoff');

  const applied = policy.applyRateLimitedBackoff({
    now,
    headers: createHeaders({ 'Retry-After': '7' }),
    minInterval: 300,
    maxInterval: 1500,
    rateLimitedUntil: 0,
    maxHeaderBackoffMs: 10 * 60 * 1000
  });
  assert(applied.usedHeaderBackoff === true, '429 header backoff 标记为 usedHeaderBackoff');
  assert(applied.lastRateLimitDelayMs === 7000, '429 header backoff 延迟正确');
  assert(applied.rateLimitedUntil === now + 7000, 'rateLimitedUntil 被推进');
  assert(applied.minInterval === 300, '有 header backoff 时不抬高 minInterval');

  const noHeader = policy.applyRateLimitedBackoff({
    now,
    headers: createHeaders({}),
    minInterval: 300,
    maxInterval: 1500,
    rateLimitedUntil: 0,
    maxHeaderBackoffMs: 10 * 60 * 1000
  });
  assert(noHeader.usedHeaderBackoff === false, '无 header 时走 minInterval 抬升');
  assert(noHeader.minInterval === 500, '无 header 时 minInterval +200');
}

// --- 去重决策 ---
{
  const cached = { id: '1', total: 10 };
  assert(
    policy.decideEnqueue('1', { cached }).action === 'cached',
    'LRU 缓存命中时不入队'
  );
  assert(
    policy.decideEnqueue('1', { pageCached: cached }).action === 'page-cached',
    '页面 partial/完整缓存命中时不入队'
  );

  const inflight = Promise.resolve(null);
  const sharedInflight = policy.decideEnqueue('2', { inFlight: inflight });
  assert(sharedInflight.action === 'share-inflight', 'in-flight 请求共享 Promise');
  assert(sharedInflight.promise === inflight, 'in-flight 返回同一 Promise');

  const queued = Promise.resolve(null);
  const sharedQueued = policy.decideEnqueue('3', { queued });
  assert(sharedQueued.action === 'share-queued', 'queued 请求共享 Promise');
  assert(sharedQueued.promise === queued, 'queued 返回同一 Promise');

  assert(
    policy.decideEnqueue('4', {}).action === 'enqueue',
    '无缓存且无共享时决定 enqueue'
  );
}

// --- 队列溢出裁剪 ---
{
  const queue = Array.from({ length: 5 }, (_, i) => ({ id: String(i + 1) }));
  const dropped = policy.trimOverflow(queue, 3);
  assert(dropped.join(',') === '1,2', '溢出时丢弃最旧任务');
  assert(queue.map(t => t.id).join(',') === '3,4,5', '溢出后保留最新任务');
  assert(policy.trimOverflow(queue, 10).length === 0, '未溢出时不裁剪');
}

{
  const queue = [
    { id: 'near', priority: 'prefetch' },
    { id: 'normal', priority: 'normal' },
    { id: 'click', priority: 'prefetch' },
    { id: 'far', priority: 'prefetch' }
  ];
  policy.prioritizeBatch(queue, 'click');
  const visible = new Set(['near']);
  assert(policy.trimOverflow(queue, 3, visible).join() === 'far', '先淘汰远离视口的预取');
  assert(policy.trimOverflow(queue, 2, visible).join() === 'near', '预取先于普通请求淘汰');
  assert(queue[0].id === 'click', '批量前移的交互请求在溢出后仍在队首');
  policy.prioritizeBatch(queue, 'normal');
  assert(policy.trimOverflow(queue, 1).join() === 'click', '全为交互时保留最近前移的目标');
  queue.push({ id: 'later' });
  policy.prioritizeBatch(queue, 'normal');
  assert(policy.trimOverflow(queue, 1).join() === 'later', '已在队首也能标为交互优先');
}

// --- 批量优先 ---
{
  const queue = Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1) }));
  const moved = policy.prioritizeBatch(queue, '5', 9);
  assert(moved === true, '命中非队首项时优先成功');
  assert(queue[0].id === '5', '优先后目标项位于队首');
  assert(
    queue.slice(0, 8).map(t => t.id).join(',') === '5,6,7,8,9,10,11,12',
    '优先批量前移后续窗口'
  );
  assert(queue.map(t => t.id).includes('1'), '优先不丢弃队首旧任务');
  assert(policy.prioritizeBatch(queue, '5', 9) === false, '已在队首时不再移动');
  assert(policy.prioritizeBatch(queue, '999', 9) === false, '不存在的 id 不移动');
}

// --- 结构约束：queue 实现必须走 policy + transport ---
{
  const queueSource = fs.readFileSync(
    path.join(rootDir, 'src/modules/gallery-meta-request-queue.js'),
    'utf8'
  );
  assert(queueSource.includes('GalleryMetaQueuePolicy.decideEnqueue'), 'enqueue 使用纯策略决策');
  assert(queueSource.includes('GalleryMetaQueuePolicy.trimOverflow'), '溢出裁剪使用纯策略');
  assert(queueSource.includes('GalleryMetaQueuePolicy.prioritizeBatch'), '优先使用纯策略');
  assert(queueSource.includes('GalleryMetaQueuePolicy.applyRateLimitedBackoff'), '429 backoff 使用纯策略');
  assert(queueSource.includes('GalleryMetaTransport.fetch'), 'HTTP 经 Transport 适配层');
  assert(queueSource.includes('GalleryMetaTransport.now()'), '时钟经 Transport 适配层');
  assert(queueSource.includes('GalleryMetaTransport.sleep'), '休眠经 Transport 适配层');
  assert(!/\bfetch\s*\(/.test(queueSource.replace(/GalleryMetaTransport\.fetch/g, '')), 'queue 不直接调用全局 fetch');
}

if (failures.length) {
  console.log(`\n[SUMMARY] ${failures.length} 项队列策略检查失败`);
  process.exit(1);
}

console.log('\n[SUMMARY] GalleryMeta 队列策略特征测试通过');
