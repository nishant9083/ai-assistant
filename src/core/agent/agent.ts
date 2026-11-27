import type { CapabilityService } from '../capabilities/capabilityService';
import type { CoreConfig } from '../config/types';
import type { Host } from '../host';
import { Message, newId, Part, ToolCallPart, ToolResultPart, Usage } from '../protocol/messages';
import type { ChatMode } from '../protocol/models';
import { isAbortError, LLMProvider, ModelCapabilities, ProviderError } from '../providers/types';
import { PathError } from '../tools/fsutil';
import type { ToolRegistry } from '../tools/registry';
import { Tool, ToolError, toSpec, truncate, validateArgs } from '../tools/types';
import { parseCompatCalls, toCompatHistory } from './compat';
import type { AgentEvent } from './events';
import { buildSystemPrompt } from './systemPrompt';

export interface AgentDeps {
  provider: () => LLMProvider;
  capabilities: CapabilityService;
  config: () => CoreConfig;
  host: Host;
  tools: ToolRegistry;
}

export interface RunTurnOptions {
  model: string;
  mode: ChatMode;
  signal: AbortSignal;
}

export type ToolCalling = 'native' | 'compat' | 'none';

export interface ResolvedMode {
  mode: ChatMode;
  toolCalling: ToolCalling;
  notice?: string;
}

const CHARS_PER_TOKEN = 3.5;

const WRAP_UP_MESSAGE = (): Message => ({
  id: newId('m'),
  role: 'user',
  createdAt: Date.now(),
  parts: [
    {
      type: 'text',
      text: 'You have reached the tool-call limit for this turn. Do not call any more tools. Summarize what you found so far, answer as well as you can, and list what remains to be done.',
    },
  ],
});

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

/** Decide which mode and tool-calling style can actually run with this model. */
export function resolveMode(requested: ChatMode, caps: ModelCapabilities | undefined, compatEnabled: boolean): ResolvedMode {
  const nativeTools = !!caps?.tools;
  if (requested === 'ask') {
    return { mode: 'ask', toolCalling: nativeTools ? 'native' : 'none' };
  }
  if (nativeTools) {
    return { mode: requested, toolCalling: 'native' };
  }
  if (compatEnabled) {
    return { mode: requested, toolCalling: 'compat' };
  }
  return {
    mode: 'ask',
    toolCalling: 'none',
    notice: `This model does not support tool calling, so ${requested === 'plan' ? 'Plan' : 'Agent'} mode is unavailable — answering in Ask mode. Pick a model with the tools badge, or enable "ai-assistant.agent.compatToolCalling" (experimental).`,
  };
}

interface StepResult {
  message: Message;
  calls: ToolCallPart[];
  /** parse errors from compat tool calls, fed back to the model */
  parseErrors: string[];
  outcome: 'ok' | 'cancelled' | 'error';
}

/**
 * Runs conversation turns: model call → tool calls → tool results → model call … until the
 * model answers without tools, the step limit is hit, or the turn is cancelled.
 */
export class Agent {
  constructor(private readonly deps: AgentDeps) {}

  /**
   * Select the most recent messages that fit in `budgetTokens`, always keeping the latest
   * user message (the current request) even if older tool output has to go.
   */
  static fitHistory(history: Message[], budgetTokens: number): Message[] {
    const usable = history.filter(m => m.status !== 'error');
    let lastUser = -1;
    for (let i = usable.length - 1; i >= 0; i--) {
      if (usable[i].role === 'user') {
        lastUser = i;
        break;
      }
    }
    const cost = (m: Message) => Math.ceil(messageChars(m) / CHARS_PER_TOKEN);
    let used = lastUser >= 0 ? cost(usable[lastUser]) : 0;
    const keep = new Set<number>(lastUser >= 0 ? [lastUser] : []);
    for (let i = usable.length - 1; i >= 0; i--) {
      if (i === lastUser) {
        continue;
      }
      const t = cost(usable[i]);
      if (keep.size > 0 && used + t > budgetTokens) {
        break;
      }
      used += t;
      keep.add(i);
    }
    const out = usable.filter((_, i) => keep.has(i));
    // tool results must follow the assistant message that requested them
    return out.filter((m, i) => m.role !== 'tool' || (i > 0 && (out[i - 1].role === 'assistant' || out[i - 1].role === 'tool')));
  }

