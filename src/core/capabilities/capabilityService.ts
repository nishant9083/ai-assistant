import * as fs from 'fs';
import * as os from 'os';
import type { CoreConfig } from '../config/types';
import type { LLMProvider, ModelCapabilities, ModelInfo } from '../providers/types';
import type { ModeAvailability, ModelSummary, Processor, RuntimeProfile } from '../protocol/models';

export type { ChatMode, ModeAvailability, ModelSummary, Processor, RuntimeProfile } from '../protocol/models';

const FALLBACK_CONTEXT = 8192;
/** smallest context the agent can work with (system prompt + tools + a little conversation) */
export const MIN_CONTEXT = 2048;

/**
 * Detects what a model can do and how it runs on this machine, and derives
 * adaptive settings (context size, available modes) from that.
 */
export class CapabilityService {
  private caps = new Map<string, ModelCapabilities>();
  private runtime = new Map<string, RuntimeProfile>();
  /**
   * Context size chosen per model. Kept stable for the session because changing
   * `num_ctx` makes Ollama reload the model.
   */
  private stickyContext = new Map<string, number>();

  constructor(
    private readonly provider: () => LLMProvider,
    private readonly config: () => CoreConfig,
    /** optional JSON file to remember runtime profiles across restarts */
    private readonly runtimeCachePath?: string
  ) {
    this.loadRuntimeCache();
  }

  clear(): void {
    this.caps.clear();
    this.runtime.clear();
    this.stickyContext.clear();
    this.loadRuntimeCache();
  }

  /** Forget chosen context sizes (e.g. after a settings change). */
  resetContextChoices(): void {
    this.stickyContext.clear();
  }

  private loadRuntimeCache(): void {
    if (!this.runtimeCachePath) {
      return;
    }
    try {
      const data = JSON.parse(fs.readFileSync(this.runtimeCachePath, 'utf8')) as Record<string, RuntimeProfile>;
      for (const [k, v] of Object.entries(data)) {
        this.runtime.set(k, v);
      }
    } catch {
      // no cache yet
    }
  }

  private saveRuntimeCache(): void {
    if (!this.runtimeCachePath) {
      return;
    }
    try {
      fs.writeFileSync(this.runtimeCachePath, JSON.stringify(Object.fromEntries(this.runtime)));
    } catch {
      // best effort
    }
  }

  /** Seed the cache from a listing that already includes capabilities. */
  ingest(models: ModelInfo[]): void {
    for (const m of models) {
      if (m.capabilities) {
        this.caps.set(m.id, m.capabilities);
      }
    }
  }

  async get(model: string, signal?: AbortSignal): Promise<ModelCapabilities | undefined> {
    let c = this.caps.get(model);
    if (!c) {
      try {
        c = await this.provider().getCapabilities(model, signal);
        this.caps.set(model, c);
      } catch {
        return this.applyOverrides(model, undefined);
      }
    }
    return this.applyOverrides(model, c);
  }

  peek(model: string): ModelCapabilities | undefined {
    return this.applyOverrides(model, this.caps.get(model));
  }

  private applyOverrides(model: string, c: ModelCapabilities | undefined): ModelCapabilities | undefined {
    const o = this.config().models.overrides?.[model];
    if (!o) {
      return c;
    }
    const base: ModelCapabilities = c ?? {
      completion: true,
      tools: false,
      vision: false,
      thinking: false,
      insert: false,
      embedding: false,
      remote: false,
      source: 'override',
    };
    return { ...base, ...o, source: 'override' };
  }

  /** Refresh GPU/CPU placement from the provider (Ollama /api/ps). */
  async refreshRuntime(signal?: AbortSignal): Promise<void> {
    const p = this.provider();
    if (!p.runningModels) {
      return;
    }
    try {
      for (const r of await p.runningModels(signal)) {
        const prev = this.runtime.get(r.id) ?? { processor: 'unknown' as Processor };
        let processor: Processor;
        if (this.caps.get(r.id)?.remote) {
          processor = 'remote';
        } else if (r.vramBytes <= 0) {
          processor = 'cpu';
        } else if (r.vramBytes < r.sizeBytes * 0.95) {
          processor = 'mixed';
        } else {
          processor = 'gpu';
        }
        this.runtime.set(r.id, { ...prev, processor });
      }
      this.saveRuntimeCache();
    } catch {
      // runtime info is best-effort
    }
  }

