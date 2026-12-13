import * as fs from 'fs/promises';
import type { ApprovalPreview } from '../../protocol/permissions';
import { unifiedDiff } from '../../util/diff';
import { shownPath, toolPath } from '../paths';
import { Tool, ToolContext, ToolError, truncate } from '../types';

const EDIT_RULES = { rules: ['edit_file', 'write_file'], label: 'all file edits' };

function relOf(ctx: ToolContext, abs: string): string {
  return shownPath(ctx, abs);
}

function detectEol(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

interface PlannedChange {
  abs: string;
  rel: string;
  before: string | undefined;
  after: string;
}

function previewOf(p: PlannedChange): ApprovalPreview {
  const d = unifiedDiff(p.before ?? '', p.after, p.rel);
  return {
    kind: 'diff',
    path: p.rel,
    diff: d.diff,
    isNew: p.before === undefined,
    added: d.added,
    removed: d.removed,
    proposed: p.after.length <= 300_000 ? p.after : undefined,
  };
}

async function apply(p: PlannedChange, ctx: ToolContext, verb: string) {
  await ctx.beforeWrite(p.abs);
  await ctx.fs.write(p.abs, p.after);
  const d = unifiedDiff(p.before ?? '', p.after, p.rel);
  return {
    content: truncate(`${verb} ${p.rel} (+${d.added} -${d.removed})\n${d.diff}`, Math.min(ctx.maxResultChars, 8000)),
    meta: { diff: d.diff, path: p.rel, added: d.added, removed: d.removed },
  };
}

// ------------------------------------------------------------------ edit_file

interface EditArgs {
  path: string;
  old_string: string;
  new_string: string;
  replace_all?: boolean;
}

async function planEdit(a: EditArgs, ctx: ToolContext): Promise<PlannedChange> {
  const { abs } = toolPath(ctx, a.path);
  const before = await ctx.fs.read(abs);
  if (before === undefined) {
    throw new ToolError(`File not found: ${a.path}. Use write_file to create a new file.`);
  }
  if (typeof a.old_string !== 'string' || a.old_string === '') {
    throw new ToolError('old_string must be the exact existing text to replace (it cannot be empty).');
  }
  if (a.old_string === a.new_string) {
    throw new ToolError('old_string and new_string are identical; nothing to change.');
  }
  const eol = detectEol(before);
  const text = before.replace(/\r\n/g, '\n');
  const oldS = a.old_string.replace(/\r\n/g, '\n');
  const newS = (a.new_string ?? '').replace(/\r\n/g, '\n');
  const count = text.split(oldS).length - 1;
  if (count === 0) {
    const firstLine = oldS
      .split('\n')
      .find(l => l.trim())
      ?.trim();
    const hint = firstLine && text.includes(firstLine) ? ' The first line exists, so check indentation and the following lines.' : '';
    throw new ToolError(`old_string was not found in ${a.path}.${hint} Read the file again and copy the exact text, including whitespace.`);
  }
  if (count > 1 && !a.replace_all) {
    throw new ToolError(
      `old_string appears ${count} times in ${a.path}. Include more surrounding lines to make it unique, or set replace_all: true.`
    );
  }
  const replaced = a.replace_all ? text.split(oldS).join(newS) : text.replace(oldS, () => newS);
  return { abs, rel: relOf(ctx, abs), before, after: eol === '\n' ? replaced : replaced.replace(/\n/g, eol) };
}

export const editFileTool: Tool<EditArgs> = {
  name: 'edit_file',
  description:
    'Edit an existing file by replacing an exact snippet. old_string must match the current file content exactly (including indentation) and be unique unless replace_all is true. Read the file first. For several separate changes, call edit_file several times.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path relative to the workspace root, or $CODEPILOT_SCRATCH/… for your scratch folder' },
      old_string: { type: 'string', description: 'Exact text to replace (include a few lines of context to make it unique)' },
      new_string: { type: 'string', description: 'Replacement text' },
      replace_all: { type: 'boolean', description: 'Replace every occurrence (default false)' },
    },
    required: ['path', 'old_string', 'new_string'],
  },
  risk: 'write',
  modes: ['agent'],
  ruleKind: 'path',
  ruleTarget: a => a.path,
  suggestRules: () => EDIT_RULES,
  summarize: a => `Edit ${a.path}`,
  async preview(a, ctx) {
    return previewOf(await planEdit(a, ctx));
  },
  async execute(a, ctx) {
    return apply(await planEdit(a, ctx), ctx, 'Edited');
  },
};

// ------------------------------------------------------------------ write_file

interface WriteArgs {
  path: string;
  content: string;
}

async function planWrite(a: WriteArgs, ctx: ToolContext): Promise<PlannedChange> {
  const { abs } = toolPath(ctx, a.path);
  const st = await fs.stat(abs).catch(() => undefined);
  if (st?.isDirectory()) {
    throw new ToolError(`${a.path} is a directory.`);
  }
  const before = await ctx.fs.read(abs);
  const content = typeof a.content === 'string' ? a.content : '';
  const after = before !== undefined && detectEol(before) === '\r\n' ? content.replace(/\r?\n/g, '\r\n') : content;
  if (before === after) {
    throw new ToolError(`${a.path} already has exactly this content.`);
  }
  return { abs, rel: relOf(ctx, abs), before, after };
}

export const writeFileTool: Tool<WriteArgs> = {
  name: 'write_file',
  description:
    'Create a new file, or completely replace an existing file, with the given content. Prefer edit_file for changing part of an existing file. Parent folders are created automatically. Temporary files (throwaway scripts, notes, test data) go in your scratch folder: $CODEPILOT_SCRATCH/name — never in the workspace.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path relative to the workspace root, or $CODEPILOT_SCRATCH/… for your scratch folder' },
      content: { type: 'string', description: 'The full file content' },
    },
    required: ['path', 'content'],
  },
  risk: 'write',
  modes: ['agent'],
  ruleKind: 'path',
  ruleTarget: a => a.path,
  suggestRules: () => EDIT_RULES,
  summarize: a => `Write ${a.path}`,
  async preview(a, ctx) {
    return previewOf(await planWrite(a, ctx));
  },
  async execute(a, ctx) {
    const p = await planWrite(a, ctx);
    return apply(p, ctx, p.before === undefined ? 'Created' : 'Rewrote');
  },
};
