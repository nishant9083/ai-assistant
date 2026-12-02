/**
 * Splits a file into chunks for the embedding index, at meaningful boundaries:
 * - code with a grammar (see treeSitter.ts): one chunk per function / class / method, labelled with
 *   its name and container ("Store.save"); big classes are split into their members plus a header,
 *   long functions into overlapping parts, tiny neighbours are merged, and the code between
 *   definitions (imports, constants, statements) gets chunks of its own;
 * - Markdown: one chunk per section, labelled with its heading path;
 * - anything else: overlapping line windows.
 */
import { Definition, findDefinitions, LANGUAGES, languageOf, parserFor } from './treeSitter';

/** A piece of a file. Lines are 1-based, inclusive. */
export interface Chunk {
  startLine: number;
  endLine: number;
  text: string;
  /** e.g. "Store.save", "Install > Windows"; several for merged chunks: "a, b, c" */
  symbol?: string;
  /** function, class, method, section, … */
  kind?: string;
}

/** A chunk is split when longer than this (≈ 1000–1300 tokens, within embedding models' context). */
export const MAX_CHUNK_CHARS = 4000;
/** Neighbouring chunks smaller than this are merged … */
const MERGE_BELOW = 300;
/** … up to this size. */
const MERGE_TARGET = 1500;
const WINDOW_LINES = 60;
const WINDOW_OVERLAP = 8;
/** stretches of code between definitions with fewer non-blank lines are left out */
const MIN_GAP_LINES = 3;

const slice = (lines: string[], start: number, end: number) => lines.slice(start - 1, end).join('\n');

const nonBlank = (lines: string[], start: number, end: number) => lines.slice(start - 1, end).filter(l => l.trim()).length;

/** Overlapping windows over start..end, each at most WINDOW_LINES lines and MAX_CHUNK_CHARS characters. */
function windows(lines: string[], start: number, end: number, label?: { symbol?: string; kind?: string }): Chunk[] {
  const out: Chunk[] = [];
  // blank lines at the edges carry nothing
  while (start <= end && !lines[start - 1]?.trim()) {
    start++;
  }
  while (end >= start && !lines[end - 1]?.trim()) {
    end--;
  }
  let from = start;
  while (from <= end) {
    let to = Math.min(end, from + WINDOW_LINES - 1);
    // keep the character limit for long lines
    while (to > from && slice(lines, from, to).length > MAX_CHUNK_CHARS) {
      to = from + Math.floor((to - from) / 2);
    }
    const text = slice(lines, from, to);
    if (text.trim()) {
      out.push({ startLine: from, endLine: to, text: text.length > MAX_CHUNK_CHARS ? text.slice(0, MAX_CHUNK_CHARS) : text, ...label });
    }
    if (to >= end) {
      break;
    }
    from = Math.max(from + 1, to - WINDOW_OVERLAP + 1);
  }
  if (label?.symbol && out.length > 1) {
    out.forEach((c, i) => (c.symbol = `${label.symbol} (part ${i + 1}/${out.length})`));
  }
  return out;
}

/**
 * Merge runs of small neighbouring chunks (in file order) into chunks of about MERGE_TARGET.
 * Only small chunks merge, with each other: a small helper is not folded into a big class.
 */
function mergeSmall(chunks: Chunk[]): Chunk[] {
  const out: Chunk[] = [];
  let lastMergeable = false;
  for (const c of chunks) {
    const last = out[out.length - 1];
    const small = c.text.length < MERGE_BELOW;
    if (last && small && lastMergeable && last.text.length + c.text.length <= MERGE_TARGET && c.startLine > last.endLine) {
      out[out.length - 1] = {
        startLine: last.startLine,
        endLine: c.endLine,
        text: `${last.text}\n${c.text}`,
        symbol: [last.symbol, c.symbol].filter(Boolean).join(', ') || undefined,
        kind: last.kind === c.kind ? last.kind : undefined,
      };
    } else {
      out.push({ ...c });
      lastMergeable = small;
    }
  }
  return out;
}

const qualified = (d: Definition) => [...d.container, d.name].join('.');

