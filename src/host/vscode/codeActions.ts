import * as vscode from 'vscode';

export type CodeActionKind = 'explain' | 'refactor' | 'doc' | 'fix' | 'tests';

const ACTIONS: { title: string; command: string }[] = [
  { title: 'CodePilot: Explain', command: 'ai-assistant.explainCode' },
  { title: 'CodePilot: Refactor', command: 'ai-assistant.refactorCode' },
  { title: 'CodePilot: Document', command: 'ai-assistant.documentCode' },
  { title: 'CodePilot: Write Tests', command: 'ai-assistant.writeTests' },
];

/** Lightbulb entries: quick fix for diagnostics, plus explain/refactor/document for selections. */
export class CodePilotCodeActions implements vscode.CodeActionProvider {
  static readonly kinds = [vscode.CodeActionKind.QuickFix, vscode.CodeActionKind.RefactorRewrite];

  provideCodeActions(
    doc: vscode.TextDocument,
    range: vscode.Range | vscode.Selection,
    context: vscode.CodeActionContext
  ): vscode.CodeAction[] {
    const out: vscode.CodeAction[] = [];
    const problems = context.diagnostics.filter(
      d => d.severity === vscode.DiagnosticSeverity.Error || d.severity === vscode.DiagnosticSeverity.Warning
    );
    if (problems.length) {
      const fix = new vscode.CodeAction('Fix with CodePilot', vscode.CodeActionKind.QuickFix);
      fix.diagnostics = problems;
      const r = problems.reduce((acc, d) => acc.union(d.range), problems[0].range);
      fix.command = { command: 'ai-assistant.fixCode', title: 'Fix with CodePilot', arguments: [doc.uri, r] };
      out.push(fix);
    }
    if (!range.isEmpty) {
      for (const a of ACTIONS) {
        const action = new vscode.CodeAction(a.title, vscode.CodeActionKind.RefactorRewrite);
        action.command = { command: a.command, title: a.title };
        out.push(action);
      }
    }
    return out;
  }
}

/** Select the lines around a diagnostic range so /fix gets useful context. */
export async function selectForFix(uri: vscode.Uri, range: vscode.Range): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(doc, { preserveFocus: true });
  const start = Math.max(0, range.start.line - 5);
  const end = Math.min(doc.lineCount - 1, range.end.line + 5);
  editor.selection = new vscode.Selection(start, 0, end, doc.lineAt(end).text.length);
}
