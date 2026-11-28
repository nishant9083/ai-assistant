import * as assert from 'assert';
import { Agent, isRepeating } from '../../core/agent/agent';
import type { AgentEvent } from '../../core/agent/events';
import { buildSystemPrompt } from '../../core/agent/systemPrompt';
import { CapabilityService } from '../../core/capabilities/capabilityService';
import { ApprovalBroker } from '../../core/permissions/approvalBroker';
import type { Message } from '../../core/protocol/messages';
import { LLMProvider, ProviderError } from '../../core/providers/types';
import { ToolRegistry } from '../../core/tools/registry';
import { DEFAULT_CONFIG, CoreConfig } from '../../core/config/types';
import { PermissionService } from '../../core/permissions/permissionService';
import { checkUrl, createWebSearchTool, findAnchor, parseDuckDuckGo, webFetchTool } from '../../core/tools/builtin/webTools';
import type { Tool } from '../../core/tools/types';
import { htmlToText } from '../../core/util/htmlToText';
import { ctxFor, makeWorkspace } from './tools.test';
import { call, run, setup } from './agent.test';

suite('core: web tools', () => {
  test('parses DuckDuckGo results, unwraps redirects, skips ads', () => {
    const html = `
      <div class="result results_links result--ad"><a class="result__a" href="https://duckduckgo.com/y.js?ad_domain=x">Ad</a></div>
      <div class="result results_links results_links_deep web-result">
        <h2><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.python.org%2F3%2Flibrary%2Fargparse.html&amp;rut=abc">argparse &mdash; Parser</a></h2>
        <a class="result__snippet" href="x">The <b>argparse</b> module makes it easy&#x27;s</a>
      </div>
      <div class="result results_links web-result"><a class="result__a" href="https://example.com/b">B</a><div class="result__snippet">snip b</div></div>`;
    const r = parseDuckDuckGo(html);
    assert.strictEqual(r.length, 2);
    assert.deepStrictEqual(r[0], {
      title: 'argparse — Parser',
      url: 'https://docs.python.org/3/library/argparse.html',
      snippet: "The argparse module makes it easy's",
    });
    assert.strictEqual(r[1].url, 'https://example.com/b');
  });

  test('blocks local and private addresses', () => {
    for (const u of [
      'http://localhost:11434/api',
      'http://127.0.0.1/',
      'http://192.168.1.5/',
      'http://10.0.0.1',
      'http://[::1]/',
      'file:///etc/passwd',
      'ftp://x.com',
    ]) {
      assert.throws(() => checkUrl(u), Error, u);
    }
    assert.strictEqual(checkUrl('https://docs.python.org/3/').hostname, 'docs.python.org');
  });

  test('converts HTML to readable markdown', () => {
    const doc = htmlToText(
      `<html><head><title>Docs &amp; API</title><script>evil()</script></head><body>
       <nav>menu</nav><main><h1>Title</h1><p>Use <code>foo()</code> and <a href="/x">this link</a>.</p>
       <ul><li>one</li><li>two</li></ul><pre><code>a &lt; b\n  indented</code></pre>${'<p>filler text</p>'.repeat(40)}</main></body></html>`,
      'https://site.dev/docs/'
    );
    assert.strictEqual(doc.title, 'Docs & API');
    assert.match(doc.text, /^#+ Title/m);
    assert.match(doc.text, /Use `foo\(\)` and \[this link\]\(https:\/\/site\.dev\/x\)\./);
    assert.match(doc.text, /- one\n- two/);
    assert.match(doc.text, /```\na < b\n {2}indented\n```/);
    assert.doesNotMatch(doc.text, /evil|menu/);
  });

  test('auto mode runs web_search without asking but asks for web_fetch', async () => {
    const cfg: CoreConfig = { ...DEFAULT_CONFIG, permissions: { ...DEFAULT_CONFIG.permissions, mode: 'auto' } };
    const p = new PermissionService({ config: () => cfg, host: ctxFor(makeWorkspace()).host });
    const sig = new AbortController().signal;
    const search = createWebSearchTool(() => ({ provider: 'duckduckgo' })) as Tool<never>;
    assert.strictEqual((await p.check(search, { query: 'x' }, 's', sig)).decision, 'allow');
    assert.strictEqual((await p.check(webFetchTool as Tool<never>, { url: 'https://a.dev/x' }, 's', sig)).decision, 'ask');
    // the suggested rule allows the whole site afterwards
    const rules = webFetchTool.suggestRules!({ url: 'https://a.dev/x/y' });
    assert.deepStrictEqual(rules.rules, ['web_fetch(https://a.dev/*)']);
    p.allowForSession('s', rules.rules);
    assert.strictEqual((await p.check(webFetchTool as Tool<never>, { url: 'https://a.dev/other' }, 's', sig)).decision, 'allow');
    assert.strictEqual((await p.check(webFetchTool as Tool<never>, { url: 'https://evil.dev/' }, 's', sig)).decision, 'ask');
    // manual mode asks for both
    const m = new PermissionService({ config: () => DEFAULT_CONFIG, host: ctxFor(makeWorkspace()).host });
    assert.strictEqual((await m.check(search, { query: 'x' }, 's', sig)).decision, 'ask');
  });
});

suite('core: mode-specific system prompts', () => {
  const env = { os: 'test', shell: 'bash', workspaceName: 'ws', workspaceRoot: '/ws' };
  const build = (mode: 'ask' | 'plan' | 'agent', toolNames: string[], hasTools = true) =>
    buildSystemPrompt({ env, mode, hasTools, toolNames, editorBudgetChars: 1000 });

  test('each mode gets its own prompt', () => {
    const ask = build('ask', ['read_file', 'grep']);
    const plan = build('plan', ['read_file', 'grep', 'todo_write']);
    const agent = build('agent', ['read_file', 'edit_file', 'write_file', 'run_command']);
    assert.match(ask, /^You are CodePilot in \*\*Ask mode\*\*/);
    assert.match(plan, /^You are CodePilot in \*\*Plan mode\*\*/);
    assert.match(agent, /^You are CodePilot in \*\*Agent mode\*\*/);
    assert.match(plan, /\*\*Steps\*\*/);
    assert.match(agent, /make the change with your tools/);
    assert.doesNotMatch(ask, /write_file/);
    assert.doesNotMatch(agent, /Plan format/);
    // all modes share the factual context
    for (const p of [ask, plan, agent]) {
      assert.match(p, /# Environment\n- OS: test\n- Shell for run_command: bash/);
    }
  });

  test('web and MCP sections only appear when those tools are offered', () => {
    assert.doesNotMatch(build('ask', ['read_file']), /## The web/);
    assert.match(build('ask', ['read_file', 'web_search', 'web_fetch']), /## The web[\s\S]*web_search[\s\S]*web_fetch/);
    assert.match(build('agent', ['mcp__github__list']), /## External tools \(MCP\)/);
    assert.doesNotMatch(build('agent', ['read_file']), /MCP/);
  });

  test('ask mode without tools asks for attachments instead', () => {
    const p = build('ask', [], false);
    assert.match(p, /You have no tools/);
    assert.doesNotMatch(p, /## Looking things up/);
  });
});

suite('core: runaway output guard', () => {
  test('detects a block repeated over and over, not normal lists', () => {
    const loop = Array.from({ length: 30 }, (_, i) => `- nargs='${['?', '*', '+'][i % 3]}' accepts some arguments`).join('\n');
    assert.ok(isRepeating([{ type: 'text', text: loop }]));
    const normal = Array.from({ length: 30 }, (_, i) => `- item number ${i} with distinct text`).join('\n');
    assert.ok(!isRepeating([{ type: 'text', text: normal }]));
  });

  test('a looping model is stopped and the turn still completes', async () => {
    const line = (i: number) => `- option ${['a', 'b', 'c'][i % 3]} does the same thing again\n`;
    const provider: LLMProvider = {
      id: 'loop',
      displayName: 'Loop',
      listModels: async () => [],
      getCapabilities: async () => ({
        completion: true,
        tools: false,
        vision: false,
        thinking: false,
        insert: false,
        embedding: false,
        remote: false,
        source: 'reported',
      }),
      async *chat(_req, signal) {
        for (let i = 0; i < 10000; i++) {
          if (signal.aborted) {
            throw new ProviderError('Request cancelled', 'aborted');
          }
          yield { type: 'text', text: line(i) };
        }
      },
    };
    const cfg = DEFAULT_CONFIG;
    const host = ctxFor(makeWorkspace()).host;
    const agent = new Agent({
      provider: () => provider,
      capabilities: new CapabilityService(
        () => provider,
        () => cfg
      ),
      config: () => cfg,
      host,
      tools: new ToolRegistry(),
      permissions: new PermissionService({ config: () => cfg, host }),
      approvals: new ApprovalBroker(),
    });
    const events: AgentEvent[] = [];
    for await (const ev of agent.runTurn([{ id: 'u', role: 'user', createdAt: 0, parts: [{ type: 'text', text: 'hi' }] }], {
      model: 'm',
      mode: 'ask',
      signal: new AbortController().signal,
      sessionId: 's',
    })) {
      events.push(ev);
    }
    assert.ok(events.some(e => e.type === 'notice' && e.code === 'repetition'));
    const end = events.find(e => e.type === 'message_end') as { message: Message };
    assert.strictEqual(end.message.status, 'complete');
    assert.ok((end.message.parts[0] as { text: string }).text.length < 5000);
    assert.deepStrictEqual(events.at(-1)?.type, 'turn_end');
  });
});

suite('core: fetch anchors and duplicate calls', () => {
  test('finds the section a URL fragment points at', () => {
    const html = `<html><body><main><h1>Doc</h1>${'<p>intro text here</p>'.repeat(30)}
      <h2 id="nargs">nargs</h2><p>The nargs keyword argument associates a different number of arguments.</p></main></body></html>`;
    const doc = htmlToText(html, 'https://x.dev/page.html#nargs');
    assert.strictEqual(doc.anchorText, 'nargs');
    assert.ok(doc.text.indexOf('nargs') > doc.text.indexOf('intro text'));
    assert.strictEqual(htmlToText(html, 'https://x.dev/page.html').anchorText, undefined);
  });

  test('identical read-only calls in one turn are answered once', async () => {
    const env = setup([
      [call('echo', { value: 'a' })],
      [call('echo', { value: 'a' })],
      [call('echo', { value: 'b' })],
      [{ type: 'text', text: 'done' }],
    ]);
    const { messages } = await run(env.agent, 'agent');
    const results = messages.filter(m => m.role === 'tool').map(m => m.parts[0] as { content: string; isError?: boolean });
    assert.strictEqual(results[0].content, 'echo:a');
    assert.ok(results[1].isError && /Duplicate call/.test(results[1].content));
    assert.strictEqual(results[2].content, 'echo:b');
  });
});

suite('core: anchor matching in markdown', () => {
  test('tolerates code ticks and markdown escapes', () => {
    const md = 'intro mentions nargs here\n\n### `nargs`\n\nbody\n\nArgumentParser.add\_argument(_name_, \*\[, x\])\n';
    assert.strictEqual(findAnchor(md, 'nargs'), md.indexOf('### `nargs`'));
    assert.strictEqual(findAnchor(md, 'ArgumentParser.add_argument(name, *[, x])'), md.indexOf('ArgumentParser.add'));
    assert.strictEqual(findAnchor(md, 'missing section'), -1);
  });
});
