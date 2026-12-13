import * as vscode from 'vscode';
import type { ModelSummary } from '../../core/capabilities/capabilityService';
import { RECOMMENDED_EMBEDDING_MODELS } from '../../core/index/embeddingModels';
import type { ModelPurpose } from '../../core/protocol/webview';
import type { ChatController } from './chatController';
import type { IndexController, IndexView } from './indexController';

export function describeModel(m: ModelSummary): string {
  const c = m.capabilities;
  const bits: string[] = [];
  if (c?.parameterSize) {
    bits.push(c.parameterSize);
  }
  if (c?.tools) {
    bits.push('$(tools) tools');
  }
  if (c?.vision) {
    bits.push('$(eye) vision');
  }
  if (c?.thinking) {
    bits.push('$(lightbulb) thinking');
  }
  if (c?.insert) {
    bits.push('$(arrow-right) FIM');
  }
  bits.push(
    `ctx ${formatTokens(m.effectiveContext)}${c?.contextLength ? `/${formatTokens(c.contextLength)}` : ''}${m.contextOverride ? ' (set)' : ''}`
  );
  if (m.runtime.processor !== 'unknown') {
    bits.push(m.runtime.processor.toUpperCase());
  }
  if (m.runtime.tokensPerSecond) {
    bits.push(`~${Math.round(m.runtime.tokensPerSecond)} tok/s`);
  }
  return bits.join(' · ');
}

export function formatTokens(n: number): string {
  return n >= 1024 ? `${Math.round(n / 1024)}K` : String(n);
}

/** "just now", "5 min ago", "3 h ago", or a date. */
function ago(time: number): string {
  const s = (Date.now() - time) / 1000;
  if (s < 60) {
    return 'just now';
  }
  if (s < 3600) {
    return `${Math.round(s / 60)} min ago`;
  }
  if (s < 86400) {
    return `${Math.round(s / 3600)} h ago`;
  }
  return new Date(time).toLocaleDateString();
}

const pct = (done: number, total: number) => (total ? Math.floor((done / total) * 100) : 0);

/** One line about the index, for the menu and the tooltip; undefined when it is off. */
export function describeIndex(view: IndexView): { icon: string; text: string; detail?: string } | undefined {
  switch (view.kind) {
    case 'off':
      return undefined;
    case 'no-folder':
      return { icon: 'info', text: 'No folder open' };
    case 'no-model':
      return { icon: 'warning', text: 'No embedding model installed', detail: 'The index needs one to turn code into vectors.' };
  }
  const s = view.status;
  switch (s.state) {
    case 'scanning':
      return { icon: 'sync~spin', text: 'Looking for files to index…', detail: view.model };
    case 'confirm':
      return { icon: 'question', text: `${s.files.toLocaleString()} files to index — waiting for your OK`, detail: view.model };
    case 'indexing':
      return s.paused
        ? {
            icon: 'debug-pause',
            text: `Paused while the model answers · ${pct(s.done, s.total)}%`,
            detail: `${s.done.toLocaleString()} / ${s.total.toLocaleString()} files · ${view.model}`,
          }
        : {
            icon: 'sync~spin',
            text: `Indexing ${pct(s.done, s.total)}%`,
            detail: `${s.done.toLocaleString()} / ${s.total.toLocaleString()} files · ${view.model}`,
          };
    case 'ready':
      return {
        icon: 'pass-filled',
        text: `Ready · ${s.chunks.toLocaleString()} chunks in ${s.files.toLocaleString()} files`,
        detail: `${view.model} · updated ${ago(s.updatedAt)}`,
      };
    case 'error':
      return { icon: 'error', text: s.retrying ? 'Embedding server unreachable — retrying' : 'Indexing failed', detail: s.message };
  }
}

