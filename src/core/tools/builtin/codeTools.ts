/**
 * Code navigation tools backed by the host's language servers (Host.codeIntel): find symbols,
 * outline a file, go to a definition, find references, and the call hierarchy.
 *
 * Models are bad at counting columns, so positions are given as a line plus the symbol's name;
 * the column is found here.
 */
import * as fs from 'fs/promises';
import type { CallInfo, CodeIntel, CodeLocation, SymbolInfo } from '../../host';
import { chunkFile } from '../../index/chunker';
import type { Definition } from '../../index/treeSitter';
import { shownPath, toolPath } from '../paths';
import { Tool, ToolContext, ToolError, truncate } from '../types';

const MAX_SYMBOLS = 50;
const MAX_OUTLINE = 300;
const MAX_REFERENCES = 120;
/** how far from the given line the symbol is looked for */
const LINE_SLACK = 5;

function intel(ctx: ToolContext): CodeIntel {
  const ci = ctx.host.codeIntel;
  if (!ci) {
    throw new ToolError('Code navigation is not available here. Use grep and read_file instead.');
  }
  return ci;
}

async function readLines(ctx: ToolContext, abs: string): Promise<string[] | undefined> {
  const text = (await ctx.fs.read(abs).catch(() => undefined)) ?? (await fs.readFile(abs, 'utf8').catch(() => undefined));
  return text?.split(/\r?\n/);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The 1-based position of `symbol` on `line` (or a nearby line). "Class.method" looks for "method".
 * Throws a ToolError the model can act on when it isn't there.
 */
export async function locateSymbol(
  ctx: ToolContext,
  path: string,
  line: number,
  symbol: string
): Promise<{ abs: string; line: number; column: number }> {
  const { abs } = toolPath(ctx, path);
  const lines = await readLines(ctx, abs);
  if (!lines) {
    throw new ToolError(`File not found: ${path}`);
  }
  const name =
    symbol
      .trim()
      .split(/[.#:]+/)
      .filter(Boolean)
      .pop() ?? '';
  if (!name) {
    throw new ToolError('symbol is empty.');
  }
  const re = new RegExp(`(?<![\\w$])${escapeRe(name)}(?![\\w$])`);
  for (let d = 0; d <= LINE_SLACK; d++) {
    for (const l of d === 0 ? [line] : [line - d, line + d]) {
      const text = lines[l - 1];
      const m = text === undefined ? null : re.exec(text);
      if (m) {
        return { abs, line: l, column: m.index + 1 };
      }
    }
  }
  throw new ToolError(
    `"${name}" was not found on or near line ${line} of ${path}. Check the line with read_file, or find it with find_symbol.`
  );
}

function where(ctx: ToolContext, s: { path: string; line: number; endLine?: number }): string {
  const range = s.endLine && s.endLine !== s.line ? `${s.line}-${s.endLine}` : `${s.line}`;
  return `${shownPath(ctx, s.path)}:${range}`;
}

function symbolLine(ctx: ToolContext, s: SymbolInfo): string {
  const name = s.container ? `${s.container}.${s.name}` : s.name;
  return `${s.kind} ${name} — ${where(ctx, s)}${s.detail ? `  ${s.detail}` : ''}`;
}

/** Source lines for locations, grouped by file: "path\n  12: code". */
async function withPreviews(ctx: ToolContext, locs: CodeLocation[]): Promise<string> {
  const byFile = new Map<string, CodeLocation[]>();
  for (const l of locs) {
    byFile.set(l.path, [...(byFile.get(l.path) ?? []), l]);
  }
  const out: string[] = [];
  for (const [file, list] of byFile) {
    const lines = await readLines(ctx, file);
    out.push(shownPath(ctx, file));
    for (const l of list.sort((a, b) => a.line - b.line)) {
      const code = lines?.[l.line - 1]?.trim() ?? '';
      out.push(`  ${l.line}: ${code.length > 160 ? code.slice(0, 160) + '…' : code}`);
    }
  }
  return out.join('\n');
}

/** A file outline from the tree-sitter parse, for when no language server answers. */
async function syntaxOutline(abs: string, text: string): Promise<SymbolInfo[]> {
  const parsed = await chunkFile(abs, text).catch(() => undefined);
  const convert = (d: Definition): SymbolInfo => ({
    name: d.name,
    kind: d.kind,
    path: abs,
    line: d.startLine,
    endLine: d.endLine,
    container: d.container[d.container.length - 1],
    children: d.children.map(convert),
  });
  return parsed?.definitions?.map(convert) ?? [];
}

const NO_LANGUAGE_SUPPORT =
  'No results. The language may have no language extension installed, or its language server is still starting — try again in a moment, or use grep.';

// ------------------------------------------------------------------ find_symbol

interface FindSymbolArgs {
  query: string;
  kind?: string;
  limit?: number;
}

export const findSymbolTool: Tool<FindSymbolArgs> = {
  name: 'find_symbol',
  description:
    'Find classes, functions, methods, interfaces, types and variables by name across the workspace, using the language servers (exact, unlike grep). Returns each symbol with its kind and location.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Symbol name or part of it, e.g. "SessionStore" or "parseConfig"' },
      kind: {
        type: 'string',
        description: 'Only this kind: class, function, method, interface, enum, variable, constant, property, type, module…',
      },
      limit: { type: 'integer', description: `Max results (default ${MAX_SYMBOLS})` },
    },
    required: ['query'],
  },
  risk: 'read',
  modes: ['ask', 'plan', 'agent'],
  deferrable: true,
  summarize: a => `Find symbol ${a.query}${a.kind ? ` (${a.kind})` : ''}`,
  async execute(a, ctx) {
    const query = a.query.trim();
    if (!query) {
      throw new ToolError('query is empty.');
    }
    let found = await intel(ctx).workspaceSymbols(query, ctx.signal);
    const kind = a.kind?.trim().toLowerCase();
    if (kind) {
      found = found.filter(
        s => s.kind === kind || (kind === 'type' && (s.kind === 'typeparameter' || s.kind === 'interface' || s.kind === 'class'))
      );
    }
    if (!found.length) {
      return { content: `No symbols match "${query}"${kind ? ` of kind ${kind}` : ''}. ${NO_LANGUAGE_SUPPORT}` };
    }
    // exact names first, then prefix matches, then the rest; inside the workspace first
    const q = query.toLowerCase();
    const rank = (s: SymbolInfo) =>
      (s.name.toLowerCase() === q ? 0 : s.name.toLowerCase().startsWith(q) ? 1 : 2) * 2 +
      (ctx.workspaceRoot && s.path.startsWith(ctx.workspaceRoot) ? 0 : 1);
    found.sort((x, y) => rank(x) - rank(y) || x.name.length - y.name.length);
    const limit = Math.max(1, Math.min(200, a.limit ?? MAX_SYMBOLS));
    const shown = found.slice(0, limit);
    const more = found.length > shown.length ? `\n… ${found.length - shown.length} more; narrow the query or add kind.` : '';
    return {
      content: truncate(
        `${found.length} symbol${found.length === 1 ? '' : 's'} matching "${query}":\n${shown.map(s => symbolLine(ctx, s)).join('\n')}${more}`,
        ctx.maxResultChars
      ),
    };
  },
};

