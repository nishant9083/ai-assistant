import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { Agent } from '../../core/agent/agent';
import type { AgentEvent } from '../../core/agent/events';
import { CapabilityService, ModelSummary } from '../../core/capabilities/capabilityService';
import { recommendModels } from '../../core/capabilities/recommend';
import { pickEmbeddingModel } from '../../core/index/embeddingModels';
import { pulledModelRole } from '../../core/capabilities/pulled';
import type { CoreConfig } from '../../core/config/types';
import { Message, newId, Part, textOf } from '../../core/protocol/messages';
import type { ConnectionState, FromWebview, ModelPurpose, PullState, ToWebview, WebviewState } from '../../core/protocol/webview';
import { OllamaProvider } from '../../core/providers/ollama';
import { OpenAICompatibleProvider } from '../../core/providers/openaiCompatible';
import type { LLMProvider, ModelInfo } from '../../core/providers/types';
import type { ChatMode } from '../../core/protocol/models';
import { Session, SessionMeta, SessionStore } from '../../core/sessions/sessionStore';
import { pruneScratch, removeScratch, scratchDirFor } from '../../core/sessions/scratch';
import { resolveToolPath } from '../../core/tools/fsutil';
import { userConfigDir } from '../../core/customization/locations';
import { availableShells } from '../../core/util/shell';
import { CheckpointStore } from '../../core/checkpoints/checkpointStore';
import { BackgroundJobs } from '../../core/tools/jobs';
import { showJobs } from './jobsUi';
import { ApprovalBroker } from '../../core/permissions/approvalBroker';
import { QuestionBroker } from '../../core/agent/questionBroker';
import type { QuestionResponse } from '../../core/protocol/questions';
import { createModelClassifier } from '../../core/permissions/modelClassifier';
import { PermissionService } from '../../core/permissions/permissionService';
import type { ApprovalDecision, PermissionMode } from '../../core/protocol/permissions';
import { registerBuiltinTools } from '../../core/tools/builtin';
import { createWorkspaceFs } from '../../core/tools/workspaceFs';
import { ToolRegistry } from '../../core/tools/registry';
import { VsCodeConfigSource } from './config';
import { planCompaction, summarizeConversation } from '../../core/context/compactor';
import { loadProjectRules } from '../../core/context/projectRules';
import { generateTitle, sessionToMarkdown } from '../../core/context/sessionUtils';
import { messageTokens } from '../../core/agent/agent';
import type { AttachmentRef } from '../../core/protocol/webview';
import { mentionRefs, mergeRefs, pickFiles, resolveAttachments, searchMentions } from './attachments';
import { McpManager } from '../../core/mcp/manager';
import type { SlashCommandInfo } from '../../core/protocol/webview';
import { expandPromptCommand, loadPromptCommands, PromptCommand } from '../../core/context/promptCommands';
import { inputResolver, openMcpConfig, vscodeUserSources } from './mcpHost';
import type { VsCodeHost } from './vscodeHost';

export const PROPOSED_SCHEME = 'codepilot-proposed';

export interface WebviewSink {
  post(msg: ToWebview): void;
}

/**
 * Owns chat state for the VS Code host: current session, models, connection, running turn.
 * Any number of views (sidebar, editor tab) can attach and render the same state.
 */
export class ChatController implements vscode.Disposable {
  private provider: LLMProvider;
  readonly capabilities: CapabilityService;
  readonly agent: Agent;
  readonly tools = new ToolRegistry();
  readonly approvals = new ApprovalBroker();
  readonly questions = new QuestionBroker();
  /** commands running in the background (servers, watchers) */
  readonly jobs = new BackgroundJobs();
  readonly mcp: McpManager;
  private readonly secrets: vscode.SecretStorage;
  readonly permissions: PermissionService;
  readonly checkpoints: CheckpointStore;
  /** proposed file contents for the diff editor, keyed by virtual uri path */
  readonly proposed = new Map<string, string>();
  private readonly store: SessionStore;

  private views = new Set<WebviewSink>();
  private session: Session;
  private sessions: SessionMeta[] = [];
  private models: ModelSummary[] = [];
  private connection: ConnectionState;
  private abort: AbortController | undefined;
  private refreshing: Promise<void> | undefined;
  private disposables: vscode.Disposable[] = [];

  private readonly stateEmitter = new vscode.EventEmitter<void>();
  /** fires when model / connection / busy state changes (status bar etc.) */
  readonly onDidChangeState = this.stateEmitter.event;

