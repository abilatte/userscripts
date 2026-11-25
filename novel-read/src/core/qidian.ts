import { cleanText } from './extract';

export interface QidianContext {
  bookName: string;
  author?: string;
  chapterTitle?: string;
}

const QIDIAN_HOST_RE = /^(?:www\.|book\.|read\.|vipreader\.)?qidian\.com$/i;
const QIDIAN_PAGE_RE = /^\/(?:chapter|book|info)\//i;
const BOOK_LINK_SKIP = /^(?:书页|详情|书籍详情|目录|返回书页|作品信息)$/;

export function isQidianHost(hostname: string): boolean {
  return QIDIAN_HOST_RE.test(hostname);
}

export function isQidianPage(href: string): boolean {
  try {
    const u = new URL(href);
    return isQidianHost(u.hostname) && QIDIAN_PAGE_RE.test(u.pathname);
  } catch {
    return false;
  }
}

const stripBookQuotes = (s: string) => cleanText(s).replace(/^《+|》+$/g, '').trim();

function metaContent(doc: Document, name: string): string {
  return cleanText(
    doc.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.getAttribute('content') ?? '',
  );
}

function directText(el: Element | null): string {
  if (!el) return '';
  const text = [...el.childNodes]
    .filter((n) => n.nodeType === 3)
    .map((n) => n.textContent ?? '')
    .join('');
  return cleanText(text) || cleanText(el.textContent);
}

/** 从起点书页或章节页提取书名、作者与当前章节名 */
export function extractQidianContext(doc: Document, href: string): QidianContext | undefined {
  let pathname = '';
  try {
    pathname = new URL(href).pathname;
  } catch {
    pathname = '';
  }
  const isChapter = /^\/chapter\//i.test(pathname);
  const isBook = /^\/(?:book|info)\//i.test(pathname);

  let bookName = stripBookQuotes(metaContent(doc, 'og:novel:book_name'));
  if (!bookName && isBook) {
    const h1 = doc.querySelector('.book-info h1, h1#bookName, .book-cover-wrap h1, main h1, h1');
    bookName = stripBookQuotes(directText(h1));
  }
  if (!bookName && isChapter) {
    for (const a of doc.querySelectorAll<HTMLAnchorElement>('a[href*="/book/"], a[href*="/info/"]')) {
      const t = stripBookQuotes(a.textContent ?? '');
      if (t && !BOOK_LINK_SKIP.test(t)) {
        bookName = t;
        break;
      }
    }
  }
  if (!bookName) {
    const title = cleanText(doc.title);
    const quoted = title.match(/《([^》]+)》/);
    if (quoted) {
      bookName = quoted[1].trim();
    } else {
      const seg = title
        .split(/[_-]/)
        .map((s) => s.trim())
        .find((s) => s && !/起点/.test(s) && !/第[\d零〇一二两三四五六七八九十百千万]+[章节回]/.test(s) && !/著$/.test(s));
      if (seg) bookName = stripBookQuotes(seg);
    }
  }
  if (!bookName) return undefined;

  let author = metaContent(doc, 'og:novel:author');
  if (!author) {
    const el = doc.querySelector('a[href*="/author/"], .writer');
    if (el) author = cleanText(el.textContent).replace(/^作者[:：]\s*/, '').replace(/著$/, '').trim();
  }
  if (!author) {
    const m = cleanText(doc.title).match(/_([^_]+)著_/);
    if (m) author = m[1].trim();
  }

  let chapterTitle: string | undefined;
  if (isChapter) {
    const selectors = [
      'h1.title',
      '.chapter-wrapper h1',
      '.text-head h3.j_chapterName',
      'h3.j_chapterName',
      '.j_chapterName',
      'main h1',
      'h1',
    ];
    for (const sel of selectors) {
      const t = cleanText(doc.querySelector(sel)?.textContent);
      if (t && stripBookQuotes(t) !== bookName) {
        chapterTitle = t;
        break;
      }
    }
    if (!chapterTitle) {
      const title = cleanText(doc.title);
      const seg = title
        .split(/[_-]/)
        .map((s) => s.trim())
        .find((s) => /第[\d零〇一二两三四五六七八九十百千万]+[章节回]/.test(s));
      if (seg) {
        chapterTitle = seg.replace(/.*《[^》]+》\s*/, '').trim();
      } else {
        const m = title.match(/《[^》]+》([^_-]+)[_-]\s*起点/);
        if (m?.[1]?.trim()) chapterTitle = m[1].trim();
      }
    }
  }

  return {
    bookName,
    ...(author ? { author } : {}),
    ...(chapterTitle ? { chapterTitle } : {}),
  };
}