// ------------------------------------------------------------------ file_outline

export const fileOutlineTool: Tool<{ path: string }> = {
  name: 'file_outline',
  description:
    "The structure of a source file — classes, functions, methods, fields — with their line ranges, from the language server. Cheaper than reading the whole file; read the parts you need afterwards with read_file's start_line/end_line.",
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', description: 'File path relative to the workspace root' } },
    required: ['path'],
  },
  risk: 'read',
  modes: ['ask', 'plan', 'agent'],
  deferrable: true,
  ruleKind: 'path',
  ruleTarget: a => a.path,
  summarize: a => `Outline ${a.path}`,
  async execute(a, ctx) {
    const { abs } = toolPath(ctx, a.path);
    const lines = await readLines(ctx, abs);
    if (!lines) {
      throw new ToolError(`File not found: ${a.path}. Use glob or find_symbol to find it.`);
    }
    let symbols = ctx.host.codeIntel ? await ctx.host.codeIntel.documentSymbols(abs).catch(() => []) : [];
    let source = '';
    if (!symbols.length) {
      // no language server answered: the definitions the parser finds (functions, classes, methods)
      symbols = await syntaxOutline(abs, lines.join('\n'));
      source = symbols.length ? ' — from the parser (no language server answered)' : '';
    }
    if (!symbols.length) {
      return { content: `${a.path}: no symbols found. ${NO_LANGUAGE_SUPPORT}` };
    }
    const out: string[] = [];
    let count = 0;
    const walk = (list: SymbolInfo[], depth: number) => {
      for (const s of [...list].sort((x, y) => x.line - y.line)) {
        if (count >= MAX_OUTLINE) {
          return;
        }
        count++;
        const range = s.endLine && s.endLine !== s.line ? `${s.line}-${s.endLine}` : `${s.line}`;
        out.push(`${'  '.repeat(depth)}${s.kind} ${s.name}  ${range}${s.detail ? `  ${s.detail}` : ''}`);
        if (s.children?.length && depth < 3) {
          walk(s.children, depth + 1);
        }
      }
    };
    walk(symbols, 0);
    return {
      content: truncate(
        `${shownPath(ctx, abs)} (${lines.length} lines)${source}\n${out.join('\n')}${count >= MAX_OUTLINE ? '\n… (outline cut)' : ''}`,
        ctx.maxResultChars
      ),
    };
  },
};

// ------------------------------------------------------------------ positions

interface PositionArgs {
  path: string;
  line: number;
  symbol: string;
}

const positionProps = {
  path: { type: 'string', description: 'File the symbol appears in, relative to the workspace root' },
  line: { type: 'integer', description: 'Line (1-based) where the symbol appears in that file' },
  symbol: { type: 'string', description: 'The symbol name as written on that line, e.g. "parseConfig"' },
};

