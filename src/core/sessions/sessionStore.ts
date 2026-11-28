import * as fs from 'fs/promises';
import * as path from 'path';
import { Message, newId, textOf } from '../protocol/messages';
import type { ChatMode, SessionMeta } from '../protocol/models';
import type { CheckpointInfo } from '../protocol/permissions';

export type { SessionMeta } from '../protocol/models';

export const SESSION_SCHEMA_VERSION = 2;

export interface SessionSummary {
  text: string;
  upToMessageId: string;
  /** number of messages folded into the summary */
  messageCount: number;
  createdAt: number;
}


export interface Session {
  schema: number;
  id: string;
  title: string;
  /** true once the user or a model has given it a real title */
  titled?: boolean;
  createdAt: number;
  updatedAt: number;
  workspaceId?: string;
  model?: string;
  mode?: ChatMode;
  messages: Message[];
  /** file snapshots taken before turns that changed files */
  checkpoints?: CheckpointInfo[];
  /** compacted summary of the conversation up to (and including) `upToMessageId` */
  summary?: SessionSummary;
}

function metaOf(s: Session): SessionMeta {
  return {
    id: s.id,
    title: s.title,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    workspaceId: s.workspaceId,
    model: s.model,
    messageCount: s.messages.length,
  };
}

/**
 * File-backed session store: one JSON file per session plus an index for fast listing.
 * Writes are atomic (tmp + rename) and serialized.
 */
export class SessionStore {
  private readonly dir: string;
  private readonly indexPath: string;
  private index = new Map<string, SessionMeta>();
  private loaded: Promise<void> | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    storageDir: string,
    private readonly maxSessions: () => number,
    /** called after a session is deleted or pruned (e.g. to remove its checkpoints) */
    private readonly onRemoved?: (id: string) => Promise<void>
  ) {
    this.dir = path.join(storageDir, 'sessions');
    this.indexPath = path.join(this.dir, 'index.json');
  }

  private ensureLoaded(): Promise<void> {
    this.loaded ??= this.loadIndex();
    return this.loaded;
  }

  private async loadIndex(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    try {
      const raw = JSON.parse(await fs.readFile(this.indexPath, 'utf8')) as SessionMeta[];
      for (const m of raw) {
        this.index.set(m.id, m);
      }
    } catch {
      // missing/corrupt index: rebuild from files
      await this.rebuildIndex();
    }
  }

  private async rebuildIndex(): Promise<void> {
    this.index.clear();
    for (const f of await fs.readdir(this.dir)) {
      if (!f.endsWith('.json') || f === 'index.json') {
        continue;
      }
      try {
        const s = JSON.parse(await fs.readFile(path.join(this.dir, f), 'utf8')) as Session;
        if (s.schema === SESSION_SCHEMA_VERSION) {
          this.index.set(s.id, metaOf(s));
        }
      } catch {
        // skip unreadable file
      }
    }
    await this.writeIndex();
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async atomicWrite(file: string, data: string): Promise<void> {
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, data, 'utf8');
    await fs.rename(tmp, file);
  }

  private writeIndex(): Promise<void> {
    return this.atomicWrite(this.indexPath, JSON.stringify([...this.index.values()]));
  }

  private fileOf(id: string): string {
    if (!/^[\w-]+$/.test(id)) {
      throw new Error(`Invalid session id: ${id}`);
    }
    return path.join(this.dir, `${id}.json`);
  }

  async list(workspaceId?: string): Promise<SessionMeta[]> {
    await this.ensureLoaded();
    return [...this.index.values()]
      .filter(m => workspaceId === undefined || m.workspaceId === workspaceId)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async load(id: string): Promise<Session | undefined> {
    await this.ensureLoaded();
    try {
      const s = JSON.parse(await fs.readFile(this.fileOf(id), 'utf8')) as Session;
      return s.schema === SESSION_SCHEMA_VERSION ? s : undefined;
    } catch {
      return undefined;
    }
  }

  create(init: { workspaceId?: string; model?: string }): Session {
    const now = Date.now();
    return {
      schema: SESSION_SCHEMA_VERSION,
      id: newId('s'),
      title: 'New chat',
      createdAt: now,
      updatedAt: now,
      workspaceId: init.workspaceId,
      model: init.model,
      messages: [],
    };
  }

  /** Persist a session. Empty sessions are not written. */
  async save(session: Session): Promise<void> {
    await this.ensureLoaded();
    if (session.messages.length === 0) {
      return;
    }
    if (!session.titled) {
      const firstUser = session.messages.find(m => m.role === 'user');
      if (firstUser) {
        const t = textOf(firstUser).replace(/\s+/g, ' ').trim();
        session.title = t.length > 60 ? t.slice(0, 57) + '…' : t || 'New chat';
      }
    }
    session.updatedAt = Date.now();
    await this.serialize(async () => {
      await this.atomicWrite(this.fileOf(session.id), JSON.stringify(session));
      this.index.set(session.id, metaOf(session));
      await this.prune();
      await this.writeIndex();
    });
  }

  async rename(id: string, title: string): Promise<boolean> {
    const s = await this.load(id);
    if (!s) {
      return false;
    }
    s.title = title.trim() || s.title;
    s.titled = true;
    await this.save(s);
    return true;
  }

  async delete(id: string): Promise<boolean> {
    await this.ensureLoaded();
    if (!this.index.has(id)) {
      return false;
    }
    await this.serialize(async () => {
      this.index.delete(id);
      await fs.rm(this.fileOf(id), { force: true });
      await this.writeIndex();
    });
    await this.onRemoved?.(id).catch(() => undefined);
    return true;
  }

  private async prune(): Promise<void> {
    const max = this.maxSessions();
    if (max <= 0 || this.index.size <= max) {
      return;
    }
    const sorted = [...this.index.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    for (const m of sorted.slice(max)) {
      this.index.delete(m.id);
      await fs.rm(this.fileOf(m.id), { force: true });
      await this.onRemoved?.(m.id).catch(() => undefined);
    }
  }
}
