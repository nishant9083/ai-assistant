import type { CapabilityService } from '../capabilities/capabilityService';
import type { CoreConfig } from '../config/types';
import type { Host } from '../host';
import { Message, newId, Part, Usage } from '../protocol/messages';
import { isAbortError, LLMProvider, ProviderError } from '../providers/types';
import type { AgentEvent } from './events';
import { buildSystemPrompt } from './systemPrompt';

export interface AgentDeps {
  provider: () => LLMProvider;
  capabilities: CapabilityService;
  config: () => CoreConfig;
  host: Host;
}

export interface RunTurnOptions {
  model: string;
  signal: AbortSignal;
}

const CHARS_PER_TOKEN = 3.5;

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

function messageChars(m: Message): number {
  let n = 16;
  for (const p of m.parts) {
    switch (p.type) {
      case 'text':
        n += p.text.length;
        break;
      case 'thinking':
        break; // not sent back to the model
      case 'tool_call':
        n += p.name.length + JSON.stringify(p.args).length;
        break;
      case 'tool_result':
        n += p.content.length;
        break;
      case 'image':
        n += 3000; // rough per-image cost
        break;
    }
  }
  return n;
}

/**
 * Runs conversation turns against a provider. Phase 0: single model call per turn.
 * Phase 1 adds the tool loop here; the event contract stays the same.
 */
export class Agent {
  constructor(private readonly deps: AgentDeps) {}

  /** Select the most recent messages that fit in `budgetTokens`. Always keeps the last message. */
  static fitHistory(history: Message[], budgetTokens: number): Message[] {
    const out: Message[] = [];
    let used = 0;
    for (let i = history.length - 1; i >= 0; i--) {
      const m = history[i];
      if (m.status === 'error') {
        continue;
      }
      const t = Math.ceil(messageChars(m) / CHARS_PER_TOKEN);
      if (out.length > 0 && used + t > budgetTokens) {
        break;
      }
      used += t;
      out.unshift(m);
    }
    // a conversation must not start with orphan tool results
    while (out.length > 1 && out[0].role === 'tool') {
      out.shift();
    }
    return out;
  }

  async *runTurn(history: Message[], opts: RunTurnOptions): AsyncGenerator<AgentEvent> {
    const { provider, capabilities, config, host } = this.deps;
    const turnId = newId('t');
    yield { type: 'turn_start', turnId };

    const messageId = newId('m');
    const parts: Part[] = [];
    let usage: Usage | undefined;
    const appendText = (type: 'text' | 'thinking', text: string) => {
      const last = parts[parts.length - 1];
      if (last && last.type === type) {
        last.text += text;
      } else {
        parts.push({ type, text });
      }
    };
    const finish = (status: Message['status'], error?: string): Message => ({
      id: messageId,
      role: 'assistant',
      parts,
      createdAt: Date.now(),
      model: opts.model,
      usage,
      status,
      error,
    });

    try {
      const caps = await capabilities.get(opts.model, opts.signal);
      const numCtx = capabilities.effectiveContext(opts.model);
      const env = await host.environment();
      const system = buildSystemPrompt({
        env,
        editorBudgetChars: Math.floor(numCtx * CHARS_PER_TOKEN * 0.25),
      });
      const reserveForOutput = Math.min(4096, Math.floor(numCtx * 0.2));
      const historyBudget = numCtx - estimateTokens(system) - reserveForOutput;
      const messages = Agent.fitHistory(history, Math.max(historyBudget, 256));

      yield { type: 'message_start', messageId, role: 'assistant', model: opts.model };

      const stream = provider().chat(
        {
          model: opts.model,
          system,
          messages,
          options: {
            temperature: config().chat.temperature,
            numCtx,
            think: caps?.thinking ? true : undefined,
          },
        },
        opts.signal
      );

      for await (const chunk of stream) {
        switch (chunk.type) {
          case 'text':
            appendText('text', chunk.text);
            yield { type: 'text_delta', messageId, text: chunk.text };
            break;
          case 'thinking':
            appendText('thinking', chunk.text);
            yield { type: 'thinking_delta', messageId, text: chunk.text };
            break;
          case 'tool_call':
            // Phase 0 does not offer tools; record the call so nothing is lost.
            parts.push(chunk.call);
            yield { type: 'tool_call', messageId, call: chunk.call };
            break;
          case 'usage':
            usage = chunk.usage;
            capabilities.recordSpeed(opts.model, chunk.usage.tokensPerSecond);
            yield { type: 'usage', messageId, usage: chunk.usage, contextWindow: numCtx };
            break;
        }
      }

      yield { type: 'message_end', message: finish('complete') };
      yield { type: 'turn_end', turnId, status: 'complete' };
    } catch (err) {
      if (opts.signal.aborted || isAbortError(err)) {
        yield { type: 'message_end', message: finish('cancelled') };
        yield { type: 'turn_end', turnId, status: 'cancelled' };
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      host.log.error(`Turn failed: ${msg}`);
      yield { type: 'error', message: msg, kind: err instanceof ProviderError ? err.kind : 'unknown' };
      yield { type: 'message_end', message: finish('error', msg) };
      yield { type: 'turn_end', turnId, status: 'error' };
    }
  }
}
