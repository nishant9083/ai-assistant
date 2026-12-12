import type { CapabilityService } from '../capabilities/capabilityService';
import type { CoreConfig } from '../config/types';
import type { Host } from '../host';
import { Message, newId, Part, ToolCallPart, ToolResultPart, Usage } from '../protocol/messages';
import type { ChatMode } from '../protocol/models';
import { isAbortError, LLMProvider, ModelCapabilities, ProviderError } from '../providers/types';
import type { CheckpointStore } from '../checkpoints/checkpointStore';
import type { ApprovalBroker } from '../permissions/approvalBroker';
import type { QuestionRequest, UserQuestion } from '../protocol/questions';
import type { QuestionBroker } from './questionBroker';
import type { PermissionService } from '../permissions/permissionService';
import type { ApprovalInfo, ApprovalRequest } from '../protocol/permissions';
import { isInside, PathError } from '../tools/fsutil';
import { scratchDirFor } from '../sessions/scratch';
import type { ToolRegistry } from '../tools/registry';
import { shortDescription, toolSearchTool, toolSignature } from '../tools/builtin/toolSearch';
import type { BackgroundJobs } from '../tools/jobs';
import { Tool, ToolContext, ToolError, ToolResult, toSpec, truncate, validateArgs } from '../tools/types';
import * as os from 'os';
import { agentAllowsTool, capMode, loadAgents } from '../customization/agents';
import { sourcesOf, userConfigDir } from '../customization/locations';
import { loadSkills } from '../customization/skills';
import { createWorkspaceFs, WorkspaceFs } from '../tools/workspaceFs';
import { parseCompatCalls, toCompatHistory } from './compat';
import type { AgentEvent } from './events';
import { buildSystemPrompt } from './systemPrompt';
import { describeEnvs, detectProjectEnvs } from '../util/projectEnv';
import { availableShells, withShell } from '../util/shell';
import { loadProjectRules } from '../context/projectRules';
import { MAX_IMAGES_PER_RESULT, prepareToolImages } from '../util/images';

export interface AgentDeps {
  provider: () => LLMProvider;
  capabilities: CapabilityService;
  config: () => CoreConfig;
  host: Host;
  tools: ToolRegistry;
  permissions: PermissionService;
  approvals: ApprovalBroker;
  /** answers ask_user questions; without it interactive tools are not offered */
  questions?: QuestionBroker;
  checkpoints?: CheckpointStore;
  /** background jobs: run_command moves long-running commands there instead of killing them */
  jobs?: BackgroundJobs;
  /** persist "always allow" rules (host settings) */
  persistRules?(rules: string[]): Promise<void>;
}

export interface RunTurnOptions {
  model: string;
  mode: ChatMode;
  signal: AbortSignal;
  sessionId: string;
  /** user message that started this turn (for checkpoints) */
  userMessageId?: string;
  /** summary of compacted earlier conversation */
  summary?: string;
  /** run the turn as this custom agent (see customization/agents.ts) */
  agent?: string;
  /**
   * The turn is a subagent started with run_agent: its file changes go into the parent turn's checkpoint
   * (`originals`), and it cannot start agents itself.
   */
  subagent?: {
    originals: Map<string, string | null>;
    /** the parent's run_agent call: the UI shows the subagent's approvals and questions on it */
    callId: string;
  };
}

/** Per-turn state shared by tool executions. */
interface TurnState {
  sessionId: string;
  /** the model and mode the turn runs with (a subagent starts from them) */
  model: string;
  mode: ChatMode;
  /** this turn is a subagent */
  subagent: boolean;
  /** a subagent's approvals and questions are shown on this call of the parent (the UI knows only the parent's calls) */
  uiCallId?: string;
  /** the custom agent the turn runs as (prefixes a subagent's approval requests) */
  agentName?: string;
  /** CodePilot's user folder (~/.codepilot) */
  userDir: string;
  signal: AbortSignal;
  maxResultChars: number;
  fs: WorkspaceFs;
  /** original contents of files changed during the turn (null = did not exist) */
  originals: Map<string, string | null>;
  /** read-only / web calls already answered in this turn (cleared when something changes) */
  answered: Set<string>;
  /** the model can see images returned by tools */
  vision: boolean;
  /** the agent's scratch folder for this chat */
  scratchDir?: string;
  /** tools sent only once loaded with tool_search */
  deferred: Tool<never>[];
  /** deferred tools loaded so far */
  loaded: Set<string>;
}