  recordSpeed(model: string, tokensPerSecond: number | undefined): void {
    if (!tokensPerSecond || !isFinite(tokensPerSecond)) {
      return;
    }
    const prev = this.runtime.get(model) ?? { processor: 'unknown' as Processor };
    const avg = prev.tokensPerSecond ? prev.tokensPerSecond * 0.7 + tokensPerSecond * 0.3 : tokensPerSecond;
    this.runtime.set(model, { ...prev, tokensPerSecond: avg });
    this.saveRuntimeCache();
  }

  runtimeOf(model: string): RuntimeProfile {
    const r = this.runtime.get(model);
    if (this.caps.get(model)?.remote) {
      return { ...r, processor: 'remote' };
    }
    return r ?? { processor: 'unknown' };
  }

  /** Context window to request, adapted to the model limit and how the model runs. Stable per model. */
  effectiveContext(model: string): number {
    let n = this.stickyContext.get(model);
    if (n === undefined) {
      n = this.computeContext(model);
      // only pin once capabilities are known, otherwise we'd pin the fallback
      if (this.caps.has(model) || this.config().models.overrides?.[model] || this.contextOverride(model)) {
        this.stickyContext.set(model, n);
      }
    }
    return n;
  }

  /** Context size the user chose for this model (model picker / `context.perModel`), if any. */
  contextOverride(model: string): number | undefined {
    const n = this.config().context.perModel?.[model];
    return typeof n === 'number' && n > 0 ? Math.floor(n) : undefined;
  }

  private computeContext(model: string): number {
    const override = this.contextOverride(model);
    if (override) {
      // the user's explicit choice; capped at the model's own limit when that is known
      const max = this.peek(model)?.contextLength;
      return Math.max(MIN_CONTEXT, max ? Math.min(override, max) : override);
    }
    return this.autoContext(model);
  }

  /** Context size chosen without a per-model override: the global setting, or sized by hardware. */
  autoContext(model: string): number {
    const configured = this.config().context.maxContextTokens;
    const caps = this.peek(model);
    const modelMax = caps?.contextLength ?? FALLBACK_CONTEXT;
    if (configured > 0) {
      return Math.min(configured, modelMax);
    }
    const runtime = this.runtimeOf(model);
    const memGb = os.totalmem() / 1024 ** 3;
    let budget: number;
    switch (runtime.processor) {
      case 'remote':
        budget = 131072;
        break;
      case 'gpu':
        budget = 32768;
        break;
      case 'mixed':
        budget = 16384;
        break;
      case 'cpu':
        budget = memGb >= 32 ? 16384 : 8192;
        break;
      default:
        budget = memGb >= 32 ? 16384 : 8192;
    }
    return Math.min(modelMax, budget);
  }

  modesFor(model: string): ModeAvailability[] {
    const c = this.peek(model);
    if (!c) {
      return [
        { mode: 'ask', available: true },
        { mode: 'plan', available: false, reason: 'Model capabilities unknown' },
        { mode: 'agent', available: false, reason: 'Model capabilities unknown' },
      ];
    }
    const chatOk = c.completion && !c.embedding;
    const ask: ModeAvailability = { mode: 'ask', available: chatOk, reason: chatOk ? undefined : `${model} is not a chat model` };
    if (c.tools) {
      return [ask, { mode: 'plan', available: chatOk }, { mode: 'agent', available: chatOk }];
    }
    if (this.config().agent.compatToolCalling) {
      const reason = 'No native tool support — using experimental prompt-based tool calling';
      return [ask, { mode: 'plan', available: chatOk, compat: true, reason }, { mode: 'agent', available: chatOk, compat: true, reason }];
    }
    const noTools = `${model} does not support tool calling`;
    return [ask, { mode: 'plan', available: false, reason: noTools }, { mode: 'agent', available: false, reason: noTools }];
  }

  summarize(m: ModelInfo): ModelSummary {
    return {
      id: m.id,
      provider: m.provider,
      sizeBytes: m.sizeBytes,
      capabilities: this.peek(m.id),
      runtime: this.runtimeOf(m.id),
      effectiveContext: this.effectiveContext(m.id),
      autoContext: this.autoContext(m.id),
      contextOverride: this.contextOverride(m.id),
      modes: this.modesFor(m.id),
    };
  }
}
