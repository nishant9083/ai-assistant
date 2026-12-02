/**
 * Keeps the workspace index up to date in the background: a full pass first (only files that
 * changed since the last run are embedded again), then the files reported as changed or deleted.
 *
 * Local-first: indexing pauses while the chat model is answering (both share one Ollama and GPU),
 * a very large workspace is indexed only after the user confirms, and when the server can't be
 * reached the indexer reports it and tries again later.
 */
import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { isAbortError, ProviderError } from '../providers/types';
import { toPosix } from '../tools/fsutil';
import type { Logger } from '../host';
import { chunkFile } from './chunker';
import type { Embedder } from './embedder';
import { FileSelection, indexableName, indexableText, indexIgnore, LARGE_WORKSPACE_FILES, listIndexFiles } from './files';
import { SearchHit, searchIndex, SearchOptions } from './search';
import { IndexStore } from './store';

export type IndexStatus =
  | { state: 'scanning' }
  /** a large workspace: waiting for the user to confirm */
  | { state: 'confirm'; files: number }
  | { state: 'indexing'; done: number; total: number; paused: boolean }
  | { state: 'ready'; files: number; chunks: number; updatedAt: number }
  | { state: 'error'; message: string; retrying: boolean };

export interface IndexerDeps {
  root: string;
  /** where the index is stored */
  dir: string;
  embedder: Embedder;
  selection(): FileSelection;
  /** the chat model is answering: wait */
  isBusy(): boolean;
  log: Logger;
  /** read a file, preferring unsaved editor content */
  readText?(abs: string): Promise<string | undefined>;
  /** ask before indexing more files than this (default LARGE_WORKSPACE_FILES) */
  largeWorkspaceFiles?: number;
}

