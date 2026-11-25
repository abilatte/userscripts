import { useRef, useState } from 'preact/hooks';
import { COMMON_FILTERS } from '../core/extract';
import { parseLegadoReplaceRules } from '../core/legado';
import { BUILTIN_SITES } from '../sites/builtin';
import { loadSites, updateGlobalRules, updateSiteFilters, updateSiteReplace, updateSiteStrip } from '../storage';
import type { GlobalRules, SiteEntry } from '../types';
import { IconClose } from './icons';

interface Props {
  site: SiteEntry;
  globalRules: GlobalRules;
  onSiteChange(site: SiteEntry): void;
  onGlobalRulesChange(rules: GlobalRules): void;
  showToast(msg: string): void;
}

function AddForm({ placeholder, onAdd }: { placeholder: string; onAdd(value: string): string | undefined }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string>();
  return (
    <>
      {/* 用表单提交处理回车：阅读器在捕获阶段拦截了所有按键事件 */}
      <form
        class="nr-add-row"
        style="margin:8px 0 0"
        onSubmit={(e) => {
          e.preventDefault();
          const err = onAdd(value.trim());
          setError(err);
          if (!err) setValue('');
        }}
      >
        <input class="nr-input" placeholder={placeholder} value={value} onInput={(e) => setValue(e.currentTarget.value)} />
        <button type="submit" class="nr-btn" disabled={!value.trim()}>
          添加
        </button>
      </form>
      {error && <div class="nr-error">{error}</div>}
    </>
  );
}

function ReplaceForm({
  fromPlaceholder = '查找正则或文字，例如 什幺',
  toPlaceholder = '替换为（可留空）',
  onAdd,
}: {
  fromPlaceholder?: string;
  toPlaceholder?: string;
  onAdd(from: string, to: string): string | undefined;
}) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [error, setError] = useState<string>();
  return (
    <>
      <form
        class="nr-add-row"
        style="margin:8px 0 0"
        onSubmit={(e) => {
          e.preventDefault();
          const err = onAdd(from.trim(), to);
          setError(err);
          if (!err) {
            setFrom('');
            setTo('');
          }
        }}
      >
        <input class="nr-input" placeholder={fromPlaceholder} value={from} onInput={(e) => setFrom(e.currentTarget.value)} />
        <input class="nr-input" placeholder={toPlaceholder} value={to} onInput={(e) => setTo(e.currentTarget.value)} />
        <button type="submit" class="nr-btn" disabled={!from.trim()}>
          添加
        </button>
      </form>
      {error && <div class="nr-error">{error}</div>}
    </>
  );
}

