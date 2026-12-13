/**
 * Which files the workspace index covers: text files in the workspace that aren't ignored
 * (.gitignore, files.exclude, ai-assistant.index.exclude, the usual build and dependency folders),
 * not too big, and not generated (lockfiles, minified code, source maps, snapshots).
 */
import * as fs from 'fs/promises';
import { IgnoreMatcher, loadIgnore, walk } from '../tools/fsutil';

/** Files skipped by name in addition to the tools' default ignores. */
export const INDEX_IGNORES = [
  '*.min.css',
  '*.min.mjs',
  '*.bundle.js',
  '*.snap',
  '*.lock',
  'yarn.lock',
  'pnpm-lock.yaml',
  'go.sum',
  'Cargo.lock',
  'poetry.lock',
  'composer.lock',
  'Gemfile.lock',
  'Pipfile.lock',
  '*.lockb',
  '*.ipynb',
  '.DS_Store',
];

/** Extensions that are never text worth indexing. */
const BINARY_EXT =
  /\.(png|jpe?g|gif|webp|ico|bmp|tiff?|psd|avif|heic|svg|pdf|docx?|xlsx?|pptx?|odt|zip|gz|tgz|bz2|xz|7z|rar|jar|war|ear|exe|dll|so|dylib|bin|o|a|lib|obj|class|pyc|pyo|wasm|woff2?|ttf|otf|eot|mp3|mp4|m4a|mov|avi|mkv|wav|flac|ogg|webm|sqlite3?|db|vsix|node|pdb|dat|pak|iso|dmg|msi|deb|rpm|apk|ipa|parquet|onnx|pt|pth|ckpt|safetensors|gguf)$/i;

export const DEFAULT_MAX_FILE_BYTES = 512 * 1024;
/** Above this many files, the user is asked before indexing. */
export const LARGE_WORKSPACE_FILES = 20_000;
/** Never more than this many files. */
export const MAX_INDEX_FILES = 200_000;

export interface IndexFile {
  abs: string;
  /** posix, relative to the root */
  rel: string;
  size: number;
  mtimeMs: number;
}

export interface FileSelection {
  /** ignore globs from the host (files.exclude) */
  extraIgnores: string[];
  /** ai-assistant.index.exclude */
  exclude: string[];
  maxFileBytes: number;
}

export async function indexIgnore(root: string, sel: FileSelection): Promise<IgnoreMatcher> {
  return loadIgnore(root, [...INDEX_IGNORES, ...sel.extraIgnores, ...sel.exclude]);
}

/** The files to index, with size and modification time. */
export async function listIndexFiles(
  root: string,
  sel: FileSelection,
  signal?: AbortSignal
): Promise<{ files: IndexFile[]; truncated: boolean }> {
  const ignore = await indexIgnore(root, sel);
  const { entries, truncated } = await walk(root, root, { ignore, limit: MAX_INDEX_FILES, filesOnly: true, signal });
  const candidates = entries.filter(e => !e.isDir && !BINARY_EXT.test(e.rel));
  const files: IndexFile[] = [];
  // stat in small parallel groups
  for (let i = 0; i < candidates.length; i += 64) {
    const group = await Promise.all(
      candidates.slice(i, i + 64).map(async e => {
        const st = await fs.stat(e.abs).catch(() => undefined);
        return st && st.isFile() && st.size > 0 && st.size <= sel.maxFileBytes
          ? { abs: e.abs, rel: e.rel, size: st.size, mtimeMs: st.mtimeMs }
          : undefined;
      })
    );
    files.push(...group.filter((f): f is IndexFile => !!f));
  }
  return { files, truncated };
}

/** Whether a path (posix, relative to the root) would be indexed by name; content is checked separately. */
export function indexableName(rel: string, ignore: IgnoreMatcher): boolean {
  return !BINARY_EXT.test(rel) && !ignore.ignores(rel, false);
}

/** Text worth indexing: not binary, not minified or generated in one long line. */
export function indexableText(text: string): boolean {
  if (text.slice(0, 8000).includes('\u0000')) {
    return false;
  }
  const lines = text.split('\n');
  const longest = lines.reduce((m, l) => Math.max(m, l.length), 0);
  const average = text.length / lines.length;
  return !(average > 300 || (longest > 5000 && lines.length < 20));
}
