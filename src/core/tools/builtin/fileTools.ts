import * as fs from 'fs/promises';
import * as path from 'path';
import { globToRegExp, loadIgnore, looksBinary, toPosix, walk } from '../fsutil';
import { baseDir, shownPath, toolPath } from '../paths';
import { Tool, ToolContext, ToolError, ToolResult, truncate } from '../types';
import { formatBytes, IMAGE_FORMATS, MAX_IMAGE_BYTES, sniffImage, UNSUPPORTED_IMAGE_EXT } from '../../util/images';
import { describeBinary, fileTypeOf } from '../../documents/fileType';
import { DocumentError, MAX_PAGES_PER_READ, MAX_PDF_BYTES, readPdf } from '../../documents/pdf';

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_LINES = 400;

/** .gitignore and editor excludes in the workspace; only the built-in ignores in the scratch folder */
async function ignoreFor(ctx: ToolContext, root: string) {
  return loadIgnore(root, root === ctx.workspaceRoot ? (ctx.host.extraIgnores?.() ?? []) : []);
}

function rel(ctx: ToolContext, abs: string): string {
  return shownPath(ctx, abs);
}

/** path of `abs` relative to the listing root, "." for the root itself */
function relTo(root: string, abs: string): string {
  return toPosix(path.relative(root, abs)) || '.';
}

// ------------------------------------------------------------------ read_file

/** If the file is an image, return it for the model to look at (or explain why it can't). */
async function readImageIfAny(abs: string, shown: string, size: number, ctx: ToolContext): Promise<ToolResult | undefined> {
  const head = Buffer.alloc(16);
  const fh = await fs.open(abs, 'r');
  try {
    await fh.read(head, 0, head.length, 0);
  } finally {
    await fh.close();
  }
  const mimeType = sniffImage(head);
  if (!mimeType) {
    return undefined;
  }
  if (!ctx.vision) {
    throw new ToolError(
      `${shown} is an image, but the current model cannot see images. Tell the user: to let you look at it, they can switch to a vision model (marked with an eye in the model picker), or mark this model as vision-capable with the ai-assistant.models.overrides setting if it is.`
    );
  }
  if (size > MAX_IMAGE_BYTES) {
    throw new ToolError(
      `${shown} is ${formatBytes(size)}; images up to ${formatBytes(MAX_IMAGE_BYTES)} can be viewed. Make a smaller copy (for example: magick "${shown}" -resize 1600x1600 smaller.png) and read that instead.`
    );
  }
  const data = (await fs.readFile(abs)).toString('base64');
  return {
    content: `${rel(ctx, abs)}: ${mimeType.replace('image/', '').toUpperCase()} image, ${formatBytes(size)}. The image is attached below.`,
    images: [{ type: 'image', mimeType, data }],
  };
}

/** A PDF: metadata, page text and (for vision models) page images. */
async function readPdfFile(abs: string, size: number, pages: string | undefined, ctx: ToolContext): Promise<ToolResult> {
  const shown = rel(ctx, abs);
  if (size > MAX_PDF_BYTES) {
    throw new ToolError(`${shown} is ${formatBytes(size)}; PDFs up to ${formatBytes(MAX_PDF_BYTES)} can be read.`);
  }
  try {
    const r = await readPdf(await fs.readFile(abs), {
      pages,
      maxChars: Math.max(2000, ctx.maxResultChars - 1500),
      vision: ctx.vision,
      shownPath: shown,
      size,
    });
    return { content: r.text, images: r.images.length ? r.images : undefined };
  } catch (err) {
    if (err instanceof DocumentError) {
      throw new ToolError(err.message);
    }
    throw err;
  }
}

interface ReadArgs {
  path: string;
  start_line?: number;
  end_line?: number;
  pages?: string;
}

