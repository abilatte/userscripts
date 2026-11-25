import type { FontId, PageMode, ScriptMode, Settings, ThemeId } from '../types';

export const THEMES: { id: ThemeId; name: string; swatch: string }[] = [
  { id: 'gray', name: '浅灰', swatch: '#e2e2e2' },
  { id: 'white', name: '米白', swatch: '#f6f3ec' },
  { id: 'parchment', name: '羊皮纸', swatch: '#efe3c2' },
  { id: 'green', name: '护眼绿', swatch: '#d7ecd8' },
  { id: 'blue', name: '浅蓝', swatch: '#d6e6ee' },
  { id: 'dark', name: '夜间', swatch: '#1b1b1d' },
];

export const FONTS: { id: FontId; name: string; stack: string }[] = [
  {
    id: 'hei',
    name: '黑体',
    stack: "'PingFang SC', 'Microsoft YaHei', 'Hiragino Sans GB', 'Noto Sans CJK SC', 'Source Han Sans SC', sans-serif",
  },
  {
    id: 'song',
    name: '宋体',
    stack: "'Songti SC', STSong, SimSun, 'Noto Serif CJK SC', 'Source Han Serif SC', serif",
  },
  {
    id: 'kai',
    name: '楷体',
    stack: "'Kaiti SC', STKaiti, KaiTi, BiauKai, serif",
  },
];

export const FONT_SIZE = { min: 12, max: 48, step: 1 };
export const PAGE_WIDTH = { min: 480, max: 1600, step: 20 };
export const LINE_HEIGHT = { min: 1.2, max: 3.0, step: 0.1 };
export const PARAGRAPH_SPACING = { min: 0, max: 3.0, step: 0.25 };

export const PAGE_MODES: { id: PageMode; name: string }[] = [
  { id: 'chapter', name: '章节翻页' },
  { id: 'scroll', name: '滚动翻页' },
];
export const SCRIPT_MODES: { id: ScriptMode; name: string }[] = [
  { id: 'auto', name: '自动' },
  { id: 'raw', name: '原文' },
  { id: 'hans', name: '简体' },
  { id: 'hant', name: '繁体' },
];

/** 阅读器根节点上的 CSS 变量 */
export function readerVars(s: Settings): string {
  const font = FONTS.find((f) => f.id === s.font) ?? FONTS[0];
  const custom = s.customFont?.trim();
  const fontStack = custom ? `'${custom.replace(/['\\]/g, '')}', ${font.stack}` : font.stack;
  const pw = s.width ? `min(${s.width}px, calc(100vw - 180px))` : 'min(1800px, calc(100vw - 180px))';
  return [
    `--pw:${pw}`,
    `--fs:${s.fontSize}px`,
    `--lh:${s.lineHeight}`,
    `--ps:${s.paragraphSpacing}em`,
    `--indent:${s.indent === false ? '0' : '2em'}`,
    `--align:${s.justify === false ? 'left' : 'justify'}`,
    `--read-font:${fontStack}`,
  ].join(';');
}
