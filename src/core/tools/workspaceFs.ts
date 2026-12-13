import * as fs from 'fs/promises';
import * as path from 'path';
import type { Host } from '../host';
import { isInside } from './fsutil';

export interface WorkspaceFs {
  /** undefined when the file does not exist */
  read(abs: string): Promise<string | undefined>;
  write(abs: string, content: string): Promise<void>;
  remove(abs: string): Promise<void>;
}

/**
 * Uses host editor integration when available, plain fs otherwise.
 * Files under `plainDir` (the agent's scratch folder) always use plain fs, so they never open in the editor.
 */
export function createWorkspaceFs(host: Host, plainDir?: string): WorkspaceFs {
  const plain = (abs: string) => !!plainDir && isInside(plainDir, abs);
  return {
    async read(abs) {
      if (host.readText && !plain(abs)) {
        return host.readText(abs);
      }
      try {
        return await fs.readFile(abs, 'utf8');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
          return undefined;
        }
        throw e;
      }
    },
    async write(abs, content) {
      if (host.writeText && !plain(abs)) {
        return host.writeText(abs, content);
      }
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content, 'utf8');
    },
    async remove(abs) {
      if (host.deleteFile && !plain(abs)) {
        return host.deleteFile(abs);
      }
      await fs.rm(abs, { force: true });
    },
  };
}
