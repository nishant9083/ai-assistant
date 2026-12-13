/**
 * PDF reading for the model: metadata, the text of some pages and — for models that can see
 * images — pictures of the pages that have visual content (scans, figures, charts, tables).
 * Uses PDF.js through unpdf, loaded on first use.
 *
 * Pages are rendered as they look with @napi-rs/canvas (a native module). Where it can't be
 * loaded (a platform without its binary), the images embedded in those pages are sent instead.
 *
 * Without `pages`, as many pages from the start as fit the character budget are returned, and the
 * text says how to read the rest (read_file with `pages`).
 */
import type { ImagePart } from '../protocol/messages';
import { formatBytes } from '../util/images';
import { downscale, encodePng } from './png';

export const MAX_PDF_BYTES = 100 * 1024 * 1024;
/** Pages one read may return. */
export const MAX_PAGES_PER_READ = 20;
/** Images one read may return. */
export const MAX_PDF_IMAGES = 4;
/** Longer side of an image sent to the model. */
export const MAX_IMAGE_SIDE = 1568;
/** Pages read automatically at most, when no range is asked for. */
const AUTO_PAGES = 10;
/** A page with less visible text than this is treated as having no text layer. */
const MIN_PAGE_TEXT = 20;
/** Images covering at least this much of a page make it a scanned page (even with an OCR text layer). */
const SCAN_COVERAGE = 0.6;
/** Figures smaller than this fraction of the page, or this many pixels a side, are skipped (logos, bullets). */
const MIN_FIGURE_AREA = 0.03;
const MIN_FIGURE_PX = 48;
/** A page with at least this many drawing operations has graphics (a chart, diagram or table), not just a rule or two. */
const MIN_PATH_OPS = 3;
/** Rendering scale limit (a tiny page is not blown up beyond this). */
const MAX_RENDER_SCALE = 3;

export class DocumentError extends Error {}

export interface PdfReadOptions {
  /** e.g. "3", "6-10", "1,4-6"; default: the first pages that fit maxChars */
  pages?: string;
  /** character budget for the text */
  maxChars: number;
  /** return page images (scans, figures) */
  vision: boolean;
  maxImages?: number;
  /** how the file is referred to in hints, e.g. "docs/spec.pdf" or "$CODEPILOT_SCRATCH/attachments/spec.pdf" */
  shownPath: string;
  /** file size, for the header */
  size?: number;
  /** render pages (default); false sends the images embedded in the pages instead */
  render?: boolean;
}

export interface PdfRead {
  /** what the model reads: header, hints and page texts */
  text: string;
  images: ImagePart[];
  totalPages: number;
  /** pages included, in order */
  pages: number[];
  /** text was cut to fit the budget */
  truncated: boolean;
}

/** "1-3,5" → [1,2,3,5]. Throws DocumentError for malformed or out-of-range specs. */
export function parsePageRange(spec: string, total: number): number[] {
  const out: number[] = [];
  for (const raw of spec.split(',')) {
    const part = raw.trim();
    if (!part) {
      continue;
    }
    const m = /^(\d+)\s*(?:-\s*(\d*))?$/.exec(part);
    if (!m) {
      throw new DocumentError(`Invalid page range "${spec}". Use e.g. "3", "6-10" or "1,4-6".`);
    }
    const from = Number(m[1]);
    const to = m[2] === undefined ? from : m[2] === '' ? total : Number(m[2]);
    if (from < 1 || to < from) {
      throw new DocumentError(`Invalid page range "${part}".`);
    }
    if (from > total) {
      throw new DocumentError(`The document has ${total} page${total === 1 ? '' : 's'}; page ${from} does not exist.`);
    }
    for (let p = from; p <= Math.min(to, total); p++) {
      if (!out.includes(p)) {
        out.push(p);
      }
    }
  }
  if (!out.length) {
    throw new DocumentError(`Invalid page range "${spec}".`);
  }
  return out;
}

/** "1-3, 5" for [1,2,3,5] */
export function formatPages(pages: number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) {
      j++;
    }
    parts.push(i === j ? `${pages[i]}` : `${pages[i]}-${pages[j]}`);
    i = j;
  }
  return parts.join(', ');
}

