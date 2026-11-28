import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { planCompaction, transcript } from '../../core/context/compactor';
import { loadProjectRules } from '../../core/context/projectRules';
import { sessionToMarkdown } from '../../core/context/sessionUtils';
import { Message, newId } from '../../core/protocol/messages';
import { toOllamaMessages } from '../../core/providers/ollama';
import { SessionStore } from '../../core/sessions/sessionStore';
import type { Tool } from '../../core/tools/types';
import { call, run, setup, user } from './agent.test';

const assistant = (text: string): Message => ({ id: newId('m'), role: 'assistant', createdAt: 0, parts: [{ type: 'text', text }] });

suite('core: compaction', () => {
  const convo = (turns: number, size: number) => {
    const out: Message[] = [];
    for (let i = 0; i < turns; i++) {
      out.push(user(`question ${i} ${'q'.repeat(size)}`), assistant(`answer ${i} ${'a'.repeat(size)}`));
    }
    return out;
  };

  test('no compaction below the threshold', () => {
    assert.strictEqual(planCompaction(convo(3, 100), 10000), undefined);
  });

  test('splits at a user message and keeps the latest turns', () => {
    const msgs = convo(10, 3500); // ~2000 tokens per turn
    const plan = planCompaction(msgs, 8000);
    assert.ok(plan);
    assert.strictEqual(msgs[plan.splitIndex].role, 'user');
    assert.ok(plan.splitIndex >= 10 && plan.splitIndex < msgs.length);
    // the latest user message is always kept
    assert.ok(plan.splitIndex <= msgs.length - 2);
  });

  test('force compacts even small conversations, keeping the last turn', () => {
    const msgs = convo(3, 10);
    const plan = planCompaction(msgs, 100000, { force: true });
    assert.ok(plan);
    assert.strictEqual(plan.splitIndex, 4);
  });

  test('transcript keeps the most recent part', () => {
    const t = transcript(convo(50, 100), 2000);
    assert.ok(t.length <= 2100);
    assert.match(t, /question 49/);
    assert.doesNotMatch(t, /question 0 /);
  });
});

suite('core: project rules', () => {
  test('loads AGENTS.md and .codepilot/rules.md in order', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-rules-'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-home-'));
    fs.writeFileSync(path.join(root, 'AGENTS.md'), 'Use tabs.');
    fs.mkdirSync(path.join(root, '.codepilot'));
    fs.writeFileSync(path.join(root, '.codepilot', 'rules.md'), 'Run npm test after changes.');
    fs.mkdirSync(path.join(home, '.codepilot'));
    fs.writeFileSync(path.join(home, '.codepilot', 'rules.md'), 'Answer in English.');
    const r = loadProjectRules(root, home);
    assert.deepStrictEqual(r.files, ['~/.codepilot/rules.md', 'AGENTS.md', '.codepilot/rules.md']);
    assert.ok(r.text.indexOf('Answer in English') < r.text.indexOf('Use tabs.'));
    assert.match(r.text, /Run npm test/);
  });

  test('project rules and summary reach the system prompt', async () => {
    const env = setup([[{ type: 'text', text: 'ok' }]]);
    const events = [];
    for await (const ev of env.agent.runTurn([user('hi')], {
      model: 'm',
      mode: 'ask',
      signal: new AbortController().signal,
      sessionId: 's',
      summary: 'User is building a todo app.',
    })) {
      events.push(ev);
    }
    assert.match(env.provider.requests[0].system ?? '', /Earlier conversation \(summary\)[\s\S]*todo app/);
  });
});

