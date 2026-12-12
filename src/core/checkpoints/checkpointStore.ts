import * as fs from 'fs/promises';
import * as path from 'path';
import type { WorkspaceFs } from '../tools/workspaceFs';
import { displayPath } from '../tools/fsutil';
import { userConfigDir } from '../customization/locations';

interface StoredCheckpoint {
  turnId: string;
  createdAt: number;
  files: { abs: string; rel: string; original: string | null }[];
}

/**
 * Stores the original content of files before a turn modified them, so the turn can be undone.
 * `original: null` means the file did not exist (undo deletes it).
 */
export class CheckpointStore {
  private readonly dir: string;

  constructor(
    storageDir: string,
    private readonly userDir = userConfigDir()
  ) {
    this.dir = path.join(storageDir, 'checkpoints');
  }

  private file(sessionId: string, turnId: string): string {
    if (!/^[\w-]+$/.test(sessionId) || !/^[\w-]+$/.test(turnId)) {
      throw new Error('invalid checkpoint id');
    }
    return path.join(this.dir, sessionId, `${turnId}.json`);
  }

  async save(sessionId: string, turnId: string, root: string | undefined, originals: Map<string, string | null>): Promise<string[]> {
    const files = [...originals.entries()].map(([abs, original]) => ({
      abs,
      // workspace-relative; ~/.codepilot/… for the user's skills and agents
      rel: root ? displayPath(root, undefined, abs, this.userDir) : abs,
      original,
    }));
    const data: StoredCheckpoint = { turnId, createdAt: Date.now(), files };
    const f = this.file(sessionId, turnId);
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.writeFile(f, JSON.stringify(data), 'utf8');
    return files.map(x => x.rel);
  }

  /** Restore files to their state before the turn. Returns the restored relative paths. */
  async restore(sessionId: string, turnId: string, wfs: WorkspaceFs): Promise<string[]> {
    const data = JSON.parse(await fs.readFile(this.file(sessionId, turnId), 'utf8')) as StoredCheckpoint;
    for (const f of data.files) {
      if (f.original === null) {
        await wfs.remove(f.abs);
      } else {
        await wfs.write(f.abs, f.original);
      }
    }
    return data.files.map(f => f.rel);
  }

  async deleteSession(sessionId: string): Promise<void> {
    if (/^[\w-]+$/.test(sessionId)) {
      await fs.rm(path.join(this.dir, sessionId), { recursive: true, force: true });
    }
  }
}
