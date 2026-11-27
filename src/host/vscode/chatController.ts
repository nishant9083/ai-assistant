import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { Agent } from '../../core/agent/agent';
import type { AgentEvent } from '../../core/agent/events';
import { CapabilityService, ModelSummary } from '../../core/capabilities/capabilityService';
import type { CoreConfig } from '../../core/config/types';
import type { Host } from '../../core/host';
import { Message, newId } from '../../core/protocol/messages';
import type { ConnectionState, FromWebview, ToWebview, WebviewState } from '../../core/protocol/webview';
import { OllamaProvider } from '../../core/providers/ollama';
import type { LLMProvider, ModelInfo } from '../../core/providers/types';
import type { ChatMode } from '../../core/protocol/models';
import { Session, SessionMeta, SessionStore } from '../../core/sessions/sessionStore';
import { CheckpointStore } from '../../core/checkpoints/checkpointStore';
import { ApprovalBroker } from '../../core/permissions/approvalBroker';
import { createModelClassifier } from '../../core/permissions/modelClassifier';
import { PermissionService } from '../../core/permissions/permissionService';
import type { ApprovalDecision, PermissionMode } from '../../core/protocol/permissions';
import { registerBuiltinTools } from '../../core/tools/builtin';
import { createWorkspaceFs } from '../../core/tools/workspaceFs';
import { ToolRegistry } from '../../core/tools/registry';
import { VsCodeConfigSource } from './config';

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
  private readonly agent: Agent;
  readonly tools = new ToolRegistry();
  readonly approvals = new ApprovalBroker();
  readonly permissions: PermissionService;
  private readonly checkpoints: CheckpointStore;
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
    private readonly host: Host,
    private readonly config: VsCodeConfigSource
  ) {
    fs.mkdirSync(host.storageDir(), { recursive: true });
    this.provider = this.createProvider(config.get());
    this.capabilities = new CapabilityService(
      () => this.provider,
      () => this.config.get(),
      path.join(host.storageDir(), 'runtime-profiles.json')
    );
    registerBuiltinTools(this.tools, host);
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
      checkpoints: this.checkpoints,
      persistRules: rules => this.persistAllowRules(rules),
    });
    const offApprovals = this.approvals.onDidChange(() =>
      this.broadcastState({ approvals: this.approvals.list(this.session.id) })
    );
    this.disposables.push({ dispose: offApprovals });
    this.store = new SessionStore(host.storageDir(), () => this.config.get().history.maxSessions);
    this.session = this.store.create({ workspaceId: host.workspaceId() });
    this.connection = { status: 'connecting', provider: this.provider.displayName, baseUrl: config.get().providers.ollama.baseUrl };

    let lastUrl = config.get().providers.ollama.baseUrl;
    this.disposables.push(
      config.onDidChange(cfg => {
        if (cfg.providers.ollama.baseUrl !== lastUrl) {
          lastUrl = cfg.providers.ollama.baseUrl;
          this.provider = this.createProvider(cfg);
          this.capabilities.clear();
          void this.refreshModels();
        } else {
          this.capabilities.resetContextChoices();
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

  private createProvider(cfg: CoreConfig): LLMProvider {
    return new OllamaProvider({ baseUrl: cfg.providers.ollama.baseUrl });
  }

  // ------------------------------------------------------------------ lifecycle

  async init(): Promise<void> {
    const recent = (await this.store.list(this.host.workspaceId()))[0];
    if (recent) {
      const s = await this.store.load(recent.id);
      if (s) {
        this.session = s;
      }
    }
    await this.refreshSessions();
    await this.refreshModels();
  }

  attach(view: WebviewSink): vscode.Disposable {
    this.views.add(view);
    return new vscode.Disposable(() => this.views.delete(view));
  }

  dispose(): void {
    this.abort?.abort();
    this.disposables.forEach(d => d.dispose());
    this.stateEmitter.dispose();
  }

  // ------------------------------------------------------------------ state

  getProvider(): LLMProvider {
    return this.provider;
  }

  get currentModel(): string {
    return this.config.get().models.chat;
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
    return { id: s.id, title: s.title, messages: s.messages, checkpoints: s.checkpoints };
  }

  private postSession(): void {
    this.broadcastState({
      session: this.sessionView(),
      mode: this.currentMode,
      approvals: this.approvals.list(this.session.id),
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

  private async doRefreshModels(): Promise<void> {
    const baseUrl = this.config.get().providers.ollama.baseUrl;
    this.connection = { status: 'connecting', provider: this.provider.displayName, baseUrl };
    this.broadcastState({ connection: this.connection });
    this.stateEmitter.fire();
    try {
      const signal = AbortSignal.timeout(10_000);
      const version = this.provider instanceof OllamaProvider ? await this.provider.version(signal) : undefined;
      this.modelInfos = await this.provider.listModels(signal);
      this.capabilities.ingest(this.modelInfos);
      // fetch capabilities for models the listing didn't describe (older servers)
      await Promise.all(
        this.modelInfos.filter(m => !m.capabilities).map(m => this.capabilities.get(m.id, signal))
      );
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
    this.broadcastState({ connection: this.connection, models: this.models, currentModel: this.currentModel });
    this.stateEmitter.fire();
  }

  private rebuildSummaries(): void {
    this.models = this.modelInfos
      .map(m => this.capabilities.summarize(m))
      .filter(m => !m.capabilities?.embedding);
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
    await this.capabilities.get(model);
    this.rebuildSummaries();
    this.broadcastState({ currentModel: model, models: this.models });
    this.stateEmitter.fire();
  }

  // ------------------------------------------------------------------ webview messages

  async handle(msg: FromWebview, view: WebviewSink): Promise<void> {
    switch (msg.type) {
      case 'ready':
        view.post({ type: 'state', state: this.fullState() });
        break;
      case 'send':
        await this.send(msg.text);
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
        this.openTerminal(msg.command, msg.cwd);
        break;
      case 'refresh_models':
        await this.refreshModels();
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

  async send(text: string): Promise<void> {
    text = text.trim();
    if (!text || this.busy) {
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

    const session = this.session;
    const userMsg: Message = { id: newId('m'), role: 'user', parts: [{ type: 'text', text }], createdAt: Date.now() };
    session.messages.push(userMsg);
    session.model = model;
    session.mode = this.currentMode;
    this.abort = new AbortController();
    this.broadcastState({ busy: true });
    this.postSession();
    this.stateEmitter.fire();
    await this.persist(session);

    try {
      for await (const ev of this.agent.runTurn(session.messages.slice(), {
        model,
        mode: session.mode,
        signal: this.abort.signal,
        sessionId: session.id,
        userMessageId: userMsg.id,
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
    const toRestore = cps.slice(idx).filter(c => !c.restored).reverse();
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
    const root = this.host.workspaceRoot();
    if (!root) {
      return;
    }
    const abs = path.resolve(root, rel);
    const key = `/${Date.now()}/${rel}`;
    this.proposed.set(key, proposedContent);
    if (this.proposed.size > 20) {
      this.proposed.delete(this.proposed.keys().next().value!);
    }
    const right = vscode.Uri.from({ scheme: PROPOSED_SCHEME, path: key });
    const left = fs.existsSync(abs) ? vscode.Uri.file(abs) : vscode.Uri.from({ scheme: PROPOSED_SCHEME, path: `/empty/${rel}` });
    await vscode.commands.executeCommand('vscode.diff', left, right, `${path.basename(rel)} (proposed by CodePilot)`, { preview: true });
  }

  private async openFile(rel: string, line?: number): Promise<void> {
    const root = this.host.workspaceRoot();
    if (!root) {
      return;
    }
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.resolve(root, rel)));
    const pos = new vscode.Position(Math.max(0, (line ?? 1) - 1), 0);
    await vscode.window.showTextDocument(doc, { selection: new vscode.Range(pos, pos), preview: true });
  }

  private openTerminal(command: string, cwd?: string): void {
    const root = this.host.workspaceRoot();
    const term = vscode.window.createTerminal({ name: 'CodePilot', cwd: root && cwd ? path.resolve(root, cwd) : root });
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
    const ok = await vscode.window.showWarningMessage(
      `Delete chat "${meta?.title ?? 'this chat'}"?`,
      { modal: true },
      'Delete'
    );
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