suite('core: attachments & sessions', () => {
  test('attachments are sent before the user text', () => {
    const [m] = toOllamaMessages({
      id: '1',
      role: 'user',
      createdAt: 0,
      parts: [
        { type: 'attachment', kind: 'file', label: 'a.ts', path: 'src/a.ts', content: 'const a = 1;' },
        { type: 'text', text: 'explain this' },
      ],
    });
    assert.match(m.content, /^<attachment kind="file" path="src\/a\.ts">\nconst a = 1;\n<\/attachment>\n\nexplain this$/);
  });

  test('markdown export includes messages, tool calls and summary', () => {
    const store = new SessionStore(os.tmpdir(), () => 10);
    const s = store.create({});
    s.title = 'Fix bug';
    s.summary = { text: 'Earlier stuff', upToMessageId: 'x', messageCount: 2, createdAt: 0 };
    s.messages.push(user('please fix'), {
      id: 'a',
      role: 'assistant',
      createdAt: 0,
      parts: [
        { type: 'text', text: 'Done.' },
        { type: 'tool_call', id: 'c', name: 'edit_file', args: { path: 'a.ts' } },
      ],
    });
    const md = sessionToMarkdown(s);
    assert.match(md, /^# Fix bug/);
    assert.match(md, /> Earlier stuff/);
    assert.match(md, /please fix/);
    assert.match(md, /`edit_file`/);
  });
});

suite('core: session cleanup', () => {
  test('deleting or pruning a session removes its checkpoints', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-sessions-'));
    const removed: string[] = [];
    const store = new SessionStore(
      dir,
      () => 2,
      async id => {
        removed.push(id);
      }
    );
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const s = store.create({});
      s.messages.push(user(`m${i}`));
      await store.save(s);
      await new Promise(r => setTimeout(r, 5)); // distinct updatedAt for pruning order
      ids.push(s.id);
    }
    assert.deepStrictEqual(removed, [ids[0]], 'oldest pruned past maxSessions');
    await store.delete(ids[2]);
    assert.deepStrictEqual(removed, [ids[0], ids[2]]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

suite('core: agent context handling', () => {
  test('older tool results are shortened, the current turn is not', async () => {
    const env = setup([[{ type: 'text', text: 'ok' }]]);
    const big = 'x'.repeat(5000);
    const history: Message[] = [
      user('first'),
      { id: 'a1', role: 'assistant', createdAt: 0, parts: [{ type: 'tool_call', id: 'c1', name: 'echo', args: { value: 'v' } }] },
      { id: 't1', role: 'tool', createdAt: 0, parts: [{ type: 'tool_result', callId: 'c1', name: 'echo', content: big }] },
      assistant('done'),
      user('second'),
    ];
    for await (const ev of env.agent.runTurn(history, {
      model: 'm',
      mode: 'agent',
      signal: new AbortController().signal,
      sessionId: 's',
    })) {
      void ev;
    }
    const sent = env.provider.requests[0].messages.find(m => m.role === 'tool')!;
    const content = (sent.parts[0] as { content: string }).content;
    assert.ok(content.length < 2000);
    assert.match(content, /older output shortened/);
  });

  test('nudges once when the model prints code instead of writing files', async () => {
    const writeTool: Tool<{ path: string; content: string }> = {
      name: 'write_file',
      description: 'w',
      parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
      risk: 'write',
      modes: ['agent'],
      summarize: a => `Write ${a.path}`,
      async execute(a) {
        return { content: `wrote ${a.path}` };
      },
    };
    const code = 'Here it is:\n```js\nfunction a() {\n  return 1;\n}\n```';
    const env = setup([
      [{ type: 'text', text: code }],
      [call('write_file', { path: 'a.js', content: 'function a() {}' })],
      [{ type: 'text', text: 'Created a.js' }],
    ]);
    env.cfg.permissions = { ...env.cfg.permissions, mode: 'auto' };
    env.tools.register(writeTool as Tool<never>);
    const { events, messages } = await run(env.agent, 'agent', [user('create a.js with a function a')]);
    assert.ok(events.some(e => e.type === 'notice' && e.code === 'apply_nudge'));
    assert.strictEqual(env.provider.requests.length, 3);
    assert.ok(messages.some(m => m.role === 'tool' && (m.parts[0] as { content: string }).content === 'wrote a.js'));
  });

  test('does not nudge for questions', async () => {
    const env = setup([[{ type: 'text', text: 'Like this:\n```js\nconst x = 1;\nconst y = 2;\n```' }]]);
    const { events } = await run(env.agent, 'agent', [user('how do I declare a variable?')]);
    assert.ok(!events.some(e => e.type === 'notice' && e.code === 'apply_nudge'));
  });
});
