/**
 * The workspace index on disk (in CodePilot's storage, never in the project):
 * - meta.json: format version, embedding model, vector size, and per file its content hash,
 *   size, modification time and chunk ids;
 * - chunks.jsonl: one chunk per line (path, lines, symbol, text) — for keyword search and snippets;
 * - vectors.bin: one vector per chunk, quantized to 8-bit integers with a per-vector scale
 *   (a quarter of the size of 32-bit floats, with negligible loss for search).
 * Files are written to a temporary name and renamed, so a crash never leaves a broken index.
 */
import * as fs from 'fs/promises';
import * as path from 'path';

export const INDEX_FORMAT = 1;

export interface StoredChunk {
  id: number;
  /** posix, relative to the workspace root */
  path: string;
  startLine: number;
  endLine: number;
  symbol?: string;
  kind?: string;
  text: string;
}

export interface FileEntry {
  hash: string;
  size: number;
  mtimeMs: number;
  /** chunk ids; empty for files that are listed but have nothing to index */
  chunks: number[];
}

interface Meta {
  format: number;
  model: string;
  dimensions: number;
  nextId: number;
  updatedAt: number;
  files: Record<string, FileEntry>;
}

interface QuantizedVector {
  q: Int8Array;
  scale: number;
}

export function quantize(v: Float32Array): QuantizedVector {
  let max = 0;
  for (let i = 0; i < v.length; i++) {
    max = Math.max(max, Math.abs(v[i]));
  }
  const scale = max / 127 || 1;
  const q = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) {
    q[i] = Math.round(v[i] / scale);
  }
  return { q, scale };
}

/** Dot product of a (normalized) query with a quantized (normalized) vector ≈ cosine similarity. */
export function similarity(query: Float32Array, v: QuantizedVector): number {
  let sum = 0;
  const q = v.q;
  for (let i = 0; i < q.length; i++) {
    sum += query[i] * q[i];
  }
  return sum * v.scale;
}

async function writeAtomic(file: string, data: string | Uint8Array): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
}

export class IndexStore {
  readonly files = new Map<string, FileEntry>();
  readonly chunks = new Map<number, StoredChunk>();
  private readonly vectors = new Map<number, QuantizedVector>();
  private nextId = 1;
  dimensions = 0;
  updatedAt = 0;
  private dirty = false;
  /** increases with every change (so derived data, like the keyword index, knows when to rebuild) */
  revision = 0;

  private constructor(
    readonly dir: string,
    readonly model: string
  ) {}

  /** Open the index in `dir`; it starts empty when there is none, or it was made with another model or format. */
  static async open(dir: string, model: string): Promise<IndexStore> {
    const store = new IndexStore(dir, model);
    try {
      const meta = JSON.parse(await fs.readFile(path.join(dir, 'meta.json'), 'utf8')) as Meta;
      if (meta.format !== INDEX_FORMAT || meta.model !== model) {
        return store;
      }
      const chunkLines = (await fs.readFile(path.join(dir, 'chunks.jsonl'), 'utf8')).split('\n').filter(Boolean);
      for (const line of chunkLines) {
        const c = JSON.parse(line) as StoredChunk;
        store.chunks.set(c.id, c);
      }
      const bin = await fs.readFile(path.join(dir, 'vectors.bin'));
      const count = bin.readUInt32LE(0);
      const dims = bin.readUInt32LE(4);
      let o = 8;
      for (let i = 0; i < count; i++) {
        const id = bin.readInt32LE(o);
        const scale = bin.readFloatLE(o + 4);
        const q = new Int8Array(dims);
        q.set(new Int8Array(bin.buffer, bin.byteOffset + o + 8, dims));
        store.vectors.set(id, { q, scale });
        o += 8 + dims;
      }
      for (const [rel, entry] of Object.entries(meta.files)) {
        store.files.set(rel, entry);
      }
      store.dimensions = dims || meta.dimensions;
      store.nextId = meta.nextId;
      store.updatedAt = meta.updatedAt;
      // drop anything inconsistent (e.g. a chunk without a vector)
      for (const [rel, entry] of store.files) {
        if (entry.chunks.some(id => !store.chunks.has(id) || !store.vectors.has(id))) {
          store.removeFile(rel);
        }
      }
    } catch {
      // no index yet, or unreadable: start empty
      store.files.clear();
      store.chunks.clear();
      store.vectors.clear();
      store.nextId = 1;
    }
    return store;
  }

