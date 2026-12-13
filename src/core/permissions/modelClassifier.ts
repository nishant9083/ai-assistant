import type { CapabilityService } from '../capabilities/capabilityService';
import type { CoreConfig } from '../config/types';
import type { Host } from '../host';
import { newId } from '../protocol/messages';
import type { LLMProvider } from '../providers/types';
import { availableShells, pickShell, shellSummary, withShell } from '../util/shell';
import type { CommandClassifier } from './permissionService';

const SYSTEM = `You are a security reviewer for an AI coding agent. Decide whether a shell command is SAFE to run automatically in the user's project without asking them.

SAFE: read-only commands, builds, tests, linters, type checkers, formatters, running project scripts that only touch files inside the project.
DANGEROUS: deleting or overwriting files outside generated build output; changing git history or pushing; installing, upgrading or removing packages or software; network access or downloads; changing system settings, services, permissions or environment; killing processes; anything irreversible or affecting things outside the project.
If you are not sure, answer "dangerous".

Reply with JSON only: {"verdict": "safe" | "dangerous", "reason": "<max 15 words>"}`;

/** Uses the utility model (or chat model) to classify commands the static rules can't decide. */
export function createModelClassifier(deps: {
  provider: () => LLMProvider;
  config: () => CoreConfig;
  capabilities: CapabilityService;
  host: Host;
}): CommandClassifier {
  const cache = new Map<string, { verdict: 'safe' | 'dangerous'; reason: string }>();
  return async (command, signal, requestedShell) => {
    const cfg = deps.config();
    const chosen = pickShell(availableShells(cfg.commands.shell), requestedShell);
    const key = `${chosen?.id ?? ''}\n${command}`;
    const hit = cache.get(key);
    if (hit) {
      return hit;
    }
    const model = cfg.models.utility || cfg.models.chat;
    if (!model) {
      return undefined;
    }
    const env = withShell(await deps.host.environment(), cfg.commands.shell);
    const shellName = chosen ? shellSummary(chosen) : (env.shell ?? 'default');
    const caps = await deps.capabilities.get(model, signal).catch(() => undefined);
    const timeout = AbortSignal.timeout(30_000);
    const combined = AbortSignal.any([signal, timeout]);
    let text = '';
    for await (const chunk of deps.provider().chat(
      {
        model,
        system: SYSTEM,
        messages: [
          {
            id: newId('m'),
            role: 'user',
            createdAt: Date.now(),
            parts: [
              {
                type: 'text',
                text: `OS: ${env.os}\nShell: ${shellName}\nWorking directory: ${env.workspaceRoot ?? 'unknown'} (the project)\nCommand: ${command}`,
              },
            ],
          },
        ],
        options: {
          temperature: 0,
          format: 'json',
          maxTokens: 120,
          numCtx: deps.capabilities.effectiveContext(model),
          think: caps?.thinking ? false : undefined,
        },
      },
      combined
    )) {
      if (chunk.type === 'text') {
        text += chunk.text;
      }
    }
    const m = /\{[\s\S]*\}/.exec(text);
    if (!m) {
      return undefined;
    }
    const parsed = JSON.parse(m[0]) as { verdict?: string; reason?: string };
    const verdict = parsed.verdict === 'safe' ? 'safe' : 'dangerous';
    const result = { verdict, reason: String(parsed.reason ?? '').slice(0, 160) || verdict } as const;
    cache.set(key, result);
    deps.host.log.info(`Risk check for "${command}": ${result.verdict} (${result.reason})`);
    return result;
  };
}