export function FiltersPanel({ site, globalRules, onSiteChange, onGlobalRulesChange, showToast }: Props) {
  const [scope, setScope] = useState<'site' | 'global'>('site');
  const [legadoOpen, setLegadoOpen] = useState(false);
  const [legadoText, setLegadoText] = useState('');
  const [legadoError, setLegadoError] = useState<string>();
  const legadoFile = useRef<HTMLInputElement>(null);
  const [entry, setEntry] = useState(() => loadSites().find((s) => s.id === site.id));
  const builtinFilters = BUILTIN_SITES.find((b) => b.id === site.id)?.filters ?? [];

  const apply = (updated: SiteEntry) => {
    setEntry(updated);
    onSiteChange(updated);
  };

  const applyGlobal = (change: (r: GlobalRules) => GlobalRules) => {
    onGlobalRulesChange(updateGlobalRules(change));
  };

  const addFilter = (pattern: string) => {
    try {
      new RegExp(pattern);
    } catch {
      return `不是合法的正则表达式：${pattern}`;
    }
    if (entry?.filters?.includes(pattern)) return '这条规则已存在';
    apply(updateSiteFilters(site.id, (list) => [...list, pattern]));
    showToast('已添加站点规则');
    return undefined;
  };

  const addStrip = (text: string) => {
    if (entry?.strip?.includes(text)) return '这段文字已在列表中';
    apply(updateSiteStrip(site.id, (list) => [...list, text]));
    showToast('已添加过滤文字');
    return undefined;
  };

  const addReplace = (from: string, to: string) => {
    try {
      new RegExp(from, 'g');
    } catch {
      return `不是合法的正则表达式：${from}`;
    }
    if (entry?.replace?.some((r) => r.from === from)) return '这条替换规则已存在';
    apply(updateSiteReplace(site.id, (list) => [...list, { from, to }]));
    showToast('已添加替换规则');
    return undefined;
  };

  const addGlobalFilter = (pattern: string) => {
    try {
      new RegExp(pattern);
    } catch {
      return `不是合法的正则表达式：${pattern}`;
    }
    if (globalRules.filters.includes(pattern)) return '这条规则已存在';
    applyGlobal((r) => ({ ...r, filters: [...r.filters, pattern] }));
    showToast('已添加全局过滤规则');
    return undefined;
  };

  const addGlobalStrip = (text: string) => {
    if (globalRules.strip.includes(text)) return '这段文字已在列表中';
    applyGlobal((r) => ({ ...r, strip: [...r.strip, text] }));
    showToast('已添加全局过滤文字');
    return undefined;
  };

  const addGlobalReplace = (from: string, to: string) => {
    try {
      new RegExp(from, 'g');
    } catch {
      return `不是合法的正则表达式：${from}`;
    }
    if (globalRules.replace.some((r) => r.from === from)) return '这条替换规则已存在';
    applyGlobal((r) => ({ ...r, replace: [...r.replace, { from, to }] }));
    showToast('已添加全局替换规则');
    return undefined;
  };

  const addHansPatch = (from: string, to: string) => {
    if (globalRules.hansPatch.some((r) => r.from === from)) return '这个词条已存在';
    applyGlobal((r) => ({ ...r, hansPatch: [...r.hansPatch, { from, to: to.trim() }] }));
    showToast('已添加繁→简纠错词条');
    return undefined;
  };

  const importLegadoText = (raw: string) => {
    try {
      const res = parseLegadoReplaceRules(raw);
      const existing = new Set(globalRules.replace.map((r) => r.from));
      const added = res.rules.filter((r) => !existing.has(r.from));
      const dup = res.rules.length - added.length;
      const skipped = res.skippedDisabled + res.skippedScope + res.skippedInvalid;
      if (added.length) {
        applyGlobal((r) => ({ ...r, replace: [...r.replace, ...added] }));
      }
      const notes: string[] = [];
      if (dup) notes.push(`重复 ${dup} 条`);
      if (skipped) notes.push(`跳过 ${skipped} 条`);
      showToast(`已导入 ${added.length} 条 Legado 规则${notes.length ? `（${notes.join('、')}）` : ''}`);
      setLegadoError(undefined);
      setLegadoText('');
      setLegadoOpen(false);
    } catch (e) {
      setLegadoError((e as Error).message);
    }
  };

  const pickLegadoFile = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    importLegadoText(await file.text());
  };

  return (
    <>
      <div class="nr-segment" style="margin-bottom:14px">
        <button class={scope === 'site' ? 'is-active' : ''} onClick={() => setScope('site')}>
          当前站点
        </button>
        <button class={scope === 'global' ? 'is-active' : ''} onClick={() => setScope('global')}>
          全局规则
        </button>
      </div>

      {scope === 'global' && (
        <>
          <section class="nr-filter-section">
            <div class="nr-filter-title">
              繁→简纠错词条<span class="nr-chip">繁转简前生效</span>
            </div>
            <p class="nr-hint">在 OpenCC 繁转简之前保护专有名词、人名或年号（例如「承乾」不被误转为「承干」）；目标词留空表示按原词保留。</p>
            {globalRules.hansPatch.length ? (
              <ul class="nr-filter-list">
                {globalRules.hansPatch.map((r) => (
                  <li key={r.from}>
                    <code>{r.from}</code>
                    <span class="nr-hint" style="text-align:left">→ {r.to || `${r.from}（原样保留）`}</span>
                    <button
                      class="nr-btn is-ghost nr-icon-btn nr-filter-del"
                      title="删除"
                      onClick={() => applyGlobal((g) => ({ ...g, hansPatch: g.hansPatch.filter((x) => x.from !== r.from) }))}
                    >
                      <IconClose width={14} height={14} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div class="nr-hint nr-filter-empty">暂无</div>
            )}
            <ReplaceForm
              fromPlaceholder="原词（繁/简，如 承乾）"
              toPlaceholder="目标词（留空=原样保留）"
              onAdd={addHansPatch}
            />
          </section>

          <section class="nr-filter-section">
            <div class="nr-filter-title">
              全局正文替换<span class="nr-chip">所有站点</span>
              <span class="nr-filter-head-actions">
                <button class="nr-btn is-small is-ghost" onClick={() => setLegadoOpen((v) => !v)}>
                  导入 Legado
                </button>
                {globalRules.replace.length >= 5 && (
                  <button
                    class="nr-btn is-small is-ghost is-danger"
                    onClick={() =>
                      confirm(`清空全部 ${globalRules.replace.length} 条全局替换规则？`) &&
                      applyGlobal((g) => ({ ...g, replace: [] }))
                    }
                  >
                    清空
                  </button>
                )}
              </span>
            </div>
            <p class="nr-hint">按正则表达式全局替换所有站点正文中的错别字或替代词，改动立即生效。</p>
            {legadoOpen && (
              <div class="nr-legado-box">
                <input
                  ref={legadoFile}
                  type="file"
                  accept=".json,application/json"
                  hidden
                  onChange={(e) => void pickLegadoFile(e.currentTarget)}
                />
                <textarea
                  class="nr-input"
                  rows={4}
                  placeholder="粘贴 Legado 净化规则 JSON（replaceRule 数组），或点下方选择 .json 文件…"
                  value={legadoText}
                  onInput={(e) => setLegadoText(e.currentTarget.value)}
                />
                {legadoError && <div class="nr-error">{legadoError}</div>}
                <div class="nr-site-actions" style="margin-top:8px">
                  <button class="nr-btn is-small" onClick={() => legadoFile.current?.click()}>
                    选择文件
                  </button>
                  <span style="flex:1" />
                  <button
                    class="nr-btn is-small"
                    onClick={() => {
                      setLegadoOpen(false);
                      setLegadoError(undefined);
                    }}
                  >
                    取消
                  </button>
                  <button
                    class="nr-btn is-small is-primary"
                    disabled={!legadoText.trim()}
                    onClick={() => importLegadoText(legadoText)}
                  >
                    导入
                  </button>
                </div>
              </div>
            )}
            {globalRules.replace.length ? (
              <ul class="nr-filter-list">
                {globalRules.replace.map((r) => (
                  <li key={r.from}>
                    <code>{r.from}</code>
                    <span class="nr-hint" style="text-align:left">→ {r.to || '（删除）'}</span>
                    <button
                      class="nr-btn is-ghost nr-icon-btn nr-filter-del"
                      title="删除"
                      onClick={() => applyGlobal((g) => ({ ...g, replace: g.replace.filter((x) => x.from !== r.from) }))}
                    >
                      <IconClose width={14} height={14} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div class="nr-hint nr-filter-empty">暂无</div>
            )}
            <ReplaceForm onAdd={addGlobalReplace} />
          </section>

          <section class="nr-filter-section">
            <div class="nr-filter-title">
              全局过滤文字<span class="nr-chip">所有站点</span>
            </div>
            <p class="nr-hint">在所有站点按原样删除这段文字本身；删完为空的段落整段去掉。</p>
            {globalRules.strip.length ? (
              <ul class="nr-filter-list">
                {globalRules.strip.map((w) => (
                  <li key={w}>
                    <span class="nr-filter-text">{w}</span>
                    <button
                      class="nr-btn is-ghost nr-icon-btn nr-filter-del"
                      title="删除"
                      onClick={() => applyGlobal((g) => ({ ...g, strip: g.strip.filter((x) => x !== w) }))}
                    >
                      <IconClose width={14} height={14} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div class="nr-hint nr-filter-empty">暂无</div>
            )}
            <AddForm placeholder="要删除的文字" onAdd={addGlobalStrip} />
          </section>

          <section class="nr-filter-section">
            <div class="nr-filter-title">
              全局段落过滤<span class="nr-chip">所有站点</span>
            </div>
            <p class="nr-hint">正则表达式，在所有站点命中则整段删除。</p>
            {globalRules.filters.length ? (
              <ul class="nr-filter-list">
                {globalRules.filters.map((f) => (
                  <li key={f}>
                    <code>{f}</code>
                    <button
                      class="nr-btn is-ghost nr-icon-btn nr-filter-del"
                      title="删除"
                      onClick={() => applyGlobal((g) => ({ ...g, filters: g.filters.filter((x) => x !== f) }))}
                    >
                      <IconClose width={14} height={14} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div class="nr-hint nr-filter-empty">暂无</div>
            )}
            <AddForm placeholder="正则，例如 本章未完.*继续阅读" onAdd={addGlobalFilter} />
          </section>

          <section class="nr-filter-section">
            <div class="nr-filter-title">
              系统规则<span class="nr-chip">所有站点 · 只读</span>
            </div>
            <p class="nr-hint">命中则整段删除。匹配前会把花体字母（𝕥𝕨𝕜𝕒𝕟、🆃🆆🅺🅰🅽、t̴w̴k̴a̴n̴ 等）还原成普通字母。</p>
            <ul class="nr-filter-list">
              {COMMON_FILTERS.map((f) => (
                <li key={f.pattern}>
                  <code>{f.pattern}</code>
                  <span class="nr-hint">{f.desc}</span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      {scope === 'site' && (!entry ? (
        <div class="nr-error">本站还不在阅读站点列表中，先在「站点」里添加后才能设置本站的过滤规则。</div>
      ) : (
        <>
          <section class="nr-filter-section">
            <div class="nr-filter-title">
              站点规则<span class="nr-chip">{entry.name}</span>
            </div>
            <p class="nr-hint">正则表达式，命中则整段删除，适合整行的广告。</p>
            {entry.filters?.length ? (
              <ul class="nr-filter-list">
                {entry.filters.map((f) => (
                  <li key={f}>
                    <code>{f}</code>
                    {builtinFilters.includes(f) && <span class="nr-chip">内置</span>}
                    <button
                      class="nr-btn is-ghost nr-icon-btn nr-filter-del"
                      title="删除"
                      onClick={() => apply(updateSiteFilters(site.id, (list) => list.filter((x) => x !== f)))}
                    >
                      <IconClose width={14} height={14} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div class="nr-hint nr-filter-empty">暂无</div>
            )}
            <AddForm placeholder="正则，例如 追.*就上.*小说网" onAdd={addFilter} />
          </section>

          <section class="nr-filter-section">
            <div class="nr-filter-title">
              划选过滤文字<span class="nr-chip">{entry.name}</span>
            </div>
            <p class="nr-hint">按原样匹配显示出来的文字，只删除这段文字本身；删完为空的段落整段去掉。在正文中划选后点「过滤」即可添加。</p>
            {entry.strip?.length ? (
              <ul class="nr-filter-list">
                {entry.strip.map((w) => (
                  <li key={w}>
                    <span class="nr-filter-text">{w}</span>
                    <button
                      class="nr-btn is-ghost nr-icon-btn nr-filter-del"
                      title="删除"
                      onClick={() => apply(updateSiteStrip(site.id, (list) => list.filter((x) => x !== w)))}
                    >
                      <IconClose width={14} height={14} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div class="nr-hint nr-filter-empty">暂无</div>
            )}
            <AddForm placeholder="要删除的文字" onAdd={addStrip} />
          </section>

          <section class="nr-filter-section">
            <div class="nr-filter-title">
              正文替换<span class="nr-chip">{entry.name}</span>
            </div>
            <p class="nr-hint">按正则表达式全局替换显示正文中的错别字或替代词，改动立即生效。</p>
            {entry.replace?.length ? (
              <ul class="nr-filter-list">
                {entry.replace.map((r) => (
                  <li key={r.from}>
                    <code>{r.from}</code>
                    <span class="nr-hint" style="text-align:left">→ {r.to || '（删除）'}</span>
                    <button
                      class="nr-btn is-ghost nr-icon-btn nr-filter-del"
                      title="删除"
                      onClick={() => apply(updateSiteReplace(site.id, (list) => list.filter((x) => x.from !== r.from)))}
                    >
                      <IconClose width={14} height={14} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div class="nr-hint nr-filter-empty">暂无</div>
            )}
            <ReplaceForm onAdd={addReplace} />
          </section>
        </>
      ))}
    </>
  );
}
