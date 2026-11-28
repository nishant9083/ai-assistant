import * as assert from 'assert';
import { Agent } from '../../core/agent/agent';
import type { AgentEvent } from '../../core/agent/events';
import { QuestionBroker } from '../../core/agent/questionBroker';
import { buildSystemPrompt } from '../../core/agent/systemPrompt';
import { CapabilityService } from '../../core/capabilities/capabilityService';
import { PermissionService } from '../../core/permissions/permissionService';
import type { Message } from '../../core/protocol/messages';
import type { QuestionResponse } from '../../core/protocol/questions';
import { askUserTool, normalizeQuestions } from '../../core/tools/builtin/askUser';
import type { Tool } from '../../core/tools/types';
import { call, setup, user } from './agent.test';

const Q = [
  {
    header: 'Database',
    question: 'Which database should the service use?',
    options: [{ label: 'PostgreSQL', description: 'Relational, already used by billing' }, { label: 'SQLite' }],
  },
  { question: 'Add tests?', options: ['Yes'] },
];

suite('ask_user: argument handling', () => {
  test('normalizes what small models send', () => {
    const qs = normalizeQuestions(Q);
    assert.strictEqual(qs.length, 2);
    assert.deepStrictEqual(qs[1].options, [{ label: 'Yes' }]);
    // a single object, a JSON string, an "Other" option (the UI adds it) are all accepted
    assert.strictEqual(normalizeQuestions(Q[0]).length, 1);
    assert.strictEqual(normalizeQuestions(JSON.stringify(Q)).length, 2);
    assert.deepStrictEqual(
      normalizeQuestions([{ question: 'Q?', options: ['A', 'Other (please specify)'] }])[0].options.map(o => o.label),
      ['A']
    );
  });

  test('rejects too many questions or options with guidance', () => {
    assert.throws(() => normalizeQuestions([]), /non-empty/);
    assert.throws(() => normalizeQuestions(Array(5).fill(Q[1])), /at most 4 questions/);
    assert.throws(() => normalizeQuestions([{ question: 'Q?', options: ['a', 'b', 'c'] }]), /at most 2/);
    assert.throws(() => normalizeQuestions([{ question: 'Q?', options: [] }]), /at least one option/);
    assert.throws(() => normalizeQuestions([{ options: ['a'] }]), /needs a "question"/);
  });
});

function withQuestions(answer: (qs: { id: string }) => QuestionResponse | undefined) {
  const env = setup([[call('ask_user', { questions: Q })], [{ type: 'text', text: 'done' }]]);
  env.tools.register(askUserTool as Tool<never>);
  const questions = new QuestionBroker();
  const host = (env.agent as unknown as { deps: { host: never } }).deps.host;
  const capabilities = new CapabilityService(
    () => env.provider,
    () => env.cfg
  );
  const agent = new Agent({
    provider: () => env.provider,
    capabilities,
    config: () => env.cfg,
    host,
    tools: env.tools,
    permissions: new PermissionService({ config: () => env.cfg, host }),
    approvals: env.approvals,
    questions,
  });
  questions.onDidChange(() => {
    for (const r of questions.list()) {
      const res = answer(r);
      if (res) {
        questions.resolve(r.id, res);
      }
    }
  });
  return { agent, provider: env.provider, questions };
}

async function runTurn(agent: Agent, mode: 'ask' | 'plan' | 'agent' = 'agent', signal = new AbortController().signal) {
  const events: AgentEvent[] = [];
  for await (const ev of agent.runTurn([user('go')], { model: 'm', mode, signal, sessionId: 's1' })) {
    events.push(ev);
  }
  const messages = events.filter(e => e.type === 'message_end').map(e => (e as { message: Message }).message);
  return { events, messages };
}

suite('ask_user: in the agent loop', () => {
  test('answers (option and own text) go back to the model; no approval needed', async () => {
    const { agent, provider } = withQuestions(() => ({
      answers: [
        { question: Q[0].question, answer: 'PostgreSQL' },
        { question: Q[1].question, answer: 'only for the API layer', custom: true },
      ],
    }));
    const { events, messages } = await runTurn(agent, 'plan');
    assert.ok(
      provider.requests[0].tools?.some(t => t.name === 'ask_user'),
      'offered in Plan mode'
    );
    assert.ok(!events.some(e => e.type === 'approval_request'));
    const req = events.find(e => e.type === 'question_request') as Extract<AgentEvent, { type: 'question_request' }>;
    assert.strictEqual(req.request.questions.length, 2);
    assert.strictEqual(req.request.callId, (messages[0].parts[0] as { id: string }).id);
    assert.ok(events.some(e => e.type === 'question_resolved' && !e.dismissed));
    const r = messages[1].parts[0] as { content: string; isError?: boolean; meta?: { answers?: unknown[] } };
    assert.ok(!r.isError);
    assert.match(r.content, /Which database.*\n\s+→ PostgreSQL/);
    assert.match(r.content, /→ "only for the API layer" \(their own answer\)/);
    assert.strictEqual(r.meta?.answers?.length, 2);
    assert.strictEqual(provider.requests[1].messages.at(-1)?.role, 'tool');
  });

  test('skipping tells the model to continue with defaults', async () => {
    const { agent } = withQuestions(() => ({ dismissed: true }));
    const { messages } = await runTurn(agent);
    const r = messages[1].parts[0] as { content: string; meta?: { dismissed?: boolean } };
    assert.match(r.content, /skipped the questions.*sensible defaults/);
    assert.strictEqual(r.meta?.dismissed, true);
  });

  test('stopping the turn while a question is open ends it cleanly', async () => {
    const ctl = new AbortController();
    const { agent, questions } = withQuestions(() => {
      setTimeout(() => ctl.abort(), 0);
      return undefined;
    });
    const { events } = await runTurn(agent, 'agent', ctl.signal);
    assert.strictEqual(questions.list().length, 0);
    assert.strictEqual((events.at(-1) as { status: string }).status, 'cancelled');
  });

  test('not offered when no UI can answer', async () => {
    const env = setup([[{ type: 'text', text: 'hi' }]]);
    env.tools.register(askUserTool as Tool<never>);
    for await (const ev of env.agent.runTurn([user('go')], {
      model: 'm',
      mode: 'agent',
      signal: new AbortController().signal,
      sessionId: 's',
    })) {
      void ev;
    }
    assert.ok(!env.provider.requests[0].tools?.some(t => t.name === 'ask_user'));
  });

  test('each mode prompt explains when to ask', () => {
    for (const mode of ['ask', 'plan', 'agent'] as const) {
      const p = buildSystemPrompt({ env: { os: 'x' }, mode, hasTools: true, toolNames: ['read_file', 'ask_user'], editorBudgetChars: 0 });
      assert.match(p, /## Asking the user\nUse ask_user/);
      assert.match(p, /never add an "Other" option/);
      const without = buildSystemPrompt({ env: { os: 'x' }, mode, hasTools: true, toolNames: ['read_file'], editorBudgetChars: 0 });
      assert.doesNotMatch(without, /ask_user/);
    }
  });
});
