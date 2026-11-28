import * as assert from 'assert';
import { Agent, resolveMode } from '../../core/agent/agent';
import type { AgentEvent } from '../../core/agent/events';
import { CapabilityService } from '../../core/capabilities/capabilityService';
import { CoreConfig, DEFAULT_CONFIG } from '../../core/config/types';
import type { Host } from '../../core/host';
import { Message, newId } from '../../core/protocol/messages';
import type { ChatChunk, ChatRequest, LLMProvider, ModelCapabilities } from '../../core/providers/types';
import { ToolRegistry } from '../../core/tools/registry';
import { ApprovalBroker } from '../../core/permissions/approvalBroker';
import { PermissionService } from '../../core/permissions/permissionService';
import type { Tool } from '../../core/tools/types';

const caps = (tools: boolean): ModelCapabilities => ({
  completion: true,
  tools,
  vision: false,
  thinking: false,
  insert: false,
  embedding: false,
  remote: false,
  contextLength: 8192,
  source: 'reported',
});

/** Provider that replays scripted responses and records requests. */
class FakeProvider implements LLMProvider {
  readonly id = 'fake';
  readonly displayName = 'Fake';
  requests: ChatRequest[] = [];
  constructor(
    private script: ChatChunk[][],
    private capabilities: ModelCapabilities
  ) {}
  async listModels() {
    return [{ id: 'm', provider: 'fake', capabilities: this.capabilities }];
  }
  async getCapabilities() {
    return this.capabilities;
  }
  async *chat(req: ChatRequest): AsyncIterable<ChatChunk> {
    this.requests.push(req);
    const step = this.script.shift() ?? [{ type: 'text', text: '(no more script)' }];
    for (const c of step) {
      yield c;
    }
    yield { type: 'done' };
  }
}

const echoTool: Tool<{ value: string }> = {
  name: 'echo',
  description: 'echo',
  parameters: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
  risk: 'read',
  modes: ['ask', 'plan', 'agent'],
  summarize: a => `Echo ${a.value}`,
  async execute(a) {
    return { content: `echo:${a.value}` };
  },
};

export function call(name: string, args: Record<string, unknown>): ChatChunk {
  return { type: 'tool_call', call: { type: 'tool_call', id: newId('call'), name, args } };
}

export function setup(script: ChatChunk[][], opts: { tools?: boolean; config?: Partial<CoreConfig['agent']> } = {}) {
  const provider = new FakeProvider(script, caps(opts.tools ?? true));
  const cfg: CoreConfig = { ...DEFAULT_CONFIG, agent: { ...DEFAULT_CONFIG.agent, ...opts.config } };
  const capabilities = new CapabilityService(
    () => provider,
    () => cfg
  );
  const host: Host = {
    name: 'cli',
    log: { info() {}, warn() {}, error() {} },
    storageDir: () => '.',
    workspaceRoot: () => undefined,
    workspaceId: () => undefined,
    environment: async () => ({ os: 'test' }),
  };
  const tools = new ToolRegistry();
  tools.register(echoTool as Tool<never>);
  const approvals = new ApprovalBroker();
  const permissions = new PermissionService({ config: () => cfg, host });
  const agent = new Agent({ provider: () => provider, capabilities, config: () => cfg, host, tools, permissions, approvals });
  return { agent, provider, approvals, tools, cfg };
}

export const user = (text: string): Message => ({ id: newId('m'), role: 'user', createdAt: Date.now(), parts: [{ type: 'text', text }] });

export async function run(agent: Agent, mode: 'ask' | 'plan' | 'agent' = 'agent', history = [user('go')]) {
  const events: AgentEvent[] = [];
  for await (const ev of agent.runTurn(history, { model: 'm', mode, signal: new AbortController().signal, sessionId: 's1' })) {
    events.push(ev);
  }
  const messages = events.filter(e => e.type === 'message_end').map(e => (e as { message: Message }).message);
  return { events, messages };
}

