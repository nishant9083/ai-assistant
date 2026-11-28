import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** VS Code-style input variable (`${input:id}`). */
export interface McpInput {
  id: string;
  type: 'promptString' | 'pickString';
  description?: string;
  password?: boolean;
  default?: string;
  options?: string[];
}

export type McpTransport = 'stdio' | 'http' | 'sse' | 'auto-http';

export interface McpServerConfig {
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  envFile?: string;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  /** human label of the config source, e.g. ".vscode/mcp.json" */
  source: string;
  sourcePath?: string;
  /** workspace-defined servers need the user's trust before they run */
  scope: 'user' | 'workspace';
  inputs: McpInput[];
}

export interface McpRawSource {
  label: string;
  path?: string;
  scope: 'user' | 'workspace';
  json: unknown;
}

/** Parse JSON with comments and trailing commas (VS Code's mcp.json allows both). */
export function parseJsonc(text: string): unknown {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') {
        out += text[++i] ?? '';
      } else if (c === '"') {
        inString = false;
      }
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') {
        i++;
      }
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        i++;
      }
      i++;
    } else {
      out += c;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/** Workspace / home config files, lowest precedence first. */
export function mcpConfigFiles(
  root: string | undefined,
  home = os.homedir()
): { label: string; path: string; scope: 'user' | 'workspace' }[] {
  const files: { label: string; path: string; scope: 'user' | 'workspace' }[] = [
    { label: '~/.codepilot/mcp.json', path: path.join(home, '.codepilot', 'mcp.json'), scope: 'user' },
  ];
  if (root) {
    files.push(
      { label: '.mcp.json', path: path.join(root, '.mcp.json'), scope: 'workspace' },
      { label: '.cursor/mcp.json', path: path.join(root, '.cursor', 'mcp.json'), scope: 'workspace' },
      { label: '.vscode/mcp.json', path: path.join(root, '.vscode', 'mcp.json'), scope: 'workspace' },
      { label: '.codepilot/mcp.json', path: path.join(root, '.codepilot', 'mcp.json'), scope: 'workspace' }
    );
  }
  return files;
}

export function readSourceFile(f: { label: string; path: string; scope: 'user' | 'workspace' }): McpRawSource | undefined {
  try {
    if (!fs.existsSync(f.path)) {
      return undefined;
    }
    return { label: f.label, path: f.path, scope: f.scope, json: parseJsonc(fs.readFileSync(f.path, 'utf8')) };
  } catch (err) {
    return { label: `${f.label} (invalid JSON: ${(err as Error).message})`, path: f.path, scope: f.scope, json: {} };
  }
}

function strRecord(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== 'object') {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (val !== null && val !== undefined) {
      out[k] = String(val);
    }
  }
  return out;
}

/**
 * Normalize one config file. Accepts VS Code (`servers` + `inputs`), Claude / Cursor (`mcpServers`)
 * and `{ "mcp": { "servers": … } }` (VS Code settings) shapes.
 */
export function parseSource(src: McpRawSource): McpServerConfig[] {
  const json = (src.json ?? {}) as Record<string, unknown>;
  const container = (json.mcp && typeof json.mcp === 'object' ? json.mcp : json) as Record<string, unknown>;
  const servers = (container.servers ?? container.mcpServers ?? {}) as Record<string, Record<string, unknown>>;
  const inputs = Array.isArray(container.inputs) ? (container.inputs as McpInput[]) : [];
  const out: McpServerConfig[] = [];
  for (const [name, s] of Object.entries(servers)) {
    if (!s || typeof s !== 'object' || s.disabled === true) {
      continue;
    }
    const type = String(s.type ?? s.transport ?? '').toLowerCase();
    const url = typeof s.url === 'string' ? s.url : typeof s.serverUrl === 'string' ? s.serverUrl : undefined;
    let transport: McpTransport;
    if (type === 'stdio' || (!type && typeof s.command === 'string')) {
      transport = 'stdio';
    } else if (type === 'sse') {
      transport = 'sse';
    } else if (type === 'http' || type === 'streamable-http' || type === 'streamablehttp') {
      transport = 'http';
    } else if (url) {
      transport = 'auto-http';
    } else {
      continue;
    }
    out.push({
      name,
      transport,
      command: typeof s.command === 'string' ? s.command : undefined,
      args: Array.isArray(s.args) ? s.args.map(String) : undefined,
      env: strRecord(s.env),
      envFile: typeof s.envFile === 'string' ? s.envFile : undefined,
      cwd: typeof s.cwd === 'string' ? s.cwd : undefined,
      url,
      headers: strRecord(s.headers),
      source: src.label,
      sourcePath: src.path,
      scope: src.scope,
      inputs,
    });
  }
  return out;
}

/** Merge sources; a later source overrides an earlier one with the same server name. */
export function mergeSources(sources: McpRawSource[]): McpServerConfig[] {
  const byName = new Map<string, McpServerConfig>();
  for (const src of sources) {
    for (const s of parseSource(src)) {
      byName.set(s.name, s);
    }
  }
  return [...byName.values()];
}

/** Stable fingerprint of what a server would run; trust is tied to it. */
export function fingerprint(s: McpServerConfig, root: string | undefined): string {
  const data = JSON.stringify([root ?? '', s.name, s.transport, s.command, s.args, s.cwd, s.url, s.envFile]);
  return crypto.createHash('sha256').update(data).digest('hex').slice(0, 32);
}

export interface VariableContext {
  workspaceFolder?: string;
  home: string;
  resolveInput(id: string): Promise<string | undefined>;
}

/** Expand ${workspaceFolder}, ${userHome}, ${env:X}, ${input:id} … */
export async function expandVariables(value: string, ctx: VariableContext): Promise<string> {
  const re = /\$\{([^}]+)\}/g;
  let out = '';
  let last = 0;
  for (const m of value.matchAll(re)) {
    out += value.slice(last, m.index);
    last = (m.index ?? 0) + m[0].length;
    const v = m[1];
    let rep: string | undefined;
    if (v === 'workspaceFolder' || v === 'workspaceRoot') {
      rep = ctx.workspaceFolder ?? '';
    } else if (v === 'workspaceFolderBasename') {
      rep = ctx.workspaceFolder ? path.basename(ctx.workspaceFolder) : '';
    } else if (v === 'userHome') {
      rep = ctx.home;
    } else if (v === 'pathSeparator' || v === '/') {
      rep = path.sep;
    } else if (v.startsWith('env:')) {
      rep = process.env[v.slice(4)] ?? '';
    } else if (v.startsWith('input:')) {
      rep = await ctx.resolveInput(v.slice(6));
      if (rep === undefined) {
        throw new Error(`Input "${v.slice(6)}" was not provided`);
      }
    } else {
      rep = m[0];
    }
    out += rep;
  }
  return out + value.slice(last);
}

export function parseEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) {
      out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  return out;
}
