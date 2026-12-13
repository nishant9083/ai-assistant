import * as fs from 'fs/promises';
import * as os from 'os';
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

/** `abs` is `dir` itself or inside it. */
export function isInside(dir: string, abs: string): boolean {
  const rel = path.relative(dir, abs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** "$CODEPILOT_SCRATCH/x", "${CODEPILOT_SCRATCH}/x", "%CODEPILOT_SCRATCH%\x", "$env:CODEPILOT_SCRATCH/x" */
const SCRATCH_PREFIX = /^(?:\$\{?CODEPILOT_SCRATCH\}?|%CODEPILOT_SCRATCH%|\$env:CODEPILOT_SCRATCH)(?=[\\/]|$)/i;
/** the same spellings of $CODEPILOT_WORKSPACE (the workspace root, as commands see it) */
const WORKSPACE_PREFIX = /^(?:\$\{?CODEPILOT_WORKSPACE\}?|%CODEPILOT_WORKSPACE%|\$env:CODEPILOT_WORKSPACE)(?=[\\/]|$)/i;
/** the home folder: "~", "$HOME", "${HOME}", "%USERPROFILE%", "$env:USERPROFILE", "$env:HOME" */
const HOME_PREFIX = /^(?:~|\$\{?HOME\}?|%USERPROFILE%|\$env:(?:USERPROFILE|HOME))(?=[\\/]|$)/i;

/**
 * The rest of a path after one of the prefixes above, with "/" separators. "%USERPROFILE%\x" and "$env:…\x" are
 * Windows spellings whose backslashes are separators, also when the agent runs on macOS or Linux.
 */
function afterPrefix(input: string, prefix: RegExp): string {
  return input.replace(prefix, '').replace(/\\/g, '/');
}

export interface ToolPath {
  abs: string;
  /** the path is in the agent's scratch folder, not the workspace */
  scratch: boolean;
  /** the path is in CodePilot's user folder (~/.codepilot), not the workspace */
  user?: boolean;
}

/**
 * Resolve a path a model passed to a tool: relative paths are in the workspace; the scratch folder is reached with
 * the `$CODEPILOT_SCRATCH/` prefix or its absolute path; CodePilot's user folder (`userDir`, ~/.codepilot) with
 * `~/.codepilot/…` or its absolute path. Anything else outside the workspace is refused.
 */
export function resolveToolPath(
  root: string | undefined,
  scratchDir: string | undefined,
  p: string | undefined,
  userDir?: string
): ToolPath {
  const original = (p ?? '.').trim() || '.';
  let input = original;
  let fromHome = false;
  if (HOME_PREFIX.test(input)) {
    // never a folder named "~" in the workspace: models mean their home folder
    input = (userDir ? path.dirname(userDir) : os.homedir()) + afterPrefix(input, HOME_PREFIX);
    fromHome = true;
  }
  if (WORKSPACE_PREFIX.test(input)) {
    // a model that saw the variable in a command may use it in a path too: it is the workspace root
    input = '.' + afterPrefix(input, WORKSPACE_PREFIX);
  }
  if (SCRATCH_PREFIX.test(input)) {
    if (!scratchDir) {
      throw new PathError('There is no scratch folder here. Use a path relative to the workspace root.');
    }
    const abs = path.resolve(scratchDir, '.' + afterPrefix(input, SCRATCH_PREFIX));
    if (!isInside(scratchDir, abs)) {
      throw new PathError(`Path "${input}" leaves the scratch folder.`);
    }
    return { abs, scratch: true };
  }
  const native = fromPosixDrivePath(input);
  if (path.isAbsolute(native)) {
    const abs = path.resolve(native);
    if (scratchDir && isInside(scratchDir, abs)) {
      return { abs, scratch: true };
    }
    if (userDir && isInside(userDir, abs) && !(root && isInside(root, abs))) {
      return { abs, scratch: false, user: true };
    }
  }
  const alternatives = [
    scratchDir ? '$CODEPILOT_SCRATCH/… for your scratch folder' : '',
    userDir ? '~/.codepilot/… for your CodePilot user folder' : '',
  ].filter(Boolean);
  if (!root) {
    throw new PathError(
      alternatives.length ? `No workspace folder is open; use ${alternatives.join(', or ')}.` : 'No workspace folder is open.'
    );
  }
  const abs = path.resolve(root, native);
  if (!isInside(root, abs)) {
    const where = fromHome ? `"${original}" is in your home folder, outside the workspace` : `Path "${original}" is outside the workspace`;
    throw new PathError(
      `${where}. Use a path relative to the workspace root${alternatives.length ? `, or ${alternatives.join(', or ')}` : ''}.`
    );
  }
  return { abs, scratch: false };
}

/** How a path is shown to the model: relative to the workspace, "$CODEPILOT_SCRATCH/…" or "~/.codepilot/…". */
export function displayPath(root: string | undefined, scratchDir: string | undefined, abs: string, userDir?: string): string {
  if (scratchDir && isInside(scratchDir, abs)) {
    const rel = toPosix(path.relative(scratchDir, abs));
    return rel ? `$CODEPILOT_SCRATCH/${rel}` : '$CODEPILOT_SCRATCH';
  }
  if (userDir && isInside(userDir, abs) && !(root && isInside(root, abs))) {
    const rel = toPosix(path.relative(userDir, abs));
    return `~/${path.basename(userDir)}${rel ? `/${rel}` : ''}`;
  }
  return root ? toPosix(path.relative(root, abs)) || '.' : toPosix(abs);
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
