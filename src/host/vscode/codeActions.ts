import * as vscode from 'vscode';

export type CodeActionKind = 'explain' | 'refactor' | 'document';

const ACTIONS: { kind: CodeActionKind; title: string; command: string }[] = [
  { kind: 'explain', title: 'CodePilot: Explain Code', command: 'ai-assistant.explainCode' },
  { kind: 'refactor', title: 'CodePilot: Refactor Code', command: 'ai-assistant.refactorCode' },
  { kind: 'document', title: 'CodePilot: Document Code', command: 'ai-assistant.documentCode' },
];

const INSTRUCTIONS: Record<CodeActionKind, string> = {
  explain: 'Explain what this code does, step by step, and point out anything surprising or risky.',
  refactor:
    'Refactor this code to improve readability and maintainability without changing behaviour. Show the refactored code and briefly list the changes.',
  document:
    'Add documentation comments to this code following the conventions of the language. Return the documented code.',
};

/** Lightbulb entries for the current selection. */
export class CodePilotCodeActions implements vscode.CodeActionProvider {
  static readonly kinds = [vscode.CodeActionKind.RefactorRewrite];

  provideCodeActions(_doc: vscode.TextDocument, range: vscode.Range | vscode.Selection): vscode.CodeAction[] {
    if (range.isEmpty) {
      return [];
    }
    return ACTIONS.map(a => {
      const action = new vscode.CodeAction(a.title, vscode.CodeActionKind.RefactorRewrite);
      action.command = { command: a.command, title: a.title };
      return action;
    });
  }
}

/** Build the chat message for a code action from the active selection. */
export function buildCodeActionPrompt(kind: CodeActionKind): string | undefined {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.selection.isEmpty) {
    void vscode.window.showWarningMessage('CodePilot: select some code first.');
    return undefined;
  }
  const doc = editor.document;
  const sel = editor.selection;
  const file = vscode.workspace.asRelativePath(doc.uri);
  return `${INSTRUCTIONS[kind]}\n\n\`${file}\` lines ${sel.start.line + 1}-${sel.end.line + 1}:\n\`\`\`${doc.languageId}\n${doc.getText(sel)}\n\`\`\``;
}
