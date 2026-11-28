import * as vscode from 'vscode';
import type { ModelSummary } from '../../core/capabilities/capabilityService';
import type { ChatController } from './chatController';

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

export class ModelStatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('codepilot.model', vscode.StatusBarAlignment.Right, 100);
  private readonly sub: vscode.Disposable;

  constructor(private readonly controller: ChatController) {
    this.item.name = 'CodePilot Model';
    this.item.command = 'ai-assistant.selectModel';
    this.sub = controller.onDidChangeState(() => this.update());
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
    this.item.text = busy + (model || 'No model');
    const summary = this.controller.modelSummaries.find(m => m.id === model);
    this.item.tooltip = new vscode.MarkdownString(
      `**CodePilot** — ${model || 'no model selected'}\n\n${summary ? describeModel(summary) : ''}\n\nClick to change model`,
      true
    );
  }

  dispose(): void {
    this.sub.dispose();
    this.item.dispose();
  }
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
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Downloading ${model}`, cancellable: true },
    async (progress, token) => {
      token.onCancellationRequested(() => controller.cancelPull());
      let done = 0;
      await controller.pullModel(model!, picked.purpose ?? 'chat', s => {
        const pct = s.fraction !== undefined ? Math.round(s.fraction * 100) : undefined;
        const increment = pct !== undefined && pct > done ? pct - done : 0;
        if (pct !== undefined) {
          done = Math.max(done, pct);
        }
        progress.report({ message: `${s.status}${pct !== undefined ? ` ${pct}%` : ''}`, increment });
      });
    }
  );
}
