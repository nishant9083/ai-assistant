import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { PromptListChangedNotificationSchema, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import * as os from 'os';
import * as path from 'path';
import type { CoreConfig } from '../config/types';
import type { Host } from '../host';
import type { McpPromptView, McpServerView, McpStatus, McpToolView } from '../protocol/mcp';
import type { JsonSchema } from '../providers/types';
import type { ToolRegistry } from '../tools/registry';
import { Tool, ToolError } from '../tools/types';
import {
  expandVariables,
  fingerprint,
  McpInput,
  McpRawSource,
  McpServerConfig,
  mcpConfigFiles,
  mergeSources,
  parseEnvFile,
  readSourceFile,
} from './config';
import { McpTrustStore } from './trust';

const CLIENT_INFO = { name: 'codepilot', version: '2.0.0' };
const CONNECT_TIMEOUT_MS = 30_000;
const MAX_LOG = 200;

interface RemoteTool {
  name: string;
  description?: string;
  inputSchema?: JsonSchema;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean; title?: string };
}

interface ServerState {
  config: McpServerConfig;
  fp: string;
  status: McpStatus;
  error?: string;
  client?: Client;
  transport?: Transport;
  tools: RemoteTool[];
  prompts: McpPromptView[];
  /** functions removing registered tools */
  unregister: (() => void)[];
  log: string[];
  /** bumps on every (re)start so stale callbacks are ignored */
  generation: number;
}

export interface McpManagerDeps {
  host: Host;
  config: () => CoreConfig;
  registry: ToolRegistry;
  storageDir: string;
  /** user-level sources supplied by the host (e.g. VS Code user mcp.json / settings) */
  hostSources?: () => Promise<McpRawSource[]>;
  /** ask the user for an ${input:…} value */
  resolveInput?: (input: McpInput, server: string) => Promise<string | undefined>;
}

