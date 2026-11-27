import type { EnvironmentInfo } from '../host';
import type { ChatMode } from '../protocol/models';
import type { ToolSpec } from '../providers/types';
import { compatToolPrompt } from './compat';

export interface SystemPromptInput {
  env: EnvironmentInfo;
  mode: ChatMode;
  /** tools are available to the model (native or compat) */
  hasTools: boolean;
  /** when set, tools are described in the prompt (compat tool calling) */
  compatTools?: ToolSpec[];
  /** max characters of editor content to include */
  editorBudgetChars: number;
}

const BASE = `You are CodePilot, an AI coding assistant running inside the user's editor.

Guidelines:
- Be concise and direct. Prefer working code over long explanations.
- Use Markdown. Put code in fenced blocks with a language tag; when a block belongs to a file, mention the file path just before it.
- If information is missing, say what you need instead of guessing.
- When you change existing code, show only the relevant parts unless the user asks for the whole file.
- Never invent APIs, files or command output.`;

const TOOL_GUIDE = `# Using tools
- Explore before answering questions about the codebase: use grep / glob to locate code, then read_file the relevant parts. Do not guess file contents.
- Paths are relative to the workspace root.
- Make independent tool calls in the same step when possible. Do not repeat a call that already returned a result.
- When a tool returns an error, read it and adjust instead of retrying the same call.
- When you have enough information, stop calling tools and give the final answer.`;

const MODE_PROMPT: Record<ChatMode, string> = {
  ask: `# Mode: Ask
Answer the user's questions about code and programming. You cannot modify files or run commands.`,
  plan: `# Mode: Plan
Investigate the codebase with the read-only tools, then produce a concise, concrete implementation plan:
the files to change, what to change in each, the order of steps, and risks or open questions.
Record the steps with todo_write. Do NOT write the full implementation and do not claim to have changed anything.`,
  agent: `# Mode: Agent
Complete the user's task end to end using the tools. For multi-step tasks, keep a task list with todo_write.
- Read the relevant code before changing it. Make focused changes with edit_file (exact old_string from the current file); use write_file only for new files or full rewrites.
- After changing code, verify it when possible: run the relevant build, type check, linter or tests with run_command and fix what fails.
- Commands are non-interactive and are killed at a timeout: never start dev servers or watch modes.
- Some actions need the user's approval. If an action is declined, do not retry it unchanged — adjust or ask.
- Finish with a short summary of what you changed and anything the user still needs to do.`,
};

export function buildSystemPrompt(input: SystemPromptInput): string {
  const { env, editorBudgetChars } = input;
  const lines: string[] = [BASE, '', MODE_PROMPT[input.mode]];
  if (input.hasTools) {
    lines.push('', TOOL_GUIDE);
  }
  if (input.compatTools?.length) {
    lines.push('', compatToolPrompt(input.compatTools));
  }

  lines.push('', '# Environment', `- OS: ${env.os}`);
  if (env.shell) {
    lines.push(`- Shell: ${env.shell}`);
  }
  if (env.workspaceName) {
    lines.push(`- Workspace: ${env.workspaceName}${env.workspaceRoot ? ` (${env.workspaceRoot})` : ''}`);
  } else {
    lines.push('- No workspace folder is open.');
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
        content.length < ed.content.length
          ? `File content (truncated${input.hasTools ? '; use read_file for the rest' : ''}):`
          : 'File content:',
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