export class ModelStatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('codepilot.model', vscode.StatusBarAlignment.Right, 100);
  private readonly subs: vscode.Disposable[];

  constructor(
    private readonly controller: ChatController,
    private readonly index: IndexController
  ) {
    this.item.name = 'CodePilot';
    // click: pick the model; hover: the dashboard (status and actions)
    this.item.command = 'ai-assistant.selectModel';
    this.subs = [controller.onDidChangeState(() => this.update()), index.onDidChange(() => this.update())];
    this.update();
    this.item.show();
  }

  private update(): void {
    const conn = this.controller.connectionState;
    if (conn.status === 'error') {
      this.item.text = '$(warning) CodePilot: offline';
      this.item.tooltip = `${conn.provider} not reachable at ${conn.baseUrl}\n${conn.error ?? ''}\nClick to retry / choose model`;
      this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
      return;
    }
    this.item.backgroundColor = undefined;
    if (conn.status === 'connecting') {
      this.item.text = '$(loading~spin) CodePilot';
      this.item.tooltip = `Connecting to ${conn.provider}…`;
      return;
    }
    const model = this.controller.currentModel;
    const busy = this.controller.busy ? '$(loading~spin) ' : '$(codepilot-bot) ';
    // a small index indicator while it works or needs attention
    const view = this.index.view;
    const s = view.kind === 'on' ? view.status : undefined;
    const indicator =
      s?.state === 'indexing'
        ? ` · $(${s.paused ? 'debug-pause' : 'sync~spin'}) index ${pct(s.done, s.total)}%`
        : s?.state === 'scanning'
          ? ' · $(sync~spin) index'
          : s?.state === 'error' || s?.state === 'confirm' || view.kind === 'no-model'
            ? ' · $(warning) index'
            : '';
    this.item.text = busy + (model || 'No model') + indicator;
    const summary = this.controller.modelSummaries.find(m => m.id === model);
    const cfg = vscode.workspace.getConfiguration('ai-assistant');
    this.item.tooltip = dashboard({
      model,
      modelDetail: summary ? describeModel(summary) : undefined,
      inlineEnabled: cfg.get<boolean>('inline.enabled') ?? true,
      permissionMode: cfg.get<string>('permissions.mode') ?? 'manual',
      index: view,
      jobs: { running: this.controller.jobs.running, total: this.controller.jobs.list().length },
    });
  }

  dispose(): void {
    this.subs.forEach(s => s.dispose());
    this.item.dispose();
  }
}

/** Commands the dashboard links may run (the hover only runs these). */
export const DASHBOARD_COMMANDS = [
  'ai-assistant.selectModel',
  'ai-assistant.toggleInlineSuggestions',
  'ai-assistant.index.enable',
  'ai-assistant.index.disable',
  'ai-assistant.index.rebuild',
  'ai-assistant.index.downloadModel',
  'ai-assistant.index.confirm',
  'ai-assistant.index.retry',
  'ai-assistant.openChat',
  'ai-assistant.showLogs',
  'ai-assistant.showJobs',
  'workbench.action.openSettings',
];

export interface DashboardInfo {
  model: string;
  /** capabilities line, e.g. "8B · tools · ctx 32K · GPU" */
  modelDetail?: string;
  inlineEnabled: boolean;
  permissionMode: string;
  index: IndexView;
  /** background jobs: running and total */
  jobs?: { running: number; total: number };
}

/** A command link; arguments are JSON-encoded as VS Code expects. */
function link(label: string, command: string, title: string, args?: unknown[]): string {
  const query = args ? `?${encodeURIComponent(JSON.stringify(args))}` : '';
  return `[${label}](command:${command}${query} "${title}")`;
}

/** Text safe inside a table cell. */
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/** ▰▰▰▱▱▱▱▱▱▱ */
function bar(done: number, total: number): string {
  const filled = total ? Math.round((done / total) * 10) : 0;
  return '▰'.repeat(filled) + '▱'.repeat(10 - filled);
}