/** Model-facing tool names must be [a-zA-Z0-9_-] and ≤ 64 chars. */
export function mcpToolName(server: string, tool: string): string {
  const clean = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `mcp__${clean(server)}__${clean(tool)}`.slice(0, 64);
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms);
    p.then(
      v => {
        clearTimeout(t);
        resolve(v);
      },
      e => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

/**
 * Discovers MCP servers from every supported config format, connects to them, and exposes
 * their tools to the agent through the tool registry.
 */
export class McpManager {
  private servers = new Map<string, ServerState>();
  private listeners = new Set<() => void>();
  private readonly trust: McpTrustStore;
  private reloading: Promise<void> | undefined;

  constructor(private readonly deps: McpManagerDeps) {
    this.trust = new McpTrustStore(deps.storageDir);
  }

  onDidChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed(): void {
    this.listeners.forEach(fn => fn());
  }

  // ---------------------------------------------------------------- config

  async loadConfigs(): Promise<McpServerConfig[]> {
    const root = this.deps.host.workspaceRoot();
    const files = mcpConfigFiles(root);
    const sources: McpRawSource[] = [];
    // ~/.codepilot first, then host user-level sources, then workspace files, then settings
    const [homeFile, ...wsFiles] = files;
    const home = readSourceFile(homeFile);
    if (home) {
      sources.push(home);
    }
    sources.push(...((await this.deps.hostSources?.().catch(() => [])) ?? []));
    for (const f of wsFiles) {
      const s = readSourceFile(f);
      if (s) {
        sources.push(s);
      }
    }
    const settings = this.deps.config().mcp.servers;
    if (settings && Object.keys(settings).length) {
      sources.push({ label: 'settings (ai-assistant.mcp.servers)', scope: 'user', json: { servers: settings } });
    }
    return mergeSources(sources);
  }

  /** Re-read configuration and start / stop servers to match it. */
  reload(): Promise<void> {
    this.reloading ??= this.doReload().finally(() => (this.reloading = undefined));
    return this.reloading;
  }

  private async doReload(): Promise<void> {
    const cfg = this.deps.config().mcp;
    const root = this.deps.host.workspaceRoot();
    const configs = cfg.enabled ? await this.loadConfigs() : [];
    const wanted = new Map(configs.map(c => [c.name, c]));

    for (const [name, st] of this.servers) {
      const next = wanted.get(name);
      if (!next || fingerprint(next, root) !== st.fp || JSON.stringify(next) !== JSON.stringify(st.config)) {
        await this.stopServer(st);
        this.servers.delete(name);
      }
    }
    for (const c of configs) {
      let st = this.servers.get(c.name);
      if (!st) {
        st = { config: c, fp: fingerprint(c, root), status: 'stopped', tools: [], prompts: [], unregister: [], log: [], generation: 0 };
        this.servers.set(c.name, st);
      }
      if (cfg.disabledServers.includes(c.name)) {
        await this.stopServer(st);
        st.status = 'disabled';
      } else if (c.scope === 'workspace' && !this.trust.isTrusted(st.fp)) {
        st.status = 'untrusted';
      } else if (st.status === 'stopped' || st.status === 'disabled' || st.status === 'untrusted') {
        void this.startServer(st);
      } else {
        // running: re-apply tool enablement
        this.registerTools(st);
      }
    }
    this.changed();
  }

  // ---------------------------------------------------------------- lifecycle

  private appendLog(st: ServerState, line: string): void {
    for (const l of line.split(/\r?\n/)) {
      if (l.trim()) {
        st.log.push(`[${new Date().toLocaleTimeString()}] ${l}`);
      }
    }
    if (st.log.length > MAX_LOG) {
      st.log.splice(0, st.log.length - MAX_LOG);
    }
  }

  private async resolveConfig(c: McpServerConfig): Promise<McpServerConfig> {
    const root = this.deps.host.workspaceRoot();
    const cache = new Map<string, string>();
    const ctx = {
      workspaceFolder: root,
      home: os.homedir(),
      resolveInput: async (id: string) => {
        if (cache.has(id)) {
          return cache.get(id);
        }
        const input = c.inputs.find(i => i.id === id) ?? { id, type: 'promptString' as const, description: id };
        const v = await this.deps.resolveInput?.(input, c.name);
        if (v !== undefined) {
          cache.set(id, v);
        }
        return v;
      },
    };
    const exp = (s: string) => expandVariables(s, ctx);
    const mapRec = async (r?: Record<string, string>) => {
      if (!r) {
        return undefined;
      }
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(r)) {
        out[k] = await exp(v);
      }
      return out;
    };
    let env = await mapRec(c.env);
    if (c.envFile) {
      const file = path.resolve(root ?? '', await exp(c.envFile));
      env = { ...parseEnvFile(file), ...env };
    }
    return {
      ...c,
      command: c.command && (await exp(c.command)),
      args: c.args && (await Promise.all(c.args.map(exp))),
      cwd: c.cwd && path.resolve(root ?? os.homedir(), await exp(c.cwd)),
      url: c.url && (await exp(c.url)),
      headers: await mapRec(c.headers),
      env,
    };
  }

  private makeTransport(c: McpServerConfig, st: ServerState, kind: 'stdio' | 'http' | 'sse'): Transport {
    if (kind === 'stdio') {
      if (!c.command) {
        throw new Error('stdio server has no "command"');
      }
      const t = new StdioClientTransport({
        command: c.command,
        args: c.args ?? [],
        env: { ...(process.env as Record<string, string>), ...c.env },
        cwd: c.cwd ?? this.deps.host.workspaceRoot(),
        stderr: 'pipe',
      });
      t.stderr?.on('data', (d: Buffer) => this.appendLog(st, d.toString('utf8')));
      return t;
    }
    if (!c.url) {
      throw new Error('server has no "url"');
    }
    const requestInit = c.headers ? { headers: c.headers } : undefined;
    return kind === 'http'
      ? new StreamableHTTPClientTransport(new URL(c.url), { requestInit })
      : new SSEClientTransport(new URL(c.url), { requestInit });
  }

  private async connect(st: ServerState, resolved: McpServerConfig, kind: 'stdio' | 'http' | 'sse'): Promise<Client> {
    const transport = this.makeTransport(resolved, st, kind);
    const client = new Client(CLIENT_INFO, { capabilities: {} });
    try {
      await withTimeout(client.connect(transport), CONNECT_TIMEOUT_MS, 'Connecting');
    } catch (err) {
      await transport.close().catch(() => undefined);
      throw err;
    }
    st.transport = transport;
    return client;
  }

  private async startServer(st: ServerState): Promise<void> {
    const gen = ++st.generation;
    st.status = 'starting';
    st.error = undefined;
    this.changed();
    const c = st.config;
    this.appendLog(st, `Starting (${c.transport}) from ${c.source}`);
    try {
      const resolved = await this.resolveConfig(c);
      let client: Client;
      if (c.transport === 'auto-http') {
        try {
          client = await this.connect(st, resolved, 'http');
        } catch (err) {
          this.appendLog(st, `Streamable HTTP failed (${(err as Error).message}); trying SSE`);
          client = await this.connect(st, resolved, 'sse');
        }
      } else {
        client = await this.connect(st, resolved, c.transport);
      }
      if (gen !== st.generation) {
        await client.close().catch(() => undefined);
        return;
      }
      st.client = client;
      client.onclose = () => {
        if (gen === st.generation && st.status === 'running') {
          st.status = 'stopped';
          st.error = 'Connection closed';
          this.appendLog(st, 'Connection closed');
          this.unregisterTools(st);
          this.changed();
        }
      };
      client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
        await this.refreshTools(st);
        this.changed();
      });
      client.setNotificationHandler(PromptListChangedNotificationSchema, async () => {
        await this.refreshPrompts(st);
        this.changed();
      });
      await this.refreshTools(st);
      await this.refreshPrompts(st);
      st.status = 'running';
      const info = client.getServerVersion();
      this.appendLog(
        st,
        `Connected${info ? ` to ${info.name} ${info.version}` : ''}: ${st.tools.length} tools, ${st.prompts.length} prompts`
      );
      this.deps.host.log.info(`MCP server "${c.name}" running with ${st.tools.length} tools`);
    } catch (err) {
      if (gen !== st.generation) {
        return;
      }
      let msg = err instanceof Error ? err.message : String(err);
      if (/401|unauthori[sz]ed/i.test(msg)) {
        msg += ' — this server needs authentication. OAuth sign-in is not supported yet; add an Authorization header in its config.';
      }
      if (/ENOENT|not recognized|spawn/i.test(msg) && c.command) {
        msg += ` — is "${c.command}" installed and on your PATH?`;
      }
      st.status = 'error';
      st.error = msg;
      this.appendLog(st, `Error: ${msg}`);
      this.deps.host.log.warn(`MCP server "${c.name}" failed: ${msg}`);
    }
    this.changed();
  }

  private async stopServer(st: ServerState): Promise<void> {
    st.generation++;
    this.unregisterTools(st);
    const client = st.client;
    st.client = undefined;
    st.transport = undefined;
    if (client) {
      await client.close().catch(() => undefined);
      this.appendLog(st, 'Stopped');
    }
    if (st.status === 'running' || st.status === 'starting' || st.status === 'error') {
      st.status = 'stopped';
    }
  }

  // ---------------------------------------------------------------- tools & prompts

  private async refreshTools(st: ServerState): Promise<void> {
    if (!st.client) {
      return;
    }
    const tools: RemoteTool[] = [];
    let cursor: string | undefined;
    do {
      const res = await st.client.listTools(cursor ? { cursor } : undefined);
      tools.push(...(res.tools as RemoteTool[]));
      cursor = res.nextCursor;
    } while (cursor);
    st.tools = tools;
    this.registerTools(st);
  }

  private async refreshPrompts(st: ServerState): Promise<void> {
    if (!st.client?.getServerCapabilities()?.prompts) {
      st.prompts = [];
      return;
    }
    try {
      const res = await st.client.listPrompts();
      st.prompts = res.prompts.map(p => ({
        name: p.name,
        description: p.description,
        arguments: (p.arguments ?? []).map(a => ({ name: a.name, description: a.description, required: a.required })),
      }));
    } catch {
      st.prompts = [];
    }
  }

  private toolEnabled(server: string, tool: string): boolean {
    const off = this.deps.config().mcp.disabledTools;
    return !off.includes(`${server}/${tool}`) && !off.includes(mcpToolName(server, tool));
  }

  private unregisterTools(st: ServerState): void {
    st.unregister.forEach(fn => fn());
    st.unregister = [];
  }

  private registerTools(st: ServerState): void {
    this.unregisterTools(st);
    for (const rt of st.tools) {
      if (this.toolEnabled(st.config.name, rt.name)) {
        st.unregister.push(this.deps.registry.register(this.wrapTool(st, rt) as Tool<never>));
      }
    }
  }

  private wrapTool(st: ServerState, rt: RemoteTool): Tool<Record<string, unknown>> {
    const server = st.config.name;
    const name = mcpToolName(server, rt.name);
    const ann = rt.annotations ?? {};
    const readOnly = ann.readOnlyHint === true && ann.destructiveHint !== true;
    const schema: JsonSchema =
      rt.inputSchema && typeof rt.inputSchema === 'object' ? { ...rt.inputSchema, type: 'object' } : { type: 'object', properties: {} };
    return {
      name,
      description: `[MCP server "${server}"] ${rt.description ?? ann.title ?? rt.name}`.slice(0, 1024),
      parameters: schema,
      risk: readOnly ? 'read' : ann.openWorldHint ? 'network' : 'execute',
      modes: readOnly ? ['ask', 'plan', 'agent'] : ['agent'],
      ruleKind: 'none',
      suggestRules: () => ({ rules: [name], label: `"${rt.name}" from ${server}` }),
      summarize: args => {
        const first = Object.values(args ?? {}).find(v => typeof v === 'string') as string | undefined;
        return `${server}: ${ann.title ?? rt.name}${first ? ` (${first.slice(0, 60)})` : ''}`;
      },
      execute: async (args, ctx) => {
        const client = st.client;
        if (!client || st.status !== 'running') {
          throw new ToolError(`MCP server "${server}" is not running.`);
        }
        const timeout = Math.max(5, this.deps.config().mcp.toolTimeoutSeconds) * 1000;
        const res = (await client.callTool({ name: rt.name, arguments: args }, undefined, {
          signal: ctx.signal,
          timeout,
        })) as {
          content?: {
            type: string;
            text?: string;
            mimeType?: string;
            data?: string;
            uri?: string;
            resource?: { uri: string; text?: string };
          }[];
          structuredContent?: unknown;
          isError?: boolean;
        };
        const parts: string[] = [];
        for (const c of res.content ?? []) {
          if (c.type === 'text') {
            parts.push(c.text ?? '');
          } else if (c.type === 'image' || c.type === 'audio') {
            parts.push(`[${c.type} ${c.mimeType ?? ''}, ${Math.round(((c.data?.length ?? 0) * 3) / 4 / 1024)} KB]`);
          } else if (c.type === 'resource') {
            parts.push(c.resource?.text ?? `[resource ${c.resource?.uri}]`);
          } else if (c.type === 'resource_link') {
            parts.push(`[resource ${c.uri}]`);
          }
        }
        if (!parts.length && res.structuredContent !== undefined) {
          parts.push(JSON.stringify(res.structuredContent, null, 2));
        }
        return { content: parts.join('\n') || '(no output)', isError: res.isError === true };
      },
    };
  }

  // ---------------------------------------------------------------- public API

  list(): McpServerView[] {
    return [...this.servers.values()]
      .map(st => {
        const c = st.config;
        const tools: McpToolView[] = st.tools.map(t => ({
          name: t.name,
          toolName: mcpToolName(c.name, t.name),
          description: t.description,
          enabled: this.toolEnabled(c.name, t.name),
          readOnly: t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint !== true,
        }));
        return {
          name: c.name,
          status: st.status,
          error: st.error,
          source: c.source,
          scope: c.scope,
          transport: c.transport,
          target: c.command ? [c.command, ...(c.args ?? [])].join(' ') : (c.url ?? ''),
          tools,
          prompts: st.prompts,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  log(name: string): string[] {
    return this.servers.get(name)?.log.slice() ?? [];
  }

  configOf(name: string): McpServerConfig | undefined {
    return this.servers.get(name)?.config;
  }

  async trustAndStart(name: string): Promise<void> {
    const st = this.servers.get(name);
    if (!st) {
      return;
    }
    this.trust.trust(st.fp);
    await this.startServer(st);
  }

  async restart(name: string): Promise<void> {
    const st = this.servers.get(name);
    if (!st || st.status === 'disabled' || st.status === 'untrusted') {
      return;
    }
    await this.stopServer(st);
    await this.startServer(st);
  }

  async stop(name: string): Promise<void> {
    const st = this.servers.get(name);
    if (st) {
      await this.stopServer(st);
      this.changed();
    }
  }

  async getPrompt(server: string, prompt: string, args: Record<string, string>): Promise<string> {
    const st = this.servers.get(server);
    if (!st?.client) {
      throw new Error(`MCP server "${server}" is not running`);
    }
    const res = await st.client.getPrompt({ name: prompt, arguments: args });
    return res.messages
      .map(m => {
        const c = m.content as { type: string; text?: string; resource?: { text?: string } };
        return c.type === 'text' ? (c.text ?? '') : c.type === 'resource' ? (c.resource?.text ?? '') : '';
      })
      .filter(Boolean)
      .join('\n\n');
  }

  async dispose(): Promise<void> {
    for (const st of this.servers.values()) {
      await this.stopServer(st);
    }
    this.servers.clear();
  }
}