/** The parts of PDF.js / unpdf used here (declared locally: the package is ESM-only). */
interface PdfPage {
  view: number[];
  getTextContent(): Promise<{ items: ({ str: string; hasEOL?: boolean } | object)[] }>;
  getOperatorList(): Promise<{ fnArray: number[] }>;
}
interface PdfProxy {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
  destroy?(): Promise<void>;
}
interface Unpdf {
  getDocumentProxy(data: Uint8Array): Promise<PdfProxy>;
  getMeta(pdf: PdfProxy, opts: { parseDates: boolean }): Promise<{ info: object }>;
  extractImages(pdf: PdfProxy, page: number): Promise<unknown[]>;
  renderPageAsImage(
    pdf: PdfProxy,
    page: number,
    opts: { canvasImport: () => Promise<unknown>; scale: number; format: 'png' | 'jpeg'; quality?: number }
  ): Promise<Uint8Array>;
  getResolvedPDFJS(): Promise<{ OPS: Record<string, number> }>;
}
/** Put a property back as it was (or remove it if it didn't exist). */
function restore(target: object, key: string, original: PropertyDescriptor | undefined): void {
  if (original) {
    Object.defineProperty(target, key, original);
  } else {
    delete (target as Record<string, unknown>)[key];
  }
}

/**
 * Load PDF.js as in plain Node, also inside VS Code's extension host, which differs in two ways
 * that PDF.js and unpdf check once, when they load:
 * - `navigator` is a getter without a setter that reads undefined (so libraries don't take Node
 *   for a browser); PDF.js's `globalThis.navigator ??= {}` then throws.
 * - it is an Electron utility process (`process.type` is not "browser"), which they take for a
 *   browser: pages would then be drawn on a DOM canvas, which doesn't exist here.
 * Both are changed only while the modules load and put back right after, so other extensions see
 * the host unchanged. `node` is false when `process.type` couldn't be hidden: no page rendering then.
 */
async function asNode<T>(load: () => Promise<T>): Promise<{ value: T; node: boolean }> {
  const g = globalThis as { navigator?: unknown };
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let nav: unknown;
  try {
    nav = g.navigator;
  } catch {
    nav = undefined;
  }
  const fixNavigator = nav === undefined && !!navDesc && !navDesc.set && !navDesc.writable && !!navDesc.configurable;

  const proc = process as NodeJS.Process & { type?: string };
  const electronChild = !!process.versions.electron && !!proc.type && proc.type !== 'browser';
  const typeDesc = electronChild ? (Object.getOwnPropertyDescriptor(process, 'type') ?? undefined) : undefined;
  const hideType = electronChild && (!typeDesc || !!typeDesc.configurable || !!typeDesc.writable);

  try {
    if (fixNavigator) {
      Object.defineProperty(globalThis, 'navigator', { value: { platform: '', userAgent: '' }, configurable: true, writable: true });
    }
    if (hideType) {
      if (typeDesc?.configurable) {
        Object.defineProperty(process, 'type', { value: undefined, configurable: true, writable: true });
      } else {
        proc.type = undefined;
      }
    }
    return { value: await load(), node: !electronChild || (hideType && !proc.type) };
  } finally {
    if (fixNavigator) {
      restore(globalThis, 'navigator', navDesc);
    }
    if (hideType) {
      if (typeDesc?.configurable) {
        restore(process, 'type', typeDesc);
      } else {
        proc.type = typeDesc?.value as string | undefined;
      }
    }
  }
}

let unpdfModule: Promise<{ value: Unpdf; node: boolean }> | undefined;
// loaded on first use, so PDF.js costs nothing until a PDF is read
const loadPdfJs = () =>
  (unpdfModule ??= asNode(async () => {
    const m = (await import('unpdf')) as unknown as Unpdf;
    // unpdf loads PDF.js itself lazily: load it now, while the environment looks like Node
    await m.getResolvedPDFJS();
    return m;
  }));
const loadUnpdf = async () => (await loadPdfJs()).value;

let canvasModule: Promise<unknown> | undefined;
/** @napi-rs/canvas, or undefined where its native binary isn't available. */
export const loadCanvas = (): Promise<unknown> =>
  (canvasModule ??= import('@napi-rs/canvas').then(
    m => m,
    () => undefined
  ));