export const goToDefinitionTool: Tool<PositionArgs> = {
  name: 'go_to_definition',
  description:
    'Where a symbol used in a file is defined (also into dependencies and type definitions), via the language server. Give the file, the line where the symbol appears and its name.',
  parameters: { type: 'object', properties: positionProps, required: ['path', 'line', 'symbol'] },
  risk: 'read',
  modes: ['ask', 'plan', 'agent'],
  deferrable: true,
  ruleKind: 'path',
  ruleTarget: a => a.path,
  summarize: a => `Definition of ${a.symbol}`,
  async execute(a, ctx) {
    const pos = await locateSymbol(ctx, a.path, a.line, a.symbol);
    const defs = await intel(ctx).definitions(pos.abs, pos.line, pos.column);
    if (!defs.length) {
      return { content: `No definition found for "${a.symbol}" at ${a.path}:${pos.line}. ${NO_LANGUAGE_SUPPORT}` };
    }
    return { content: truncate(`Definition of ${a.symbol}:\n${await withPreviews(ctx, defs)}`, ctx.maxResultChars) };
  },
};

export const findReferencesTool: Tool<PositionArgs & { include_declaration?: boolean }> = {
  name: 'find_references',
  description:
    'Every place a symbol is used across the workspace, via the language server (exact, unlike grep: no false matches on similar names). Use before renaming or changing a signature. Give the file, a line where the symbol appears and its name.',
  parameters: {
    type: 'object',
    properties: { ...positionProps, include_declaration: { type: 'boolean', description: 'Also list the declaration (default true)' } },
    required: ['path', 'line', 'symbol'],
  },
  risk: 'read',
  modes: ['ask', 'plan', 'agent'],
  deferrable: true,
  ruleKind: 'path',
  ruleTarget: a => a.path,
  summarize: a => `References to ${a.symbol}`,
  async execute(a, ctx) {
    const pos = await locateSymbol(ctx, a.path, a.line, a.symbol);
    const refs = await intel(ctx).references(pos.abs, pos.line, pos.column, a.include_declaration !== false);
    if (!refs.length) {
      return { content: `No references found for "${a.symbol}". ${NO_LANGUAGE_SUPPORT}` };
    }
    const files = new Set(refs.map(r => r.path)).size;
    const shown = refs.slice(0, MAX_REFERENCES);
    const more = refs.length > shown.length ? `\n… ${refs.length - shown.length} more not shown.` : '';
    return {
      content: truncate(
        `${refs.length} reference${refs.length === 1 ? '' : 's'} to ${a.symbol} in ${files} file${files === 1 ? '' : 's'}:\n${await withPreviews(ctx, shown)}${more}`,
        ctx.maxResultChars
      ),
    };
  },
};

export const callHierarchyTool: Tool<PositionArgs & { direction?: 'incoming' | 'outgoing' }> = {
  name: 'call_hierarchy',
  description:
    'Who calls a function or method (incoming), or what it calls (outgoing), via the language server. Give the file, the line where the function appears and its name.',
  parameters: {
    type: 'object',
    properties: {
      ...positionProps,
      direction: {
        type: 'string',
        enum: ['incoming', 'outgoing'],
        description: 'incoming = its callers (default); outgoing = what it calls',
      },
    },
    required: ['path', 'line', 'symbol'],
  },
  risk: 'read',
  modes: ['ask', 'plan', 'agent'],
  deferrable: true,
  ruleKind: 'path',
  ruleTarget: a => a.path,
  summarize: a => `${a.direction === 'outgoing' ? 'Calls from' : 'Callers of'} ${a.symbol}`,
  async execute(a, ctx) {
    const direction = a.direction === 'outgoing' ? 'outgoing' : 'incoming';
    const pos = await locateSymbol(ctx, a.path, a.line, a.symbol);
    const res = await intel(ctx).calls(pos.abs, pos.line, pos.column, direction);
    if (!res) {
      return {
        content: `"${a.symbol}" at ${a.path}:${pos.line} is not a function or method the language server knows. ${NO_LANGUAGE_SUPPORT}`,
      };
    }
    const head = `${direction === 'incoming' ? 'Callers of' : 'Calls made by'} ${res.item.kind} ${res.item.name} (${where(ctx, res.item)}):`;
    if (!res.calls.length) {
      return { content: `${head}\nnone found.` };
    }
    const line = (c: CallInfo) =>
      `${c.symbol.kind} ${c.symbol.container ? `${c.symbol.container}.` : ''}${c.symbol.name} — ${where(ctx, c.symbol)}${
        c.lines.length ? ` (call${c.lines.length === 1 ? '' : 's'} at line${c.lines.length === 1 ? '' : 's'} ${c.lines.join(', ')})` : ''
      }`;
    return { content: truncate(`${head}\n${res.calls.slice(0, MAX_SYMBOLS).map(line).join('\n')}`, ctx.maxResultChars) };
  },
};

export const codeTools = [findSymbolTool, fileOutlineTool, goToDefinitionTool, findReferencesTool, callHierarchyTool];