  async *runTurn(history: Message[], opts: RunTurnOptions): AsyncGenerator<AgentEvent> {
    const { capabilities, config, host, tools: registry } = this.deps;
    const turnId = newId('t');
    const cfg = config();

    let caps: ModelCapabilities | undefined;
    try {
      caps = await capabilities.get(opts.model, opts.signal);
    } catch {
      caps = undefined;
    }
    const resolved = resolveMode(opts.mode, caps, cfg.agent.compatToolCalling);
    yield { type: 'turn_start', turnId, mode: resolved.mode, toolCalling: resolved.toolCalling };
    if (resolved.notice) {
      yield { type: 'notice', level: 'warning', code: 'mode_fallback', message: resolved.notice };
    }
    if (resolved.toolCalling === 'compat') {
      yield { type: 'notice', level: 'info', code: 'compat', message: 'Using experimental prompt-based tool calling for this model.' };
    }

    const tools = resolved.toolCalling === 'none' ? [] : registry.forMode(resolved.mode);
    const numCtx = capabilities.effectiveContext(opts.model);
    const maxResultChars = Math.max(4000, Math.min(60000, Math.floor(numCtx * CHARS_PER_TOKEN * 0.3)));
    const env = await host.environment();
    const system = buildSystemPrompt({
      env,
      mode: resolved.mode,
      hasTools: tools.length > 0,
      compatTools: resolved.toolCalling === 'compat' ? tools.map(toSpec) : undefined,
      editorBudgetChars: Math.floor(numCtx * CHARS_PER_TOKEN * (tools.length ? 0.1 : 0.25)),
    });
    const maxSteps =
      cfg.agent.maxSteps > 0 ? cfg.agent.maxSteps : capabilities.runtimeOf(opts.model).processor === 'cpu' ? 12 : 25;

    const working = history.slice();
    let status: 'complete' | 'cancelled' | 'error' = 'complete';

    for (let step = 0; step <= maxSteps; step++) {
      // After the last allowed tool step, make one final call without tools so the user
      // always gets an answer summarizing what was found.
      const wrapUp = step === maxSteps;
      const result: StepResult = yield* this.callModel(wrapUp ? [...working, WRAP_UP_MESSAGE()] : working, {
        model: opts.model,
        signal: opts.signal,
        system,
        numCtx,
        caps,
        tools: resolved.toolCalling === 'native' && !wrapUp ? tools : [],
        compat: resolved.toolCalling === 'compat',
        parseCalls: !wrapUp,
      });
      working.push(result.message);

      if (result.outcome !== 'ok') {
        status = result.outcome === 'cancelled' ? 'cancelled' : 'error';
        break;
      }
      if (wrapUp || (result.calls.length === 0 && result.parseErrors.length === 0)) {
        break;
      }

      const results: ToolResultPart[] = yield* this.executeCalls(result.calls, tools, {
        signal: opts.signal,
        maxResultChars,
      });
      for (const err of result.parseErrors) {
        results.push({ type: 'tool_result', callId: newId('call'), name: 'invalid_tool_call', content: err, isError: true });
      }
      const toolMsg: Message = { id: newId('m'), role: 'tool', parts: results, createdAt: Date.now() };
      working.push(toolMsg);
      yield { type: 'message_end', message: toolMsg };

      if (opts.signal.aborted) {
        status = 'cancelled';
        break;
      }
      if (step === maxSteps - 1) {
        yield {
          type: 'notice',
          level: 'warning',
          code: 'step_limit',
          message: `Reached the limit of ${maxSteps} tool steps for one turn. Send "continue" to let the agent keep going.`,
        };
      }
    }

    yield { type: 'turn_end', turnId, status };
  }

  // ---------------------------------------------------------------- one model call

