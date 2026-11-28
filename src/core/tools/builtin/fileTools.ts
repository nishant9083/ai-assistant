import * as fs from 'fs/promises';
import * as path from 'path';
import { globToRegExp, loadIgnore, looksBinary, resolveInWorkspace, toPosix, walk } from '../fsutil';
import { Tool, ToolContext, ToolError, ToolResult, truncate } from '../types';
import { formatBytes, IMAGE_FORMATS, MAX_IMAGE_BYTES, sniffImage, UNSUPPORTED_IMAGE_EXT } from '../../util/images';

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_LINES = 400;

async function ignoreFor(ctx: ToolContext) {
  return loadIgnore(ctx.workspaceRoot!, ctx.host.extraIgnores?.() ?? []);
}

function rel(ctx: ToolContext, abs: string): string {
  return toPosix(path.relative(ctx.workspaceRoot!, abs)) || '.';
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

interface ReadArgs {
  path: string;
  start_line?: number;
  end_line?: number;
}

export const readFileTool: Tool<ReadArgs> = {
  name: 'read_file',
  description:
    'Read a text file from the workspace. Returns numbered lines. For large files, read a range with start_line/end_line (1-based, inclusive). Also opens images (PNG, JPEG, WebP, GIF) such as screenshots, diagrams and UI mockups so you can look at them, if the current model can see images.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path relative to the workspace root' },
      start_line: { type: 'integer', description: 'First line to read (1-based). Optional.' },
      end_line: { type: 'integer', description: 'Last line to read (inclusive). Optional.' },
    },
    required: ['path'],
  },
  risk: 'read',
  modes: ['ask', 'plan', 'agent'],
  ruleKind: 'path',
  ruleTarget: a => a.path,
  summarize: a => `Read ${a.path}${a.start_line ? ` (lines ${a.start_line}-${a.end_line ?? 'end'})` : ''}`,
  async execute(a, ctx) {
    const abs = resolveInWorkspace(ctx.workspaceRoot, a.path);
    let stat;
    try {
      stat = await fs.stat(abs);
    } catch {
      throw new ToolError(`File not found: ${a.path}. Use list_dir or glob to find the right path.`);
    }
    if (stat.isDirectory()) {
      throw new ToolError(`${a.path} is a directory. Use list_dir instead.`);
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
    if (stat.size > MAX_FILE_BYTES && !a.start_line) {
      throw new ToolError(`${a.path} is ${Math.round(stat.size / 1024)} KB; read it in ranges using start_line/end_line.`);
    }
    const buf = await fs.readFile(abs);
    if (looksBinary(buf)) {
      throw new ToolError(`${a.path} looks like a binary file.`);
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
      path: { type: 'string', description: 'Directory relative to the workspace root. Default: root.' },
      depth: { type: 'integer', description: 'How many levels to descend (1-4). Default 2.' },
    },
  },
  risk: 'read',
  modes: ['ask', 'plan', 'agent'],
  ruleKind: 'path',
  ruleTarget: a => a.path || '.',
  summarize: a => `Listed ${a.path || '.'}`,
  async execute(a, ctx) {
    const abs = resolveInWorkspace(ctx.workspaceRoot, a.path);
    const st = await fs.stat(abs).catch(() => undefined);
    if (!st?.isDirectory()) {
      throw new ToolError(`Not a directory: ${a.path ?? '.'}`);
    }
    const depth = Math.min(4, Math.max(1, a.depth ?? 2));
    const { entries, truncated } = await walk(ctx.workspaceRoot!, abs, {
      ignore: await ignoreFor(ctx),
      limit: 500,
      maxDepth: depth,
      signal: ctx.signal,
    });
    const base = rel(ctx, abs);
    const lines = entries
      .map(e => (base === '.' ? e.rel : e.rel.slice(base.length + 1)) + (e.isDir ? '/' : ''))
      .sort((x, y) => x.localeCompare(y));
    let out = `${base}/\n` + lines.map(l => '  ' + l).join('\n');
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
    const abs = resolveInWorkspace(ctx.workspaceRoot, a.path);
    const base = rel(ctx, abs);
    const pattern = a.pattern.replace(/^\.\//, '');
    const re = globToRegExp(pattern.includes('/') ? pattern : `**/${pattern}`);
    const { entries } = await walk(ctx.workspaceRoot!, abs, {
      ignore: await ignoreFor(ctx),
      limit: 20000,
      filesOnly: true,
      signal: ctx.signal,
    });
    const matches = entries.map(e => e.rel).filter(r => re.test(base === '.' ? r : r.slice(base.length + 1)));
    const LIMIT = 200;
    let out = matches.slice(0, LIMIT).join('\n') || 'No files matched.';
    if (matches.length > LIMIT) {
      out += `\n… and ${matches.length - LIMIT} more. Use a more specific pattern.`;
    }
    return { content: truncate(`${matches.length} file(s)\n${out}`, ctx.maxResultChars) };
  },
};