/** Chunks for one definition: whole, or its members plus a header, or overlapping parts. */
function chunkDefinition(lines: string[], d: Definition): Chunk[] {
  const text = slice(lines, d.startLine, d.endLine);
  if (text.length <= MAX_CHUNK_CHARS) {
    return [{ startLine: d.startLine, endLine: d.endLine, text, symbol: qualified(d), kind: d.kind }];
  }
  if (!d.children.length) {
    return windows(lines, d.startLine, d.endLine, { symbol: qualified(d), kind: d.kind });
  }
  // the class (or module) itself: what is not inside a member — signature, fields, closing lines
  const out: Chunk[] = [];
  const inChild = (l: number) => d.children.some(c => l >= c.startLine && l <= c.endLine);
  const own: string[] = [];
  let skipped = false;
  for (let l = d.startLine; l <= d.endLine; l++) {
    if (inChild(l)) {
      if (!skipped) {
        own.push('  …');
        skipped = true;
      }
    } else {
      own.push(lines[l - 1]);
      skipped = false;
    }
  }
  const header = own.join('\n');
  if (header.replace(/[\s…{}();]/g, '').length > 0) {
    out.push({
      startLine: d.startLine,
      endLine: d.endLine,
      text: header.length > MAX_CHUNK_CHARS ? header.slice(0, MAX_CHUNK_CHARS) : header,
      symbol: qualified(d),
      kind: d.kind,
    });
  }
  return [...out, ...mergeSmall(d.children.flatMap(c => chunkDefinition(lines, c)))];
}

/** Code with a grammar: definitions, and the code between them. */
async function chunkCode(text: string, language: string): Promise<{ chunks: Chunk[]; definitions: Definition[] } | undefined> {
  const parser = await parserFor(language);
  const tree = parser?.parse(text);
  if (!tree) {
    return undefined;
  }
  try {
    const lines = text.split(/\r?\n/);
    const defs = findDefinitions(tree.rootNode, LANGUAGES[language]);
    const chunks: Chunk[] = [];
    let line = 1;
    const gap = (to: number) => {
      if (to >= line && nonBlank(lines, line, to) >= MIN_GAP_LINES) {
        chunks.push(...windows(lines, line, to));
      }
    };
    for (const d of defs) {
      gap(d.startLine - 1);
      chunks.push(...chunkDefinition(lines, d));
      line = Math.max(line, d.endLine + 1);
    }
    gap(lines.length);
    return { chunks: mergeSmall(chunks), definitions: defs };
  } finally {
    tree.delete(); // the tree lives in WebAssembly memory
  }
}

/** Markdown: one chunk per section (headings up to ###), labelled "Title > Section". */
function chunkMarkdown(text: string): Chunk[] {
  const lines = text.split(/\r?\n/);
  const sections: { start: number; path: string[] }[] = [{ start: 1, path: [] }];
  const stack: { level: number; title: string }[] = [];
  let fence = false;
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) {
      fence = !fence;
    }
    const m = fence ? null : /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(l);
    if (m) {
      const level = m[1].length;
      while (stack.length && stack[stack.length - 1].level >= level) {
        stack.pop();
      }
      stack.push({ level, title: m[2] });
      sections.push({ start: i + 1, path: stack.map(s => s.title) });
    }
  });
  const chunks: Chunk[] = [];
  sections.forEach((s, i) => {
    const end = (sections[i + 1]?.start ?? lines.length + 1) - 1;
    if (end >= s.start && nonBlank(lines, s.start, end) > 0) {
      chunks.push(...windows(lines, s.start, end, { symbol: s.path.join(' > ') || undefined, kind: 'section' }));
    }
  });
  return mergeSmall(chunks);
}

export interface ChunkedFile {
  chunks: Chunk[];
  /** definitions found by the parser (code files with a grammar), for outlines */
  definitions?: Definition[];
  /** how it was split */
  method: 'syntax' | 'markdown' | 'lines';
}

export async function chunkFile(file: string, text: string): Promise<ChunkedFile> {
  if (!text.trim()) {
    return { chunks: [], method: 'lines' };
  }
  const language = languageOf(file);
  if (language) {
    const code = await chunkCode(text, language).catch(() => undefined);
    if (code) {
      return { ...code, method: 'syntax' };
    }
  }
  if (/\.(md|mdx|markdown)$/i.test(file)) {
    return { chunks: chunkMarkdown(text), method: 'markdown' };
  }
  const lines = text.split(/\r?\n/);
  return { chunks: mergeSmall(windows(lines, 1, lines.length)), method: 'lines' };
}
