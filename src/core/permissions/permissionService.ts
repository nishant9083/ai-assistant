import * as fs from 'fs';
import * as path from 'path';
import type { CoreConfig } from '../config/types';
import type { Host } from '../host';
import type { ApprovalInfo } from '../protocol/permissions';
import type { Tool } from '../tools/types';
import { assessCommand } from './commandRisk';
import { evaluateRules, RuleSet } from './rules';
import { scratchDirFor } from '../sessions/scratch';
import { resolveToolPath, ToolPath } from '../tools/fsutil';
import { userConfigDir } from '../customization/locations';

export interface PermissionCheck {
  decision: 'allow' | 'ask' | 'deny';
  reason: string;
  approval?: ApprovalInfo;
}

export type CommandClassifier = (
  command: string,
  signal: AbortSignal,
  /** the shell the model asked for (run_command's `shell` argument) */
  shell?: string
) => Promise<{ verdict: 'safe' | 'dangerous'; reason: string } | undefined>;

const SENSITIVE_PATHS: [RegExp, string][] = [
  [/(^|\/)\.env(\.|$)/i, 'environment / secrets file'],
  [/\.(pem|key|p12|pfx|keystore|jks)$/i, 'key or certificate file'],
  [/(^|\/)id_(rsa|dsa|ecdsa|ed25519)/i, 'SSH key'],
  [/(^|\/)\.git(\/|$)/, 'git internals'],
  [/(^|\/)\.github\/workflows\//, 'CI workflow'],
  [/(^|\/)\.codepilot\/settings/, 'CodePilot permission settings'],
  [/(^|\/)\.vscode\/settings\.json$/, 'editor settings (may contain permission rules)'],
  [/(^|\/)(secrets?|credentials?)(\.|\/|$)/i, 'credentials'],
];

export function sensitivePathReason(rel: string): string | undefined {
  const p = rel.replace(/\\/g, '/');
  return SENSITIVE_PATHS.find(([re]) => re.test(p))?.[1];
}

/**
 * Decides whether a tool call may run, must be confirmed, or is blocked.
 * Order: deny/ask/allow rules → sensitive paths → session allowances → permission mode.
 */
export class PermissionService {
  private session = new Map<string, Set<string>>();
  private projectCache: { file: string; mtime: number; rules: RuleSet } | undefined;

  constructor(
    private readonly deps: {
      config: () => CoreConfig;
      host: Host;
      classify?: CommandClassifier;
      /** CodePilot's user folder (default ~/.codepilot) */
      userDir?: () => string;
    }
  ) {}

  allowForSession(sessionId: string, rules: string[]): void {
    const set = this.session.get(sessionId) ?? new Set<string>();
    rules.forEach(r => set.add(r));
    this.session.set(sessionId, set);
  }

  sessionRules(sessionId: string): string[] {
    return [...(this.session.get(sessionId) ?? [])];
  }

  /** Rules from `.codepilot/settings.json` (shared with a team / the CLI). */
  private projectRules(): RuleSet {
    const empty: RuleSet = { allow: [], ask: [], deny: [] };
    const root = this.deps.host.workspaceRoot();
    if (!root) {
      return empty;
    }
    const file = path.join(root, '.codepilot', 'settings.json');
    try {
      const mtime = fs.statSync(file).mtimeMs;
      if (this.projectCache?.file === file && this.projectCache.mtime === mtime) {
        return this.projectCache.rules;
      }
      const json = JSON.parse(fs.readFileSync(file, 'utf8')) as { permissions?: Partial<RuleSet> };
      const p = json.permissions ?? {};
      const rules: RuleSet = {
        allow: Array.isArray(p.allow) ? p.allow : [],
        ask: Array.isArray(p.ask) ? p.ask : [],
        deny: Array.isArray(p.deny) ? p.deny : [],
      };
      this.projectCache = { file, mtime, rules };
      return rules;
    } catch {
      return empty;
    }
  }

  rules(): RuleSet {
    const c = this.deps.config().permissions;
    const p = this.projectRules();
    return { allow: [...c.allow, ...p.allow], ask: [...c.ask, ...p.ask], deny: [...c.deny, ...p.deny] };
  }

  /** Where a tool's path argument points; undefined when it can't be resolved (the tool reports that). */
  private locate(sessionId: string, target: string): ToolPath | undefined {
    try {
      const host = this.deps.host;
      return resolveToolPath(
        host.workspaceRoot(),
        scratchDirFor(host.storageDir(), sessionId),
        target,
        this.deps.userDir?.() ?? userConfigDir(host.homeDir?.())
      );
    } catch {
      return undefined;
    }
  }

  async check(tool: Tool<never>, args: Record<string, unknown>, sessionId: string, signal: AbortSignal): Promise<PermissionCheck> {
    const cfg = this.deps.config().permissions;
    const kind = tool.ruleKind ?? 'none';
    let target: string | undefined;
    try {
      target = tool.ruleTarget?.(args as never);
    } catch {
      target = undefined;
    }

    // 1. explicit rules
    const ruled = evaluateRules(this.rules(), tool.name, target, kind);
    if (ruled?.decision === 'deny') {
      return { decision: 'deny', reason: `Blocked by rule "${ruled.rule}"` };
    }
    if (ruled?.decision === 'ask') {
      return { decision: 'ask', reason: `Rule "${ruled.rule}" requires approval` };
    }
    if (ruled?.decision === 'allow') {
      return { decision: 'allow', reason: 'allowed by rule', approval: { by: 'rule', detail: ruled.rule } };
    }

    if (tool.risk === 'none') {
      return { decision: 'allow', reason: 'no side effects', approval: { by: 'mode' } };
    }

    const where = (tool.risk === 'read' || tool.risk === 'write') && kind === 'path' && target ? this.locate(sessionId, target) : undefined;
    // the agent's own scratch folder: reading and writing there never touches the project
    if (where?.scratch) {
      return { decision: 'allow', reason: 'scratch folder', approval: { by: 'mode', detail: 'scratch folder' } };
    }
    // ~/.codepilot holds the user's own rules, skills, agents and MCP servers: no mode changes them unasked
    if (where?.user && tool.risk === 'write') {
      return { decision: 'ask', reason: `${target} is in your CodePilot user folder (~/.codepilot), outside the workspace` };
    }

    // 2. sensitive files always need a human, whatever the mode
    if ((tool.risk === 'write' || tool.risk === 'read') && kind === 'path' && target) {
      const why = sensitivePathReason(target);
      if (why && tool.risk === 'write') {
        return { decision: 'ask', reason: `${target} is a sensitive file (${why})` };
      }
      if (why && tool.risk === 'read' && /secret|key|SSH|environment|credentials/i.test(why)) {
        return { decision: 'ask', reason: `${target} may contain secrets (${why})` };
      }
    }

    // 3. allowances granted earlier in this chat
    const sessionSet = this.session.get(sessionId);
    if (sessionSet?.size) {
      const s = evaluateRules({ allow: [...sessionSet], ask: [], deny: [] }, tool.name, target, kind);
      if (s) {
        return { decision: 'allow', reason: 'allowed for this session', approval: { by: 'session', detail: s.rule } };
      }
    }

    // 4. permission mode
    if (tool.risk === 'read') {
      if (cfg.mode !== 'manual' || cfg.autoAllowReads) {
        return { decision: 'allow', reason: 'read-only', approval: { by: 'mode', detail: 'read-only' } };
      }
      return { decision: 'ask', reason: 'Manual mode: reading files needs approval' };
    }
    if (cfg.mode === 'manual') {
      return { decision: 'ask', reason: 'Manual mode: every change needs your approval' };
    }
    if (cfg.mode === 'custom') {
      return { decision: 'ask', reason: 'No permission rule allows this action' };
    }

    // auto
    if (tool.risk === 'write') {
      return { decision: 'allow', reason: 'file change inside the workspace', approval: { by: 'mode', detail: 'workspace edit' } };
    }
    if (tool.risk === 'execute' && kind === 'command' && target) {
      const a = assessCommand(target);
      if (a.risk === 'safe') {
        return { decision: 'allow', reason: a.reason, approval: { by: 'classifier', detail: a.reason } };
      }
      if (a.risk === 'dangerous') {
        return { decision: 'ask', reason: `Potentially dangerous: ${a.reason}` };
      }
      if (cfg.modelClassifier && this.deps.classify) {
        const shell = typeof args.shell === 'string' ? args.shell : undefined;
        const v = await this.deps.classify(target, signal, shell).catch(() => undefined);
        if (v?.verdict === 'safe') {
          return { decision: 'allow', reason: v.reason, approval: { by: 'classifier', detail: `model: ${v.reason}` } };
        }
        if (v) {
          return { decision: 'ask', reason: `Risk check: ${v.reason}` };
        }
      }
      return { decision: 'ask', reason: `Not sure this is safe: ${a.reason}` };
    }
    if (tool.risk === 'network' && tool.autoApprove) {
      return { decision: 'allow', reason: 'read-only web access', approval: { by: 'mode', detail: 'web search' } };
    }
    if (tool.risk === 'network') {
      return { decision: 'ask', reason: 'Accessing a web page needs approval' };
    }
    return { decision: 'ask', reason: `${tool.risk} actions need approval` };
  }
}
