/**
 * Custom agents: a Markdown file whose front matter describes the agent (name, description, tools, model, mode)
 * and whose body is its instructions. The main agent hands tasks to them with run_agent (each runs in a fresh
 * context and reports back), and the user can chat with one directly by typing /<name>.
 * Agent files of Claude Code (`.claude/agents/*.md`) and GitHub Copilot (`.github/agents/*.agent.md`) work too:
 * their tool names are mapped to CodePilot's.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { ChatMode } from '../protocol/models';
import { firstProseLine, fmList, fmString, parseFrontMatter, toCommandName } from './frontMatter';
import { agentDirs, CustomizationScope, CustomizationSources, isDisabledBuiltin, readDirSafe } from './locations';

export interface AgentDef {
  name: string;
  description: string;
  /** the agent's instructions (the file's body) */
  instructions: string;
  /** tool names or patterns the agent may use, as written; undefined = every tool of its mode */
  tools?: string[];
  /** tools it may not use */
  disallowedTools?: string[];
  /** model id; undefined = the chat's model */
  model?: string;
  /** most capable mode it runs in; undefined = the chat's mode */
  mode?: ChatMode;
  scope: CustomizationScope;
  /** e.g. "~/.codepilot/agents/reviewer.md" */
  label: string;
  file: string;
}

const MAX_AGENT_BYTES = 128 * 1024;
const MODES: ChatMode[] = ['ask', 'plan', 'agent'];

function readAgent(file: string, fileName: string, scope: CustomizationScope, label: string): AgentDef | undefined {
  let text: string;
  try {
    if (fs.statSync(file).size > MAX_AGENT_BYTES) {
      return undefined;
    }
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  const fm = parseFrontMatter(text);
  const instructions = fm.body.trim();
  const name = toCommandName(fmString(fm, 'name') || fileName.replace(/(\.agent)?\.md$/i, ''));
  if (!name || !instructions) {
    return undefined;
  }
  const model = fmString(fm, 'model').trim();
  const mode = fmString(fm, 'mode').trim().toLowerCase() as ChatMode;
  return {
    name,
    description: fmString(fm, 'description') || firstProseLine(instructions) || `Agent ${name}`,
    instructions,
    tools: fmList(fm, 'tools'),
    disallowedTools: fmList(fm, 'disallowedtools') ?? fmList(fm, 'disallowed-tools'),
    model: model && model.toLowerCase() !== 'inherit' ? model : undefined,
    mode: MODES.includes(mode) ? mode : undefined,
    scope,
    label: scope === 'builtin' ? `built-in agent ${name}` : `${label}/${fileName}`,
    file,
  };
}

/**
 * Every agent: built-in, personal and the workspace's. A project agent replaces a personal one of the same name,
 * and both replace a built-in.
 */
export function loadAgents(src: CustomizationSources): AgentDef[] {
  const byName = new Map<string, AgentDef>();
  for (const d of agentDirs(src)) {
    for (const e of readDirSafe(d.dir)) {
      if (!e.isFile() || !/\.md$/i.test(e.name) || /^readme\.md$/i.test(e.name)) {
        continue;
      }
      const def = readAgent(path.join(d.dir, e.name), e.name, d.scope, d.label);
      if (def && !isDisabledBuiltin(src, d.scope, def.name)) {
        byName.delete(def.name);
        byName.set(def.name, def);
      }
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const COMMANDS = ['run_command', 'command_output', 'stop_command'];
const NAVIGATION = ['find_symbol', 'file_outline', 'go_to_definition', 'find_references', 'call_hierarchy'];

/** Tool names other agents use (Claude Code, GitHub Copilot), lower-case, → CodePilot's tools. */
const TOOL_ALIASES: Record<string, string[]> = {
  read: ['read_file'],
  ls: ['list_dir'],
  edit: ['edit_file', 'write_file'],
  edits: ['edit_file', 'write_file'],
  multiedit: ['edit_file'],
  write: ['write_file'],
  bash: COMMANDS,
  shell: COMMANDS,
  terminal: COMMANDS,
  execute: COMMANDS,
  runcommands: COMMANDS,
  runinterminal: COMMANDS,
  bashoutput: ['command_output'],
  killshell: ['stop_command'],
  webfetch: ['web_fetch'],
  fetch: ['web_fetch'],
  websearch: ['web_search'],
  web: ['web_search', 'web_fetch'],
  todowrite: ['todo_write'],
  todo: ['todo_write'],
  todos: ['todo_write'],
  askuserquestion: ['ask_user'],
  search: ['grep', 'glob', 'list_dir', 'semantic_search', 'find_symbol'],
  codebase: ['semantic_search'],
  problems: ['get_diagnostics'],
  usages: NAVIGATION,
  lsp: NAVIGATION,
};

function matches(entry: string, tool: string): boolean {
  const e = entry.trim();
  if (!e) {
    return false;
  }
  if (e === '*' || e.toLowerCase() === tool) {
    return true;
  }
  if (e.includes('*')) {
    const re = new RegExp('^' + e.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
    return re.test(tool);
  }
  // "mcp__server" (all of a server's tools) and "server/*"-style MCP entries
  if (tool.startsWith('mcp__') && (tool.startsWith(`${e}__`) || tool.startsWith(`mcp__${e.replace(/\/\*?$/, '')}__`))) {
    return true;
  }
  return TOOL_ALIASES[e.toLowerCase().replace(/[^a-z]/g, '')]?.includes(tool) ?? false;
}

/** Whether `def` may use the tool named `tool`. */
export function agentAllowsTool(def: Pick<AgentDef, 'tools' | 'disallowedTools'>, tool: string): boolean {
  if (def.disallowedTools?.some(e => matches(e, tool))) {
    return false;
  }
  // tool_search only loads tools and skill only reads instructions: neither gives an agent new powers
  if (!def.tools || tool === 'tool_search' || tool === 'skill') {
    return true;
  }
  return def.tools.some(e => matches(e, tool));
}

/** The less capable of two modes (an agent never gets more than the chat it runs in). */
export function capMode(wanted: ChatMode | undefined, limit: ChatMode): ChatMode {
  if (!wanted) {
    return limit;
  }
  return MODES.indexOf(wanted) < MODES.indexOf(limit) ? wanted : limit;
}
