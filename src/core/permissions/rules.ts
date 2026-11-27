import { globToRegExp } from '../tools/fsutil';

/**
 * Permission rules: "tool" or "tool(pattern)".
 *   read_file                  → every read_file call
 *   edit_file(src/**)          → edits under src/ (path glob)
 *   run_command(npm test*)     → commands starting with "npm test" (`*` wildcard)
 *   *                          → every tool
 */
export interface ParsedRule {
  raw: string;
  tool: string;
  pattern?: string;
}

export function parseRule(raw: string): ParsedRule | undefined {
  const s = raw.trim();
  if (!s) {
    return undefined;
  }
  const m = /^([\w.*-]+)\s*(?:\((.*)\))?$/s.exec(s);
  if (!m) {
    return undefined;
  }
  return { raw: s, tool: m[1], pattern: m[2]?.trim() || undefined };
}

export type RuleTargetKind = 'path' | 'command' | 'none';

function wildcardToRegExp(p: string): RegExp {
  const esc = p.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${esc}$`, 's');
}

export function ruleMatches(rule: ParsedRule, tool: string, target: string | undefined, kind: RuleTargetKind): boolean {
  const toolOk = rule.tool.includes('*') ? wildcardToRegExp(rule.tool).test(tool) : rule.tool === tool;
  if (!toolOk) {
    return false;
  }
  if (!rule.pattern) {
    return true;
  }
  if (target === undefined) {
    return false;
  }
  if (kind === 'path') {
    return globToRegExp(rule.pattern).test(target.replace(/\\/g, '/').replace(/^\.\//, ''));
  }
  return wildcardToRegExp(rule.pattern).test(target.trim());
}

export interface RuleSet {
  allow: string[];
  ask: string[];
  deny: string[];
}

/** deny > ask > allow. Returns the matching list and rule, if any. */
export function evaluateRules(
  rules: RuleSet,
  tool: string,
  target: string | undefined,
  kind: RuleTargetKind
): { decision: 'allow' | 'ask' | 'deny'; rule: string } | undefined {
  for (const decision of ['deny', 'ask', 'allow'] as const) {
    for (const raw of rules[decision]) {
      const r = parseRule(raw);
      if (r && ruleMatches(r, tool, target, kind)) {
        return { decision, rule: r.raw };
      }
    }
  }
  return undefined;
}
