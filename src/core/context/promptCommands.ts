import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ChatMode } from '../protocol/models';
import type { BuiltinSource } from '../host';
import { loadAgents } from '../customization/agents';
import { fmBool, fmString, parseFrontMatter, toCommandName } from '../customization/frontMatter';
import { CustomizationScope, readDirSafe } from '../customization/locations';
import { loadSkills, Skill, skillCommandTemplate } from '../customization/skills';
import { CREATOR_PROMPTS } from '../customization/creators';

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
  /** run the turn as this custom agent */
  agent?: string;
  /** a skill run as a command: the template is built from its SKILL.md when the command runs */
  skill?: Skill;
  source: 'builtin' | 'prompt-file' | 'skill' | 'agent';
  /** where a skill or agent comes from */
  scope?: CustomizationScope;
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
  ...CREATOR_PROMPTS.map(p => ({ ...p, mode: 'agent' as const, source: 'builtin' as const })),
];

const MODES: ChatMode[] = ['ask', 'plan', 'agent'];

function parsePromptFile(file: string): PromptCommand | undefined {
  // review.md, review.prompt.md (GitHub Copilot), review.txt, review.prompt
  const name = toCommandName(path.basename(file).replace(/(\.prompt)?\.(md|txt)$|\.prompt$/i, ''));
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  const fm = parseFrontMatter(text);
  const body = fm.body.trim();
  if (!name || !body) {
    return undefined;
  }
  const mode = fmString(fm, 'mode').toLowerCase() as ChatMode;
  const agent = fmString(fm, 'agent').trim();
  return {
    name,
    description: fmString(fm, 'description') || body.split('\n')[0].slice(0, 80),
    template: body,
    // `agent: ask|plan|agent` is GitHub Copilot's way to set the mode; another name is a custom agent
    mode: MODES.includes(mode) ? mode : MODES.includes(agent as ChatMode) ? (agent as ChatMode) : undefined,
    agent: agent && !MODES.includes(agent as ChatMode) ? toCommandName(agent) : undefined,
    attachSelection: fmBool(fm, 'selection'),
    source: 'prompt-file',
    file,
  };
}

/** Prompt file folders, lowest priority first: other tools' folders, then CodePilot's; personal, then the project's. */
function promptDirs(root: string | undefined, home: string): string[] {
  const dirs = [path.join(home, '.claude', 'commands'), path.join(home, '.codepilot', 'prompts')];
  if (root) {
    dirs.push(path.join(root, '.github', 'prompts'), path.join(root, '.claude', 'commands'), path.join(root, '.codepilot', 'prompts'));
  }
  return dirs;
}

const AGENT_GREETING =
  '(The user opened a chat with you without a request yet. In one or two sentences, say what you can do for them, and ask what they need.)';

/**
 * Every slash command: the built-in prompts, skills (/<skill>), custom agents (/<agent>: the chat runs as that
 * agent) and prompt files. On a name clash the later wins: prompt files over agents over skills over built-ins.
 */
export function loadPromptCommands(root: string | undefined, home = os.homedir(), builtins?: BuiltinSource): PromptCommand[] {
  const sources = { root, home, builtins };
  const byName = new Map<string, PromptCommand>(BUILTIN_PROMPTS.map(p => [p.name, p]));
  for (const skill of loadSkills(sources)) {
    if (skill.userInvocable) {
      byName.set(skill.name, {
        name: skill.name,
        description: skill.description,
        template: '',
        skill,
        source: 'skill',
        scope: skill.scope,
        file: skill.file,
      });
    }
  }
  for (const def of loadAgents(sources)) {
    byName.set(def.name, {
      name: def.name,
      description: def.description,
      template: `$ARGUMENTS`,
      mode: def.mode,
      agent: def.name,
      source: 'agent',
      scope: def.scope,
      file: def.file,
    });
  }
  for (const dir of promptDirs(root, home)) {
    for (const e of readDirSafe(dir)) {
      if (!e.isFile() || !/\.(md|txt|prompt)$/i.test(e.name)) {
        continue;
      }
      const cmd = parsePromptFile(path.join(dir, e.name));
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
  let template = command.template;
  if (command.skill) {
    try {
      template = skillCommandTemplate(command.skill);
    } catch {
      return undefined; // the skill was removed since the list was read
    }
  }
  let text = template.includes('$ARGUMENTS') ? template.replace(/\$ARGUMENTS/g, args).trim() : `${template}${args ? `\n\n${args}` : ''}`;
  if (command.source === 'agent' && !text) {
    text = AGENT_GREETING;
  }
  return { text, command };
}