/** Save at least this often while indexing. */
const SAVE_EVERY_FILES = 50;
const SAVE_EVERY_MS = 30_000;
/** Changes are collected for this long before they are indexed. */
const CHANGE_DELAY_MS = 1500;
const RETRY_MS = 60_000;
/** Characters of a chunk sent to the embedding model. */
const EMBED_CHARS = 6000;

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>(resolve => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

const sha1 = (text: string) => createHash('sha1').update(text).digest('hex');

export class WorkspaceIndexer {
  status: IndexStatus = { state: 'scanning' };
  private store: IndexStore | undefined;
  private readonly abort = new AbortController();
  private readonly listeners = new Set<(s: IndexStatus) => void>();
  private readonly pending = new Set<string>();
  private changeTimer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private confirmed = false;
  private fullPassDone = false;

  constructor(private readonly deps: IndexerDeps) {}

  onStatus(listener: (s: IndexStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(s: IndexStatus): void {
    this.status = s;
    for (const l of this.listeners) {
      l(s);
    }
  }

  /** The index, once loaded (for search). */
  get index(): IndexStore | undefined {
    return this.store;
  }

  get model(): string {
    return this.deps.embedder.model;
  }

  /** Whether there is anything to search yet (also while the first pass is still running). */
  get searchable(): boolean {
    return !!this.store && this.store.chunkCount > 0;
  }

  /** Semantic + keyword search; see search.ts. */
  search(query: string, opts: SearchOptions, signal: AbortSignal): Promise<SearchHit[]> {
    if (!this.store) {
      return Promise.resolve([]);
    }
    return searchIndex(this.store, this.deps.embedder, query, opts, signal);
  }

  /** Start (or restart after an error): load the index, then bring it up to date. */
  start(): Promise<void> {
    return (this.running ??= this.run().finally(() => (this.running = undefined)));
  }

  /** The user agreed to index a large workspace. */
  confirmLarge(): Promise<void> {
    this.confirmed = true;
    return this.start();
  }

  /** A file was created or changed. */
  fileChanged(abs: string): void {
    this.queue(abs);
  }

  /** A file (or folder) was deleted. */
  fileDeleted(abs: string): void {
    this.queue(abs);
  }

  dispose(): void {
    this.abort.abort();
    clearTimeout(this.changeTimer);
    this.listeners.clear();
  }

  private queue(abs: string): void {
    const rel = toPosix(path.relative(this.deps.root, abs));
    if (!rel || rel.startsWith('..')) {
      return;
    }
    this.pending.add(rel);
    clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => {
      if (this.fullPassDone && !this.running) {
        this.running = this.applyChanges().finally(() => (this.running = undefined));
      }
    }, CHANGE_DELAY_MS);
  }

  private async run(): Promise<void> {
    const signal = this.abort.signal;
    try {
      this.store ??= await IndexStore.open(this.deps.dir, this.deps.embedder.model);
      this.set({ state: 'scanning' });
      const { files } = await listIndexFiles(this.deps.root, this.deps.selection(), signal);
      if (files.length > (this.deps.largeWorkspaceFiles ?? LARGE_WORKSPACE_FILES) && !this.confirmed && this.store.files.size === 0) {
        this.set({ state: 'confirm', files: files.length });
        return;
      }
      const store = this.store;
      const listed = new Set(files.map(f => f.rel));
      for (const rel of [...store.files.keys()]) {
        if (!listed.has(rel)) {
          store.removeFile(rel);
        }
      }
      const changed = files.filter(f => {
        const e = store.files.get(f.rel);
        return !e || e.size !== f.size || e.mtimeMs !== f.mtimeMs;
      });
      await this.indexFiles(
        changed.map(f => f.rel),
        signal
      );
      this.fullPassDone = true;
      // changes that came in during the pass
      if (this.pending.size) {
        await this.applyChanges();
      }
      this.ready();
    } catch (err) {
      this.failed(err);
    }
  }

  private async applyChanges(): Promise<void> {
    const signal = this.abort.signal;
    const store = this.store;
    if (!store) {
      return;
    }
    try {
      const ignore = await indexIgnore(this.deps.root, this.deps.selection());
      const rels = [...this.pending];
      this.pending.clear();
      const toIndex: string[] = [];
      for (const rel of rels) {
        const abs = path.join(this.deps.root, rel);
        const st = await fs.stat(abs).catch(() => undefined);
        if (!st) {
          // deleted: the file, or everything under a deleted folder
          for (const known of [...store.files.keys()]) {
            if (known === rel || known.startsWith(`${rel}/`)) {
              store.removeFile(known);
            }
          }
        } else if (st.isFile() && indexableName(rel, ignore) && st.size <= this.deps.selection().maxFileBytes) {
          toIndex.push(rel);
        } else if (st.isFile()) {
          store.removeFile(rel);
        }
      }
      await this.indexFiles(toIndex, signal);
      this.ready();
    } catch (err) {
      this.failed(err);
    }
  }

  private ready(): void {
    const store = this.store!;
    this.set({ state: 'ready', files: store.files.size, chunks: store.chunkCount, updatedAt: store.updatedAt || Date.now() });
  }

  private failed(err: unknown): void {
    if (this.abort.signal.aborted || isAbortError(err)) {
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    // the server may come back: try again later; a model problem needs the user
    const retrying = err instanceof ProviderError && err.kind === 'connection';
    this.deps.log.warn(`Workspace index: ${message}`);
    this.set({ state: 'error', message, retrying });
    if (retrying) {
      void sleep(RETRY_MS, this.abort.signal).then(() => {
        if (!this.abort.signal.aborted) {
          void this.start();
        }
      });
    }
  }

  /** Embed and store these files (posix paths relative to the root). */
  private async indexFiles(rels: string[], signal: AbortSignal): Promise<void> {
    const store = this.store!;
    let lastSave = Date.now();
    let sinceSave = 0;
    for (let i = 0; i < rels.length; i++) {
      // the chat comes first
      while (this.deps.isBusy() && !signal.aborted) {
        this.set({ state: 'indexing', done: i, total: rels.length, paused: true });
        await sleep(1000, signal);
      }
      if (signal.aborted) {
        return;
      }
      this.set({ state: 'indexing', done: i, total: rels.length, paused: false });
      await this.indexFile(rels[i], store, signal);
      sinceSave++;
      if (sinceSave >= SAVE_EVERY_FILES || Date.now() - lastSave > SAVE_EVERY_MS) {
        await store.save();
        sinceSave = 0;
        lastSave = Date.now();
      }
    }
    await store.save();
  }

  private async indexFile(rel: string, store: IndexStore, signal: AbortSignal): Promise<void> {
    const abs = path.join(this.deps.root, rel);
    const st = await fs.stat(abs).catch(() => undefined);
    if (!st?.isFile()) {
      store.removeFile(rel);
      return;
    }
    const text = (await this.deps.readText?.(abs)) ?? (await fs.readFile(abs, 'utf8').catch(() => undefined));
    if (text === undefined) {
      return;
    }
    const info = { hash: sha1(text), size: st.size, mtimeMs: st.mtimeMs };
    if (store.files.get(rel)?.hash === info.hash) {
      store.touchFile(rel, info);
      return;
    }
    if (!indexableText(text)) {
      store.putFile(rel, info, [], []);
      return;
    }
    const { chunks } = await chunkFile(rel, text);
    const vectors = chunks.length
      ? await this.deps.embedder.embedDocuments(
          chunks.map(c => ({
            title: rel,
            text: (c.symbol ? `${c.kind ? `${c.kind} ` : ''}${c.symbol}\n` : '') + c.text.slice(0, EMBED_CHARS),
          })),
          signal
        )
      : [];
    store.putFile(
      rel,
      info,
      chunks.map(c => ({ startLine: c.startLine, endLine: c.endLine, symbol: c.symbol, kind: c.kind, text: c.text })),
      vectors
    );
  }
}
