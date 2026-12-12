/**
 * The YAML front matter of Markdown customization files (skills, agents, prompt files). Only the subset these
 * files use: `key: value`, quoted values, inline lists `[a, b]`, dash lists, and `|` / `>` block scalars.
 */

export type FrontMatterValue = string | string[];

export interface FrontMatter {
  data: Record<string, FrontMatterValue>;
  /** the text after the front matter */
  body: string;
}

const unquote = (v: string) => v.trim().replace(/^(["'])([\s\S]*)\1$/, '$2');

export function parseFrontMatter(text: string): FrontMatter {
  text = text.replace(/^﻿/, '');
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) {
    return { data: {}, body: text };
  }
  const data: Record<string, FrontMatterValue> = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([\w.-]+)\s*:\s*(.*)$/.exec(lines[i]);
    if (!kv) {
      continue;
    }
    const key = kv[1].toLowerCase();
    const raw = kv[2].trim();
    // the indented lines that follow belong to this key
    const nested: string[] = [];
    while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || /^\s*-\s/.test(lines[i + 1]) || lines[i + 1].trim() === '')) {
      nested.push(lines[++i]);
    }
    if (/^[|>][+-]?$/.test(raw)) {
      const block = nested.map(l => l.trim());
      data[key] = (raw.startsWith('>') ? block.join(' ').replace(/\s+/g, ' ') : block.join('\n')).trim();
    } else if (raw.startsWith('[') && raw.endsWith(']')) {
      data[key] = raw.slice(1, -1).split(',').map(unquote).filter(Boolean);
    } else if (!raw && nested.some(l => /^\s*-\s/.test(l))) {
      data[key] = nested
        .filter(l => /^\s*-\s/.test(l))
        .map(l => unquote(l.replace(/^\s*-\s/, '')))
        .filter(Boolean);
    } else {
      // a plain value may continue on indented lines
      data[key] = unquote([raw, ...nested.map(l => l.trim())].filter(Boolean).join(' '));
    }
  }
  return { data, body: text.slice(m[0].length) };
}

/** A string value ("" when missing or a list). */
export function fmString(fm: FrontMatter, key: string): string {
  const v = fm.data[key];
  return typeof v === 'string' ? v : '';
}

/** A list value; a string is split on commas ("Read, Grep" → ["Read", "Grep"]). undefined when missing. */
export function fmList(fm: FrontMatter, key: string): string[] | undefined {
  const v = fm.data[key];
  if (v === undefined) {
    return undefined;
  }
  return (Array.isArray(v) ? v : v.split(',')).map(s => s.trim()).filter(Boolean);
}

/** A boolean value; undefined when missing or not true/false. */
export function fmBool(fm: FrontMatter, key: string): boolean | undefined {
  const v = fmString(fm, key).toLowerCase();
  return v === 'true' ? true : v === 'false' ? false : undefined;
}

/** The first line of prose in a Markdown body, for a missing description. */
export function firstProseLine(body: string, max = 120): string {
  const line = body
    .split(/\r?\n/)
    .map(l => l.trim())
    .find(l => l && !l.startsWith('#') && !l.startsWith('```'));
  return (line ?? '').slice(0, max);
}

/** A name usable as a slash command and tool argument: lower-case letters, digits, "-", "_" and ".". */
export function toCommandName(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
