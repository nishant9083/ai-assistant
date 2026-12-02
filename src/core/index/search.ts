/**
 * Search over the workspace index, combining three signals — small embedding models are weak on
 * exact identifiers, keyword search is weak on meaning, so together they beat either alone:
 * - semantic: cosine similarity of the query vector with each chunk's vector;
 * - keywords: BM25 over the chunk texts, with identifiers split (parseConfig → parse, config);
 * - symbols: a bonus when the query names a chunk's function or class.
 * The ranked lists are fused by reciprocal rank (RRF), so neither list's score scale dominates.
 */
import { globToRegExp } from '../tools/fsutil';
import type { Embedder } from './embedder';
import type { IndexStore, StoredChunk } from './store';

export interface SearchHit {
  chunk: StoredChunk;
  score: number;
  /** which signals found it */
  via: ('semantic' | 'keyword' | 'symbol')[];
}

export interface SearchOptions {
  limit?: number;
  /** only files matching this glob, e.g. "src/**" or "**\/*.py" */
  path?: string;
}

/** Candidates taken from each list before fusing. */
const CANDIDATES = 60;
const RRF_K = 60;
const SYMBOL_BONUS = 1 / (RRF_K + 1);

const STOP = new Set(
  'the a an and or of to in on for with is are be by it this that from as at how what where which when why who do does code function file use used using'.split(
    ' '
  )
);

/** Lower-case terms; identifiers also split into their parts (parseConfigFile → parseconfigfile, parse, config, file). */
export function terms(text: string): string[] {
  const out: string[] = [];
  for (const word of text.match(/[A-Za-z_][A-Za-z0-9_]*|\d+/g) ?? []) {
    const lower = word.toLowerCase();
    if (lower.length > 1 && !STOP.has(lower)) {
      out.push(lower);
    }
    const parts = word
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .split(/[\s_]+/)
      .map(p => p.toLowerCase())
      .filter(p => p.length > 1 && p !== lower && !STOP.has(p));
    out.push(...parts);
  }
  return out;
}

/** BM25 keyword index over the chunks (rebuilt when the store changes). */
class KeywordIndex {
  private readonly postings = new Map<string, Map<number, number>>();
  private readonly lengths = new Map<number, number>();
  private avgLength = 1;

  constructor(chunks: Iterable<StoredChunk>) {
    let total = 0;
    for (const c of chunks) {
      const ts = terms(`${c.path} ${c.symbol ?? ''} ${c.text}`);
      this.lengths.set(c.id, ts.length);
      total += ts.length;
      for (const t of ts) {
        let p = this.postings.get(t);
        if (!p) {
          p = new Map();
          this.postings.set(t, p);
        }
        p.set(c.id, (p.get(c.id) ?? 0) + 1);
      }
    }
    this.avgLength = total / Math.max(1, this.lengths.size) || 1;
  }

  search(query: string, k: number, allowed: (id: number) => boolean): { id: number; score: number }[] {
    const n = this.lengths.size;
    const scores = new Map<number, number>();
    for (const t of new Set(terms(query))) {
      const p = this.postings.get(t);
      if (!p) {
        continue;
      }
      const idf = Math.log(1 + (n - p.size + 0.5) / (p.size + 0.5));
      for (const [id, tf] of p) {
        if (!allowed(id)) {
          continue;
        }
        const len = this.lengths.get(id) ?? this.avgLength;
        const s = (idf * tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * (len / this.avgLength)));
        scores.set(id, (scores.get(id) ?? 0) + s);
      }
    }
    return [...scores.entries()]
      .map(([id, score]) => ({ id, score }))
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }
}

const keywordIndexes = new WeakMap<IndexStore, { revision: number; index: KeywordIndex }>();

function keywordIndex(store: IndexStore): KeywordIndex {
  const hit = keywordIndexes.get(store);
  if (hit && hit.revision === store.revision) {
    return hit.index;
  }
  const index = new KeywordIndex(store.chunks.values());
  keywordIndexes.set(store, { revision: store.revision, index });
  return index;
}

export async function searchIndex(
  store: IndexStore,
  embedder: Embedder,
  query: string,
  opts: SearchOptions,
  signal: AbortSignal
): Promise<SearchHit[]> {
  const limit = Math.max(1, Math.min(30, opts.limit ?? 8));
  const glob = opts.path?.trim() ? globToRegExp(opts.path.trim().replace(/^\.\//, '')) : undefined;
  const inPath = (c: StoredChunk) => !glob || glob.test(c.path);

  const fused = new Map<number, SearchHit>();
  const add = (chunk: StoredChunk, rank: number, via: SearchHit['via'][number], weight = 1) => {
    const hit = fused.get(chunk.id) ?? { chunk, score: 0, via: [] };
    hit.score += weight / (RRF_K + rank + 1);
    if (!hit.via.includes(via)) {
      hit.via.push(via);
    }
    fused.set(chunk.id, hit);
  };

  const vector = await embedder.embedQuery(query, signal);
  store.nearest(vector, CANDIDATES, inPath).forEach((h, i) => add(h.chunk, i, 'semantic'));
  keywordIndex(store)
    .search(query, CANDIDATES, id => {
      const c = store.chunks.get(id);
      return !!c && inPath(c);
    })
    .forEach((h, i) => add(store.chunks.get(h.id)!, i, 'keyword'));

  // the query names a function or class: that chunk is very likely what is wanted
  const queryTerms = new Set(terms(query));
  for (const hit of fused.values()) {
    const names = (hit.chunk.symbol ?? '')
      .split(/,\s*/)
      .flatMap(s => s.split('.'))
      .map(s => s.replace(/\s*\(part.*$/, '').toLowerCase());
    if (names.some(n => n && queryTerms.has(n))) {
      hit.score += SYMBOL_BONUS;
      hit.via.push('symbol');
    }
  }

  // best first; of overlapping chunks from one file (parts of a long function), keep the best
  const out: SearchHit[] = [];
  for (const hit of [...fused.values()].sort((a, b) => b.score - a.score)) {
    const c = hit.chunk;
    if (out.some(o => o.chunk.path === c.path && o.chunk.startLine <= c.endLine && c.startLine <= o.chunk.endLine)) {
      continue;
    }
    out.push(hit);
    if (out.length >= limit) {
      break;
    }
  }
  return out;
}

const SNIPPET_LINES = 30;
const SNIPPET_CHARS = 1500;

/** "path:12-40  method Store.save\n<code>" for each hit — what the model reads. */
export function formatHits(hits: SearchHit[], opts: { snippetLines?: number } = {}): string {
  const maxLines = opts.snippetLines ?? SNIPPET_LINES;
  return hits
    .map((h, i) => {
      const c = h.chunk;
      const lines = c.text.split('\n');
      let snippet = lines.slice(0, maxLines).join('\n');
      if (snippet.length > SNIPPET_CHARS) {
        snippet = snippet.slice(0, SNIPPET_CHARS);
      }
      const more = lines.length > maxLines || snippet.length < c.text.length ? `\n… (continues to line ${c.endLine})` : '';
      return `${i + 1}. ${c.path}:${c.startLine}-${c.endLine}${c.symbol ? `  ${c.kind ? `${c.kind} ` : ''}${c.symbol}` : ''}\n${snippet}${more}`;
    })
    .join('\n\n');
}
