/**
 * The agent's scratch folder: one private directory per chat, outside the user's project, for throwaway
 * scripts, notes, test data and generated images. Deleted together with the chat.
 */
import * as fs from 'fs/promises';
import * as path from 'path';

/** Environment variable that points run_command at the scratch folder; also accepted as a path prefix by tools. */
export const SCRATCH_VAR = 'CODEPILOT_SCRATCH';
/** Environment variable with the workspace root, so scripts run from the scratch folder can reach project files. */
export const WORKSPACE_VAR = 'CODEPILOT_WORKSPACE';

export function scratchRoot(storageDir: string): string {
  return path.join(storageDir, 'scratch');
}

/** Scratch folder of one chat (not created until used). */
export function scratchDirFor(storageDir: string, sessionId: string): string {
  return path.join(scratchRoot(storageDir), sessionId.replace(/[^\w.-]/g, '_'));
}

export async function ensureScratch(dir: string): Promise<string> {
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

export async function removeScratch(storageDir: string, sessionId: string): Promise<void> {
  await fs.rm(scratchDirFor(storageDir, sessionId), { recursive: true, force: true }).catch(() => undefined);
}

/**
 * Delete scratch folders of chats that no longer exist. Returns how many were removed.
 * Folders changed within `minAgeMs` are kept: a new chat in another window may not be saved yet.
 */
export async function pruneScratch(storageDir: string, keep: Iterable<string>, minAgeMs = 24 * 60 * 60 * 1000): Promise<number> {
  const wanted = new Set([...keep].map(id => path.basename(scratchDirFor(storageDir, id))));
  let names: string[];
  try {
    names = await fs.readdir(scratchRoot(storageDir));
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    const dir = path.join(scratchRoot(storageDir), name);
    const mtime = (await fs.stat(dir).catch(() => undefined))?.mtimeMs ?? 0;
    if (!wanted.has(name) && Date.now() - mtime >= minAgeMs) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      removed++;
    }
  }
  return removed;
}