/** Read-only and web tools whose identical repeats within a turn are pointless. */
function isRepeatable(tool: Tool<never>): boolean {
  return (tool.risk === 'read' || tool.risk === 'network') && tool.name !== 'todo_write';
}

function callKey(call: ToolCallPart): string {
  const sorted = (v: unknown): unknown =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v as object)
            .sort()
            .map(k => [k, sorted((v as Record<string, unknown>)[k])])
        )
      : v;
  return `${call.name}:${JSON.stringify(sorted(call.args))}`;
}

export type ToolCalling = 'native' | 'compat' | 'none';

export interface ResolvedMode {
  mode: ChatMode;
  toolCalling: ToolCalling;
  notice?: string;
}

const CHARS_PER_TOKEN = 3.5;
/** rough context cost of one image, in characters (~850 tokens) */
const IMAGE_CHARS = 3000;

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

export function messageTokens(m: Message): number {
  return Math.ceil(messageChars(m) / CHARS_PER_TOKEN);
}

/** Older tool output is shortened before being re-sent; the current turn keeps full results. */
const OLD_TOOL_RESULT_CHARS = 1500;

function elideOldToolResults(messages: Message[], turnStart: number): Message[] {
  return messages.map((m, i) => {
    if (i >= turnStart || m.role !== 'tool') {
      return m;
    }
    let changed = false;
    const parts = m.parts.map(p => {
      if (p.type === 'tool_result' && p.content.length > OLD_TOOL_RESULT_CHARS) {
        changed = true;
        return {
          ...p,
          content: `${p.content.slice(0, OLD_TOOL_RESULT_CHARS)}\n… [older output shortened; call the tool again if you need it]`,
        };
      }
      return p;
    });
    return changed ? { ...m, parts } : m;
  });
}

/**
 * Detect degenerate output: the last lines are a short block repeated over and over
 * (small models sometimes loop until they hit the token limit).
 */
/**
 * A finished reply with nothing to show or do: "an empty reply" (no text, thinking or tool call), or
 * "only thinking" (the answer may have gone into the thinking channel). undefined for a normal reply.
 */
export function replyProblem(message: Message): string | undefined {
  const has = (t: Part['type']) =>
    message.parts.some(p => p.type === t && (p.type !== 'text' && p.type !== 'thinking' ? true : p.text.trim().length > 0));
  if (has('text') || has('tool_call')) {
    return undefined;
  }
  return has('thinking') ? 'a reply with only thinking (no answer, no tool call)' : 'an empty reply';
}

export function isRepeating(parts: Part[]): boolean {
  const last = parts[parts.length - 1];
  if (!last || last.type !== 'text' || last.text.length < 400) {
    return false;
  }
  const lines = last.text
    .slice(-4000)
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);
  if (lines.length < 16) {
    return false;
  }
  const tail = lines.slice(-16);
  return new Set(tail).size <= 4 && tail.some(l => l.length > 8);
}

/** Words that indicate the user wants the workspace changed. */
const CHANGE_REQUEST =
  /\b(create|add|write|make|implement|fix|change|update|refactor|rename|generate|edit|modify|remove|delete|replace|build|set ?up|scaffold|save)\b/i;
const WRITE_TOOLS = new Set(['edit_file', 'write_file']);