const IMAGE_OPS = [
  'paintImageXObject',
  'paintInlineImageXObject',
  'paintInlineImageXObjectGroup',
  'paintImageXObjectRepeat',
  'paintImageMaskXObject',
  'paintImageMaskXObjectGroup',
  'paintImageMaskXObjectRepeat',
];
const PATH_OPS = ['constructPath', 'rectangle', 'shadingFill'];

/** How many images and drawing operations a page paints. */
async function countOps(unpdf: Unpdf, page: PdfPage): Promise<{ images: number; paths: number }> {
  const { OPS } = await unpdf.getResolvedPDFJS();
  const image = new Set(IMAGE_OPS.map(k => OPS[k]).filter(v => v !== undefined));
  const path = new Set(PATH_OPS.map(k => OPS[k]).filter(v => v !== undefined));
  let images = 0;
  let paths = 0;
  for (const fn of (await page.getOperatorList()).fnArray) {
    if (image.has(fn)) {
      images++;
    } else if (path.has(fn)) {
      paths++;
    }
  }
  return { images, paths };
}

interface PdfImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  bounds: { width: number; height: number };
}

/** A picture for the model: the rendered page, or (fallback) an image embedded in it. */
interface Visual {
  caption: string;
  /** render the page (JPEG for scans, which are photos; PNG keeps text sharp) */
  render?: { jpeg: boolean };
  img?: PdfImage;
}

interface PageData {
  n: number;
  text: string;
  /** most of the page is an image (a scan, possibly with an invisible OCR layer) */
  scanned: boolean;
  visuals: Visual[];
}

function pdfDate(v: unknown): string | undefined {
  if (v instanceof Date && !isNaN(v.getTime())) {
    return v.toISOString().slice(0, 10);
  }
  const m = typeof v === 'string' ? /D:(\d{4})(\d{2})?(\d{2})?/.exec(v) : null;
  return m ? [m[1], m[2], m[3]].filter(Boolean).join('-') : undefined;
}

function clean(v: unknown): string | undefined {
  const s = typeof v === 'string' ? v.trim() : '';
  return s && s.length < 200 ? s : undefined;
}

export async function readPdf(bytes: Uint8Array, opts: PdfReadOptions): Promise<PdfRead> {
  const unpdf = await loadUnpdf();
  let pdf: PdfProxy;
  try {
    // PDF.js may take over the buffer, so give it a copy
    pdf = await unpdf.getDocumentProxy(new Uint8Array(bytes));
  } catch (err) {
    const msg = (err as Error).message ?? String(err);
    if (/password/i.test(msg) || (err as { name?: string }).name === 'PasswordException') {
      throw new DocumentError(`${opts.shownPath} is password-protected; its content can't be read.`);
    }
    throw new DocumentError(`${opts.shownPath} could not be read as a PDF (${msg}).`);
  }
  try {
    return await readOpened(unpdf, pdf, opts);
  } finally {
    await pdf.destroy?.().catch(() => undefined);
  }
}

async function pageText(page: PdfPage): Promise<string> {
  const content = await page.getTextContent();
  let text = '';
  for (const item of content.items) {
    if ('str' in item) {
      text += item.str + (item.hasEOL ? '\n' : '');
    }
  }
  return text.replace(/[ \t]+\n/g, '\n').trim();
}

function pageSize(page: PdfPage): { width: number; height: number } {
  const [x0, y0, x1, y1] = page.view;
  return { width: Math.abs(x1 - x0) || 1, height: Math.abs(y1 - y0) || 1 };
}