export const readFileTool: Tool<ReadArgs> = {
  name: 'read_file',
  description:
    'Read a text file from the workspace. Returns numbered lines. For large files, read a range with start_line/end_line (1-based, inclusive). Also opens images (PNG, JPEG, WebP, GIF) such as screenshots, diagrams and UI mockups so you can look at them, if the current model can see images. PDFs: returns the metadata and the text of the first pages, or of the pages you ask for with `pages` (e.g. "6-10"); with a model that can see images, scanned pages and figures come as images. Other binary files: returns what kind of file it is.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path relative to the workspace root, or $CODEPILOT_SCRATCH/… for your scratch folder' },
      start_line: { type: 'integer', description: 'First line to read (1-based). Optional.' },
      end_line: { type: 'integer', description: 'Last line to read (inclusive). Optional.' },
      pages: {
        type: 'string',
        description: `PDF only: pages to read, e.g. "3", "6-10" or "1,4-6" (at most ${MAX_PAGES_PER_READ}). Default: the first pages that fit.`,
      },
    },
    required: ['path'],
  },
  risk: 'read',
  modes: ['ask', 'plan', 'agent'],
  ruleKind: 'path',
  ruleTarget: a => a.path,
  summarize: a =>
    `Read ${a.path}${a.pages ? ` (pages ${a.pages})` : a.start_line ? ` (lines ${a.start_line}-${a.end_line ?? 'end'})` : ''}`,
  async execute(a, ctx) {
    const { abs } = toolPath(ctx, a.path);
    let stat;
    try {
      stat = await fs.stat(abs);
    } catch {
      throw new ToolError(`File not found: ${a.path}. Use list_dir or glob to find the right path.`);
    }
    if (stat.isDirectory()) {
      throw new ToolError(`${a.path} is a directory. Use list_dir instead.`);
    }
    const type = await fileTypeOf(abs);
    if (type.kind === 'pdf') {
      return readPdfFile(abs, stat.size, a.pages, ctx);
    }
    if (a.pages) {
      throw new ToolError(`pages only applies to PDFs; ${a.path} is a ${type.description}. Use start_line/end_line for text files.`);
    }
    const image = await readImageIfAny(abs, a.path, stat.size, ctx);
    if (image) {
      return image;
    }
    if (UNSUPPORTED_IMAGE_EXT.test(abs)) {
      throw new ToolError(
        `${a.path} is an image in a format models can't read (they take ${IMAGE_FORMATS}). Convert it to PNG first (for example with ImageMagick: magick "${a.path}" out.png), then read the PNG.`
      );
    }
    if (type.kind === 'binary') {
      return { content: describeBinary(rel(ctx, abs), stat.size, type) };
    }
    if (stat.size > MAX_FILE_BYTES && !a.start_line) {
      throw new ToolError(`${a.path} is ${Math.round(stat.size / 1024)} KB; read it in ranges using start_line/end_line.`);
    }
    const buf = await fs.readFile(abs);
    if (looksBinary(buf)) {
      return { content: describeBinary(rel(ctx, abs), stat.size, { kind: 'binary', description: 'binary file' }) };
    }
    // prefer the editor's (possibly unsaved) content
    const text = (await ctx.fs.read(abs)) ?? buf.toString('utf8');
    const lines = text.split(/\r?\n/);
    const total = lines.length;
    const start = Math.max(1, a.start_line ?? 1);
    const end = Math.min(total, a.end_line ?? (a.start_line ? total : Math.min(total, DEFAULT_LINES)));
    if (start > total) {
      throw new ToolError(`${a.path} has only ${total} lines.`);
    }
    const width = String(end).length;
    const body = lines
      .slice(start - 1, end)
      .map((l, i) => `${String(start + i).padStart(width)}\t${l}`)
      .join('\n');
    let header = `${rel(ctx, abs)} (${total} lines)`;
    if (start !== 1 || end !== total) {
      header += ` — showing lines ${start}-${end}`;
      if (end < total) {
        header += `. Use start_line=${end + 1} to continue.`;
      }
    }
    return { content: truncate(`${header}\n${body}`, ctx.maxResultChars) };
  },
};

