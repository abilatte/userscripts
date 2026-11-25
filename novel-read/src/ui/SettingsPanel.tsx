import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { GlobalRules, Settings, SiteEntry } from '../types';
import { IconCheck, IconClose, IconMoon } from './icons';
import {
  FONT_SIZE,
  FONTS,
  LINE_HEIGHT,
  PAGE_MODES,
  PAGE_WIDTH,
  PARAGRAPH_SPACING,
  SCRIPT_MODES,
  THEMES,
} from './options';
import { DataPanel } from './DataPanel';
import { FiltersPanel } from './FiltersPanel';
import { SitesPanel } from './SitesPanel';

interface Props {
  settings: Settings;
  update(patch: Partial<Settings>): void;
  setPageMode(mode: Settings['pageMode']): void;
  site: SiteEntry;
  globalRules: GlobalRules;
  onReadapt(): void;
  /** 当前站点规则被修改（例如删除过滤文字）时通知阅读器 */
  onSiteChange(site: SiteEntry): void;
  onGlobalRulesChange(rules: GlobalRules): void;
  onImported(): void;
  onClose(): void;
  showToast(msg: string): void;
}

function Row({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    <div class="nr-row">
      <span class="nr-row-label">{label}</span>
      <div>{children}</div>
    </div>
  );
}

function Options<T>({
  items,
  value,
  onChange,
  label,
  compact,
}: {
  items: T[];
  value: T;
  onChange(v: T): void;
  label(v: T): string;
  compact?: boolean;
}) {
  return (
    <div class={`nr-options${compact ? ' is-compact' : ''}`}>
      {items.map((it) => (
        <button key={String(it)} class={`nr-btn${it === value ? ' is-active' : ''}`} onClick={() => onChange(it)}>
          {label(it)}
        </button>
      ))}
    </div>
  );
}

const round2 = (v: number) => Math.round(v * 100) / 100;

function RangeControl({
  min,
  max,
  step,
  value,
  display,
  onChange,
  auto,
}: {
  min: number;
  max: number;
  step: number;
  value: number;
  display: string;
  onChange(v: number): void;
  auto?: { active: boolean; onToggle(): void };
}) {
  const clamp = (v: number) => Math.max(min, Math.min(max, round2(v)));
  return (
    <div class="nr-range-row">
      {auto && (
        <button class={`nr-btn is-small${auto.active ? ' is-active' : ''}`} onClick={auto.onToggle}>
          自动
        </button>
      )}
      <button class="nr-btn is-small nr-range-step" disabled={!auto?.active && value <= min} onClick={() => onChange(clamp(value - step))}>
        −
      </button>
      <input
        class="nr-range"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onInput={(e) => onChange(clamp(Number(e.currentTarget.value)))}
      />
      <button class="nr-btn is-small nr-range-step" disabled={!auto?.active && value >= max} onClick={() => onChange(clamp(value + step))}>
        +
      </button>
      <span class="nr-range-val">{display}</span>
    </div>
  );
}

