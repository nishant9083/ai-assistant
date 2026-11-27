/** Pure helpers for inline completions (unit-tested, host independent). */

/** Remove the part of `completion` that duplicates the text right after the cursor. */
export function trimSuffixOverlap(completion: string, suffix: string): string {
  const lineRest = suffix.split('\n')[0];
  if (!lineRest.trim()) {
    return completion;
  }
  // e.g. completion "foo(a, b))" with suffix ")" → "foo(a, b)"
  for (let n = Math.min(lineRest.length, completion.length); n > 0; n--) {
    if (completion.endsWith(lineRest.slice(0, n)) && /^[\s)\]}>"'`;,]+$/.test(lineRest.slice(0, n))) {
      return completion.slice(0, completion.length - n);
    }
  }
  return completion;
}

/** Strip markdown fences / cursor markers that instruct models sometimes emit. */
export function cleanCompletion(text: string, linePrefix: string): string {
  const fence = /^\s*```[\w-]*\n([\s\S]*?)(\n```\s*)?$/.exec(text);
  if (fence) {
    text = fence[1];
  }
  text = text.replace(/<CURSOR>|<\|fim_\w+\|>|<fim_\w+>/g, '');
  // models sometimes repeat the current line
  const trimmedPrefix = linePrefix.trimStart();
  if (trimmedPrefix && text.startsWith(trimmedPrefix)) {
    text = text.slice(trimmedPrefix.length);
  }
  return text.replace(/\s+$/, m => (m.includes('\n') ? '' : m));
}
