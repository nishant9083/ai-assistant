import * as vscode from 'vscode';
import { ConfigSource, CoreConfig, DEFAULT_CONFIG } from '../../core/config/types';

export const SECTION = 'ai-assistant';

function read(): CoreConfig {
  const c = vscode.workspace.getConfiguration(SECTION);
  const d = DEFAULT_CONFIG;
  return {
    providers: {
      active: c.get<string>('providers.active') === 'openai-compatible' ? 'openai-compatible' : 'ollama',
      ollama: { baseUrl: c.get<string>('providers.ollama.baseUrl') || d.providers.ollama.baseUrl },
      openaiCompatible: {
        baseUrl: c.get<string>('providers.openaiCompatible.baseUrl') || d.providers.openaiCompatible.baseUrl,
        name: c.get<string>('providers.openaiCompatible.name') || d.providers.openaiCompatible.name,
      },
    },
    models: {
      chat: c.get<string>('models.chat') ?? '',
      completion: c.get<string>('models.completion') ?? '',
      utility: c.get<string>('models.utility') ?? '',
      embedding: c.get<string>('models.embedding') ?? '',
      overrides: c.get('models.overrides') ?? {},
    },
    chat: {
      temperature: c.get<number>('chat.temperature') ?? d.chat.temperature,
      showThinking: c.get<boolean>('chat.showThinking') ?? d.chat.showThinking,
    },
    agent: {
      defaultMode: (['ask', 'plan', 'agent'] as const).find(m => m === c.get<string>('agent.defaultMode')) ?? d.agent.defaultMode,
      maxSteps: c.get<number>('agent.maxSteps') ?? d.agent.maxSteps,
      compatToolCalling: c.get<boolean>('agent.compatToolCalling') ?? d.agent.compatToolCalling,
      toolSearch: c.get<boolean>('agent.toolSearch') ?? d.agent.toolSearch,
    },
    permissions: {
      mode: (['manual', 'auto', 'custom'] as const).find(m => m === c.get<string>('permissions.mode')) ?? d.permissions.mode,
      allow: c.get<string[]>('permissions.allow') ?? [],
      ask: c.get<string[]>('permissions.ask') ?? [],
      deny: c.get<string[]>('permissions.deny') ?? [],
      autoAllowReads: c.get<boolean>('permissions.autoAllowReads') ?? d.permissions.autoAllowReads,
      modelClassifier: c.get<boolean>('permissions.modelClassifier') ?? d.permissions.modelClassifier,
    },
    commands: {
      timeoutSeconds: c.get<number>('commands.timeoutSeconds') ?? d.commands.timeoutSeconds,
      shell: c.get<string>('commands.shell') ?? d.commands.shell,
      activateEnvironments: c.get<boolean>('commands.activateEnvironments') ?? d.commands.activateEnvironments,
    },
    context: {
      maxContextTokens: c.get<number>('context.maxContextTokens') ?? 0,
      perModel: c.get<Record<string, number>>('context.perModel') ?? {},
      autoCompact: c.get<boolean>('context.autoCompact') ?? d.context.autoCompact,
      projectRules: c.get<boolean>('context.projectRules') ?? d.context.projectRules,
    },
    web: {
      enabled: c.get<boolean>('web.enabled') ?? d.web.enabled,
      searchProvider:
        (['duckduckgo', 'searxng', 'brave'] as const).find(p => p === c.get<string>('web.searchProvider')) ?? d.web.searchProvider,
      searxngUrl: c.get<string>('web.searxngUrl') ?? '',
    },
    mcp: {
      enabled: c.get<boolean>('mcp.enabled') ?? d.mcp.enabled,
      servers: c.get<Record<string, unknown>>('mcp.servers') ?? {},
      disabledServers: c.get<string[]>('mcp.disabledServers') ?? [],
      disabledTools: c.get<string[]>('mcp.disabledTools') ?? [],
      toolTimeoutSeconds: c.get<number>('mcp.toolTimeoutSeconds') ?? d.mcp.toolTimeoutSeconds,
    },
    history: { maxSessions: c.get<number>('history.maxSessions') ?? d.history.maxSessions },
    inline: {
      enabled: c.get<boolean>('inline.enabled') ?? d.inline.enabled,
      debounceMs: c.get<number>('inline.debounceMs') ?? d.inline.debounceMs,
    },
  };
}

export class VsCodeConfigSource implements ConfigSource, vscode.Disposable {
  private current = read();
  private readonly emitter = new vscode.EventEmitter<CoreConfig>();
  private readonly sub: vscode.Disposable;

  constructor() {
    this.sub = vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration(SECTION)) {
        this.current = read();
        this.emitter.fire(this.current);
      }
    });
  }

  get(): CoreConfig {
    return this.current;
  }

  onDidChange(listener: (cfg: CoreConfig) => void): vscode.Disposable {
    return this.emitter.event(listener);
  }

  async update(key: string, value: unknown, target = vscode.ConfigurationTarget.Global): Promise<void> {
    await vscode.workspace.getConfiguration(SECTION).update(key, value, target);
  }

  dispose(): void {
    this.sub.dispose();
    this.emitter.dispose();
  }
}

/** v1 → v2 setting keys. Values are copied once, then the old key is cleared. */
const LEGACY_KEYS: [string, string][] = [
  ['ollamaServerUrl', 'providers.ollama.baseUrl'],
  ['defaultModel', 'models.chat'],
  ['maxChatsToKeep', 'history.maxSessions'],
];
const REMOVED_KEYS = ['chatHistoryEnabled', 'autoAssociateWorkspaces'];

export async function migrateLegacySettings(log: (m: string) => void): Promise<void> {
  const c = vscode.workspace.getConfiguration(SECTION);
  const targets: [keyof NonNullable<ReturnType<typeof c.inspect>>, vscode.ConfigurationTarget][] = [
    ['globalValue', vscode.ConfigurationTarget.Global],
    ['workspaceValue', vscode.ConfigurationTarget.Workspace],
  ];
  for (const [oldKey, newKey] of LEGACY_KEYS) {
    const oldI = c.inspect(oldKey);
    const newI = c.inspect(newKey);
    for (const [field, target] of targets) {
      const v = oldI?.[field];
      if (v === undefined) {
        continue;
      }
      try {
        if (newI?.[field] === undefined) {
          await c.update(newKey, v, target);
          log(`Migrated setting ${SECTION}.${oldKey} → ${SECTION}.${newKey}`);
        }
        await c.update(oldKey, undefined, target);
      } catch (err) {
        log(`Could not migrate ${oldKey}: ${(err as Error).message}`);
      }
    }
  }
  for (const k of REMOVED_KEYS) {
    const i = c.inspect(k);
    for (const [field, target] of targets) {
      if (i?.[field] !== undefined) {
        await c.update(k, undefined, target).then(undefined, () => undefined);
      }
    }
  }
}
