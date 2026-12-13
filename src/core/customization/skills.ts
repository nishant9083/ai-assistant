/**
 * Skills: a folder with a SKILL.md (front matter `name` and `description`, then instructions) and any files the
 * instructions refer to (references, templates, scripts). Only names and descriptions go into the system prompt;
 * the model loads a skill with the `skill` tool when a task matches it, and the user can run it as /<name>.
 * The layout is the Agent Skills one used by Claude Code, GitHub Copilot and Codex, so their skills work as they are.
 */
import * as fs from 'fs';
import * as path from 'path';
import { firstProseLine, fmBool, fmString, parseFrontMatter, toCommandName } from './frontMatter';
import { CustomizationScope, CustomizationSources, isDisabledBuiltin, readDirSafe, skillDirs } from './locations';

export interface Skill {
  name: string;
  description: string;
  /** the skill's folder (absolute) */
  dir: string;
  /** its SKILL.md (absolute) */
  file: string;
  scope: CustomizationScope;
  /** e.g. "~/.codepilot/skills/pdf" or ".claude/skills/pdf" */
  label: string;
  /** listed to the model (front matter `disable-model-invocation: true` turns it off) */
  modelInvocable: boolean;
  /** offered as a slash command (front matter `user-invocable: false` turns it off) */
  userInvocable: boolean;
}

const SKILL_FILE = /^skill\.md$/i;
/** SKILL.md files above this size are not loaded: instructions this long belong in reference files */
const MAX_SKILL_BYTES = 256 * 1024;

function readSkill(dir: string, folder: string, scope: CustomizationScope, label: string): Skill | undefined {
  const fileName = readDirSafe(dir).find(e => e.isFile() && SKILL_FILE.test(e.name))?.name;
  if (!fileName) {
    return undefined;
  }
  const file = path.join(dir, fileName);
  let text: string;
  try {
    if (fs.statSync(file).size > MAX_SKILL_BYTES) {
      return undefined;
    }
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  const fm = parseFrontMatter(text);
  const name = toCommandName(fmString(fm, 'name') || folder);
  if (!name) {
    return undefined;
  }
  return {
    name,
    description: fmString(fm, 'description') || firstProseLine(fm.body) || `Skill ${name}`,
    dir,
    file,
    scope,
    label: scope === 'builtin' ? `built-in skill ${name}` : `${label}/${folder}`,
    modelInvocable: fmBool(fm, 'disable-model-invocation') !== true,
    userInvocable: fmBool(fm, 'user-invocable') !== false,
  };
}

/**
 * Every skill: built-in, personal and the workspace's. A project skill replaces a personal one of the same name,
 * and both replace a built-in.
 */
export function loadSkills(src: CustomizationSources): Skill[] {
  const byName = new Map<string, Skill>();
  for (const d of skillDirs(src)) {
    for (const e of readDirSafe(d.dir)) {
      if (!e.isDirectory() || e.name.startsWith('.')) {
        continue;
      }
      const skill = readSkill(path.join(d.dir, e.name), e.name, d.scope, d.label);
      if (skill && isDisabledBuiltin(src, d.scope, skill.name)) {
        continue;
      }
      if (skill) {
        byName.delete(skill.name); // keep the map in priority order for listing
        byName.set(skill.name, skill);
      }
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The instructions of a skill (SKILL.md without its front matter). */
export function skillInstructions(skill: Skill): string {
  return parseFrontMatter(fs.readFileSync(skill.file, 'utf8')).body.trim();
}

/** Files of a skill other than SKILL.md, relative to its folder with "/" separators (at most `limit`). */
export function skillFiles(skill: Skill, limit = 60): { files: string[]; truncated: boolean } {
  const files: string[] = [];
  const queue: { dir: string; rel: string; depth: number }[] = [{ dir: skill.dir, rel: '', depth: 0 }];
  while (queue.length) {
    const { dir, rel, depth } = queue.shift()!;
    for (const e of readDirSafe(dir).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === '__pycache__') {
        continue;
      }
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (depth < 3) {
          queue.push({ dir: path.join(dir, e.name), rel: r, depth: depth + 1 });
        }
      } else if (!(depth === 0 && SKILL_FILE.test(e.name))) {
        if (files.length >= limit) {
          return { files, truncated: true };
        }
        files.push(r);
      }
    }
  }
  return { files, truncated: false };
}

/** The prompt a /<skill> slash command sends: the skill's instructions applied to the user's request. */
export function skillCommandTemplate(skill: Skill): string {
  const folder = skill.dir.replace(/\\/g, '/');
  return [
    `Use the "${skill.name}" skill for this request. Its instructions:`,
    '',
    '<skill>',
    skillInstructions(skill),
    '</skill>',
    '',
    `The skill's folder is ${folder}: files it mentions are relative to that folder (load them with the skill tool, name "${skill.name}" and file "<path>").`,
    '',
    'Request: $ARGUMENTS',
  ].join('\n');
}