const APPLY_NUDGE = (): Message => ({
  id: newId('m'),
  role: 'user',
  createdAt: Date.now(),
  parts: [
    {
      type: 'text',
      text: 'You only showed the code in your reply; nothing was changed in the workspace. Apply it now using write_file (new files) or edit_file (existing files), then briefly confirm what you changed. If you intentionally did not want to change files, say so in one sentence.',
    },
  ],
});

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
        n += p.content.length + (p.images?.length ?? 0) * IMAGE_CHARS;
        break;
      case 'attachment':
        n += p.content.length + 60;
        break;
      case 'image':
        n += IMAGE_CHARS;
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
    const root = host.workspaceRoot();
    const home = host.homeDir?.() ?? os.homedir();
    const capsOf = (m: string) => capabilities.get(m, opts.signal).catch(() => undefined);

    // a custom agent: its instructions, tools, model and mode
    const sources = { ...sourcesOf(host), home };
    const agentDefs = loadAgents(sources);
    const persona = opts.agent ? agentDefs.find(a => a.name === opts.agent) : undefined;
    const notices: string[] = [];
    if (opts.agent && !persona) {
      notices.push(`There is no agent "${opts.agent}" — answering as CodePilot.`);
    }
    let model = opts.model;
    let caps: ModelCapabilities | undefined;
    if (persona?.model && persona.model !== opts.model) {
      caps = await capsOf(persona.model);
      if (caps) {
        model = persona.model;
      } else {
        notices.push(`Agent ${persona.name} asks for model "${persona.model}", which is not available — using ${opts.model}.`);
      }
    }
    caps ??= await capsOf(model);
    const mode = opts.subagent ? capMode(persona?.mode, opts.mode) : opts.mode;

    const resolved = resolveMode(mode, caps, cfg.agent.compatToolCalling);
    yield { type: 'turn_start', turnId, mode: resolved.mode, toolCalling: resolved.toolCalling };
    for (const message of notices) {
      yield { type: 'notice', level: 'warning', message };
    }
    if (resolved.notice) {
      yield { type: 'notice', level: 'warning', code: 'mode_fallback', message: resolved.notice };
    }
    if (resolved.toolCalling === 'compat') {
      yield { type: 'notice', level: 'info', code: 'compat', message: 'Using experimental prompt-based tool calling for this model.' };
    }

    // agents the model may hand tasks to (not itself; a subagent none)
    const delegates = opts.subagent ? [] : agentDefs.filter(a => a.name !== persona?.name);
    const tools =
      resolved.toolCalling === 'none'
        ? []
        : registry
            .forMode(resolved.mode)
            .filter(t => (!t.interactive || this.deps.questions) && (!t.available || t.available(host)))
            .filter(t => !persona || agentAllowsTool(persona, t.name))
            .filter(t => t.name !== 'run_agent' || delegates.length > 0);
    // deferred tools: listed in the prompt, sent once the model loads them with tool_search
    // (prompt-based tool calling describes every tool in the prompt anyway, so nothing is deferred there)
    const deferred = cfg.agent.toolSearch && resolved.toolCalling === 'native' ? tools.filter(t => t.deferrable) : [];
    if (deferred.length) {
      tools.push(toolSearchTool as Tool<never>);
    }
    // tools loaded earlier in this chat stay loaded
    const loaded = new Set(
      history
        .flatMap(m => m.parts.filter(p => p.type === 'tool_call').map(p => (p as ToolCallPart).name))
        .filter(n => deferred.some(t => t.name === n))
    );
    const numCtx = capabilities.effectiveContext(model);
    const maxResultChars = Math.max(4000, Math.min(60000, Math.floor(numCtx * CHARS_PER_TOKEN * 0.3)));
    const env = withShell(await host.environment(), cfg.commands.shell, host.log);
    if (cfg.commands.activateEnvironments) {
      env.commandEnvs = describeEnvs(detectProjectEnvs(root)) || undefined;
    }
    env.home ??= home;
    env.userDir ??= userConfigDir(home);
    const scratchDir = tools.length ? scratchDirFor(host.storageDir(), opts.sessionId) : undefined;
    const projectRules = cfg.context.projectRules ? loadProjectRules(root).text : '';
    const offersSkills = tools.some(t => t.name === 'skill');
    const system = buildSystemPrompt({
      env,
      projectRules: projectRules || undefined,
      summary: opts.summary,
      mode: resolved.mode,
      hasTools: tools.length > 0,
      toolNames: tools.map(t => t.name),
      deferredTools: deferred.map(t => ({ signature: toolSignature(t), description: shortDescription(t.description) })),
      compatTools: resolved.toolCalling === 'compat' ? tools.map(toSpec) : undefined,
      editorBudgetChars: Math.floor(numCtx * CHARS_PER_TOKEN * (tools.length ? 0.1 : 0.25)),
      vision: !!caps?.vision,
      scratchDir,
      skills: offersSkills ? loadSkills(sources).filter(s => s.modelInvocable) : undefined,
      agents: delegates,
      // about a thousand tokens of descriptions with the built-ins: too much for an 8k window
      briefCatalog: numCtx < 16_384,
      persona: persona && { name: persona.name, instructions: persona.instructions, subagent: !!opts.subagent },
    });
    const maxSteps = cfg.agent.maxSteps > 0 ? cfg.agent.maxSteps : capabilities.runtimeOf(model).processor === 'cpu' ? 12 : 25;

    // index of the message that started this turn: older tool output gets shortened
    let turnStart = history.length - 1;
    while (turnStart > 0 && history[turnStart].role !== 'user') {
      turnStart--;
    }
    const working = elideOldToolResults(history, turnStart);
    let status: 'complete' | 'cancelled' | 'error' = 'complete';
    let wroteFiles = false;
    let nudged = false;
    const requestText = history[turnStart]?.parts.map(p => (p.type === 'text' ? p.text : '')).join(' ') ?? '';
    const turn: TurnState = {
      sessionId: opts.sessionId,
      model,
      mode: resolved.mode,
      subagent: !!opts.subagent,
      uiCallId: opts.subagent?.callId,
      agentName: persona?.name,
      userDir: env.userDir,
      signal: opts.signal,
      maxResultChars,
      fs: createWorkspaceFs(host, scratchDir),
      originals: opts.subagent?.originals ?? new Map(),
      answered: new Set(),
      vision: !!caps?.vision,
      scratchDir,
      deferred,
      loaded,
    };

    for (let step = 0; step <= maxSteps; step++) {
      const offered = deferred.length ? tools.filter(t => !t.deferrable || !deferred.includes(t) || loaded.has(t.name)) : tools;
      // After the last allowed tool step, make one final call without tools so the user
      // always gets an answer summarizing what was found.
      const wrapUp = step === maxSteps;
      const result: StepResult = yield* this.callModel(wrapUp ? [...working, WRAP_UP_MESSAGE()] : working, {
        model,
        signal: opts.signal,
        system,
        numCtx,
        caps,
        tools: resolved.toolCalling === 'native' && !wrapUp ? offered : [],
        compat: resolved.toolCalling === 'compat',
        parseCalls: !wrapUp,
      });
      working.push(result.message);

      if (result.outcome !== 'ok') {
        status = result.outcome === 'cancelled' ? 'cancelled' : 'error';
        break;
      }
      if (wrapUp) {
        break;
      }
      if (result.calls.length === 0 && result.parseErrors.length === 0) {
        // Small models often answer "create X" by printing the code. Nudge once to apply it.
        const text = result.message.parts.map(p => (p.type === 'text' ? p.text : '')).join('');
        const codeBlocks = (text.match(/```[^\n]*\n[\s\S]*?```/g) ?? []).filter(b => b.split('\n').length >= 4);
        const canWrite = tools.some(t => WRITE_TOOLS.has(t.name));
        if (!nudged && !wroteFiles && canWrite && codeBlocks.length > 0 && CHANGE_REQUEST.test(requestText)) {
          nudged = true;
          yield {
            type: 'notice',
            level: 'info',
            code: 'apply_nudge',
            message: 'The model printed code instead of changing files — asking it to apply the change with its tools.',
          };
          working.push(APPLY_NUDGE());
          continue;
        }
        break;
      }
      if (result.calls.some(c => WRITE_TOOLS.has(c.name))) {
        wroteFiles = true;
      }

      const results: ToolResultPart[] = yield* this.executeCalls(result.calls, tools, turn);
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

    // a subagent's changes are saved with its parent's turn
    if (!opts.subagent && turn.originals.size > 0 && this.deps.checkpoints) {
      try {
        const files = await this.deps.checkpoints.save(opts.sessionId, turnId, host.workspaceRoot(), turn.originals);
        yield {
          type: 'files_changed',
          checkpoint: { turnId, userMessageId: opts.userMessageId, files, createdAt: Date.now() },
        };
      } catch (err) {
        host.log.error(`Could not save checkpoint: ${(err as Error).message}`);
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
    let repeating = false;
    let stopGeneration = () => undefined as void;
    let cleanup = () => undefined as void;
    let usage: Usage | undefined;
    let doneReason: string | undefined;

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
      let messages = Agent.fitHistory(prepareToolImages(working, { vision: !!o.caps?.vision }), Math.max(budget, 256));
      if (o.compat) {
        messages = toCompatHistory(messages);
      }

      // own controller so a runaway generation can be stopped without cancelling the turn
      const generation = new AbortController();
      const onOuterAbort = () => generation.abort();
      o.signal.addEventListener('abort', onOuterAbort, { once: true });
      cleanup = () => o.signal.removeEventListener('abort', onOuterAbort);
      stopGeneration = () => generation.abort();

      const stream = provider().chat(
        {
          model: o.model,
          system: o.system,
          messages,
          tools: o.tools.length ? o.tools.map(toSpec) : undefined,
          options: {
            temperature: config().chat.temperature,
            numCtx: o.numCtx,
            // cap a single reply so a looping model cannot run until the context is full
            maxTokens: Math.max(1024, Math.min(8192, Math.floor(o.numCtx * 0.5))),
            think: o.caps?.thinking ? true : undefined,
          },
        },
        generation.signal
      );

      for await (const chunk of stream) {
        switch (chunk.type) {
          case 'text':
            appendText('text', chunk.text);
            yield { type: 'text_delta', messageId, text: chunk.text };
            if (chunk.text.includes('\n') && isRepeating(parts)) {
              repeating = true;
              stopGeneration();
            }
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
          case 'done':
            doneReason = chunk.reason;
            break;
        }
      }

      let parseErrors: string[] = [];
      if (o.compat && o.parseCalls) {
        const text = parts
          .filter(p => p.type === 'text')
          .map(p => (p as { text: string }).text)
          .join('');
        const parsed = parseCompatCalls(text);
        parseErrors = parsed.errors;
        for (const c of parsed.calls) {
          parts.push(c);
          calls.push(c);
          yield { type: 'tool_call', messageId, call: c };
        }
      }

      const message = finish('complete');
      const problem = replyProblem(message);
      if (problem && !o.signal.aborted) {
        // not shown in the chat (an empty reply isn't even saved): logged to find out how often it happens
        host.log.warn(
          `${o.model} returned ${problem} (done reason: ${doneReason ?? 'none'}, ${usage?.completionTokens ?? '?'} output tokens, ${usage?.promptTokens ?? '?'} prompt tokens, ${o.tools.length} tools offered)`
        );
      }
      yield { type: 'message_end', message };
      return { message, calls, parseErrors, outcome: 'ok' };
    } catch (err) {
      if (repeating && !o.signal.aborted) {
        // the model got stuck repeating itself: keep what it wrote and end this step
        yield {
          type: 'notice',
          level: 'warning',
          code: 'repetition',
          message: 'The model started repeating itself, so its reply was cut off. Try rephrasing, or use a larger model.',
        };
        const message = finish('complete');
        yield { type: 'message_end', message };
        return { message, calls: [], parseErrors: [], outcome: 'ok' };
      }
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
    } finally {
      cleanup();
    }
  }

  // ---------------------------------------------------------------- tools

  private async *executeCalls(
    calls: ToolCallPart[],
    available: Tool<never>[],
    turn: TurnState
  ): AsyncGenerator<AgentEvent, ToolResultPart[]> {
    const byName = new Map(available.map(t => [t.name, t]));
    const results = new Map<string, ToolResultPart>();
    const approved: { call: ToolCallPart; tool: Tool<never>; approval?: ApprovalInfo }[] = [];

    // 1. validate + permission phase (sequential: approvals are asked one at a time)
    for (const c of calls) {
      const tool = byName.get(c.name);
      yield { type: 'tool_start', callId: c.id, name: c.name, summary: this.summarize(tool, c) };
      const base = { type: 'tool_result' as const, callId: c.id, name: c.name, summary: this.summarize(tool, c) };
      if (!tool) {
        results.set(c.id, {
          ...base,
          isError: true,
          content: `Unknown tool "${c.name}". Available tools: ${available.map(t => t.name).join(', ') || 'none'}.`,
        });
        continue;
      }
      const invalid = validateArgs(tool.parameters, c.args);
      if (invalid) {
        results.set(c.id, { ...base, isError: true, content: `Invalid arguments for ${tool.name}: ${invalid}` });
        continue;
      }
      if (isRepeatable(tool) && turn.answered.has(callKey(c))) {
        results.set(c.id, {
          ...base,
          isError: true,
          content:
            'Duplicate call: you already made exactly this call in this turn and its result is above. Use that result, or change the arguments to get something new (for example start_index for web_fetch, or start_line/end_line for read_file).',
        });
        continue;
      }
      if (turn.signal.aborted) {
        results.set(c.id, { ...base, isError: true, content: 'Cancelled by the user.' });
        continue;
      }

      const check = await this.deps.permissions.check(tool, c.args, turn.sessionId, turn.signal);
      if (check.decision === 'deny') {
        results.set(c.id, { ...base, isError: true, content: `Not allowed: ${check.reason}. Do not retry this action.` });
        continue;
      }
      if (check.decision === 'allow') {
        approved.push({ call: c, tool, approval: check.approval });
        continue;
      }

      // ask the user
      let preview;
      try {
        preview = await tool.preview?.(
          c.args as never,
          this.toolContext(turn, () => undefined)
        );
      } catch (err) {
        // the call cannot succeed (e.g. old_string not found): report without bothering the user
        results.set(c.id, { ...base, isError: true, content: this.errorText(err, turn.signal) });
        continue;
      }
      const suggestion = tool.suggestRules?.(c.args as never) ?? { rules: [tool.name], label: `all ${tool.name} calls` };
      const request: ApprovalRequest = {
        id: newId('apr'),
        sessionId: turn.sessionId,
        callId: turn.uiCallId ?? c.id,
        tool: tool.name,
        summary: turn.uiCallId && turn.agentName ? `${turn.agentName}: ${base.summary}` : base.summary,
        risk: tool.risk,
        reason: check.reason,
        preview: preview ?? { kind: 'args', args: c.args },
        suggestedRules: suggestion.rules,
        suggestedLabel: suggestion.label,
      };
      yield { type: 'approval_request', request };
      const decision = await this.deps.approvals.request(request, turn.signal);
      yield { type: 'approval_resolved', requestId: request.id, callId: request.callId, action: decision.action };

      if (decision.action === 'deny') {
        const note = decision.feedback?.trim();
        results.set(c.id, {
          ...base,
          isError: true,
          content: turn.signal.aborted
            ? 'Cancelled by the user.'
            : `The user declined this action.${note ? ` Their feedback: "${note}"` : ''} Do not retry it unchanged; adjust your approach or ask the user.`,
        });
        continue;
      }
      if (decision.action === 'allow_session' || decision.action === 'allow_always') {
        this.deps.permissions.allowForSession(turn.sessionId, suggestion.rules);
      }
      if (decision.action === 'allow_always') {
        await this.deps
          .persistRules?.(suggestion.rules)
          .catch(err => this.deps.host.log.error(`Could not save permission rule: ${(err as Error).message}`));
      }
      approved.push({ call: c, tool, approval: { by: 'user', detail: decision.action.replace('allow_', '') } });
    }

    // 2. execution: read-only calls in parallel, everything else one by one with live output
    const parallel = approved.filter(a => (a.tool.risk === 'read' || a.tool.risk === 'none') && !a.tool.interactive && !a.tool.sequential);
    const sequential = approved.filter(a => !parallel.includes(a));
    if (parallel.length) {
      const done = await Promise.all(parallel.map(a => this.runTool(a.tool, a.call, turn, () => undefined, a.approval)));
      done.forEach(r => results.set(r.callId, r));
    }
    for (const a of sequential) {
      if (turn.signal.aborted) {
        results.set(a.call.id, {
          type: 'tool_result',
          callId: a.call.id,
          name: a.call.name,
          summary: this.summarize(a.tool, a.call),
          isError: true,
          content: 'Cancelled by the user.',
        });
        continue;
      }
      const r: ToolResultPart = yield* this.runWithOutput(a.tool, a.call, turn, a.approval);
      results.set(r.callId, r);
    }

    // remember answered read-only calls; anything that changed the workspace invalidates them
    for (const a of approved) {
      const r = results.get(a.call.id);
      if (!r || r.isError) {
        continue;
      }
      if (isRepeatable(a.tool)) {
        turn.answered.add(callKey(a.call));
      } else if (a.tool.risk === 'write' || a.tool.risk === 'execute') {
        turn.answered.clear();
      }
    }

    // results in call order
    const ordered: ToolResultPart[] = [];
    for (const c of calls) {
      const r = results.get(c.id);
      if (r) {
        ordered.push(r);
        yield { type: 'tool_end', result: r };
      }
    }
    return ordered;
  }

  /** Run a tool while forwarding its live output as events. */
  private async *runWithOutput(
    tool: Tool<never>,
    call: ToolCallPart,
    turn: TurnState,
    approval: ApprovalInfo | undefined
  ): AsyncGenerator<AgentEvent, ToolResultPart> {
    const queue: AgentEvent[] = [];
    let wake: (() => void) | undefined;
    let done = false;
    const push = (ev: AgentEvent) => {
      queue.push(ev);
      wake?.();
    };
    const emit = (chunk: string) => push({ type: 'tool_output', callId: call.id, chunk });
    const promise = this.runTool(tool, call, turn, emit, approval, push).finally(() => {
      done = true;
      wake?.();
    });
    while (!done || queue.length) {
      if (queue.length) {
        // merge consecutive output chunks into one event
        const ev = queue.shift()!;
        if (ev.type === 'tool_output') {
          let chunk = ev.chunk;
          while (queue[0]?.type === 'tool_output') {
            chunk += (queue.shift() as { chunk: string }).chunk;
          }
          yield { ...ev, chunk };
        } else {
          yield ev;
        }
        continue;
      }
      await new Promise<void>(r => (wake = r));
      wake = undefined;
    }
    return promise;
  }

  private toolContext(turn: TurnState, emit: (chunk: string) => void, callId?: string, push?: (ev: AgentEvent) => void): ToolContext {
    const cfg = this.deps.config();
    const questions = this.deps.questions;
    return {
      askUser:
        questions && callId && push
          ? async (qs: UserQuestion[]) => {
              const request: QuestionRequest = {
                id: newId('q'),
                sessionId: turn.sessionId,
                callId: turn.uiCallId ?? callId,
                questions: qs,
              };
              push({ type: 'question_request', request });
              const res = await questions.request(request, turn.signal);
              push({ type: 'question_resolved', requestId: request.id, callId: request.callId, dismissed: !!res.dismissed });
              return res;
            }
          : undefined,
      jobs: this.deps.jobs,
      sessionId: turn.sessionId,
      deferredTools: () => turn.deferred,
      loadTools: names => names.forEach(n => turn.loaded.add(n)),
      workspaceRoot: this.deps.host.workspaceRoot(),
      signal: turn.signal,
      host: this.deps.host,
      maxResultChars: turn.maxResultChars,
      fs: turn.fs,
      emit,
      shells: availableShells(cfg.commands.shell),
      activateEnvs: cfg.commands.activateEnvironments,
      commandTimeoutMs: Math.max(1, cfg.commands.timeoutSeconds) * 1000,
      vision: turn.vision,
      scratchDir: turn.scratchDir,
      userDir: turn.userDir,
      runAgent: !turn.subagent && callId ? (name, task) => this.runSubagent(turn, name, task, callId, emit, push) : undefined,
      beforeWrite: async abs => {
        // scratch files are the agent's own: no checkpoint, nothing to undo in the project
        if (turn.scratchDir && isInside(turn.scratchDir, abs)) {
          return;
        }
        if (!turn.originals.has(abs)) {
          turn.originals.set(abs, (await turn.fs.read(abs)) ?? null);
        }
      },
    };
  }

  /**
   * run_agent: run a custom agent on `task` in a fresh context and return its final report. Its tool calls show as
   * live output of the run_agent call; its approvals and questions are shown on that call too, and its file
   * changes join the parent turn's checkpoint.
   */
  private async runSubagent(
    turn: TurnState,
    name: string,
    task: string,
    callId: string,
    emit: (chunk: string) => void,
    push: ((ev: AgentEvent) => void) | undefined
  ): Promise<ToolResult> {
    const agents = loadAgents(sourcesOf(this.deps.host));
    const def = agents.find(a => a.name === name.trim().toLowerCase());
    if (!def) {
      throw new ToolError(`There is no agent "${name}". Agents: ${agents.map(a => a.name).join(', ') || 'none'}.`);
    }
    const history: Message[] = [{ id: newId('m'), role: 'user', createdAt: Date.now(), parts: [{ type: 'text', text: task }] }];
    let report = '';
    let error: string | undefined;
    let calls = 0;
    const firstLine = (s: string) =>
      s
        .split('\n')
        .find(l => l.trim())
        ?.trim()
        .slice(0, 160) ?? '';
    for await (const ev of this.runTurn(history, {
      model: turn.model,
      mode: turn.mode,
      signal: turn.signal,
      sessionId: turn.sessionId,
      agent: def.name,
      subagent: { originals: turn.originals, callId },
    })) {
      switch (ev.type) {
        case 'tool_start':
          calls++;
          emit(`→ ${ev.summary}\n`);
          break;
        case 'tool_end':
          if (ev.result.isError) {
            emit(`  ✗ ${firstLine(ev.result.content)}\n`);
          }
          break;
        case 'notice':
          emit(`! ${ev.message}\n`);
          break;
        // already keyed to the run_agent call (TurnState.uiCallId), so the UI shows them on it
        case 'approval_request':
        case 'approval_resolved':
        case 'question_request':
        case 'question_resolved':
          push?.(ev);
          break;
        case 'message_end': {
          const text = ev.message.parts.map(p => (p.type === 'text' ? p.text : '')).join('');
          if (ev.message.role === 'assistant' && text.trim()) {
            report = text.trim();
          }
          break;
        }
        case 'error':
          error = ev.message;
          break;
      }
    }
    if (turn.signal.aborted) {
      throw new ToolError('Cancelled by the user.');
    }
    if (!report) {
      return {
        isError: true,
        content: `Agent ${def.name} ${error ? `failed: ${error}` : 'finished without a report'} (after ${calls} tool calls).`,
      };
    }
    return { content: `${report}\n\n— report from agent ${def.name} (${calls} tool calls)` };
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

  private errorText(err: unknown, signal: AbortSignal): string {
    if (signal.aborted) {
      return 'Cancelled by the user.';
    }
    const msg = err instanceof Error ? err.message : String(err);
    return err instanceof ToolError || err instanceof PathError ? msg : `Tool failed: ${msg}`;
  }

  private async runTool(
    tool: Tool<never>,
    call: ToolCallPart,
    turn: TurnState,
    emit: (chunk: string) => void,
    approval: ApprovalInfo | undefined,
    push?: (ev: AgentEvent) => void
  ): Promise<ToolResultPart> {
    const base = {
      type: 'tool_result' as const,
      callId: call.id,
      name: call.name,
      summary: this.summarize(tool, call),
      approval,
    };
    const started = Date.now();
    try {
      const r = await tool.execute(call.args as never, this.toolContext(turn, emit, call.id, push));
      return {
        ...base,
        content: truncate(r.content, turn.maxResultChars),
        isError: r.isError,
        meta: r.meta,
        images: r.images?.length ? r.images.slice(0, MAX_IMAGES_PER_RESULT) : undefined,
        durationMs: Date.now() - started,
      };
    } catch (err) {
      if (!(err instanceof ToolError || err instanceof PathError)) {
        this.deps.host.log.error(`Tool ${tool.name} failed: ${(err as Error).message}`);
      }
      return { ...base, isError: true, content: this.errorText(err, turn.signal), durationMs: Date.now() - started };
    }
  }
}
