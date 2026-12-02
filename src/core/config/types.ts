import type { ChatMode } from '../protocol/models';
import type { PermissionMode } from '../protocol/permissions';
import type { ModelCapabilities } from '../providers/types';

/** Host-independent configuration. Hosts map their own settings onto this shape. */
export interface CoreConfig {
  providers: {
    active: 'ollama' | 'openai-compatible';
    ollama: { baseUrl: string };
    /** LM Studio, llama.cpp server, vLLM, Jan, hosted APIs… (API key lives in secret storage) */
    openaiCompatible: { baseUrl: string; name: string };
  };
  models: {
    /** model used for chat / agent */
    chat: string;
    /** model for inline completions; empty = use chat model */
    completion: string;
    /** small model for titles, summaries, risk classification; empty = use chat model */
    utility: string;
    /** embedding model for the workspace index; empty = the first installed embedding model */
    embedding: string;
    /** manual capability overrides per model id */
    overrides: Record<string, Partial<ModelCapabilities>>;
  };
  chat: {
    temperature: number;
    /** show reasoning of thinking models */
    showThinking: boolean;
  };
  agent: {
    defaultMode: ChatMode;
    /** max model calls per turn; 0 = automatic */
    maxSteps: number;
    /** experimental: prompt-based tool calling for models without native tool support */
    compatToolCalling: boolean;
    /** send rarely needed tools (code navigation, MCP) only when the model loads them with tool_search */
    toolSearch: boolean;
  };
  permissions: {
    mode: PermissionMode;
    allow: string[];
    ask: string[];
    deny: string[];
    /** in Manual mode, run read-only workspace tools without asking */
    autoAllowReads: boolean;
    /** in Auto mode, ask a model about commands the static rules can't classify */
    modelClassifier: boolean;
  };
  commands: {
    timeoutSeconds: number;
    /** 'auto' (or empty), a shell name (gitbash, bash, zsh, sh, fish, pwsh, powershell, cmd) or an executable path — see util/shell.ts */
    shell: string;
    /** activate the workspace's Python venv / conda env and node_modules/.bin for every command */
    activateEnvironments: boolean;
  };
  context: {
    /** 0 = automatic (based on model + hardware) */
    maxContextTokens: number;
    /** context size per model id (overrides maxContextTokens); 0 or missing = automatic */
    perModel: Record<string, number>;
    /** summarize older messages automatically when the conversation gets long */
    autoCompact: boolean;
    /** include AGENTS.md / .codepilot/rules.md etc. in the system prompt */
    projectRules: boolean;
  };
  history: {
    maxSessions: number;
  };
  web: {
    enabled: boolean;
    searchProvider: 'duckduckgo' | 'searxng' | 'brave';
    searxngUrl: string;
  };
  mcp: {
    enabled: boolean;
    /** servers defined directly in settings (VS Code / Claude format) */
    servers: Record<string, unknown>;
    disabledServers: string[];
    /** "server/tool" or "mcp__server__tool" */
    disabledTools: string[];
    toolTimeoutSeconds: number;
  };
  inline: {
    enabled: boolean;
    debounceMs: number;
  };
}

export const DEFAULT_CONFIG: CoreConfig = {
  providers: {
    active: 'ollama',
    ollama: { baseUrl: 'http://localhost:11434' },
    openaiCompatible: { baseUrl: 'http://localhost:1234/v1', name: 'LM Studio' },
  },
  models: { chat: '', completion: '', utility: '', embedding: '', overrides: {} },
  chat: { temperature: 0.4, showThinking: true },
  agent: { defaultMode: 'agent', maxSteps: 0, compatToolCalling: false, toolSearch: true },
  permissions: { mode: 'manual', allow: [], ask: [], deny: [], autoAllowReads: true, modelClassifier: true },
  commands: { timeoutSeconds: 120, shell: 'auto', activateEnvironments: true },
  context: { maxContextTokens: 0, perModel: {}, autoCompact: true, projectRules: true },
  history: { maxSessions: 100 },
  web: { enabled: true, searchProvider: 'duckduckgo', searxngUrl: '' },
  mcp: { enabled: true, servers: {}, disabledServers: [], disabledTools: [], toolTimeoutSeconds: 120 },
  inline: { enabled: true, debounceMs: 350 },
};

export interface ConfigSource {
  get(): CoreConfig;
  onDidChange(listener: (cfg: CoreConfig) => void): { dispose(): void };
}
