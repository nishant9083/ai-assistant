import { spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import { DEFAULT_IGNORES, globToRegExp, loadIgnore, looksBinary, toPosix, walk } from '../fsutil';
import { baseDir, shownPath, toolPath } from '../paths';
import { Tool, ToolContext, ToolError, truncate } from '../types';

interface GrepArgs {
  pattern: string;
  path?: string;
  glob?: string;
  case_sensitive?: boolean;
  max_results?: number;
}

const LINE_MAX = 240;

export const grepTool: Tool<GrepArgs> = {
  name: 'grep',
  description:
    'Search file contents in the workspace with a regular expression. Returns matching lines as "path:line: text". Use glob to limit file types (e.g. "*.ts").',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Regular expression to search for' },
      path: { type: 'string', description: 'Directory or file to search. Default: workspace root.' },
      glob: { type: 'string', description: 'Only search files matching this glob, e.g. "*.py" or "src/**/*.ts"' },
      case_sensitive: { type: 'boolean', description: 'Default false' },
      max_results: { type: 'integer', description: 'Maximum matching lines to return (default 100)' },
    },
    required: ['pattern'],
  },
  risk: 'read',
  modes: ['ask', 'plan', 'agent'],
  ruleKind: 'path',
  ruleTarget: a => a.path || '.',
  summarize: a => `Search "${a.pattern}"${a.glob ? ` in ${a.glob}` : ''}${a.path ? ` under ${a.path}` : ''}`,
  async execute(a, ctx) {
    const target = toolPath(ctx, a.path);
    const abs = target.abs;
    const root = baseDir(ctx, target);
    const max = Math.min(500, Math.max(1, a.max_results ?? 100));
    const rg = ctx.host.ripgrepPath?.();
    let lines: string[];
    try {
      lines = rg ? await ripgrep(rg, a, root, abs, max, ctx) : await jsGrep(a, root, abs, max, ctx);
    } catch (err) {
      if (err instanceof ToolError) {
        throw err;
      }
      // ripgrep failed to start: fall back
      lines = await jsGrep(a, root, abs, max, ctx);
    }
    if (lines.length === 0) {
      return { content: 'No matches found.' };
    }
    if (target.scratch || target.user) {
      const prefix = shownPath(ctx, root);
      lines = lines.map(l => `${prefix}/${l}`);
    }
    const more = lines.length > max ? `\n… more matches omitted; refine the pattern or path.` : '';
    return { content: truncate(lines.slice(0, max).join('\n') + more, ctx.maxResultChars) };
  },
};

function clip(s: string): string {
  s = s.trim();
  return s.length > LINE_MAX ? s.slice(0, LINE_MAX) + '…' : s;
}

function ripgrep(rg: string, a: GrepArgs, root: string, abs: string, max: number, ctx: ToolContext): Promise<string[]> {
  const args = ['--line-number', '--no-heading', '--color', 'never', '--max-columns', '400', '--max-count', '50'];
  if (!a.case_sensitive) {
    args.push('--ignore-case');
  }
  for (const g of DEFAULT_IGNORES) {
    args.push('--glob', '!' + g.replace(/\/$/, ''));
  }
  for (const g of ctx.host.extraIgnores?.() ?? []) {
    args.push('--glob', '!' + g);
  }
  if (a.glob) {
    args.push('--glob', a.glob);
  }
  args.push('--regexp', a.pattern, '--', toPosix(path.relative(root, abs)) || '.');

  return new Promise((resolve, reject) => {
    const proc = spawn(rg, args, { cwd: root, windowsHide: true });
    const out: string[] = [];
    let buf = '';
    let err = '';
    const onAbort = () => proc.kill();
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    proc.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8');
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        const m = /^(.*?):(\d+):(.*)$/.exec(line);
        if (m) {
          out.push(`${toPosix(m[1]).replace(/^\.\//, '')}:${m[2]}: ${clip(m[3])}`);
        }
        if (out.length > max) {
          proc.kill();
          break;
        }
      }
    });
    proc.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
    proc.on('error', reject);
    proc.on('close', code => {
      ctx.signal.removeEventListener('abort', onAbort);
      // 0 = matches, 1 = no matches, null = killed by us
      if (code === 2 && out.length === 0) {
        reject(new ToolError(`grep failed: ${err.trim().split('\n').slice(-3).join(' ')}`));
      } else {
        resolve(out);
      }
    });
  });
}

async function jsGrep(a: GrepArgs, root: string, abs: string, max: number, ctx: ToolContext): Promise<string[]> {
  let re: RegExp;
  try {
    re = new RegExp(a.pattern, a.case_sensitive ? '' : 'i');
  } catch (e) {
    throw new ToolError(`Invalid regular expression: ${(e as Error).message}`);
  }
  const st = await fs.stat(abs).catch(() => undefined);
  if (!st) {
    throw new ToolError(`Path not found: ${a.path}`);
  }
  const files = st.isFile()
    ? [{ abs, rel: toPosix(path.relative(root, abs)) }]
    : (
        await walk(root, abs, {
          ignore: await loadIgnore(root, ctx.host.extraIgnores?.() ?? []),
          limit: 10000,
          filesOnly: true,
          signal: ctx.signal,
        })
      ).entries;
  const globRe = a.glob ? globToRegExp(a.glob.includes('/') ? a.glob : `**/${a.glob}`) : undefined;
  const out: string[] = [];
  for (const f of files) {
    if (ctx.signal.aborted || out.length > max) {
      break;
    }
    if (globRe && !globRe.test(f.rel)) {
      continue;
    }
    let buf: Buffer;
    try {
      const s = await fs.stat(f.abs);
      if (s.size > 1024 * 1024) {
        continue;
      }
      buf = await fs.readFile(f.abs);
    } catch {
      continue;
    }
    if (looksBinary(buf)) {
      continue;
    }
    const lines = buf.toString('utf8').split(/\r?\n/);
    let perFile = 0;
    for (let i = 0; i < lines.length && perFile < 50; i++) {
      if (re.test(lines[i])) {
        out.push(`${f.rel}:${i + 1}: ${clip(lines[i])}`);
        perFile++;
        if (out.length > max) {
          break;
        }
      }
    }
  }
  return out;
}
