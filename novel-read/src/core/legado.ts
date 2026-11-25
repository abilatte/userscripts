import type { ReplaceRule } from '../types';

export interface LegadoImportResult {
  rules: ReplaceRule[];
  skippedDisabled: number;
  skippedScope: number;
  skippedInvalid: number;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const JAVA_INLINE_FLAGS = /^\(\?[imsuxU-]+\)/;

/**
 * 解析 Legado（阅读 App）替换净化规则 JSON。
 * 支持单个规则对象或规则数组；仅导入已启用且作用于全局正文的规则。
 */
export function parseLegadoReplaceRules(text: string): LegadoImportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('不是合法的 JSON 文件');
  }
  const items = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : undefined;
  if (!items) throw new Error('JSON 必须是规则数组或规则对象');

  const map = new Map<string, ReplaceRule>();
  let skippedDisabled = 0;
  let skippedScope = 0;
  let skippedInvalid = 0;

  for (const entry of items) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      skippedInvalid++;
      continue;
    }
    const item = entry as Record<string, unknown>;
    if (item.isEnabled === false) {
      skippedDisabled++;
      continue;
    }
    if (
      item.scopeContent === false ||
      (typeof item.scope === 'number' && item.scope !== 0) ||
      (typeof item.scope === 'string' && item.scope.trim().length > 0)
    ) {
      skippedScope++;
      continue;
    }
    if (typeof item.pattern !== 'string' || !item.pattern) {
      skippedInvalid++;
      continue;
    }

    const from =
      item.isRegex === false ? escapeRegex(item.pattern) : item.pattern.replace(JAVA_INLINE_FLAGS, '');
    if (!from) {
      skippedInvalid++;
      continue;
    }
    let re: RegExp;
    try {
      re = new RegExp(from, 'g');
    } catch {
      skippedInvalid++;
      continue;
    }
    if (re.test('')) {
      skippedInvalid++;
      continue;
    }

    const to = typeof item.replacement === 'string' ? item.replacement : '';
    map.set(from, { from, to });
  }

  return {
    rules: [...map.values()],
    skippedDisabled,
    skippedScope,
    skippedInvalid,
  };
}