// ------------------------------------------------------------------ list_dir

interface ListArgs {
  path?: string;
  depth?: number;
}

export const listDirTool: Tool<ListArgs> = {
  name: 'list_dir',
  description: 'List files and folders in a workspace directory (ignored files such as node_modules are skipped). Folders end with "/".',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'Directory relative to the workspace root, or $CODEPILOT_SCRATCH for your scratch folder. Default: root.',
      },
      depth: { type: 'integer', description: 'How many levels to descend (1-4). Default 2.' },
    },
  },
  risk: 'read',
  modes: ['ask', 'plan', 'agent'],
  ruleKind: 'path',
  ruleTarget: a => a.path || '.',
  summarize: a => `Listed ${a.path || '.'}`,
  async execute(a, ctx) {
    const target = toolPath(ctx, a.path);
    const abs = target.abs;
    const root = baseDir(ctx, target);
    const st = await fs.stat(abs).catch(() => undefined);
    if (!st?.isDirectory()) {
      throw new ToolError(target.scratch && abs === root ? 'The scratch folder is empty.' : `Not a directory: ${a.path ?? '.'}`);
    }
    const depth = Math.min(4, Math.max(1, a.depth ?? 2));
    const { entries, truncated } = await walk(root, abs, {
      ignore: await ignoreFor(ctx, root),
      limit: 500,
      maxDepth: depth,
      signal: ctx.signal,
    });
    const base = relTo(root, abs);
    const lines = entries
      .map(e => (base === '.' ? e.rel : e.rel.slice(base.length + 1)) + (e.isDir ? '/' : ''))
      .sort((x, y) => x.localeCompare(y));
    let out = `${rel(ctx, abs)}/\n` + lines.map(l => '  ' + l).join('\n');
    if (lines.length === 0) {
      out += '  (empty)';
    }
    if (truncated) {
      out += '\n… (listing truncated, narrow the path)';
    }
    return { content: truncate(out, ctx.maxResultChars) };
  },
};

// ------------------------------------------------------------------ glob

interface GlobArgs {
  pattern: string;
  path?: string;
}

export const globTool: Tool<GlobArgs> = {
  name: 'glob',
  description:
    'Find files by name pattern, e.g. "**/*.test.ts" or "src/**/config*.json". A pattern without "/" matches file names at any depth.',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Glob pattern' },
      path: { type: 'string', description: 'Directory to search in. Default: workspace root.' },
    },
    required: ['pattern'],
  },
  risk: 'read',
  modes: ['ask', 'plan', 'agent'],
  ruleKind: 'path',
  ruleTarget: a => a.path || '.',
  summarize: a => `Find files ${a.pattern}${a.path ? ` in ${a.path}` : ''}`,
  async execute(a, ctx) {
    const target = toolPath(ctx, a.path);
    const abs = target.abs;
    const root = baseDir(ctx, target);
    const base = relTo(root, abs);
    const pattern = a.pattern.replace(/^\.\//, '');
    const re = globToRegExp(pattern.includes('/') ? pattern : `**/${pattern}`);
    const { entries } = await walk(root, abs, {
      ignore: await ignoreFor(ctx, root),
      limit: 20000,
      filesOnly: true,
      signal: ctx.signal,
    });
    const matches = entries
      .filter(e => re.test(base === '.' ? e.rel : e.rel.slice(base.length + 1)))
      .map(e => (target.scratch || target.user ? rel(ctx, e.abs) : e.rel));
    const LIMIT = 200;
    let out = matches.slice(0, LIMIT).join('\n') || 'No files matched.';
    if (matches.length > LIMIT) {
      out += `\n… and ${matches.length - LIMIT} more. Use a more specific pattern.`;
    }
    return { content: truncate(`${matches.length} file(s)\n${out}`, ctx.maxResultChars) };
  },
};
