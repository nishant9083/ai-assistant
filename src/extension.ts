import * as vscode from 'vscode';
import { ChatController, PROPOSED_SCHEME } from './host/vscode/chatController';
import { CHAT_VIEW_ID, ChatViewProvider } from './host/vscode/chatViewProvider';
import { buildCodeActionPrompt, CodeActionKind, CodePilotCodeActions } from './host/vscode/codeActions';
import { migrateLegacySettings, VsCodeConfigSource } from './host/vscode/config';
import { InlineCompletionProvider } from './host/vscode/inlineCompletions';
import { ModelStatusBar, pickModel } from './host/vscode/modelStatusBar';
import { clearStoredInputs, openMcpConfig } from './host/vscode/mcpHost';
import { OutputLogger, VsCodeHost } from './host/vscode/vscodeHost';

let controller: ChatController | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const logger = new OutputLogger();
  context.subscriptions.push(logger);

  await migrateLegacySettings(m => logger.info(m));

  const host = new VsCodeHost(context, logger);
  const config = new VsCodeConfigSource();
  controller = new ChatController(host, config, context);
  const chatView = new ChatViewProvider(context.extensionUri, controller);
  const statusBar = new ModelStatusBar(controller);

  context.subscriptions.push(
    config,
    controller,
    statusBar,
    vscode.window.registerWebviewViewProvider(CHAT_VIEW_ID, chatView, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.languages.registerInlineCompletionItemProvider(
      { pattern: '**' },
      new InlineCompletionProvider(controller, config)
    ),
    vscode.workspace.registerTextDocumentContentProvider(PROPOSED_SCHEME, {
      provideTextDocumentContent: uri => controller?.proposed.get(uri.path) ?? '',
    }),
    vscode.languages.registerCodeActionsProvider({ pattern: '**' }, new CodePilotCodeActions(), {
      providedCodeActionKinds: CodePilotCodeActions.kinds,
    })
  );

  const c = controller;
  const runCodeAction = async (kind: CodeActionKind) => {
    const prompt = buildCodeActionPrompt(kind);
    if (prompt) {
      await chatView.reveal();
      await c.send(prompt);
    }
  };

  const commands: Record<string, (...args: unknown[]) => unknown> = {
    'ai-assistant.openChat': () => chatView.reveal(),
    'ai-assistant.newChat': async () => {
      await chatView.reveal();
      c.newChat();
    },
    'ai-assistant.showHistory': async () => {
      await chatView.reveal();
      c.showHistory();
    },
    'ai-assistant.selectModel': () => pickModel(c),
    'ai-assistant.showMcp': async () => {
      await chatView.reveal();
      c.showMcp();
    },
    'ai-assistant.openMcpConfig': () => openMcpConfig(host.workspaceRoot()),
    'ai-assistant.reloadMcp': () => c.mcp.reload(),
    'ai-assistant.clearMcpInputs': async () => {
      await clearStoredInputs(context, c.mcp);
      void vscode.window.showInformationMessage('CodePilot: stored MCP input values cleared. Restart servers to enter them again.');
    },
    'ai-assistant.compactChat': async () => {
      await chatView.reveal();
      await c.compact(true);
    },
    'ai-assistant.exportChat': () => c.exportSession(),
    'ai-assistant.refreshModels': () => c.refreshModels(),
    'ai-assistant.stopGeneration': () => c.stop(),
    'ai-assistant.openSettings': () =>
      vscode.commands.executeCommand('workbench.action.openSettings', '@ext:nishant-vscode-ext.code-pilot'),
    'ai-assistant.showLogs': () => logger.channel.show(),
    'ai-assistant.toggleInlineSuggestions': async () => {
      const enabled = !config.get().inline.enabled;
      await config.update('inline.enabled', enabled);
      void vscode.window.showInformationMessage(`CodePilot inline suggestions ${enabled ? 'enabled' : 'disabled'}`);
    },
    'ai-assistant.explainCode': () => runCodeAction('explain'),
    'ai-assistant.refactorCode': () => runCodeAction('refactor'),
    'ai-assistant.documentCode': () => runCodeAction('document'),
    'ai-assistant.addSelectionToChat': async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.selection.isEmpty) {
        return;
      }
      const file = vscode.workspace.asRelativePath(editor.document.uri);
      const sel = editor.selection;
      await chatView.reveal();
      c.prefill(
        `\`${file}\` lines ${sel.start.line + 1}-${sel.end.line + 1}:\n\`\`\`${editor.document.languageId}\n${editor.document.getText(sel)}\n\`\`\`\n`,
        false
      );
    },
  };

  // v1 command ids kept as aliases so existing keybindings keep working (remove in 2.1).
  const aliases: Record<string, string> = {
    'ai-assistant.askOllama': 'ai-assistant.openChat',
    'ai-assistant.configureOllama': 'ai-assistant.openSettings',
  };

  for (const [id, fn] of Object.entries(commands)) {
    context.subscriptions.push(vscode.commands.registerCommand(id, fn));
  }
  for (const [legacy, target] of Object.entries(aliases)) {
    context.subscriptions.push(vscode.commands.registerCommand(legacy, () => commands[target]()));
  }

  void controller.init().catch(err => logger.error(`Init failed: ${(err as Error).message}`));
}

export function deactivate(): void {
  controller?.stop();
}
