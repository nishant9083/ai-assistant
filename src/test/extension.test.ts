import * as assert from 'assert';
import * as vscode from 'vscode';

suite('Extension Test Suite', () => {
	test('Extension should be present', () => {
		assert.ok(vscode.extensions.getExtension('nishant-vscode-ext.code-pilot'));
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
			// v1 aliases
			'ai-assistant.askOllama',
			'ai-assistant.configureOllama',
		]) {
			assert.ok(commands.includes(id), `missing command ${id}`);
		}
	});
});
