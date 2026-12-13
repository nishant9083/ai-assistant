/**
 * HTML → Markdown for web_fetch.
 * - linkedom provides a lightweight DOM,
 * - Mozilla Readability (Firefox Reader View) extracts the main article content,
 * - node-html-markdown converts the result to Markdown.
 * When Readability can't find an article (e.g. API reference indexes), the page body is
 * used with navigation / sidebar / footer elements removed.
 */
import { Readability } from '@mozilla/readability';
import { NodeHtmlMarkdown } from 'node-html-markdown';

/** The small part of the DOM API used here (core is compiled without the DOM lib). */
interface MiniElement {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  remove(): void;
  textContent: string | null;
  innerHTML: string;
}
interface MiniDocument {
  querySelector(selector: string): MiniElement | null;
  querySelectorAll(selector: string): Iterable<MiniElement>;
  body: MiniElement | null;
  documentElement: MiniElement;
  toString(): string;
}

// linkedom's typings are ESM-only; its CommonJS build is what gets bundled.
const { parseHTML } = require('linkedom') as { parseHTML(html: string): { document: MiniDocument } };

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
};

/** Decode HTML entities in short strings (titles, snippets). */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const NOISE_SELECTOR = [
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'canvas',
  'iframe',
  'form',
  'button',
  'select',
  'nav',
  'header',
  'footer',
  'aside',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '[role="search"]',
  '[role="complementary"]',
  '[aria-hidden="true"]',
  '.sidebar',
  '.sphinxsidebar',
  '.related',
  '.breadcrumb',
  '.breadcrumbs',
  '.navbar',
  '.toc',
  '.table-of-contents',
  '.cookie',
  '.skip-link',
  '.headerlink',
].join(',');

const MAIN_SELECTOR = 'main, article, [role="main"], #main-content, #content, .main-content, .markdown-body, .theme-doc-markdown';

const nhm = new NodeHtmlMarkdown({
  bulletMarker: '-',
  codeBlockStyle: 'fenced',
  maxConsecutiveNewlines: 2,
  keepDataImages: false,
  useLinkReferenceDefinitions: false,
});

export interface HtmlDocument {
  title?: string;
  text: string;
  /** text of the element targeted by the URL fragment (#id), to locate it in `text` */
  anchorText?: string;
}

/** Visible text of the element a URL fragment points to (e.g. a docs section heading). */
function fragmentText(document: Doc, baseUrl?: string): string | undefined {
  let id: string | undefined;
  try {
    id = baseUrl ? decodeURIComponent(new URL(baseUrl).hash.slice(1)) : undefined;
  } catch {
    id = undefined;
  }
  if (!id) {
    return undefined;
  }
  let el: MiniElement | null = null;
  try {
    el = document.querySelector(`[id="${id.replace(/["\\]/g, '\\$&')}"], a[name="${id.replace(/["\\]/g, '\\$&')}"]`);
  } catch {
    return undefined;
  }
  if (!el) {
    return undefined;
  }
  // ids often sit on a <section> wrapping the whole section: use its heading
  const target = (el as unknown as { querySelector?(s: string): MiniElement | null }).querySelector?.('h1, h2, h3, h4, h5, h6, dt') ?? el;
  const text = target.textContent?.replace(/¶/g, '').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 80) : undefined;
}

type Doc = MiniDocument;

/** Make links and images absolute so the model can follow them with web_fetch. */
function absolutizeLinks(document: Doc, base?: string): void {
  if (!base) {
    return;
  }
  for (const [sel, attr] of [
    ['a[href]', 'href'],
    ['img[src]', 'src'],
  ] as const) {
    for (const el of document.querySelectorAll(sel)) {
      const v = el.getAttribute(attr);
      if (!v || v.startsWith('#') || /^(javascript|data|mailto):/i.test(v)) {
        continue;
      }
      try {
        el.setAttribute(attr, new URL(v, base).toString());
      } catch {
        // keep as is
      }
    }
  }
}

function toMarkdown(html: string): string {
  return (
    nhm
      .translate(html)
      .replace(/\[¶\]\([^)]*\)/g, '')
      // in-page anchors are noise: drop empty ones, keep the text of the others
      .replace(/\[\]\(#[^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\(#[^)]*\)/g, '$1')
      .replace(/¶/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

export function htmlToText(html: string, baseUrl?: string): HtmlDocument {
  const { document } = parseHTML(html);
  absolutizeLinks(document, baseUrl);
  const anchorText = fragmentText(document, baseUrl);
  const pageTitle = document.querySelector('title')?.textContent?.replace(/\s+/g, ' ').trim() || undefined;

  // 1. Readability: best for articles, docs pages, blog posts
  try {
    const clone = parseHTML(document.toString()).document;
    // headers often hold the article title, so they survive this pre-clean
    for (const el of clone.querySelectorAll(
      NOISE_SELECTOR.split(',')
        .filter(s => s !== 'header')
        .join(',')
    )) {
      el.remove();
    }
    // linkedom's document is DOM-compatible enough for Readability
    const article = new Readability(clone as never, { charThreshold: 300, keepClasses: false }).parse();
    if (article?.content && (article.textContent ?? '').trim().length > 300) {
      const text = toMarkdown(article.content);
      if (text.length > 200) {
        return { title: article.title || pageTitle, text, anchorText };
      }
    }
  } catch {
    // fall through to the heuristic path
  }

  // 2. Fallback: main element (or body) without navigation / chrome
  for (const el of document.querySelectorAll(NOISE_SELECTOR)) {
    el.remove();
  }
  const main = document.querySelector(MAIN_SELECTOR);
  const root = main && (main.textContent ?? '').trim().length > 200 ? main : (document.body ?? document.documentElement);
  return { title: pageTitle, text: toMarkdown(root?.innerHTML ?? html), anchorText };
}
