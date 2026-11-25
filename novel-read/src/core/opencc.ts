import { GM_getResourceText } from '$';
import type { ReplaceRule, ScriptMode } from '../types';

type Convert = (text: string) => string;
type Mode = 'hans' | 'hant';

interface OpenCCModule {
  Converter(options: { from: string; to: string }): Convert;
}

/**
 * 两个方向的字典分开打包、分别按需加载：
 * 繁→简（约 110KB）每次进入阅读模式都要用（书名比较、已读同步固定按简体），
 * 简→繁（约 1.1MB）只在显示繁体或换源搜索时才加载。
 * 台湾站原文多为繁体，只转字形不做地区用词替换。
 */
const SOURCES: Record<Mode, { resource: string; from: string; to: string }> = {
  hans: { resource: 'opencc-t2cn', from: 'tw', to: 'cn' },
  hant: { resource: 'opencc-cn2t', from: 'cn', to: 'tw' },
};

/** 繁→简易错词补丁：防止 OpenCC 单字默认映射把人名、年号、宫殿、著作等词转坏（如「承乾」→「承干」） */
const HANS_PATCH_MAP = new Map<string, string>();
const addPatch = (variants: string[], target: string) => {
  for (const v of variants) HANS_PATCH_MAP.set(v, target);
};

for (const [vars, target] of [
  [['承乾'], '承乾'],
  [['乾德'], '乾德'],
  [['乾宁', '乾寧'], '乾宁'],
  [['乾符'], '乾符'],
  [['乾祐'], '乾祐'],
  [['乾兴', '乾興'], '乾兴'],
  [['乾封'], '乾封'],
  [['乾化'], '乾化'],
  [['乾和'], '乾和'],
  [['乾亨'], '乾亨'],
  [['乾贞', '乾貞'], '乾贞'],
  [['乾明'], '乾明'],
  [['乾顺', '乾順'], '乾顺'],
  [['乾安'], '乾安'],
  [['大乾'], '大乾'],
  [['天乾'], '天乾'],
  [['玄乾'], '玄乾'],
  [['太乾'], '太乾'],
  [['紫乾'], '紫乾'],
  [['御乾'], '御乾'],
  [['奉乾'], '奉乾'],
  [['顺乾', '順乾'], '顺乾'],
  [['定乾'], '定乾'],
  [['镇乾', '鎮乾'], '镇乾'],
  [['乾朝'], '乾朝'],
  [['乾国', '乾國'], '乾国'],
  [['乾帝'], '乾帝'],
  [['乾皇'], '乾皇'],
  [['乾王'], '乾王'],
  [['乾府'], '乾府'],
  [['乾家'], '乾家'],
  [['乾宗'], '乾宗'],
  [['乾族'], '乾族'],
  [['乾门', '乾門'], '乾门'],
  [['乾宫', '乾宮'], '乾宫'],
  [['乾位'], '乾位'],
  [['乾龙', '乾龍'], '乾龙'],
  [['乾鼎'], '乾鼎'],
  [['乾剑', '乾劍'], '乾剑'],
  [['乾阳', '乾陽'], '乾阳'],
  [['乾气', '乾氣'], '乾气'],
  [['乾健'], '乾健'],
  [['原著'], '原著'],
  [['土著'], '土著'],
  [['专著', '專著'], '专著'],
  [['编著', '編著'], '编著'],
  [['遗著', '遺著'], '遗著'],
  [['著文'], '著文'],
  [['羽徵'], '羽徵'],
] as [string[], string][]) {
  addPatch(vars, target);
}

const HAS_PATCH_CHAR = /[乾著徵]/;
const HANS_PATCH_RE = new RegExp([...HANS_PATCH_MAP.keys()].join('|'), 'g');
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 在 OpenCC 繁→简前后用占位符保护易错词，不误伤「天干地支」「乾燥」等正常词 */
export function applyHansPatch(rawConvert: Convert, extra?: ReplaceRule[]): Convert {
  let map = HANS_PATCH_MAP;
  let re = HANS_PATCH_RE;
  const useFastCheck = !extra?.length;
  if (!useFastCheck) {
    const merged = new Map(HANS_PATCH_MAP);
    for (const r of extra!) {
      if (r.from) merged.set(r.from, r.to || r.from);
    }
    const keys = [...merged.keys()].sort((a, b) => b.length - a.length);
    if (!keys.length) return rawConvert;
    map = merged;
    re = new RegExp(keys.map(escapeRegex).join('|'), 'g');
  }
  return (text: string) => {
    if (useFastCheck && !HAS_PATCH_CHAR.test(text)) return rawConvert(text);
    const tokens: string[] = [];
    const masked = text.replace(re, (m) => {
      const idx = tokens.push(map.get(m)!) - 1;
      return `\uE000${idx}\uE001`;
    });
    if (!tokens.length) return rawConvert(text);
    return rawConvert(masked).replace(/\uE000(\d+)\uE001/g, (_, i: string) => tokens[Number(i)]);
  };
}

const rawConverters: Partial<Record<Mode, Promise<Convert>>> = {};

function loadRaw(mode: Mode): Promise<Convert> {
  const cached = rawConverters[mode];
  if (cached) return cached;
  const { resource, from, to } = SOURCES[mode];
  const p = (async () => {
    const code = GM_getResourceText(resource);
    if (!code) throw new Error(`简繁转换字典未加载（@resource ${resource} 为空）`);
    const module = { exports: {} as Record<string, unknown> };
    new Function('exports', 'module', code)(module.exports, module);
    const OpenCC = module.exports as unknown as OpenCCModule;
    if (typeof OpenCC.Converter !== 'function') throw new Error('简繁转换字典格式异常');
    return OpenCC.Converter({ from, to });
  })();
  rawConverters[mode] = p;
  p.catch(() => delete rawConverters[mode]);
  return p;
}

export async function getConverter(mode: ScriptMode, hansPatch?: ReplaceRule[]): Promise<Convert> {
  if (mode === 'raw' || mode === 'auto') return (s) => s;
  const fn = await loadRaw(mode);
  return mode === 'hans' ? applyHansPatch(fn, hansPatch) : fn;
}