  constructor(
    private readonly host: VsCodeHost,
    private readonly config: VsCodeConfigSource,
    context: vscode.ExtensionContext
  ) {
    this.secrets = context.secrets;
    fs.mkdirSync(host.storageDir(), { recursive: true });
    this.provider = this.createProvider(config.get());
    this.capabilities = new CapabilityService(
      () => this.provider,
      () => this.config.get(),
      path.join(host.storageDir(), 'runtime-profiles.json')
    );
    registerBuiltinTools(this.tools, host, {
      web: {
        enabled: () => this.config.get().web.enabled,
        config: () => ({
          provider: this.config.get().web.searchProvider,
          searxngUrl: this.config.get().web.searxngUrl,
          braveApiKey: this.braveKey,
        }),
      },
    });
    this.mcp = new McpManager({
      host,
      config: () => this.config.get(),
      registry: this.tools,
      storageDir: host.storageDir(),
      hostSources: vscodeUserSources(context),
      resolveInput: inputResolver(context),
    });
    const offMcp = this.mcp.onDidChange(() => this.broadcastState({ mcpServers: this.mcp.list(), slashCommands: this.slashCommands() }));
    this.disposables.push({ dispose: offMcp });
    // re-read MCP configs when any of the known files change
    const watcher = vscode.workspace.createFileSystemWatcher('**/{.mcp.json,.vscode/mcp.json,.cursor/mcp.json,.codepilot/mcp.json}');
    const onCfg = () => void this.mcp.reload();
    watcher.onDidChange(onCfg);
    watcher.onDidCreate(onCfg);
    watcher.onDidDelete(onCfg);
    this.disposables.push(watcher);
    this.permissions = new PermissionService({
      config: () => this.config.get(),
      host,
      classify: createModelClassifier({
        provider: () => this.provider,
        config: () => this.config.get(),
        capabilities: this.capabilities,
        host,
      }),
    });
    this.checkpoints = new CheckpointStore(host.storageDir());
    this.agent = new Agent({
      provider: () => this.provider,
      capabilities: this.capabilities,
      config: () => this.config.get(),
      host,
      tools: this.tools,
      permissions: this.permissions,
      approvals: this.approvals,
      questions: this.questions,
      checkpoints: this.checkpoints,
      jobs: this.jobs,
      persistRules: rules => this.persistAllowRules(rules),
    });
    const offJobs = this.jobs.onChange(() => this.stateEmitter.fire());
    this.disposables.push({ dispose: offJobs });
    const offApprovals = this.approvals.onDidChange(() => this.broadcastState({ approvals: this.approvals.list(this.session.id) }));
    this.disposables.push({ dispose: offApprovals });
    const offQuestions = this.questions.onDidChange(() => this.broadcastState({ questions: this.questions.list(this.session.id) }));
    this.disposables.push({ dispose: offQuestions });
    this.store = new SessionStore(
      host.storageDir(),
      () => this.config.get().history.maxSessions,
      async id => {
        // a deleted chat's background jobs (servers it started) are stopped
        this.jobs.stopSession(id);
        await Promise.all([this.checkpoints.deleteSession(id), removeScratch(host.storageDir(), id)]);
      }
    );
    this.session = this.store.create({ workspaceId: host.workspaceId() });
    this.connection = { status: 'connecting', provider: this.provider.displayName, baseUrl: this.providerUrl(config.get()) };

    let lastKey = this.providerKey(config.get());
    this.disposables.push(
      config.onDidChange(cfg => {
        if (this.providerKey(cfg) !== lastKey) {
          lastKey = this.providerKey(cfg);
          this.provider = this.createProvider(cfg);
          this.capabilities.clear();
          void this.refreshModels();
        } else {
          this.capabilities.resetContextChoices();
          void this.mcp.reload();
          this.rebuildSummaries();
          this.broadcastState({
            settings: { showThinking: cfg.chat.showThinking },
            models: this.models,
            mode: this.currentMode,
            permissionMode: cfg.permissions.mode,
          });
        }
      })
    );
  }

  /** API key for the OpenAI-compatible provider (SecretStorage) */
  private apiKey: string | undefined;
  /** Brave Search API key (SecretStorage) */
  private braveKey: string | undefined;

  async setBraveKey(key: string | undefined): Promise<void> {
    this.braveKey = key || undefined;
    if (key) {
      await this.secrets.store('web.braveApiKey', key);
    } else {
      await this.secrets.delete('web.braveApiKey');
    }
  }

  private providerKey(cfg: CoreConfig): string {
    return JSON.stringify([cfg.providers.active, this.providerUrl(cfg), cfg.providers.openaiCompatible.name]);
  }

  private providerUrl(cfg: CoreConfig): string {
    return cfg.providers.active === 'openai-compatible' ? cfg.providers.openaiCompatible.baseUrl : cfg.providers.ollama.baseUrl;
  }

  private createProvider(cfg: CoreConfig): LLMProvider {
    if (cfg.providers.active === 'openai-compatible') {
      return new OpenAICompatibleProvider({
        baseUrl: cfg.providers.openaiCompatible.baseUrl,
        apiKey: this.apiKey,
        displayName: cfg.providers.openaiCompatible.name,
      });
    }
    return new OllamaProvider({ baseUrl: cfg.providers.ollama.baseUrl });
  }

  /** Set (or clear) the API key and reconnect. */
  async setApiKey(key: string | undefined): Promise<void> {
    this.apiKey = key || undefined;
    if (key) {
      await this.secrets.store('openaiCompatible.apiKey', key);
    } else {
      await this.secrets.delete('openaiCompatible.apiKey');
    }
    this.provider = this.createProvider(this.config.get());
    this.capabilities.clear();
    await this.refreshModels();
  }

  // ------------------------------------------------------------------ lifecycle

  async init(): Promise<void> {
    this.apiKey = await this.secrets.get('openaiCompatible.apiKey');
    this.braveKey = await this.secrets.get('web.braveApiKey');
    if (this.apiKey && this.config.get().providers.active === 'openai-compatible') {
      this.provider = this.createProvider(this.config.get());
    }
    // CodePilot opens on a new chat (earlier chats are in History). It must stay the one the view
    // shows: switching to another session here, after the view has drawn this one, sent the first
    // message into the previous chat.
    await this.refreshSessions();
    void pruneScratch(this.host.storageDir(), [...this.sessions.map(s => s.id), this.session.id]).then(n => {
      if (n) {
        this.host.log.info(`Removed ${n} scratch folder(s) of deleted chats`);
      }
    });
    void this.mcp.reload();
    await this.refreshModels();
  }

  /** Commands for the composer's "/" menu. */
  slashCommands(): SlashCommandInfo[] {
    const builtin: SlashCommandInfo[] = [
      { name: 'compact', description: 'Summarize older messages to free up context', source: 'builtin' },
      { name: 'new', description: 'Start a new chat', source: 'builtin' },
      { name: 'retry', description: 'Run the last message again', source: 'builtin' },
      { name: 'export', description: 'Export this chat as Markdown', source: 'builtin' },
      { name: 'jobs', description: 'See and stop commands running in the background', source: 'builtin' },
    ];
    const mcp: SlashCommandInfo[] = this.mcp
      .list()
      .filter(s => s.status === 'running')
      .flatMap(s =>
        s.prompts.map(p => ({
          name: `mcp.${s.name}.${p.name}`,
          description: p.description ?? `Prompt from MCP server ${s.name}`,
          source: 'mcp' as const,
          server: s.name,
          prompt: p.name,
        }))
      );
    return [...builtin, ...this.extraSlashCommands(), ...mcp];
  }

  /** Built-in prompts, skills, custom agents and prompt files, as slash commands. */
  promptCommands(): PromptCommand[] {
    return loadPromptCommands(this.host.workspaceRoot(), undefined, this.host.builtins());
  }

