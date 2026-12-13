import * as assert from 'assert';
import { CapabilityService, MIN_CONTEXT } from '../../core/capabilities/capabilityService';
import { CoreConfig, DEFAULT_CONFIG } from '../../core/config/types';
import type { LLMProvider, ModelCapabilities } from '../../core/providers/types';

const caps = (contextLength?: number): ModelCapabilities => ({
  completion: true,
  tools: true,
  vision: false,
  thinking: false,
  insert: false,
  embedding: false,
  remote: false,
  contextLength,
  source: 'reported',
});

const provider: LLMProvider = {
  id: 'fake',
  displayName: 'Fake',
  listModels: async () => [],
  getCapabilities: async () => caps(),
  chat: () => {
    throw new Error('not used');
  },
};

function setup(context: Partial<CoreConfig['context']>, models: Record<string, number | undefined>) {
  const cfg: CoreConfig = { ...DEFAULT_CONFIG, context: { ...DEFAULT_CONFIG.context, ...context } };
  const svc = new CapabilityService(
    () => provider,
    () => cfg
  );
  svc.ingest(Object.entries(models).map(([id, n]) => ({ id, provider: 'fake', capabilities: caps(n) })));
  return { svc, cfg };
}

suite('Per-model context size', () => {
  test('uses the per-model size, capped at the model limit', () => {
    const { svc } = setup({ perModel: { a: 32768, b: 200000 } }, { a: 131072, b: 65536 });
    assert.strictEqual(svc.effectiveContext('a'), 32768);
    assert.strictEqual(svc.effectiveContext('b'), 65536);
  });

  test('takes precedence over maxContextTokens; other models keep the global value', () => {
    const { svc } = setup({ maxContextTokens: 8192, perModel: { a: 24576 } }, { a: 131072, b: 131072 });
    assert.strictEqual(svc.effectiveContext('a'), 24576);
    assert.strictEqual(svc.effectiveContext('b'), 8192);
  });

  test('0 or a missing entry means automatic', () => {
    const { svc } = setup({ maxContextTokens: 16384, perModel: { a: 0 } }, { a: 131072 });
    assert.strictEqual(svc.contextOverride('a'), undefined);
    assert.strictEqual(svc.effectiveContext('a'), 16384);
  });

  test('applies a floor and works when the model limit is unknown', () => {
    const { svc } = setup({ perModel: { tiny: 100, unknown: 50000 } }, { tiny: 131072, unknown: undefined });
    assert.strictEqual(svc.effectiveContext('tiny'), MIN_CONTEXT);
    assert.strictEqual(svc.effectiveContext('unknown'), 50000);
  });

  test('summary reports the override and the automatic size', () => {
    const { svc } = setup({ maxContextTokens: 8192, perModel: { a: 32768 } }, { a: 131072 });
    const s = svc.summarize({ id: 'a', provider: 'fake' });
    assert.strictEqual(s.effectiveContext, 32768);
    assert.strictEqual(s.contextOverride, 32768);
    assert.strictEqual(s.autoContext, 8192);
  });

  test('a changed size applies after resetContextChoices', () => {
    const { svc, cfg } = setup({}, { a: 131072 });
    const auto = svc.effectiveContext('a');
    cfg.context.perModel = { a: 40000 };
    assert.strictEqual(svc.effectiveContext('a'), auto, 'kept stable until reset');
    svc.resetContextChoices();
    assert.strictEqual(svc.effectiveContext('a'), 40000);
  });
});
