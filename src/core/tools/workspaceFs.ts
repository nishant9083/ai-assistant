import * as fs from 'fs/promises';
import * as path from 'path';
import type { Host } from '../host';

export interface WorkspaceFs {
  /** undefined when the file does not exist */
  read(abs: string): Promise<string | undefined>;
  write(abs: string, content: string): Promise<void>;
  remove(abs: string): Promise<void>;
}

/** Uses host editor integration when available, plain fs otherwise. */
export function createWorkspaceFs(host: Host): WorkspaceFs {
  return {
    async read(abs) {
      if (host.readText) {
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
      if (host.writeText) {
        return host.writeText(abs, content);
      }
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content, 'utf8');
    },
    async remove(abs) {
      if (host.deleteFile) {
        return host.deleteFile(abs);
      }
      await fs.rm(abs, { force: true });
    },
  };
}