  /** /explain, /fix …, skills, agents and prompt files from .codepilot/prompts */
  private extraSlashCommands(): SlashCommandInfo[] {
    const kind = (c: PromptCommand) => {
      const builtin = c.scope === 'builtin' ? 'built-in ' : '';
      return c.source === 'prompt-file'
        ? ` (${path.basename(c.file ?? '')})`
        : c.source === 'skill' || c.source === 'agent'
          ? ` (${builtin}${c.source})`
          : '';
    };
    return this.promptCommands().map(c => ({ name: c.name, description: c.description + kind(c), source: c.source }));
  }

  async mcpAction(server: string, action: 'start' | 'stop' | 'restart' | 'enable' | 'disable' | 'trust' | 'log'): Promise<void> {
    const disabled = this.config.get().mcp.disabledServers;
    switch (action) {
      case 'trust': {
        const cfg = this.mcp.configOf(server);
        const what = cfg?.command ? `run the command:\n\n${[cfg.command, ...(cfg.args ?? [])].join(' ')}` : `connect to ${cfg?.url}`;
        const ok = await vscode.window.showWarningMessage(
          `Trust MCP server "${server}" from ${cfg?.source}?`,
          {
            modal: true,
            detail: `This workspace wants CodePilot to ${what}\n\nOnly trust servers from sources you trust — they run with your permissions.`,
          },
          'Trust and start'
        );
        if (ok) {
          await this.mcp.trustAndStart(server);
        }
        break;
      }
      case 'start':
      case 'restart':
        await this.mcp.restart(server);
        break;
      case 'stop':
        await this.mcp.stop(server);
        break;
      case 'enable':
        await this.config.update(
          'mcp.disabledServers',
          disabled.filter(s => s !== server)
        );
        break;
      case 'disable':
        await this.config.update('mcp.disabledServers', [...new Set([...disabled, server])]);
        break;
      case 'log': {
        const doc = await vscode.workspace.openTextDocument({
          content: this.mcp.log(server).join('\n') || '(no output yet)',
          language: 'log',
        });
        await vscode.window.showTextDocument(doc, { preview: true });
        break;
      }
    }
  }

  async toggleMcpTool(server: string, tool: string, enabled: boolean): Promise<void> {
    const key = `${server}/${tool}`;
    const current = this.config.get().mcp.disabledTools;
    const next = enabled ? current.filter(t => t !== key) : [...new Set([...current, key])];
    await this.config.update('mcp.disabledTools', next);
  }

  async runMcpPrompt(server: string, prompt: string): Promise<void> {
    const view = this.mcp.list().find(s => s.name === server);
    const p = view?.prompts.find(x => x.name === prompt);
    if (!p) {
      return;
    }
    const args: Record<string, string> = {};
    for (const a of p.arguments) {
      const v = await vscode.window.showInputBox({
        title: `${server}: ${prompt}`,
        prompt: a.description ?? a.name,
        placeHolder: a.name + (a.required ? '' : ' (optional)'),
        ignoreFocusOut: true,
      });
      if (v === undefined) {
        return;
      }
      if (v || a.required) {
        args[a.name] = v;
      }
    }
    try {
      const text = await this.mcp.getPrompt(server, prompt, args);
      this.prefill(text, false);
    } catch (err) {
      void vscode.window.showErrorMessage(`CodePilot: ${(err as Error).message}`);
    }
  }

  attach(view: WebviewSink): vscode.Disposable {
    this.views.add(view);
    return new vscode.Disposable(() => this.views.delete(view));
  }

  dispose(): void {
    this.abort?.abort();
    // no process outlives VS Code
    this.jobs.stopAll();
    void this.mcp.dispose();
    this.disposables.forEach(d => d.dispose());
    this.stateEmitter.dispose();
  }

  // ------------------------------------------------------------------ state

  /** the model server in use */
  get llm(): LLMProvider {
    return this.provider;
  }

  get vscodeHost(): VsCodeHost {
    return this.host;
  }

  get defaultMode(): ChatMode {
    return this.config.get().agent.defaultMode;
  }

  /** Restore a checkpoint taken outside the sidebar (e.g. native chat). */
  async restoreCheckpoint(sessionId: string, turnId: string): Promise<void> {
    const ok = await vscode.window.showWarningMessage('Revert the files changed in this response?', { modal: true }, 'Revert');
    if (ok !== 'Revert') {
      return;
    }
    try {
      const files = await this.checkpoints.restore(sessionId, turnId, createWorkspaceFs(this.host));
      void vscode.window.showInformationMessage(`CodePilot: reverted ${files.length} file(s).`);
    } catch (err) {
      void vscode.window.showErrorMessage(`CodePilot: could not revert: ${(err as Error).message}`);
    }
  }

  getProvider(): LLMProvider {
    return this.provider;
  }

  get currentModel(): string {
    return this.config.get().models.chat;
  }

  /** the embedding model for the workspace index: the configured one if installed, else the first installed; undefined if none */
  get embeddingModel(): string | undefined {
    return pickEmbeddingModel(this.modelInfos, this.config.get().models.embedding);
  }

  /** mode for the current session (falls back to the configured default) */
  get currentMode(): ChatMode {
    return this.session.mode ?? this.config.get().agent.defaultMode;
  }

  async selectMode(mode: ChatMode): Promise<void> {
    this.session.mode = mode;
    // remember as default for new chats
    if (mode !== this.config.get().agent.defaultMode) {
      await this.config.update('agent.defaultMode', mode);
    }
    this.broadcastState({ mode });
    if (this.session.messages.length) {
      await this.persist(this.session);
    }
  }

  get busy(): boolean {
    return !!this.abort;
  }

  get connectionState(): ConnectionState {
    return this.connection;
  }

  get modelSummaries(): ModelSummary[] {
    return this.models;
  }

