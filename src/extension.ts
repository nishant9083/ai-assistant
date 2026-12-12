import * as vscode from 'vscode';
import { ChatController, PROPOSED_SCHEME } from './host/vscode/chatController';
import { CHAT_VIEW_ID, ChatViewProvider } from './host/vscode/chatViewProvider';
import { CodeActionKind, CodePilotCodeActions, selectForFix } from './host/vscode/codeActions';
import { migrateLegacySettings, VsCodeConfigSource } from './host/vscode/config';
import { InlineCompletionProvider } from './host/vscode/inlineCompletions';
import { enableIndex, ModelStatusBar, pickEmbeddingModelToPull, pickModel, pickModelToPull } from './host/vscode/modelStatusBar';
import { clearStoredInputs, openMcpConfig } from './host/vscode/mcpHost';
import { OutputLogger, VsCodeHost } from './host/vscode/vscodeHost';
import { registerChatParticipant } from './host/vscode/chatParticipant';
import { IndexController } from './host/vscode/indexController';
import { showJobs } from './host/vscode/jobsUi';

let controller: ChatController | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const logger = new OutputLogger();
  context.subscriptions.push(logger);

  await migrateLegacySettings(m => logger.info(m));

  const host = new VsCodeHost(context, logger);
  const config = new VsCodeConfigSource();
  controller = new ChatController(host, config, context);
  const chatView = new ChatViewProvider(context.extensionUri, controller);
  const index = new IndexController(context, host, controller);
  const statusBar = new ModelStatusBar(controller, index);
  const inline = new InlineCompletionProvider(controller, config);

  context.subscriptions.push(
    config,
    controller,
    index,
    statusBar,
    vscode.window.registerWebviewViewProvider(CHAT_VIEW_ID, chatView, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    inline,
    vscode.languages.registerInlineCompletionItemProvider({ pattern: '**' }, inline),
    vscode.workspace.registerTextDocumentContentProvider(PROPOSED_SCHEME, {
      provideTextDocumentContent: uri => controller?.proposed.get(uri.path) ?? '',
    }),
    vscode.languages.registerCodeActionsProvider({ pattern: '**' }, new CodePilotCodeActions(), {
      providedCodeActionKinds: CodePilotCodeActions.kinds,
    })
  );

  const c = controller;
  const runCodeAction = async (kind: CodeActionKind) => {
    if (!vscode.window.activeTextEditor) {
      void vscode.window.showWarningMessage('CodePilot: open a file first.');
      return;
    }
    await chatView.reveal();
    await c.send(`/${kind}`);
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
    'ai-assistant.pullModel': () => pickModelToPull(c),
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
    'ai-assistant.openScratchFolder': () => c.openScratchFolder(),
    'ai-assistant.index.downloadModel': () => pickEmbeddingModelToPull(c),
    'ai-assistant.index.confirm': () => index.current?.confirmLarge(),
    'ai-assistant.index.retry': () => index.restart(),
    'ai-assistant.showJobs': () => showJobs(c.jobs),
    'ai-assistant.index.enable': () => enableIndex(c, index),
    'ai-assistant.index.disable': () => index.setEnabled(false),
    'ai-assistant.index.rebuild': () => index.rebuild(),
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
    'ai-assistant.documentCode': () => runCodeAction('doc'),
    'ai-assistant.writeTests': () => runCodeAction('tests'),
    'ai-assistant.fixCode': async (uri?: unknown, range?: unknown) => {
      if (uri instanceof vscode.Uri && range instanceof vscode.Range) {
        await selectForFix(uri, range);
      }
      await runCodeAction('fix');
    },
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

  const participant = registerChatParticipant(context, controller);
  if (participant) {
    context.subscriptions.push(participant);
  }
  context.subscriptions.push(
    vscode.commands.registerCommand('ai-assistant.setBraveKey', async () => {
      const key = await vscode.window.showInputBox({
        title: 'Brave Search API key',
        prompt: 'Get one at https://brave.com/search/api — stored in VS Code secret storage. Leave empty to remove.',
        password: true,
        ignoreFocusOut: true,
      });
      if (key !== undefined) {
        await c.setBraveKey(key.trim());
        if (key.trim()) {
          await config.update('web.searchProvider', 'brave');
        }
      }
    }),
    vscode.commands.registerCommand('ai-assistant.setApiKey', async () => {
      const key = await vscode.window.showInputBox({
        title: 'API key for the OpenAI-compatible provider',
        prompt: 'Stored in VS Code secret storage. Leave empty to remove the key.',
        password: true,
        ignoreFocusOut: true,
      });
      if (key !== undefined) {
        await c.setApiKey(key.trim());
      }
    })
  );

  void controller.init().catch(err => logger.error(`Init failed: ${(err as Error).message}`));
}

export function deactivate(): void {
  controller?.stop();
}
