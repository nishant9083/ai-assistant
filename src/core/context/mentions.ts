/**
 * Inline @references in a message: `@src/app.ts`, `@"docs/my notes.md"`, `@src/core/`,
 * `@selection`, `@problems`. The composer inserts them; they can also be typed by hand.
 * The host decides which ones are real (an existing file or folder) — the rest stay plain text.
 */

export interface InlineMention {
  /** as written, e.g. `@src/app.ts` or `@"my file.md"` */
  raw: string;
  /** what it points at, e.g. `src/app.ts`; lower-case `selection` / `problems` for those */
  target: string;
  /** offsets of `raw` in the text */
  start: number;
  end: number;
}

export const SPECIAL_MENTIONS = ['selection', 'problems', 'codebase'] as const;

/** Ranges of fenced code blocks and inline code, where @ is not a reference. */
function codeRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  const re = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    ranges.push([m.index, m.index + m[0].length]);
  }
  return ranges;
}

/** The token text for a path: quoted when it contains whitespace. */
export function mentionToken(target: string): string {
  return /\s|"/.test(target) ? `@"${target.replace(/"/g, '')}"` : `@${target}`;
}

export function findMentions(text: string): InlineMention[] {
  const code = codeRanges(text);
  const inCode = (i: number) => code.some(([a, b]) => i >= a && i < b);
  const out: InlineMention[] = [];
  // @ at the start, or after whitespace or an opening bracket/quote (not in emails like a@b.c)
  const re = /(^|[\s([{'])@(?:"([^"\n]+)"|([^\s"'`<>()[\]{},;]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const start = m.index + m[1].length;
    if (inCode(start)) {
      continue;
    }
    let target = m[2] ?? m[3];
    let raw = text.slice(start, m.index + m[0].length);
    if (!m[2]) {
      // sentence punctuation after a path is not part of it: "see @src/app.ts."
      const trimmed = target.replace(/[.,;:!?]+$/, '');
      raw = raw.slice(0, raw.length - (target.length - trimmed.length));
      target = trimmed;
    }
    if (!target) {
      continue;
    }
    const special = SPECIAL_MENTIONS.find(s => s === target.toLowerCase());
    out.push({ raw, target: special ?? target, start, end: start + raw.length });
  }
  return out;
}