  fullState(): WebviewState {
    return {
      connection: this.connection,
      models: this.models,
      currentModel: this.currentModel,
      session: this.sessionView(),
      sessions: this.sessions,
      busy: this.busy,
      mode: this.currentMode,
      hasWorkspace: !!this.host.workspaceRoot(),
      permissionMode: this.config.get().permissions.mode,
      approvals: this.approvals.list(this.session.id),
      questions: this.questions.list(this.session.id),
      canPullModels: this.provider instanceof OllamaProvider,
      recommendedModels: recommendModels(os.totalmem()),
      pull: this.pullState,
      rulesFiles: this.rulesFiles(),
      mcpServers: this.mcp.list(),
      slashCommands: this.slashCommands(),
      workspaceId: this.host.workspaceId(),
      settings: { showThinking: this.config.get().chat.showThinking },
    };
  }

  private post(msg: ToWebview): void {
    for (const v of this.views) {
      v.post(msg);
    }
  }

  private broadcastState(state: Partial<WebviewState>): void {
    this.post({ type: 'state', state });
  }

  private sessionView() {
    const s = this.session;
    return { id: s.id, title: s.title, messages: s.messages, checkpoints: s.checkpoints, summary: s.summary };
  }

  private rulesFiles(): string[] {
    return this.config.get().context.projectRules ? loadProjectRules(this.host.workspaceRoot()).files : [];
  }

  private llmDeps() {
    return { provider: () => this.provider, config: () => this.config.get(), capabilities: this.capabilities };
  }

  private postSession(): void {
    this.broadcastState({
      session: this.sessionView(),
      mode: this.currentMode,
      approvals: this.approvals.list(this.session.id),
      questions: this.questions.list(this.session.id),
    });
  }

  private async refreshSessions(): Promise<void> {
    this.sessions = await this.store.list();
    this.broadcastState({ sessions: this.sessions });
  }

  // ------------------------------------------------------------------ models

  refreshModels(): Promise<void> {
    this.refreshing ??= this.doRefreshModels().finally(() => (this.refreshing = undefined));
    return this.refreshing;
  }

  private modelInfos: ModelInfo[] = [];
  private pullState?: PullState;
  private pullAbort?: AbortController;

  cancelPull(): void {
    this.pullAbort?.abort();
  }

  /** Download a model with Ollama, then select it (chat) or use it for completions. */
  async pullModel(model: string, purpose: ModelPurpose = 'chat', report?: (s: PullState) => void): Promise<boolean> {
    model = model.trim();
    if (!model || !(this.provider instanceof OllamaProvider)) {
      void vscode.window.showWarningMessage("Downloading models is only possible with Ollama. Use your server's own tools to add models.");
      return false;
    }
    if (this.pullAbort) {
      void vscode.window.showInformationMessage(`Already downloading ${this.pullState?.model}.`);
      return false;
    }
    const provider = this.provider;
    const abort = (this.pullAbort = new AbortController());
    let last = 0;
    const update = (s: PullState | undefined) => {
      this.pullState = s;
      this.broadcastState({ pull: s });
      if (s) {
        report?.(s);
      }
    };
    update({ model, status: 'starting' });
    this.host.log.info(`Pulling ${model}`);
    try {
      await provider.pull(
        model,
        p => {
          const now = Date.now();
          if (now - last > 250 || p.fraction === 1) {
            last = now;
            update({ model, status: p.status, fraction: p.fraction });
          }
        },
        abort.signal
      );
      // the last steps ("writing manifest", "success") can be dropped by the throttling above
      report?.({ model, status: 'done', fraction: 1 });
      update(undefined);
      this.host.log.info(`Pulled ${model}`);
    } catch (err) {
      const cancelled = abort.signal.aborted;
      const error = cancelled ? 'Download cancelled.' : (err as Error).message;
      this.host.log.warn(`Pull of ${model} failed: ${error}`);
      update({ model, status: 'failed', error });
      setTimeout(() => this.pullState?.model === model && !this.pullAbort && update(undefined), cancelled ? 1500 : 15000);
      return false;
    } finally {
      this.pullAbort = undefined;
    }
    // the download is done: the rest (model list, settings) never holds up the progress notification
    void this.usePulledModel(model, purpose).catch(err => this.host.log.warn(`After downloading ${model}: ${(err as Error).message}`));
    return true;
  }

  /**
   * Put a downloaded model to use: as the chat model, for completions, or — whatever it was downloaded
   * for — as the embedding model when it is one (an embedding model can't chat).
   */
  private async usePulledModel(model: string, purpose: ModelPurpose): Promise<void> {
    await this.refreshModels();
    const { id: installed, role } = pulledModelRole(this.modelInfos, model, purpose, id => this.capabilities.peek(id));
    if (role === 'chat') {
      await this.selectModel(installed);
    } else {
      const key = role === 'completion' ? 'completion' : 'embedding';
      if (!this.config.get().models[key]) {
        await this.config.update(`models.${key}`, installed);
      }
      this.stateEmitter.fire();
    }
    const forWhat = role === 'completion' ? ' for inline completions' : role === 'embedding' ? ' for the workspace index' : '';
    void vscode.window.showInformationMessage(`${installed} is ready${forWhat}.`);
  }

  private async doRefreshModels(): Promise<void> {
    const baseUrl = this.providerUrl(this.config.get());
    this.connection = { status: 'connecting', provider: this.provider.displayName, baseUrl };
    this.broadcastState({ connection: this.connection });
    this.stateEmitter.fire();
    try {
      const signal = AbortSignal.timeout(10_000);
      const version = this.provider instanceof OllamaProvider ? await this.provider.version(signal) : undefined;
      this.modelInfos = await this.provider.listModels(signal);
      this.capabilities.ingest(this.modelInfos);
      // fetch capabilities for models the listing didn't describe (older servers)
      await Promise.all(this.modelInfos.filter(m => !m.capabilities).map(m => this.capabilities.get(m.id, signal)));
      await this.capabilities.refreshRuntime(signal);
      this.connection = { status: 'connected', provider: this.provider.displayName, baseUrl, version };
      this.host.log.info(`Connected to ${this.provider.displayName} ${version ?? ''} at ${baseUrl}: ${this.modelInfos.length} models`);
      await this.ensureModelSelected();
    } catch (err) {
      this.modelInfos = [];
      this.connection = {
        status: 'error',
        provider: this.provider.displayName,
        baseUrl,
        error: err instanceof Error ? err.message : String(err),
      };
      this.host.log.warn(`Model refresh failed: ${this.connection.error}`);
    }
    this.rebuildSummaries();
    this.broadcastState({
      connection: this.connection,
      models: this.models,
      currentModel: this.currentModel,
      canPullModels: this.provider instanceof OllamaProvider,
    });
    this.stateEmitter.fire();
  }