/** The index row: its state and what can be done, plus a detail line. */
function indexRow(view: IndexView): { state: string; detail?: string } {
  const disable = link('Disable', 'ai-assistant.index.disable', 'Turn the index off for this workspace');
  const rebuild = link('Rebuild', 'ai-assistant.index.rebuild', 'Delete the index and build it again');
  switch (view.kind) {
    case 'off':
      return {
        state: `Not enabled · ${link('Enable', 'ai-assistant.index.enable', 'Index this workspace for semantic code search')}`,
        detail: 'Lets the agent find code by meaning, with a local embedding model',
      };
    case 'no-folder':
      return { state: 'Open a folder to use it' };
    case 'no-model':
      return {
        state: `$(warning) No embedding model · ${link('Download', 'ai-assistant.index.downloadModel', 'Download an embedding model with Ollama')} · ${disable}`,
        detail: `or choose one in ${link('settings', 'workbench.action.openSettings', 'ai-assistant.models.embedding', ['ai-assistant.models.embedding'])}`,
      };
  }
  const s = view.status;
  switch (s.state) {
    case 'scanning':
      return { state: '$(sync~spin) Looking for files…', detail: view.model };
    case 'confirm':
      return {
        state: `$(question) ${s.files.toLocaleString()} files · ${link('Index them', 'ai-assistant.index.confirm', 'Index this large workspace')} · ${disable}`,
        detail: 'A large workspace: indexing can take a while',
      };
    case 'indexing':
      return {
        state: `$(${s.paused ? 'debug-pause' : 'sync~spin'}) ${bar(s.done, s.total)} ${pct(s.done, s.total)}%`,
        detail: `${s.done.toLocaleString()} / ${s.total.toLocaleString()} files${s.paused ? ' · paused while the model answers' : ''} · ${view.model}`,
      };
    case 'ready':
      return {
        state: `$(check) Ready · ${rebuild} · ${disable}`,
        detail: `${s.chunks.toLocaleString()} chunks in ${s.files.toLocaleString()} files · ${view.model} · updated ${ago(s.updatedAt)}`,
      };
    case 'error':
      return {
        state: `$(error) ${s.retrying ? 'Server unreachable' : 'Failed'} · ${link('Retry', 'ai-assistant.index.retry', 'Try again now')} · ${disable}`,
        detail: cell(s.message),
      };
  }
}

/** The hover over the CodePilot status bar item: model, inline suggestions, index and permissions, with actions. */
export function dashboard(info: DashboardInfo): vscode.MarkdownString {
  const idx = indexRow(info.index);
  const rows: [string, string][] = [
    ['**Model**', `${cell(info.model || 'none selected')} · ${link('Change', 'ai-assistant.selectModel', 'Pick the chat model')}`],
  ];
  if (info.modelDetail) {
    rows.push(['', `<small>${cell(info.modelDetail)}</small>`]);
  }
  rows.push(
    [
      '**Inline suggestions**',
      `${info.inlineEnabled ? 'Enabled' : 'Disabled'} · ${link(info.inlineEnabled ? 'Disable' : 'Enable', 'ai-assistant.toggleInlineSuggestions', 'Turn inline suggestions on or off')}`,
    ],
    ['**Codebase semantic index**', idx.state]
  );
  if (idx.detail) {
    rows.push(['', `<small>${idx.detail}</small>`]);
  }
  if (info.jobs?.total) {
    rows.push([
      '**Background jobs**',
      `${info.jobs.running} running${info.jobs.total > info.jobs.running ? ` · ${info.jobs.total - info.jobs.running} finished` : ''} · ${link('Show', 'ai-assistant.showJobs', 'See, follow and stop background commands')}`,
    ]);
  }
  rows.push(['**Permissions**', info.permissionMode.charAt(0).toUpperCase() + info.permissionMode.slice(1)]);

  const settings = link('$(gear)', 'workbench.action.openSettings', 'CodePilot settings', ['@ext:nishant-vscode-ext.code-pilot']);
  const md = new vscode.MarkdownString(
    [
      `| **CodePilot** | ${settings} |`,
      '|:--|--:|',
      ...rows.map(([a, b]) => `| ${a} | ${b} |`),
      '',
      `${link('$(comment-discussion) Open chat', 'ai-assistant.openChat', 'Open the CodePilot chat')} · ${link('$(output) Logs', 'ai-assistant.showLogs', 'Show the CodePilot log')}`,
    ].join('\n'),
    true
  );
  md.supportHtml = true;
  md.isTrusted = { enabledCommands: DASHBOARD_COMMANDS };
  return md;
}

/** Turn the index on; without an embedding model, offer to download one right away. */
export async function enableIndex(controller: ChatController, index: IndexController): Promise<void> {
  await index.setEnabled(true);
  if (index.view.kind === 'no-model') {
    await pickEmbeddingModelToPull(controller);
  }
}

