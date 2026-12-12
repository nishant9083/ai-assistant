import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { BuiltinSource, Host } from '../host';

/** CodePilot's folder in the user's home: rules.md, prompts/, skills/, agents/, mcp.json. */
export const USER_DIR_NAME = '.codepilot';

export function userConfigDir(home = os.homedir()): string {
  return path.join(home, USER_DIR_NAME);
}

export type CustomizationScope = 'builtin' | 'user' | 'project';

export interface SearchDir {
  /** absolute directory */
  dir: string;
  scope: CustomizationScope;
  /** how the folder is shown to people and the model, e.g. "~/.codepilot/skills" or ".claude/skills" */
  label: string;
}

/** Where customizations are read from: the workspace, the home folder and the built-ins. */
export interface CustomizationSources {
  root: string | undefined;
  /** default os.homedir() */
  home?: string;
  builtins?: BuiltinSource;
}

export function sourcesOf(host: Pick<Host, 'workspaceRoot' | 'homeDir' | 'builtins'>): CustomizationSources {
  return { root: host.workspaceRoot(), home: host.homeDir?.(), builtins: host.builtins?.() };
}

/**
 * Folders to look in, lowest priority first: a later folder's file of the same name wins. The built-ins come
 * first, then personal files, then the project's; and CodePilot's own folders beat those shared with other tools
 * (Claude Code, GitHub Copilot, Codex and others that follow the Agent Skills layout).
 */
function searchDirs(kind: string, compat: { user: string[]; project: string[] }, src: CustomizationSources): SearchDir[] {
  const home = src.home ?? os.homedir();
  const out: SearchDir[] = [];
  if (src.builtins) {
    out.push({ dir: path.join(src.builtins.dir, kind), scope: 'builtin', label: 'built-in' });
  }
  for (const base of [...compat.user, USER_DIR_NAME]) {
    out.push({ dir: path.join(home, base, kind), scope: 'user', label: `~/${base}/${kind}` });
  }
  if (src.root) {
    for (const base of [...compat.project, USER_DIR_NAME]) {
      out.push({ dir: path.join(src.root, base, kind), scope: 'project', label: `${base}/${kind}` });
    }
  }
  return out;
}

export function skillDirs(src: CustomizationSources): SearchDir[] {
  return searchDirs('skills', { user: ['.agents', '.claude'], project: ['.agents', '.github', '.claude'] }, src);
}

export function agentDirs(src: CustomizationSources): SearchDir[] {
  return searchDirs('agents', { user: ['.claude'], project: ['.github', '.claude'] }, src);
}

/** A built-in the user switched off (ai-assistant.agent.disabledBuiltins). */
export function isDisabledBuiltin(src: CustomizationSources, scope: CustomizationScope, name: string): boolean {
  return scope === 'builtin' && !!src.builtins?.disabled?.some(n => n.trim().toLowerCase() === name);
}

/** Directory entries, or [] when the folder does not exist. */
export function readDirSafe(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}