  private rebuildSummaries(): void {
    this.models = this.modelInfos.map(m => this.capabilities.summarize(m)).filter(m => !m.capabilities?.embedding);
  }

  /** Pick a sensible default when no model is configured or the configured one is gone. */
  private async ensureModelSelected(): Promise<void> {
    const current = this.currentModel;
    if (current && this.modelInfos.some(m => m.id === current)) {
      return;
    }
    const chatModels = this.modelInfos.filter(m => {
      const c = this.capabilities.peek(m.id);
      return !c || (c.completion && !c.embedding);
    });
    const score = (m: ModelInfo) => {
      const c = this.capabilities.peek(m.id);
      return (c?.tools ? 4 : 0) + (c?.remote ? 0 : 2);
    };
    const pick = [...chatModels].sort((a, b) => score(b) - score(a))[0];
    if (pick && pick.id !== current) {
      if (current) {
        this.host.log.warn(`Configured model "${current}" not found; switching to ${pick.id}`);
      }
      await this.config.update('models.chat', pick.id);
    }
  }

  async selectModel(model: string): Promise<void> {
    await this.config.update('models.chat', model);
    // a slow or unreachable server must not hold up whoever is waiting (e.g. a progress notification)
    await this.capabilities.get(model, AbortSignal.timeout(15_000));
    this.rebuildSummaries();
    this.broadcastState({ currentModel: model, models: this.models });
    this.stateEmitter.fire();
  }

  /** Set (tokens > 0) or clear (0) the context size for one model. Saved in user settings (`context.perModel`). */
  async setContextSize(model: string, tokens: number): Promise<void> {
    const next = { ...this.config.get().context.perModel };
    if (tokens > 0) {
      next[model] = Math.floor(tokens);
    } else {
      delete next[model];
    }
    await this.config.update('context.perModel', Object.keys(next).length ? next : undefined);
    this.capabilities.resetContextChoices();
    this.rebuildSummaries();
    this.broadcastState({ models: this.models });
    this.stateEmitter.fire();
    this.host.log.info(
      `Context for ${model}: ${tokens > 0 ? tokens : 'automatic'} (now ${this.capabilities.effectiveContext(model)} tokens)`
    );
  }

  // ------------------------------------------------------------------ webview messages

  async handle(msg: FromWebview, view: WebviewSink): Promise<void> {
    switch (msg.type) {
      case 'ready':
        view.post({ type: 'state', state: this.fullState() });
        break;
      case 'send':
        await this.send(msg.text, msg.attachments);
        break;
      case 'edit_message':
        await this.editMessage(msg.messageId, msg.text, msg.attachments);
        break;
      case 'retry':
        await this.retry();
        break;
      case 'compact':
        await this.compact(true);
        break;
      case 'export_session':
        await this.exportSession(msg.id);
        break;
      case 'mcp_action':
        await this.mcpAction(msg.server, msg.action);
        break;
      case 'mcp_toggle_tool':
        await this.toggleMcpTool(msg.server, msg.tool, msg.enabled);
        break;
      case 'mcp_open_config':
        await openMcpConfig(this.host.workspaceRoot());
        break;
      case 'mcp_reload':
        await this.mcp.reload();
        break;
      case 'run_mcp_prompt':
        await this.runMcpPrompt(msg.server, msg.prompt);
        break;
      case 'show_jobs':
        await showJobs(this.jobs);
        break;
      case 'pick_files': {
        const { files, errors } = await pickFiles();
        if (errors.length) {
          void vscode.window.showWarningMessage(`CodePilot: ${errors.join(' ')}`);
        }
        if (files.length) {
          view.post({ type: 'picked_files', files });
        }
        break;
      }
      case 'search_mentions':
        view.post({ type: 'mention_results', requestId: msg.requestId, items: await searchMentions(msg.query, this.host) });
        break;
      case 'stop':
        this.stop();
        break;
      case 'new_chat':
        this.newChat();
        break;
      case 'open_session':
        await this.openSession(msg.id);
        break;
      case 'delete_session':
        await this.deleteSession(msg.id);
        break;
      case 'rename_session':
        await this.renameSession(msg.id, msg.title);
        break;
      case 'select_model':
        await this.selectModel(msg.model);
        break;
      case 'set_context':
        await this.setContextSize(msg.model, msg.tokens);
        break;
      case 'select_mode':
        await this.selectMode(msg.mode);
        break;
      case 'select_permission_mode':
        await this.config.update('permissions.mode', msg.mode);
        this.broadcastState({ permissionMode: msg.mode });
        break;
      case 'approval_response':
        this.approvals.resolve(msg.id, msg.decision);
        break;
      case 'question_response':
        this.questions.resolve(msg.id, msg.response);
        break;
      case 'undo_turn':
        await this.undoTurn(msg.turnId);
        break;
      case 'open_diff':
        await this.openDiff(msg.path, msg.proposed);
        break;
      case 'open_file':
        await this.openFile(msg.path, msg.line);
        break;
      case 'open_terminal':
        this.openTerminal(msg.command, msg.cwd, msg.shellPath);
        break;
      case 'refresh_models':
        await this.refreshModels();
        break;
      case 'pull_model':
        await this.pullModel(msg.model, msg.purpose);
        break;
      case 'cancel_pull':
        this.pullAbort?.abort();
        break;
      case 'open_external':
        if (/^https:\/\//.test(msg.url)) {
          await vscode.env.openExternal(vscode.Uri.parse(msg.url));
        }
        break;
      case 'open_settings':
        await vscode.commands.executeCommand('workbench.action.openSettings', '@ext:nishant-vscode-ext.code-pilot');
        break;
      case 'insert_code':
        await insertIntoEditor(msg.code);
        break;
      case 'new_file': {
        const doc = await vscode.workspace.openTextDocument({ content: msg.code, language: msg.language || undefined });
        await vscode.window.showTextDocument(doc);
        break;
      }
    }
  }

