import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ChatMode } from '../protocol/models';

export interface PromptCommand {
  name: string;
  description: string;
  /** `$ARGUMENTS` is replaced by the text after the command (appended if absent) */
  template: string;
  /** mode to run this command in (falls back to Ask when the model can't use tools) */
  mode?: ChatMode;
  /** attach the current selection (or whole file) automatically */
  attachSelection?: boolean;
  /** attach problems for the current file */
  attachProblems?: boolean;
  source: 'builtin' | 'prompt-file';
  file?: string;
}

export const BUILTIN_PROMPTS: PromptCommand[] = [
  {
    name: 'explain',
    description: 'Explain the selected code',
    template: 'Explain the attached code: what it does, how it works, and anything surprising, fragile or risky.\n\n$ARGUMENTS',
    mode: 'ask',
    attachSelection: true,
    source: 'builtin',
  },
  {
    name: 'fix',
    description: 'Fix problems in the selected code / current file',
    template:
      'Fix the problems in the attached code (compiler / linter diagnostics are attached when there are any). Make the changes in the file with your tools and verify them if possible.\n\n$ARGUMENTS',
    mode: 'agent',
    attachSelection: true,
    attachProblems: true,
    source: 'builtin',
  },
  {
    name: 'doc',
    description: 'Add documentation comments',
    template:
      'Add clear documentation comments to the attached code following the conventions of its language. Apply the changes to the file.\n\n$ARGUMENTS',
    mode: 'agent',
    attachSelection: true,
    source: 'builtin',
  },
  {
    name: 'refactor',
    description: 'Refactor for readability without changing behaviour',
    template:
      'Refactor the attached code to improve readability and maintainability without changing its behaviour. Apply the changes, then summarize what you changed.\n\n$ARGUMENTS',
    mode: 'agent',
    attachSelection: true,
    source: 'builtin',
  },
  {
    name: 'tests',
    description: 'Write unit tests for the selected code',
    template:
      "Write unit tests for the attached code using the project's existing test framework and conventions (look at existing tests first). Create the test file(s) and run them if possible.\n\n$ARGUMENTS",
    mode: 'agent',
    attachSelection: true,
    source: 'builtin',
  },
];

function parsePromptFile(file: string): PromptCommand | undefined {
  const name = path
    .basename(file, path.extname(file))
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, '-');
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  let description = '';
  let mode: ChatMode | undefined;
  let attachSelection: boolean | undefined;
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (fm) {
    text = text.slice(fm[0].length);
    for (const line of fm[1].split(/\r?\n/)) {
      const m = /^(\w+)\s*:\s*(.*)$/.exec(line.trim());
      if (!m) {
        continue;
      }
      const v = m[2].replace(/^["']|["']$/g, '');
      if (m[1] === 'description') {
        description = v;
      } else if (m[1] === 'mode' && ['ask', 'plan', 'agent'].includes(v)) {
        mode = v as ChatMode;
      } else if (m[1] === 'selection') {
        attachSelection = v === 'true';
      }
    }
  }
  if (!text.trim()) {
    return undefined;
  }
  return {
    name,
    description: description || text.trim().split('\n')[0].slice(0, 80),
    template: text.trim(),
    mode,
    attachSelection,
    source: 'prompt-file',
    file,
  };
}

/** Prompt files from `.codepilot/prompts/*.md` (workspace) and `~/.codepilot/prompts/*.md` (user). */
export function loadPromptCommands(root: string | undefined, home = os.homedir()): PromptCommand[] {
  const dirs = [path.join(home, '.codepilot', 'prompts')];
  if (root) {
    dirs.push(path.join(root, '.codepilot', 'prompts'));
  }
  const byName = new Map<string, PromptCommand>(BUILTIN_PROMPTS.map(p => [p.name, p]));
  for (const dir of dirs) {
    let files: string[] = [];
    try {
      files = fs.readdirSync(dir).filter(f => /\.(md|txt|prompt)$/i.test(f));
    } catch {
      continue;
    }
    for (const f of files) {
      const cmd = parsePromptFile(path.join(dir, f));
      if (cmd) {
        byName.set(cmd.name, cmd);
      }
    }
  }
  return [...byName.values()];
}

export interface ExpandedPrompt {
  text: string;
  command: PromptCommand;
}

/** If `input` starts with a known /command, expand its template. */
export function expandPromptCommand(input: string, commands: PromptCommand[]): ExpandedPrompt | undefined {
  const m = /^\/([\w.-]+)(?:\s+([\s\S]*))?$/.exec(input.trim());
  if (!m) {
    return undefined;
  }
  const command = commands.find(c => c.name === m[1].toLowerCase());
  if (!command) {
    return undefined;
  }
  const args = (m[2] ?? '').trim();
  const text = command.template.includes('$ARGUMENTS')
    ? command.template.replace(/\$ARGUMENTS/g, args).trim()
    : `${command.template}${args ? `\n\n${args}` : ''}`;
  return { text, command };
}