/** Fallback without rendering: the images embedded in the page (a scan's picture, figures). */
async function embeddedVisuals(unpdf: Unpdf, pdf: PdfProxy, n: number, text: string, viewArea: number, vision: boolean) {
  const found = (await unpdf.extractImages(pdf, n).catch(() => [])) as unknown as PdfImage[];
  const area = (im: PdfImage) => (im.bounds.width * im.bounds.height) / viewArea;
  const coverage = Math.min(
    1,
    found.reduce((s, im) => s + area(im), 0)
  );
  const scanned = found.length > 0 && (coverage >= SCAN_COVERAGE || text.length < MIN_PAGE_TEXT);
  const visuals: Visual[] = [];
  if (vision) {
    const big = found
      .filter(im => im.width >= MIN_FIGURE_PX && im.height >= MIN_FIGURE_PX && area(im) >= MIN_FIGURE_AREA)
      .sort((a, b) => area(b) - area(a));
    if (scanned && big.length) {
      visuals.push({ img: big[0], caption: `page ${n} (scanned page)` });
    } else {
      big.forEach((img, i) => visuals.push({ img, caption: `page ${n}, figure ${i + 1}` }));
    }
  }
  return { scanned, visuals };
}

async function readOpened(unpdf: Unpdf, pdf: PdfProxy, opts: PdfReadOptions): Promise<PdfRead> {
  const total = pdf.numPages;
  const maxImages = opts.maxImages ?? MAX_PDF_IMAGES;
  const meta = await unpdf.getMeta(pdf, { parseDates: true }).catch(() => undefined);
  const info = (meta?.info ?? {}) as Record<string, unknown>;

  let wanted: number[];
  if (opts.pages) {
    wanted = parsePageRange(opts.pages, total);
    if (wanted.length > MAX_PAGES_PER_READ) {
      throw new DocumentError(
        `At most ${MAX_PAGES_PER_READ} pages can be read at once; ask for a smaller range (e.g. "${wanted[0]}-${wanted[0] + MAX_PAGES_PER_READ - 1}").`
      );
    }
  } else {
    wanted = Array.from({ length: Math.min(total, AUTO_PAGES) }, (_, i) => i + 1);
  }

  // pages are rendered when the canvas module loads and PDF.js runs in its Node mode (see asNode)
  const canRender = opts.vision && opts.render !== false && (await loadPdfJs()).node && !!(await loadCanvas());

  // read pages until the text budget is used up (an explicit range is cut the same way)
  const pages: PageData[] = [];
  let used = 0;
  let truncated = false;
  for (const n of wanted) {
    const page = await pdf.getPage(n);
    const text = await pageText(page);
    const size = pageSize(page);
    const budgetLeft = opts.maxChars - used;
    if (pages.length && text.length > budgetLeft) {
      truncated = true;
      break;
    }
    const pageTextCut = text.length > budgetLeft ? `${text.slice(0, Math.max(0, budgetLeft))}\n… [rest of page ${n} cut]` : text;
    if (pageTextCut !== text) {
      truncated = true;
    }
    used += pageTextCut.length;

    let scanned = false;
    let visuals: Visual[] = [];
    if (canRender) {
      // render the pages that have something to see: a scan, pictures, or drawn graphics
      const ops = await countOps(unpdf, page);
      scanned = ops.images > 0 && text.length < MIN_PAGE_TEXT;
      if (ops.images > 0 || ops.paths >= MIN_PATH_OPS) {
        visuals = [{ caption: scanned ? `page ${n} (scanned page)` : `page ${n}`, render: { jpeg: scanned } }];
      }
    } else if (opts.vision) {
      ({ scanned, visuals } = await embeddedVisuals(unpdf, pdf, n, text, size.width * size.height, opts.vision));
    } else if (text.length < MIN_PAGE_TEXT) {
      // a model that can't see images is told which pages are scans
      scanned = (await countOps(unpdf, page)).images > 0;
    }
    pages.push({ n, text: pageTextCut, scanned, visuals });
    if (truncated) {
      break;
    }
  }

  // images, in page order, up to the limit
  const images: ImagePart[] = [];
  const captions: string[] = [];
  const skippedImagePages = new Set<number>();
  const failed: number[] = [];
  let renderError = '';
  for (const p of pages) {
    for (const v of p.visuals) {
      if (images.length >= maxImages) {
        skippedImagePages.add(p.n);
        continue;
      }
      let bytes: Uint8Array;
      let mimeType = 'image/png';
      if (v.render) {
        const size = pageSize(await pdf.getPage(p.n));
        const scale = Math.min(MAX_RENDER_SCALE, MAX_IMAGE_SIDE / Math.max(size.width, size.height));
        try {
          bytes = await unpdf.renderPageAsImage(pdf, p.n, {
            canvasImport: loadCanvas,
            scale,
            format: v.render.jpeg ? 'jpeg' : 'png',
            quality: v.render.jpeg ? 0.85 : undefined,
          });
        } catch (err) {
          failed.push(p.n);
          renderError ||= (err as Error).message ?? String(err);
          continue;
        }
        mimeType = v.render.jpeg ? 'image/jpeg' : 'image/png';
      } else {
        bytes = encodePng(downscale({ width: v.img!.width, height: v.img!.height, data: v.img!.data }, MAX_IMAGE_SIDE));
      }
      images.push({ type: 'image', mimeType, data: Buffer.from(bytes).toString('base64'), label: v.caption, from: opts.shownPath });
      captions.push(v.caption);
    }
  }

  // header: what this is and how to read more
  const shown = pages.map(p => p.n);
  const facts = [`PDF, ${total} page${total === 1 ? '' : 's'}`];
  if (opts.size !== undefined) {
    facts.push(formatBytes(opts.size));
  }
  const title = clean(info.Title);
  const author = clean(info.Author);
  if (title) {
    facts.push(`title "${title}"`);
  }
  if (author) {
    facts.push(`author ${author}`);
  }
  const subject = clean(info.Subject);
  if (subject) {
    facts.push(`subject "${subject}"`);
  }
  const created = pdfDate(info.CreationDate);
  if (created) {
    facts.push(`created ${created}`);
  }
  const producer = clean(info.Producer) ?? clean(info.Creator);
  if (producer) {
    facts.push(`made with ${producer}`);
  }
  const lines = [`${opts.shownPath} — ${facts.join(', ')}`];
  const rest = Array.from({ length: total }, (_, i) => i + 1).filter(p => !shown.includes(p));
  if (shown.length === total) {
    lines.push(`All ${total} page${total === 1 ? '' : 's'} included.`);
  } else {
    const next = rest.find(p => p > shown[shown.length - 1]) ?? rest[0];
    const nextEnd = Math.min(total, next + Math.min(MAX_PAGES_PER_READ, Math.max(1, shown.length)) - 1);
    lines.push(
      `Showing page${shown.length === 1 ? '' : 's'} ${formatPages(shown)} of ${total}${truncated ? ' (cut to fit)' : ''}. ` +
        `Read more with read_file (path "${opts.shownPath}", pages "${next === nextEnd ? next : `${next}-${nextEnd}`}").`
    );
  }
  if (captions.length) {
    lines.push(`Images attached below: ${captions.join('; ')}.`);
  }
  if (failed.length) {
    lines.push(
      `Page${failed.length === 1 ? '' : 's'} ${formatPages(failed)} could not be rendered as an image (${renderError}); only the text is included.`
    );
  }
  const sent = new Set(pages.filter(p => p.visuals.length && !skippedImagePages.has(p.n) && !failed.includes(p.n)).map(p => p.n));
  if (skippedImagePages.size) {
    lines.push(
      `More images on page${skippedImagePages.size === 1 ? '' : 's'} ${formatPages([...skippedImagePages])} were left out (limit ${maxImages} per read); read those pages to see them.`
    );
  }

  for (const p of pages) {
    const tag = p.scanned ? (p.text.length >= MIN_PAGE_TEXT ? ' (scanned, with a text layer)' : ' (scanned)') : '';
    lines.push('', `--- Page ${p.n}${tag} ---`);
    if (p.text.length >= MIN_PAGE_TEXT || (p.text && !p.scanned)) {
      lines.push(p.text);
    }
    if (p.text.length < MIN_PAGE_TEXT) {
      if (sent.has(p.n)) {
        lines.push('[No text layer: the page is an image — see the attached image.]');
      } else if (p.scanned || !p.text) {
        lines.push(
          opts.vision
            ? '[No text layer on this page.]'
            : '[No text layer: the page is an image. A model that can see images is needed to read it (the user can switch to one marked with an eye in the model picker).]'
        );
      }
    }
  }
  return { text: lines.join('\n'), images, totalPages: total, pages: shown, truncated };
}