  // ------------------------------------------------------------------ chat actions

  async send(text: string, attachments: AttachmentRef[] = []): Promise<void> {
    text = text.trim();
    // /explain, /fix, prompt files …
    let modeOverride: ChatMode | undefined;
    let agent: string | undefined;
    const expanded = expandPromptCommand(text, this.promptCommands());
    if (expanded) {
      text = expanded.text;
      modeOverride = expanded.command.mode;
      agent = expanded.command.agent;
      const editor = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0];
      const hasContext = attachments.some(a => a.kind === 'selection' || a.kind === 'file');
      if (expanded.command.attachSelection && !hasContext && editor) {
        attachments = [...attachments, { kind: 'selection' }];
      }
      if (expanded.command.attachProblems && editor && !attachments.some(a => a.kind === 'problems')) {
        const rel = vscode.workspace.asRelativePath(editor.document.uri);
        const diags = await this.host.diagnostics(rel);
        if (diags.some(d => d.severity === 'error' || d.severity === 'warning')) {
          attachments = [...attachments, { kind: 'problems', path: rel }];
        }
      }
    }
    if ((!text && attachments.length === 0 && !this.pendingParts?.length) || this.busy) {
      return;
    }
    const model = this.currentModel;
    if (!model) {
      void vscode.window.showWarningMessage('CodePilot: no model selected. Is Ollama running with at least one model?', 'Retry').then(r => {
        if (r) {
          void this.refreshModels();
        }
      });
      return;
    }

    if (attachments.some(a => a.kind === 'image') && !this.capabilities.peek(model)?.vision) {
      void vscode.window.showWarningMessage(
        `CodePilot: ${model} cannot see images. Pick a model with the vision badge, or remove the image.`
      );
      return;
    }

    const session = this.session;
    const numCtx = this.capabilities.effectiveContext(model);
    // inline @references in the text, then the chips (a chip for the same file is dropped)
    const refs = mergeRefs(attachments, await mentionRefs(text, this.host), this.host.workspaceRoot());
    const { parts: attached, errors } = await resolveAttachments(refs, this.host, Math.floor(numCtx * 3.5 * 0.35), {
      vision: !!this.capabilities.peek(model)?.vision,
      scratchDir: scratchDirFor(this.host.storageDir(), session.id),
    });
    if (errors.length) {
      void vscode.window.showWarningMessage(`CodePilot: ${errors.join(' ')}`);
    }
    const parts: Part[] = [...(this.pendingParts ?? []), ...attached];
    if (text.trim()) {
      parts.push({ type: 'text', text });
    }
    const userMsg: Message = { id: newId('m'), role: 'user', parts, createdAt: Date.now() };
    session.messages.push(userMsg);
    session.model = model;
    session.mode = this.currentMode;
    const turnMode = modeOverride ?? session.mode;
    this.abort = new AbortController();
    this.broadcastState({ busy: true });
    this.postSession();
    this.stateEmitter.fire();
    await this.persist(session);