/** Recommended embedding models to download, with progress. */
export async function pickEmbeddingModelToPull(controller: ChatController): Promise<void> {
  if (!controller.fullState().canPullModels) {
    void vscode.window.showWarningMessage(
      "CodePilot: downloading models works with Ollama. Add an embedding model with your server's own tools, then set it in ai-assistant.models.embedding."
    );
    return;
  }
  const picked = await vscode.window.showQuickPick(
    RECOMMENDED_EMBEDDING_MODELS.map((m, i) => ({
      label: `${i === 0 ? '$(star-full) ' : ''}${m.id}`,
      description: m.size,
      detail: m.note,
      id: m.id,
    })),
    { title: 'Download an embedding model with Ollama', placeHolder: 'Runs locally; used only for the workspace index' }
  );
  if (picked) {
    await downloadWithProgress(controller, picked.id, 'embedding');
  }
}

async function downloadWithProgress(controller: ChatController, model: string, purpose: ModelPurpose): Promise<void> {
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Downloading ${model}`, cancellable: true },
    async (progress, token) => {
      // Cancel stops the download and always closes the notification
      const cancelled = new Promise<void>(resolve =>
        token.onCancellationRequested(() => {
          controller.cancelPull();
          resolve();
        })
      );
      let done = 0;
      const pull = controller.pullModel(model, purpose, s => {
        const p = s.fraction !== undefined ? Math.round(s.fraction * 100) : undefined;
        const increment = p !== undefined && p > done ? p - done : 0;
        if (p !== undefined) {
          done = Math.max(done, p);
        }
        progress.report({
          message: `${s.status === 'done' ? 'Done' : s.status}${p !== undefined && s.status !== 'done' ? ` ${p}%` : ''}`,
          increment,
        });
      });
      await Promise.race([pull, cancelled]);
    }
  );
}

export async function pickModel(controller: ChatController): Promise<void> {
  if (controller.connectionState.status !== 'connected') {
    await controller.refreshModels();
  }
  const conn = controller.connectionState;
  if (conn.status !== 'connected') {
    const choice = await vscode.window.showErrorMessage(
      `CodePilot: cannot reach ${conn.provider} at ${conn.baseUrl}.`,
      'Retry',
      'Open Settings'
    );
    if (choice === 'Retry') {
      return pickModel(controller);
    }
    if (choice === 'Open Settings') {
      await vscode.commands.executeCommand('workbench.action.openSettings', 'ai-assistant.providers');
    }
    return;
  }
  const models = controller.modelSummaries;
  if (models.length === 0) {
    void vscode.window.showInformationMessage('CodePilot: no chat models installed. Pull one with e.g. `ollama pull qwen2.5-coder:7b`.');
    return;
  }
  const current = controller.currentModel;
  const pick = await vscode.window.showQuickPick(
    models.map(m => ({
      label: (m.id === current ? '$(check) ' : '') + m.id,
      description: m.capabilities?.remote ? 'cloud' : undefined,
      detail: describeModel(m),
      id: m.id,
    })),
    { placeHolder: 'Select a model for CodePilot chat', matchOnDetail: true }
  );
  if (pick) {
    await controller.selectModel(pick.id);
  }
}

/** "CodePilot: Download Model…" — recommended models for this machine, or any Ollama model name. */
export async function pickModelToPull(controller: ChatController): Promise<void> {
  const state = controller.fullState();
  if (!state.canPullModels) {
    void vscode.window.showWarningMessage("Downloading models works with Ollama. Add models with your server's own tools.");
    return;
  }
  const installed = new Set(state.models.map(m => m.id));
  type Item = vscode.QuickPickItem & { model?: string; purpose?: 'chat' | 'completion'; other?: boolean };
  const items: Item[] = state.recommendedModels.map(r => ({
    label: `${r.primary ? '$(star-full) ' : ''}${r.id}`,
    description: `${r.size}${installed.has(r.id) ? ' · installed' : ''}`,
    detail: r.note,
    model: r.id,
    purpose: r.purpose,
  }));
  items.push({ label: '$(edit) Another model…', detail: 'Any name from ollama.com/library, e.g. qwen3:8b or llama3.2', other: true });
  const picked = await vscode.window.showQuickPick(items, {
    title: 'Download a model with Ollama',
    placeHolder: 'Recommended for this machine',
  });
  if (!picked) {
    return;
  }
  let model = picked.model;
  if (picked.other) {
    model = (
      await vscode.window.showInputBox({ title: 'Model to download', prompt: 'Ollama model name, e.g. qwen3:8b', ignoreFocusOut: true })
    )?.trim();
  }
  if (!model) {
    return;
  }
  await downloadWithProgress(controller, model, picked.purpose ?? 'chat');
}