export function SettingsPanel({
  settings: s,
  update,
  setPageMode,
  site,
  globalRules,
  onReadapt,
  onSiteChange,
  onGlobalRulesChange,
  onImported,
  onClose,
  showToast,
}: Props) {
  const [tab, setTab] = useState<'read' | 'filters' | 'sites' | 'data'>('read');

  return (
    <section class="nr-panel" role="dialog" aria-label="设置">
      <div class="nr-panel-head">
        <h2>设置</h2>
        <div style="display:flex;align-items:center;gap:8px">
          <div class="nr-segment">
            <button class={tab === 'read' ? 'is-active' : ''} onClick={() => setTab('read')}>
              阅读
            </button>
            <button class={tab === 'filters' ? 'is-active' : ''} onClick={() => setTab('filters')}>
              过滤
            </button>
            <button class={tab === 'sites' ? 'is-active' : ''} onClick={() => setTab('sites')}>
              站点
            </button>
            <button class={tab === 'data' ? 'is-active' : ''} onClick={() => setTab('data')}>
              数据
            </button>
          </div>
          <button class="nr-btn is-ghost nr-icon-btn" onClick={onClose} title="关闭">
            <IconClose width={18} height={18} />
          </button>
        </div>
      </div>
      <div class="nr-panel-body">
        {tab === 'read' && (
          <>
            <Row label="阅读主题">
              <div class="nr-swatches">
                {THEMES.map((t) => (
                  <button
                    key={t.id}
                    class={`nr-swatch${s.theme === t.id ? ' is-active' : ''}`}
                    data-swatch={t.id}
                    style={{ background: t.swatch }}
                    title={t.name}
                    onClick={() => update({ theme: t.id })}
                  >
                    {s.theme === t.id ? (
                      <IconCheck width={18} height={18} />
                    ) : (
                      t.id === 'dark' && <IconMoon width={16} height={16} style="color:#888" />
                    )}
                  </button>
                ))}
              </div>
            </Row>
            <Row label="正文字体">
              <div class="nr-options">
                {FONTS.map((f) => (
                  <button
                    key={f.id}
                    class={`nr-btn${s.font === f.id ? ' is-active' : ''}`}
                    style={{ fontFamily: f.stack }}
                    onClick={() => update({ font: f.id })}
                  >
                    {f.name}
                  </button>
                ))}
              </div>
              <input
                class="nr-input"
                style="margin-top:8px"
                placeholder="可选：输入本机字体名，如 霞鹜文楷"
                value={s.customFont}
                onInput={(e) => update({ customFont: e.currentTarget.value })}
              />
            </Row>
            <Row label="字体大小">
              <RangeControl
                {...FONT_SIZE}
                value={s.fontSize}
                display={`${s.fontSize}px`}
                onChange={(fontSize) => update({ fontSize })}
              />
            </Row>
            <Row label="页面宽度">
              <RangeControl
                {...PAGE_WIDTH}
                value={s.width || 800}
                display={s.width ? `${s.width}px` : '自动'}
                onChange={(width) => update({ width })}
                auto={{
                  active: s.width === 0,
                  onToggle: () => update({ width: s.width === 0 ? 800 : 0 }),
                }}
              />
            </Row>
            <Row label="行间距">
              <RangeControl
                {...LINE_HEIGHT}
                value={s.lineHeight}
                display={s.lineHeight.toFixed(1)}
                onChange={(lineHeight) => update({ lineHeight })}
              />
            </Row>
            <Row label="段间距">
              <RangeControl
                {...PARAGRAPH_SPACING}
                value={s.paragraphSpacing}
                display={`${s.paragraphSpacing}em`}
                onChange={(paragraphSpacing) => update({ paragraphSpacing })}
              />
            </Row>
            <Row label="翻页模式">
              <Options
                items={PAGE_MODES.map((m) => m.id)}
                value={s.pageMode}
                onChange={setPageMode}
                label={(id) => PAGE_MODES.find((m) => m.id === id)!.name}
              />
            </Row>
            <Row label="简繁">
              <Options
                items={SCRIPT_MODES.map((m) => m.id)}
                value={s.script}
                onChange={(script) => update({ script })}
                label={(id) => SCRIPT_MODES.find((m) => m.id === id)!.name}
              />
            </Row>
            <Row label="排版辅助">
              <div class="nr-options is-compact">
                <button class={`nr-btn${s.indent !== false ? ' is-active' : ''}`} onClick={() => update({ indent: s.indent === false })}>
                  段首缩进
                </button>
                <button class={`nr-btn${s.justify !== false ? ' is-active' : ''}`} onClick={() => update({ justify: s.justify === false })}>
                  两端对齐
                </button>
                <button
                  class={`nr-btn${s.mergeParagraphs !== false ? ' is-active' : ''}`}
                  onClick={() => update({ mergeParagraphs: s.mergeParagraphs === false })}
                  title="自动拼接句中被空行切断的段落"
                >
                  断段合并
                </button>
                <button
                  class={`nr-btn${s.statusBar !== false ? ' is-active' : ''}`}
                  onClick={() => update({ statusBar: s.statusBar === false })}
                >
                  信息顶栏
                </button>
              </div>
            </Row>
          </>
        )}
        {tab === 'filters' && (
          <FiltersPanel
            site={site}
            globalRules={globalRules}
            onSiteChange={onSiteChange}
            onGlobalRulesChange={onGlobalRulesChange}
            showToast={showToast}
          />
        )}
        {tab === 'sites' && (
          <SitesPanel currentSite={site} onReadapt={onReadapt} onSiteChange={onSiteChange} showToast={showToast} />
        )}
        {tab === 'data' && <DataPanel onImported={onImported} showToast={showToast} />}
      </div>
    </section>
  );
}