    const firstTurn = !session.titled && session.messages.filter(m => m.role === 'user').length === 1;
    try {
      if (this.config.get().context.autoCompact) {
        await this.compact(false, this.abort.signal);
      }
      for await (const ev of this.agent.runTurn(this.historyForModel(session), {
        model,
        mode: turnMode,
        signal: this.abort.signal,
        sessionId: session.id,
        userMessageId: userMsg.id,
        summary: session.summary?.text,
        agent,
      })) {
        this.onAgentEvent(session, ev);
      }
    } finally {
      this.abort = undefined;
      this.broadcastState({ busy: false });
      this.stateEmitter.fire();
      await this.persist(session);
      if (session === this.session) {
        this.rebuildSummaries(); // speed stats may have changed
        this.broadcastState({ models: this.models });
      }
    }
    if (firstTurn) {
      void this.autoTitle(session);
    }
  }

  /** Messages the model sees: everything after the compacted summary. */
  private historyForModel(session: Session): Message[] {
    const s = session.summary;
    if (!s) {
      return session.messages.slice();
    }
    const idx = session.messages.findIndex(m => m.id === s.upToMessageId);
    return idx >= 0 ? session.messages.slice(idx + 1) : session.messages.slice();
  }

  /**
   * Summarize older messages when the conversation no longer fits comfortably
   * (or always, when `force` is set — the /compact command).
   */
  async compact(force: boolean, signal?: AbortSignal): Promise<void> {
    const session = this.session;
    const model = this.currentModel;
    if (!model) {
      return;
    }
    const history = this.historyForModel(session);
    const budget = this.capabilities.effectiveContext(model) - 3000; // system prompt + tools + output
    const plan = planCompaction(history, budget, { force });
    if (!plan) {
      if (force) {
        void vscode.window.showInformationMessage('CodePilot: nothing to compact yet.');
      }
      return;
    }
    const toSummarize = history.slice(0, plan.splitIndex);
    const ownAbort = signal ? undefined : new AbortController();
    const notice = (message: string, level: 'info' | 'warning' = 'info') =>
      this.post({ type: 'agent_event', sessionId: session.id, event: { type: 'notice', level, code: 'compacted', message } });
    if (!signal) {
      this.abort = ownAbort;
      this.broadcastState({ busy: true });
    }
    notice(`Summarizing ${toSummarize.length} earlier messages to free up context…`);
    try {
      const text = await summarizeConversation(this.llmDeps(), {
        messages: toSummarize,
        previousSummary: session.summary?.text,
        signal: signal ?? ownAbort!.signal,
      });
      if (!text) {
        throw new Error('the model returned an empty summary');
      }
      const before = toSummarize.reduce((n, m) => n + messageTokens(m), 0);
      session.summary = {
        text,
        upToMessageId: toSummarize[toSummarize.length - 1].id,
        messageCount: (session.summary?.messageCount ?? 0) + toSummarize.length,
        createdAt: Date.now(),
      };
      await this.persist(session);
      this.postSession();
      notice(`Compacted ${toSummarize.length} messages (~${Math.round(before / 100) / 10}K tokens) into a summary.`);
    } catch (err) {
      if (!(signal ?? ownAbort!.signal).aborted) {
        this.host.log.warn(`Compaction failed: ${(err as Error).message}`);
        notice(`Could not summarize the conversation (${(err as Error).message}). Older messages will be dropped instead.`, 'warning');
      }
    } finally {
      if (!signal) {
        this.abort = undefined;
        this.broadcastState({ busy: false });
      }
    }
  }

  private async autoTitle(session: Session): Promise<void> {
    const user = session.messages.find(m => m.role === 'user');
    const answer = [...session.messages].reverse().find(m => m.role === 'assistant' && textOf(m).trim());
    if (!user || !answer || session.titled) {
      return;
    }
    try {
      const title = await generateTitle(this.llmDeps(), textOf(user) || 'attachments', textOf(answer), AbortSignal.timeout(30_000));
      if (title && !session.titled) {
        session.title = title;
        session.titled = true;
        await this.persist(session);
      }
    } catch (err) {
      this.host.log.warn(`Auto title failed: ${(err as Error).message}`);
    }
  }

  /** Remove `messageId` and everything after it, offering to revert file changes made in those turns. */
  private async truncateFrom(messageId: string): Promise<boolean> {
    const session = this.session;
    const idx = session.messages.findIndex(m => m.id === messageId);
    if (idx < 0) {
      return false;
    }
    const removedIds = new Set(session.messages.slice(idx).map(m => m.id));
    const affected = (session.checkpoints ?? []).filter(c => c.userMessageId && removedIds.has(c.userMessageId) && !c.restored);
    if (affected.length) {
      const files = [...new Set(affected.flatMap(c => c.files))];
      const choice = await vscode.window.showWarningMessage(
        `The later messages changed ${files.length} file(s). Revert those changes too?`,
        { modal: true, detail: files.slice(0, 15).join('\n') },
        'Revert files',
        'Keep files'
      );
      if (!choice) {
        return false;
      }
      if (choice === 'Revert files') {
        const wfs = createWorkspaceFs(this.host);
        for (const cp of [...affected].reverse()) {
          await this.checkpoints
            .restore(session.id, cp.turnId, wfs)
            .catch(err => this.host.log.error(`Revert failed: ${(err as Error).message}`));
        }
      }
    }
    session.messages = session.messages.slice(0, idx);
    session.checkpoints = (session.checkpoints ?? []).filter(c => !c.userMessageId || !removedIds.has(c.userMessageId));
    if (session.summary && removedIds.has(session.summary.upToMessageId)) {
      session.summary = undefined;
    }
    this.postSession();
    return true;
  }

  async editMessage(messageId: string, text: string, attachments?: AttachmentRef[]): Promise<void> {
    if (this.busy) {
      return;
    }
    const original = this.session.messages.find(m => m.id === messageId);
    // keep the original attachments unless new ones were given
    const keptParts = attachments === undefined ? (original?.parts.filter(p => p.type === 'attachment' || p.type === 'image') ?? []) : [];
    if (!(await this.truncateFrom(messageId))) {
      return;
    }
    if (keptParts.length) {
      await this.sendWithParts(text, keptParts);
    } else {
      await this.send(text, attachments ?? []);
    }
  }

  /** Re-run the last user message. */
  async retry(): Promise<void> {
    if (this.busy) {
      return;
    }
    const lastUser = [...this.session.messages].reverse().find(m => m.role === 'user');
    if (!lastUser) {
      return;
    }
    const kept = lastUser.parts.filter(p => p.type === 'attachment' || p.type === 'image');
    const text = textOf(lastUser);
    if (await this.truncateFrom(lastUser.id)) {
      await this.sendWithParts(text, kept);
    }
  }

  /** Send with already-resolved attachment parts (edit / retry). */
  private async sendWithParts(text: string, parts: Part[]): Promise<void> {
    if (parts.length === 0) {
      return this.send(text);
    }
    this.pendingParts = parts;
    try {
      await this.send(text || ' ');
    } finally {
      this.pendingParts = undefined;
    }
  }

  private pendingParts: Part[] | undefined;

  async exportSession(id?: string): Promise<void> {
    const session = !id || id === this.session.id ? this.session : await this.store.load(id);
    if (!session || session.messages.length === 0) {
      void vscode.window.showInformationMessage('CodePilot: this chat is empty.');
      return;
    }
    const doc = await vscode.workspace.openTextDocument({ content: sessionToMarkdown(session), language: 'markdown' });
    await vscode.window.showTextDocument(doc);
  }

  private onAgentEvent(session: Session, ev: AgentEvent): void {
    if (ev.type === 'files_changed') {
      (session.checkpoints ??= []).push(ev.checkpoint);
    }
    if (ev.type === 'message_end') {
      const hasContent = ev.message.parts.length > 0 || ev.message.status === 'error';
      if (hasContent) {
        session.messages.push(ev.message);
      }
    }
    if (session === this.session) {
      this.post({ type: 'agent_event', sessionId: session.id, event: ev });
    }
  }

  private async persist(session: Session): Promise<void> {
    try {
      await this.store.save(session);
      if (session === this.session) {
        this.broadcastState({ session: this.sessionView() });
      }
      await this.refreshSessions();
    } catch (err) {
      this.host.log.error(`Failed to save session: ${(err as Error).message}`);
    }
  }

  // ------------------------------------------------------------------ permissions & edits

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    await this.config.update('permissions.mode', mode);
    this.broadcastState({ permissionMode: mode });
  }

  resolveQuestion(id: string, response: QuestionResponse): void {
    this.questions.resolve(id, response);
  }

  resolveApproval(id: string, decision: ApprovalDecision): void {
    this.approvals.resolve(id, decision);
  }

  /** "Always allow": add rules to workspace settings (or user settings without a workspace). */
  private async persistAllowRules(rules: string[]): Promise<void> {
    const target = this.host.workspaceRoot() ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
    const inspect = vscode.workspace.getConfiguration('ai-assistant').inspect<string[]>('permissions.allow');
    const current = (target === vscode.ConfigurationTarget.Workspace ? inspect?.workspaceValue : inspect?.globalValue) ?? [];
    const next = [...new Set([...current, ...rules])];
    await this.config.update('permissions.allow', next, target);
    this.host.log.info(`Saved permission rules: ${rules.join(', ')}`);
  }

  /** Restore files to their state before `turnId`, undoing that turn and all later turns. */
  async undoTurn(turnId: string): Promise<void> {
    const session = this.session;
    const cps = session.checkpoints ?? [];
    const idx = cps.findIndex(c => c.turnId === turnId);
    if (idx < 0) {
      return;
    }
    const toRestore = cps
      .slice(idx)
      .filter(c => !c.restored)
      .reverse();
    const files = [...new Set(toRestore.flatMap(c => c.files))];
    const later = toRestore.length > 1 ? ` This also undoes ${toRestore.length - 1} later turn(s).` : '';
    const ok = await vscode.window.showWarningMessage(
      `Revert ${files.length} file(s) to how they were before this turn?${later}`,
      { modal: true, detail: files.slice(0, 15).join('\n') + (files.length > 15 ? '\n…' : '') },
      'Revert'
    );
    if (ok !== 'Revert') {
      return;
    }
    const wfs = createWorkspaceFs(this.host);
    try {
      for (const cp of toRestore) {
        await this.checkpoints.restore(session.id, cp.turnId, wfs);
        cp.restored = true;
      }
      void vscode.window.showInformationMessage(`CodePilot: reverted ${files.length} file(s).`);
    } catch (err) {
      void vscode.window.showErrorMessage(`CodePilot: could not revert all files: ${(err as Error).message}`);
    }
    await this.persist(session);
    this.postSession();
  }

  private async openDiff(rel: string, proposedContent: string): Promise<void> {
    // workspace-relative, or ~/.codepilot/… for the user's own skills and agents
    const abs = this.resolveShownPath(rel);
    if (!abs) {
      return;
    }
    const key = `/${Date.now()}/${rel}`;
    this.proposed.set(key, proposedContent);
    if (this.proposed.size > 20) {
      this.proposed.delete(this.proposed.keys().next().value!);
    }
    const right = vscode.Uri.from({ scheme: PROPOSED_SCHEME, path: key });
    const left = fs.existsSync(abs) ? vscode.Uri.file(abs) : vscode.Uri.from({ scheme: PROPOSED_SCHEME, path: `/empty/${rel}` });
    await vscode.commands.executeCommand('vscode.diff', left, right, `${path.basename(rel)} (proposed by CodePilot)`, { preview: true });
  }

  /** A path from a tool result: workspace-relative, in this chat's scratch folder ($CODEPILOT_SCRATCH/…) or in ~/.codepilot. */
  private resolveShownPath(p: string): string | undefined {
    try {
      return resolveToolPath(this.host.workspaceRoot(), this.scratchDir(), p, userConfigDir()).abs;
    } catch {
      return undefined;
    }
  }

  /** Scratch folder of the current chat. */
  scratchDir(): string {
    return scratchDirFor(this.host.storageDir(), this.session.id);
  }

  async openScratchFolder(): Promise<void> {
    const dir = this.scratchDir();
    if (!fs.existsSync(dir)) {
      void vscode.window.showInformationMessage("CodePilot hasn't used its scratch folder in this chat yet.");
      return;
    }
    await vscode.env.openExternal(vscode.Uri.file(dir));
  }

  private async openFile(rel: string, line?: number): Promise<void> {
    const abs = this.resolveShownPath(rel);
    if (!abs) {
      return;
    }
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
    const pos = new vscode.Position(Math.max(0, (line ?? 1) - 1), 0);
    await vscode.window.showTextDocument(doc, { selection: new vscode.Range(pos, pos), preview: true });
  }

  private openTerminal(command: string, cwd?: string, shellPath?: string): void {
    const root = this.host.workspaceRoot();
    // the same shell the agent used, if it is one CodePilot detected
    const shell = shellPath && availableShells(this.config.get().commands.shell).find(s => s.path === shellPath);
    const term = vscode.window.createTerminal({
      name: shell ? `CodePilot (${shell.label})` : 'CodePilot',
      cwd: (cwd && this.resolveShownPath(cwd)) || root,
      shellPath: shell ? shell.path : undefined,
    });
    term.show();
    term.sendText(command, false);
  }

  stop(): void {
    this.abort?.abort();
  }

  newChat(): void {
    if (this.busy) {
      this.stop();
    }
    this.session = this.store.create({ workspaceId: this.host.workspaceId(), model: this.currentModel });
    this.postSession();
    this.post({ type: 'focus_input' });
  }

  async openSession(id: string): Promise<void> {
    if (id === this.session.id) {
      return;
    }
    const s = await this.store.load(id);
    if (!s) {
      void vscode.window.showErrorMessage('CodePilot: chat not found.');
      await this.refreshSessions();
      return;
    }
    if (this.busy) {
      this.stop();
    }
    this.session = s;
    this.postSession();
  }

  async deleteSession(id: string): Promise<void> {
    const meta = this.sessions.find(s => s.id === id);
    const ok = await vscode.window.showWarningMessage(`Delete chat "${meta?.title ?? 'this chat'}"?`, { modal: true }, 'Delete');
    if (ok !== 'Delete') {
      return;
    }
    await this.store.delete(id);
    if (id === this.session.id) {
      this.newChat();
    }
    await this.refreshSessions();
  }

  async renameSession(id: string, title: string): Promise<void> {
    if (id === this.session.id) {
      this.session.title = title.trim() || this.session.title;
      this.session.titled = true;
      await this.persist(this.session);
      this.postSession();
    } else {
      await this.store.rename(id, title);
      await this.refreshSessions();
    }
  }

  /** Used by editor commands: put text in the composer, optionally sending it. */
  prefill(text: string, send: boolean): void {
    this.post({ type: 'prefill', text, send });
  }

  showHistory(): void {
    this.post({ type: 'show_history' });
  }

  showMcp(): void {
    this.post({ type: 'show_mcp' });
  }
}

async function insertIntoEditor(code: string): Promise<void> {
  const editor = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0];
  if (!editor) {
    void vscode.window.showWarningMessage('CodePilot: open an editor to insert code.');
    return;
  }
  await editor.edit(b => {
    for (const sel of editor.selections) {
      b.replace(sel, code);
    }
  });
}
