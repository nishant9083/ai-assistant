import type { EnvironmentInfo } from '../host';

export interface SystemPromptInput {
  env: EnvironmentInfo;
  /** max characters of editor content to include */
  editorBudgetChars: number;
}

const BASE = `You are CodePilot, an AI coding assistant running inside the user's editor.

Guidelines:
- Be concise and direct. Prefer working code over long explanations.
- Use Markdown. Put code in fenced blocks with a language tag; when a block belongs to a file, mention the file path just before it.
- Base answers on the provided context. If information is missing, say what you need instead of guessing.
- When you change existing code, show only the relevant parts unless the user asks for the whole file.
- Never invent APIs, files or command output.`;

export function buildSystemPrompt({ env, editorBudgetChars }: SystemPromptInput): string {
  const lines: string[] = [BASE, '', '# Environment', `- OS: ${env.os}`];
  if (env.shell) {
    lines.push(`- Shell: ${env.shell}`);
  }
  if (env.workspaceName) {
    lines.push(`- Workspace: ${env.workspaceName}${env.workspaceRoot ? ` (${env.workspaceRoot})` : ''}`);
  }
  lines.push(`- Date: ${new Date().toISOString().slice(0, 10)}`);

  const ed = env.activeEditor;
  if (ed) {
    lines.push('', '# Active editor', `File: ${ed.path}${ed.languageId ? ` (${ed.languageId})` : ''}`);
    let budget = editorBudgetChars;
    if (ed.selection && ed.selection.text.trim()) {
      const sel = clip(ed.selection.text, budget);
      budget -= sel.length;
      lines.push(
        `Selected lines ${ed.selection.startLine}-${ed.selection.endLine}:`,
        '```' + (ed.languageId ?? ''),
        sel,
        '```'
      );
    }
    if (ed.content && budget > 500) {
      const content = clip(ed.content, budget);
      lines.push(
        content.length < ed.content.length ? 'File content (truncated):' : 'File content:',
        '```' + (ed.languageId ?? ''),
        content,
        '```'
      );
    }
  }
  return lines.join('\n');
}

function clip(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  const head = Math.floor(max * 0.7);
  const tail = max - head;
  return `${text.slice(0, head)}\n… [${text.length - max} characters omitted] …\n${text.slice(-tail)}`;
}