suite('core: agent loop', () => {
  test('runs tools and feeds results back until a final answer', async () => {
    const { agent, provider } = setup([[call('echo', { value: 'a' }), call('echo', { value: 'b' })], [{ type: 'text', text: 'done' }]]);
    const { events, messages } = await run(agent);
    assert.deepStrictEqual(
      messages.map(m => m.role),
      ['assistant', 'tool', 'assistant']
    );
    const results = messages[1].parts.map(p => (p as { content: string }).content);
    assert.deepStrictEqual(results, ['echo:a', 'echo:b']);
    assert.strictEqual(provider.requests.length, 2);
    // second request contains the tool results
    assert.strictEqual(provider.requests[1].messages.at(-1)?.role, 'tool');
    assert.ok(provider.requests[0].tools?.some(t => t.name === 'echo'));
    assert.deepStrictEqual(events.at(-1), { type: 'turn_end', turnId: (events[0] as { turnId: string }).turnId, status: 'complete' });
  });

  test('unknown tools and bad arguments become error results, not crashes', async () => {
    const { agent } = setup([[call('nope', {}), call('echo', {})], [{ type: 'text', text: 'ok' }]]);
    const { messages } = await run(agent);
    const [r1, r2] = messages[1].parts as { content: string; isError?: boolean }[];
    assert.ok(r1.isError && /Unknown tool "nope"/.test(r1.content));
    assert.ok(r2.isError && /Missing required argument "value"/.test(r2.content));
  });

  test('step limit triggers a final answer without tools', async () => {
    const { agent, provider } = setup(
      [[call('echo', { value: '1' })], [call('echo', { value: '2' })], [{ type: 'text', text: 'summary' }]],
      { config: { maxSteps: 2 } }
    );
    const { events, messages } = await run(agent);
    assert.ok(events.some(e => e.type === 'notice' && e.code === 'step_limit'));
    assert.strictEqual(provider.requests.length, 3);
    assert.strictEqual(provider.requests[2].tools, undefined);
    assert.strictEqual(messages.at(-1)?.parts[0].type, 'text');
  });

  test('plan/agent fall back to ask without tool support', async () => {
    const { agent, provider } = setup([[{ type: 'text', text: 'plain answer' }]], { tools: false });
    const { events } = await run(agent, 'agent');
    assert.ok(events.some(e => e.type === 'notice' && e.code === 'mode_fallback'));
    assert.strictEqual(provider.requests[0].tools, undefined);
  });

  test('compat mode parses tool calls from text', async () => {
    const { agent, provider } = setup(
      [[{ type: 'text', text: '<tool_call>{"name":"echo","arguments":{"value":"z"}}</tool_call>' }], [{ type: 'text', text: 'fin' }]],
      { tools: false, config: { compatToolCalling: true } }
    );
    const { messages } = await run(agent, 'agent');
    assert.strictEqual((messages[1].parts[0] as { content: string }).content, 'echo:z');
    // tools are described in the system prompt, not sent natively
    assert.strictEqual(provider.requests[0].tools, undefined);
    assert.match(provider.requests[0].system ?? '', /<tool_call>/);
    // tool results go back as a user message
    assert.strictEqual(provider.requests[1].messages.at(-1)?.role, 'user');
  });

  test('resolveMode', () => {
    assert.deepStrictEqual(resolveMode('ask', caps(false), false), { mode: 'ask', toolCalling: 'none' });
    assert.strictEqual(resolveMode('ask', caps(true), false).toolCalling, 'native');
    assert.strictEqual(resolveMode('plan', caps(false), true).toolCalling, 'compat');
    assert.strictEqual(resolveMode('agent', caps(false), false).mode, 'ask');
  });

  test('fitHistory keeps the latest user message under pressure', () => {
    const big = 'x'.repeat(10000);
    const history: Message[] = [
      user('old'),
      user('current request'),
      { id: 'a', role: 'assistant', createdAt: 0, parts: [{ type: 'tool_call', id: 'c', name: 'echo', args: {} }] },
      { id: 't', role: 'tool', createdAt: 0, parts: [{ type: 'tool_result', callId: 'c', name: 'echo', content: big }] },
    ];
    const out = Agent.fitHistory(history, 500);
    assert.ok(out.some(m => m.role === 'user' && (m.parts[0] as { text: string }).text === 'current request'));
    assert.ok(!out.some(m => (m.parts[0] as { text?: string }).text === 'old'));
  });
});
