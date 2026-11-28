import * as fs from 'fs/promises';
import * as path from 'path';

/** Convert a glob (gitignore-style subset: **, *, ?, {a,b}, [abc]) to a RegExp over '/'-separated paths. */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  let i = 0;
  let inGroup = false;
  while (i < glob.length) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        // '**/' matches zero or more directories
        if (glob[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 3;
        } else {
          re += '.*';
          i += 2;
        }
        continue;
      }
      re += '[^/]*';
    } else if (c === '?') {
      re += '[^/]';
    } else if (c === '{') {
      inGroup = true;
      re += '(?:';
    } else if (c === '}' && inGroup) {
      inGroup = false;
      re += ')';
    } else if (c === ',' && inGroup) {
      re += '|';
    } else if (c === '[') {
      const end = glob.indexOf(']', i);
      if (end > i) {
        re +=
          '[' +
          glob
            .slice(i + 1, end)
            .replace(/^!/, '^')
            .replace(/\\/g, '\\\\') +
          ']';
        i = end;
      } else {
        re += '\\[';
      }
    } else if ('\\^$.|+()'.includes(c)) {
      re += '\\' + c;
    } else {
      re += c;
    }
    i++;
  }
  return new RegExp('^' + re + '$', process.platform === 'win32' ? 'i' : '');
}

interface IgnoreRule {
  re: RegExp;
  negate: boolean;
  dirOnly: boolean;
}

/** Minimal .gitignore implementation (root-level file + built-in defaults). */
export class IgnoreMatcher {
  private rules: IgnoreRule[] = [];

  constructor(patterns: string[]) {
    for (let raw of patterns) {
      raw = raw.trim();
      if (!raw || raw.startsWith('#')) {
        continue;
      }
      let negate = false;
      if (raw.startsWith('!')) {
        negate = true;
        raw = raw.slice(1);
      }
      let dirOnly = false;
      if (raw.endsWith('/')) {
        dirOnly = true;
        raw = raw.slice(0, -1);
      }
      // patterns without a slash (other than trailing) match at any depth
      const anchored = raw.includes('/');
      raw = raw.replace(/^\//, '');
      const glob = anchored ? raw : `**/${raw}`;
      this.rules.push({ re: globToRegExp(glob), negate, dirOnly });
    }
  }

  /** @param rel workspace-relative path with '/' separators */
  ignores(rel: string, isDir: boolean): boolean {
    let ignored = false;
    for (const r of this.rules) {
      if (r.dirOnly && !isDir) {
        continue;
      }
      if (r.re.test(rel)) {
        ignored = !r.negate;
      }
    }
    return ignored;
  }
}

export const DEFAULT_IGNORES = [
  '.git/',
  'node_modules/',
  'dist/',
  'out/',
  'build/',
  'coverage/',
  '.next/',
  '.nuxt/',
  'target/',
  '__pycache__/',
  '.venv/',
  'venv/',
  '.mypy_cache/',
  '.pytest_cache/',
  '.gradle/',
  '.idea/',
  '.vscode-test/',
  '*.min.js',
  '*.map',
  '*.lock',
  'package-lock.json',
];

export async function loadIgnore(root: string, extra: string[] = []): Promise<IgnoreMatcher> {
  let gitignore: string[] = [];
  try {
    gitignore = (await fs.readFile(path.join(root, '.gitignore'), 'utf8')).split(/\r?\n/);
  } catch {
    // none
  }
  return new IgnoreMatcher([...DEFAULT_IGNORES, ...extra, ...gitignore]);
}

export function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

export class PathError extends Error {}

/**
 * Resolve a user/model supplied path against the workspace root and make sure it
 * stays inside it.
 */
/**
 * On Windows, models working with Git Bash / MSYS / Cygwin / WSL often write drive paths
 * POSIX-style: /c/Users/…, /cygdrive/c/…, /mnt/c/…. Convert those to C:\Users\….
 */
export function fromPosixDrivePath(p: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') {
    return p;
  }
  const m = /^\/(?:cygdrive\/|mnt\/)?([a-zA-Z])(?:\/(.*))?$/.exec(p);
  return m ? `${m[1].toUpperCase()}:\\${(m[2] ?? '').replace(/\//g, '\\')}` : p;
}

export function resolveInWorkspace(root: string | undefined, p: string | undefined): string {
  if (!root) {
    throw new PathError('No workspace folder is open.');
  }
  const input = (p ?? '.').trim() || '.';
  const abs = path.resolve(root, fromPosixDrivePath(input));
  const rel = path.relative(root, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new PathError(`Path "${input}" is outside the workspace. Use a path relative to the workspace root.`);
  }
  return abs;
}

export interface WalkEntry {
  abs: string;
  rel: string; // posix, relative to root
  isDir: boolean;
}

/** Breadth-first walk honoring ignores. Stops after `limit` entries. */
export async function walk(
  root: string,
  start: string,
  opts: { ignore: IgnoreMatcher; limit: number; maxDepth?: number; signal?: AbortSignal; filesOnly?: boolean }
): Promise<{ entries: WalkEntry[]; truncated: boolean }> {
  const entries: WalkEntry[] = [];
  const queue: { dir: string; depth: number }[] = [{ dir: start, depth: 0 }];
  while (queue.length) {
    if (opts.signal?.aborted) {
      break;
    }
    const { dir, depth } = queue.shift()!;
    let items: import('fs').Dirent[];
    try {
      items = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const it of items) {
      const abs = path.join(dir, it.name);
      const rel = toPosix(path.relative(root, abs));
      const isDir = it.isDirectory();
      if (opts.ignore.ignores(rel, isDir)) {
        continue;
      }
      if (!opts.filesOnly || !isDir) {
        entries.push({ abs, rel, isDir });
        if (entries.length >= opts.limit) {
          return { entries, truncated: true };
        }
      }
      if (isDir && (opts.maxDepth === undefined || depth + 1 < opts.maxDepth)) {
        queue.push({ dir: abs, depth: depth + 1 });
      }
    }
  }
  return { entries, truncated: false };
}

export function looksBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}
