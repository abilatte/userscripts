import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ChallengeError } from '../core/fetcher';
import { getConverter } from '../core/opencc';
import type { QidianContext } from '../core/qidian';
import {
  type ChapterMatch,
  inspectBook,
  matchChapter,
  nameKey,
  RateLimitError,
  searchBooks,
  searchPageUrl,
} from '../core/source';
import { loadSettings, loadSites, requestAutoOpen } from '../storage';
import type { SiteEntry, TocItem } from '../types';
import { IconClose, IconExternal, IconRefresh } from './icons';
import { openVerify } from './verify';

type Convert = (s: string) => string;

interface BridgeRow {
  siteId: string;
  bookUrl: string;
  name: string;
  author?: string;
  toc: TocItem[];
}

type SiteState =
  | { kind: 'loading'; note?: string }
  | { kind: 'verify'; url: string }
  | { kind: 'rate' }
  | { kind: 'error'; message: string }
  | { kind: 'notfound' }
  | { kind: 'done'; rows: BridgeRow[] };

export function QidianBridge({ initial, onClose }: { initial: QidianContext; onClose(): void }) {
  const [settings] = useState(loadSettings);
  const sites = useMemo(() => loadSites().filter((s) => s.enabled), []);
  const [bookInput, setBookInput] = useState(initial.bookName);
  const [chapterInput, setChapterInput] = useState(initial.chapterTitle ?? '');
  const [query, setQuery] = useState(() => ({
    bookName: initial.bookName.trim(),
    chapterTitle: (initial.chapterTitle ?? '').trim(),
  }));
  const [scripts, setScripts] = useState<{ hans: Convert; hant: Convert; display: Convert }>();
  const [states, setStates] = useState<Record<string, SiteState>>({});
  const alive = useRef(true);
  const runToken = useRef(0);
  const controllers = useRef<Map<string, AbortController>>(new Map());

  const abortAll = () => {
    for (const ac of controllers.current.values()) ac.abort();
    controllers.current.clear();
  };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abortAll();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  useEffect(() => {
    let cancel = false;
    const identity: Convert = (s) => s;
    const dispMode = settings.script === 'auto' ? 'hans' : settings.script;
    Promise.all([
      getConverter('hans').catch(() => identity),
      getConverter('hant').catch(() => identity),
      getConverter(dispMode).catch(() => identity),
    ]).then(([hans, hant, display]) => {
      if (!cancel) setScripts({ hans, hant, display });
    });
    return () => {
      cancel = true;
    };
  }, [settings.script]);

  const runSite = async (site: SiteEntry, bookName: string, token = runToken.current) => {
    if (!scripts || !bookName) return;
    controllers.current.get(site.id)?.abort();
    const ac = new AbortController();
    controllers.current.set(site.id, ac);
    const setSite = (state: SiteState) => {
      if (alive.current && token === runToken.current) {
        setStates((prev) => ({ ...prev, [site.id]: state }));
      }
    };
    setSite({ kind: 'loading' });
    try {
      const target = nameKey(bookName, scripts.hans);
      const variants = [...new Set([bookName, scripts.hans(bookName), scripts.hant(bookName)])];
      let rows: BridgeRow[] = [];
      for (const [i, v] of variants.entries()) {
        if (!alive.current || token !== runToken.current || ac.signal.aborted) return;
        if (i > 0) setSite({ kind: 'loading', note: `改搜「${v}」，站点限制搜索间隔，稍候…` });
        const urls = await searchBooks(site, v, scripts.hans, ac.signal);
        const found: BridgeRow[] = [];
        for (const url of urls) {
          if (!alive.current || token !== runToken.current || ac.signal.aborted) return;
          const book = await inspectBook(site, url, ac.signal);
          if (nameKey(book.name, scripts.hans) === target) found.push({ siteId: site.id, ...book });
        }
        if (found.length) {
          rows = found;
          break;
        }
      }
      setSite(rows.length ? { kind: 'done', rows } : { kind: 'notfound' });
    } catch (e) {
      if ((e as Error).name === 'AbortError' || ac.signal.aborted || !alive.current || token !== runToken.current) return;
      if (e instanceof RateLimitError) setSite({ kind: 'rate' });
      else if (e instanceof ChallengeError) setSite({ kind: 'verify', url: `https://${site.hosts[0]}/` });
      else setSite({ kind: 'error', message: (e as Error).message });
    }
  };

  useEffect(() => {
    if (!scripts || !query.bookName) return;
    abortAll();
    const t = ++runToken.current;
    setStates({});
    sites.forEach((s) => void runSite(s, query.bookName, t));
  }, [scripts, query.bookName]);

  const convert = scripts?.display ?? ((s: string) => s);
  const authorKey = initial.author && scripts ? nameKey(initial.author, scripts.hans) : '';
  const sameAuthor = (row: BridgeRow) =>
    !scripts || !row.author || !authorKey ? 'unknown' : nameKey(row.author, scripts.hans) === authorKey ? 'same' : 'different';

  const matchedRows = sites
    .flatMap((s) => {
      const st = states[s.id];
      return st?.kind === 'done'
        ? st.rows.map((row) => {
            const match: ChapterMatch =
              query.chapterTitle && scripts ? matchChapter(query.chapterTitle, -1, row.toc, scripts.hans) : { kind: 'none' };
            return { row, s, match };
          })
        : [];
    })
    .sort((a, b) => {
      const score = (x: typeof a) =>
        (sameAuthor(x.row) === 'same' ? 0 : 2) + (x.match.kind === 'title' ? 0 : 1);
      return score(a) - score(b) || b.row.toc.length - a.row.toc.length;
    });

  const pending = sites.filter((s) => states[s.id] && states[s.id].kind !== 'done' && states[s.id].kind !== 'notfound');
  const notFound = sites.filter((s) => states[s.id]?.kind === 'notfound');

  const openChapter = (url: string) => {
    requestAutoOpen(url);
    window.open(url, '_blank', 'noopener');
  };

  return (
    <div class="nr-ui" data-theme={settings.theme} style="--pw:640px">
      <div class="nr-backdrop" style="background:rgba(0,0,0,.35)" onClick={onClose} />
      <section class="nr-panel is-toc" role="dialog" aria-label="外站续看">
        <div class="nr-panel-head">
          <h2>外站续看</h2>
          <button class="nr-btn is-ghost nr-icon-btn" onClick={onClose} title="关闭 (Esc)">
            <IconClose width={18} height={18} />
          </button>
        </div>
        <form
          class="nr-panel-sub nr-bridge-form"
          onSubmit={(e) => {
            e.preventDefault();
            const bookName = bookInput.trim();
            if (!bookName) return;
            setQuery({ bookName, chapterTitle: chapterInput.trim() });
          }}
        >
          <input
            class="nr-input"
            aria-label="书名"
            placeholder="输入书名"
            value={bookInput}
            onInput={(e) => setBookInput(e.currentTarget.value)}
          />
          <input
            class="nr-input"
            aria-label="目标章节"
            placeholder="可选：输入章节名用于定位"
            value={chapterInput}
            onInput={(e) => setChapterInput(e.currentTarget.value)}
          />
          <button class="nr-btn is-primary is-small" type="submit" disabled={!bookInput.trim() || !scripts}>
            <IconRefresh width={14} height={14} />
            搜索
          </button>
        </form>
        <div class="nr-panel-body" style="padding:0 12px 16px">
          {!scripts && (
            <div class="nr-status">
              <div class="nr-spinner" />
              <span>正在加载简繁转换字典…</span>
            </div>
          )}
          {scripts && !query.bookName && <div class="nr-empty">未识别到书名，请在上方输入书名后点击搜索</div>}
          {scripts && query.bookName && !sites.length && (
            <div class="nr-empty">没有已启用的站点，请先在阅读器设置 → 站点中启用站点</div>
          )}
          {scripts && query.bookName && (
            <>
              {matchedRows.map(({ row, s, match }) => {
                const authorState = sameAuthor(row);
                const matchedTitle =
                  match.kind === 'title' ? row.toc.find((t) => t.url === match.url)?.title : undefined;
                const targetUrl = match.kind === 'title' ? match.url : row.toc[0]?.url;
                return (
                  <div key={row.bookUrl} class="nr-source">
                    <div class="nr-source-main">
                      <div class="nr-source-line">
                        <span class="nr-source-site">{s.name}</span>
                        {authorState !== 'same' && (
                          <span class="nr-chip is-warn">
                            {authorState === 'different' ? `作者不同：${convert(row.author!)}` : '作者未知'}
                          </span>
                        )}
                        {query.chapterTitle && (
                          <span class={`nr-chip${match.kind === 'title' ? ' is-accent' : ''}`}>
                            {match.kind === 'title' ? '已匹配本章' : '未找到该章'}
                          </span>
                        )}
                      </div>
                      <div class="nr-hint">
                        共 {row.toc.length} 章
                        {row.toc.length > 0 && ` · 最新：${convert(row.toc.at(-1)!.title)}`}
                      </div>
                    </div>
                    {targetUrl && (
                      <button
                        class={`nr-btn is-small${match.kind === 'title' ? ' is-primary' : ''}`}
                        title={matchedTitle ? `定位：${convert(matchedTitle)}` : '打开第一章'}
                        onClick={() => openChapter(targetUrl)}
                      >
                        {match.kind === 'title' ? '从本章续看' : '从首章阅读'}
                      </button>
                    )}
                    <button
                      class="nr-btn is-ghost is-small"
                      title="在新标签页打开书页"
                      onClick={() => window.open(row.bookUrl, '_blank', 'noopener')}
                    >
                      <IconExternal width={14} height={14} />
                      书页
                    </button>
                  </div>
                );
              })}

              {pending.map((s) => {
                const st = states[s.id];
                return (
                  <div key={s.id} class="nr-source is-pending">
                    <div class="nr-source-main">
                      <div class="nr-source-line">
                        <span class="nr-source-site">{s.name}</span>
                      </div>
                      <div class="nr-hint">
                        {st.kind === 'loading' && (st.note ?? '搜索中…')}
                        {st.kind === 'verify' && '站点要求人机验证'}
                        {st.kind === 'rate' && '搜索过于频繁'}
                        {st.kind === 'error' && `出错：${st.message}`}
                      </div>
                    </div>
                    {st.kind === 'loading' && <div class="nr-spinner is-small" />}
                    {st.kind === 'verify' && (
                      <button class="nr-btn is-small is-primary" onClick={() => openVerify(st.url, () => void runSite(s, query.bookName))}>
                        打开验证
                      </button>
                    )}
                    {(st.kind === 'rate' || st.kind === 'error') && (
                      <button class="nr-btn is-small" onClick={() => void runSite(s, query.bookName)}>
                        {st.kind === 'rate' ? '稍后重试' : '重试'}
                      </button>
                    )}
                  </div>
                );
              })}

              {notFound.map((s) => (
                <div key={s.id} class="nr-source is-missing">
                  <div class="nr-source-main">
                    <div class="nr-source-line">
                      <span class="nr-source-site">{s.name}</span>
                    </div>
                    <div class="nr-hint">未找到同名书</div>
                  </div>
                  <button
                    class="nr-btn is-ghost is-small"
                    onClick={() => window.open(searchPageUrl(s, query.bookName), '_blank', 'noopener')}
                  >
                    去站内搜索
                  </button>
                </div>
              ))}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