  get chunkCount(): number {
    return this.chunks.size;
  }

  /** Replace a file's chunks and vectors. */
  putFile(rel: string, info: Omit<FileEntry, 'chunks'>, chunks: Omit<StoredChunk, 'id' | 'path'>[], vectors: Float32Array[]): void {
    if (chunks.length !== vectors.length) {
      throw new Error('one vector per chunk is needed');
    }
    this.removeFile(rel);
    const ids: number[] = [];
    chunks.forEach((c, i) => {
      const v = vectors[i];
      if (this.dimensions && v.length !== this.dimensions) {
        throw new Error(`vector size ${v.length} does not match the index (${this.dimensions})`);
      }
      this.dimensions ||= v.length;
      const id = this.nextId++;
      this.chunks.set(id, { ...c, id, path: rel });
      this.vectors.set(id, quantize(v));
      ids.push(id);
    });
    this.files.set(rel, { ...info, chunks: ids });
    this.dirty = true;
    this.revision++;
  }

  /** A file that is unchanged (same hash) but was touched: keep its chunks, update size and time. */
  touchFile(rel: string, info: Omit<FileEntry, 'chunks'>): void {
    const entry = this.files.get(rel);
    if (entry) {
      this.files.set(rel, { ...info, chunks: entry.chunks });
      this.dirty = true;
      this.revision++;
    }
  }

  removeFile(rel: string): void {
    const entry = this.files.get(rel);
    if (!entry) {
      return;
    }
    for (const id of entry.chunks) {
      this.chunks.delete(id);
      this.vectors.delete(id);
    }
    this.files.delete(rel);
    this.dirty = true;
    this.revision++;
  }

  clear(): void {
    this.files.clear();
    this.chunks.clear();
    this.vectors.clear();
    this.nextId = 1;
    this.dimensions = 0;
    this.dirty = true;
    this.revision++;
  }

  /** The best-matching chunks for a normalized query vector. */
  nearest(query: Float32Array, k: number, filter?: (c: StoredChunk) => boolean): { chunk: StoredChunk; score: number }[] {
    if (!this.dimensions || query.length !== this.dimensions) {
      return [];
    }
    const top: { chunk: StoredChunk; score: number }[] = [];
    for (const [id, v] of this.vectors) {
      const chunk = this.chunks.get(id)!;
      if (filter && !filter(chunk)) {
        continue;
      }
      const score = similarity(query, v);
      if (top.length < k || score > top[top.length - 1].score) {
        top.push({ chunk, score });
        top.sort((a, b) => b.score - a.score);
        if (top.length > k) {
          top.pop();
        }
      }
    }
    return top;
  }

  async save(): Promise<void> {
    if (!this.dirty) {
      return;
    }
    await fs.mkdir(this.dir, { recursive: true });
    const ids = [...this.vectors.keys()];
    const dims = this.dimensions;
    const bin = Buffer.alloc(8 + ids.length * (8 + dims));
    bin.writeUInt32LE(ids.length, 0);
    bin.writeUInt32LE(dims, 4);
    let o = 8;
    for (const id of ids) {
      const v = this.vectors.get(id)!;
      bin.writeInt32LE(id, o);
      bin.writeFloatLE(v.scale, o + 4);
      Buffer.from(v.q.buffer, v.q.byteOffset, v.q.length).copy(bin, o + 8);
      o += 8 + dims;
    }
    this.updatedAt = Date.now();
    const meta: Meta = {
      format: INDEX_FORMAT,
      model: this.model,
      dimensions: dims,
      nextId: this.nextId,
      updatedAt: this.updatedAt,
      files: Object.fromEntries(this.files),
    };
    // vectors and chunks first: meta.json last, so a crash in between is caught by the consistency check
    await writeAtomic(path.join(this.dir, 'vectors.bin'), bin);
    await writeAtomic(path.join(this.dir, 'chunks.jsonl'), [...this.chunks.values()].map(c => JSON.stringify(c)).join('\n') + '\n');
    await writeAtomic(path.join(this.dir, 'meta.json'), JSON.stringify(meta));
    this.dirty = false;
  }

  /** Delete the index from disk. */
  static async remove(dir: string): Promise<void> {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
