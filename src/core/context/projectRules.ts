import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** Instruction files picked up from the workspace root, in priority order. */
export const PROJECT_RULE_FILES = [
  'AGENTS.md',
  'CODEPILOT.md',
  '.codepilot/rules.md',
  'CLAUDE.md',
  '.github/copilot-instructions.md',
  '.cursorrules',
];

const MAX_TOTAL = 12_000;

export interface ProjectRules {
  text: string;
  /** relative paths of the files used ("~/.codepilot/rules.md" for the user file) */
  files: string[];
}

let cache: { key: string; value: ProjectRules } | undefined;

/**
 * Load project instructions (AGENTS.md etc.) plus the user's global ~/.codepilot/rules.md.
 * Cached by file modification times.
 */
export function loadProjectRules(root: string | undefined, home = os.homedir()): ProjectRules {
  const candidates: { label: string; abs: string }[] = [
    { label: '~/.codepilot/rules.md', abs: path.join(home, '.codepilot', 'rules.md') },
  ];
  if (root) {
    for (const f of PROJECT_RULE_FILES) {
      candidates.push({ label: f, abs: path.join(root, f) });
    }
  }
  const present: { label: string; abs: string; mtime: number }[] = [];
  for (const c of candidates) {
    try {
      const st = fs.statSync(c.abs);
      if (st.isFile() && st.size > 0) {
        present.push({ ...c, mtime: st.mtimeMs });
      }
    } catch {
      // not present
    }
  }
  const key = present.map(p => `${p.abs}:${p.mtime}`).join('|');
  if (cache?.key === key) {
    return cache.value;
  }
  let remaining = MAX_TOTAL;
  const sections: string[] = [];
  const files: string[] = [];
  for (const p of present) {
    if (remaining <= 200) {
      break;
    }
    let text: string;
    try {
      text = fs.readFileSync(p.abs, 'utf8').trim();
    } catch {
      continue;
    }
    if (text.length > remaining) {
      text = text.slice(0, remaining) + '\n… (truncated)';
    }
    remaining -= text.length;
    sections.push(`## From ${p.label}\n${text}`);
    files.push(p.label);
  }
  const value = { text: sections.join('\n\n'), files };
  cache = { key, value };
  return value;
}
