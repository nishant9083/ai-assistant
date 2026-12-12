import * as assert from 'assert';
import * as vscode from 'vscode';

suite('Extension Test Suite', () => {
  test('Extension should be present', () => {
    assert.ok(vscode.extensions.getExtension('nishant-vscode-ext.code-pilot'));
  });

  test('Extension activates without errors', async () => {
    const ext = vscode.extensions.getExtension('nishant-vscode-ext.code-pilot');
    await ext?.activate();
    assert.ok(ext?.isActive);
    const cfg = vscode.workspace.getConfiguration('ai-assistant');
    assert.strictEqual(cfg.get('permissions.mode'), 'manual');
    assert.strictEqual(cfg.get('providers.active'), 'ollama');
  });

  test('Should register commands', async () => {
    await vscode.extensions.getExtension('nishant-vscode-ext.code-pilot')?.activate();
    const commands = await vscode.commands.getCommands(true);
    for (const id of [
      'ai-assistant.openChat',
      'ai-assistant.newChat',
      'ai-assistant.showHistory',
      'ai-assistant.selectModel',
      'ai-assistant.stopGeneration',
      'ai-assistant.explainCode',
      'ai-assistant.refactorCode',
      'ai-assistant.documentCode',
      'ai-assistant.toggleInlineSuggestions',
      'ai-assistant.showMcp',
      'ai-assistant.compactChat',
      'ai-assistant.exportChat',
      'ai-assistant.fixCode',
      'ai-assistant.setApiKey',
      'ai-assistant.resolveApproval',
      'ai-assistant.index.downloadModel',
      'ai-assistant.index.confirm',
      'ai-assistant.index.retry',
      'ai-assistant.showJobs',
      'ai-assistant.index.enable',
      'ai-assistant.index.disable',
      'ai-assistant.index.rebuild',
      // v1 aliases
      'ai-assistant.askOllama',
      'ai-assistant.configureOllama',
    ]) {
      assert.ok(commands.includes(id), `missing command ${id}`);
    }
  });
});