  private async *callModel(
    working: Message[],
    o: {
      model: string;
      signal: AbortSignal;
      system: string;
      numCtx: number;
      caps: ModelCapabilities | undefined;
      tools: Tool<never>[];
      compat: boolean;
      parseCalls: boolean;
    }
  ): AsyncGenerator<AgentEvent, StepResult> {
    const { provider, capabilities, config, host } = this.deps;
    const messageId = newId('m');
    const parts: Part[] = [];
    const calls: ToolCallPart[] = [];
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
      model: o.model,
      usage,
      status,
      error,
    });

    yield { type: 'message_start', messageId, role: 'assistant', model: o.model };

    try {
      const reserveForOutput = Math.min(4096, Math.floor(o.numCtx * 0.2));
      const toolSchemaTokens = estimateTokens(JSON.stringify(o.tools.map(toSpec)));
      const budget = o.numCtx - estimateTokens(o.system) - reserveForOutput - toolSchemaTokens;
      let messages = Agent.fitHistory(working, Math.max(budget, 256));
      if (o.compat) {
        messages = toCompatHistory(messages);
      }

      const stream = provider().chat(
        {
          model: o.model,
          system: o.system,
          messages,
          tools: o.tools.length ? o.tools.map(toSpec) : undefined,
          options: {
            temperature: config().chat.temperature,
            numCtx: o.numCtx,
            think: o.caps?.thinking ? true : undefined,
          },
        },
        o.signal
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
            parts.push(chunk.call);
            calls.push(chunk.call);
            yield { type: 'tool_call', messageId, call: chunk.call };
            break;
          case 'usage':
            usage = chunk.usage;
            capabilities.recordSpeed(o.model, chunk.usage.tokensPerSecond);
            yield { type: 'usage', messageId, usage: chunk.usage, contextWindow: o.numCtx };
            break;
        }
      }

      let parseErrors: string[] = [];
      if (o.compat && o.parseCalls) {
        const text = parts.filter(p => p.type === 'text').map(p => (p as { text: string }).text).join('');
        const parsed = parseCompatCalls(text);
        parseErrors = parsed.errors;
        for (const c of parsed.calls) {
          parts.push(c);
          calls.push(c);
          yield { type: 'tool_call', messageId, call: c };
        }
      }

      const message = finish('complete');
      yield { type: 'message_end', message };
      return { message, calls, parseErrors, outcome: 'ok' };
    } catch (err) {
      if (o.signal.aborted || isAbortError(err)) {
        const message = finish('cancelled');
        yield { type: 'message_end', message };
        return { message, calls: [], parseErrors: [], outcome: 'cancelled' };
      }
      let msg = err instanceof Error ? err.message : String(err);
      if (/does not support tools/i.test(msg)) {
        msg += ' — switch to Ask mode or choose a model with tool support.';
      }
      host.log.error(`Model call failed: ${msg}`);
      yield { type: 'error', message: msg, kind: err instanceof ProviderError ? err.kind : 'unknown' };
      const message = finish('error', msg);
      yield { type: 'message_end', message };
      return { message, calls: [], parseErrors: [], outcome: 'error' };
    }
  }

  // ---------------------------------------------------------------- tools

  private async *executeCalls(
    calls: ToolCallPart[],
    available: Tool<never>[],
    o: { signal: AbortSignal; maxResultChars: number }
  ): AsyncGenerator<AgentEvent, ToolResultPart[]> {
    const byName = new Map(available.map(t => [t.name, t]));
    const results: ToolResultPart[] = [];

    // Read-only tools run in parallel; anything else runs one by one (in call order).
    const isParallel = (c: ToolCallPart) => {
      const t = byName.get(c.name);
      return !t || t.risk === 'read' || t.risk === 'none';
    };
    const batches: ToolCallPart[][] = [];
    for (const c of calls) {
      const last = batches[batches.length - 1];
      if (last && isParallel(c) && last.every(isParallel)) {
        last.push(c);
      } else {
        batches.push([c]);
      }
    }

    for (const batch of batches) {
      for (const c of batch) {
        yield { type: 'tool_start', callId: c.id, name: c.name, summary: this.summarize(byName.get(c.name), c) };
      }
      const done = await Promise.all(batch.map(c => this.runTool(byName.get(c.name), c, available, o)));
      for (const r of done) {
        results.push(r);
        yield { type: 'tool_end', result: r };
      }
      if (o.signal.aborted) {
        break;
      }
    }
    return results;
  }

  private summarize(tool: Tool<never> | undefined, call: ToolCallPart): string {
    if (!tool) {
      return call.name;
    }
    try {
      return tool.summarize(call.args as never);
    } catch {
      return call.name;
    }
  }

  private async runTool(
    tool: Tool<never> | undefined,
    call: ToolCallPart,
    available: Tool<never>[],
    o: { signal: AbortSignal; maxResultChars: number }
  ): Promise<ToolResultPart> {
    const base = { type: 'tool_result' as const, callId: call.id, name: call.name, summary: this.summarize(tool, call) };
    if (!tool) {
      return {
        ...base,
        isError: true,
        content: `Unknown tool "${call.name}". Available tools: ${available.map(t => t.name).join(', ') || 'none'}.`,
      };
    }
    const invalid = validateArgs(tool.parameters, call.args);
    if (invalid) {
      return { ...base, isError: true, content: `Invalid arguments for ${tool.name}: ${invalid}` };
    }
    if (o.signal.aborted) {
      return { ...base, isError: true, content: 'Cancelled by the user.' };
    }
    const started = Date.now();
    try {
      const r = await tool.execute(call.args as never, {
        workspaceRoot: this.deps.host.workspaceRoot(),
        signal: o.signal,
        host: this.deps.host,
        maxResultChars: o.maxResultChars,
      });
      return { ...base, content: truncate(r.content, o.maxResultChars), isError: r.isError, durationMs: Date.now() - started };
    } catch (err) {
      const expected = err instanceof ToolError || err instanceof PathError;
      const msg = err instanceof Error ? err.message : String(err);
      if (!expected) {
        this.deps.host.log.error(`Tool ${tool.name} failed: ${msg}`);
      }
      return {
        ...base,
        isError: true,
        content: o.signal.aborted ? 'Cancelled by the user.' : expected ? msg : `Tool failed: ${msg}`,
        durationMs: Date.now() - started,
      };
    }
  }
}
