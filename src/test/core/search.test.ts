import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildSystemPrompt } from '../../core/agent/systemPrompt';
import { findMentions } from '../../core/context/mentions';
import { Embedder } from '../../core/index/embedder';
import { formatHits, SearchHit, searchIndex, terms } from '../../core/index/search';
import { IndexStore } from '../../core/index/store';
import { normalize } from '../../core/index/embedder';
import type { CodebaseSearch } from '../../core/host';
import { EmbedRequest, LLMProvider } from '../../core/providers/types';
import { semanticSearchTool } from '../../core/tools/builtin/semanticSearch';
import { ctxFor, makeWorkspace } from './tools.test';

/** Fake embeddings on three topics: auth, database, ui. */
const vec = (t: string) =>
  normalize([
    /auth|login|token|session/i.test(t) ? 1 : 0.05,
    /database|sql|query|persist/i.test(t) ? 1 : 0.05,
    /button|render|ui|view/i.test(t) ? 1 : 0.05,
  ]);
const provider = {
  displayName: 'fake',
  async embed(req: EmbedRequest) {
    return req.input.map(t => [...vec(t)]);
  },
} as unknown as LLMProvider;
const embedder = new Embedder(() => provider, 'fake');

async function store(): Promise<IndexStore> {
  const s = await IndexStore.open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cp-search-')), 'idx'), 'fake');
  const put = (rel: string, symbol: string, kind: string, text: string, startLine = 1) =>
    s.putFile(
      rel,
      { hash: rel, size: 1, mtimeMs: 1 },
      [{ startLine, endLine: startLine + 5, symbol, kind, text }],
      [vec(`${symbol} ${text}`)]
    );
  put('src/auth/session.ts', 'refreshSession', 'function', 'export function refreshSession(token) { return renew(token); }');
  put('src/db/query.ts', 'runQuery', 'function', 'export function runQuery(sql) { return database.execute(sql); }');
  put('src/ui/button.tsx', 'renderButton', 'function', 'export function renderButton() { return <button />; }');
  // keyword-only signal: an identifier the fake embeddings know nothing about
  put('src/util/retry.ts', 'withBackoff', 'function', 'export function withBackoff(fn, attempts) { /* exponential backoff */ }');
  return s;
}

const signal = () => new AbortController().signal;

suite('core: codebase search', () => {
  test('identifiers are split into their parts', () => {
    assert.deepStrictEqual(terms('parseConfigValue'), ['parseconfigvalue', 'parse', 'config', 'value']);
    assert.deepStrictEqual(terms('max_retry_count HTTPServer'), [
      'max_retry_count',
      'max',
      'retry',
      'count',
      'httpserver',
      'http',
      'server',
    ]);
  });

  test('meaning, keywords and symbol names are combined', async () => {
    const s = await store();
    const byMeaning = await searchIndex(s, embedder, 'where do we renew the login session', {}, signal());
    assert.strictEqual(byMeaning[0].chunk.path, 'src/auth/session.ts');
    assert.ok(byMeaning[0].via.includes('semantic'));

    const byKeyword = await searchIndex(s, embedder, 'exponential backoff attempts', {}, signal());
    assert.strictEqual(byKeyword[0].chunk.path, 'src/util/retry.ts');
    assert.ok(byKeyword[0].via.includes('keyword'));

    const bySymbol = await searchIndex(s, embedder, 'how does runQuery work', {}, signal());
    assert.strictEqual(bySymbol[0].chunk.symbol, 'runQuery');
    assert.ok(bySymbol[0].via.includes('symbol'));
  });

  test('path filter and limit', async () => {
    const s = await store();
    const ui = await searchIndex(s, embedder, 'session token', { path: 'src/ui/**' }, signal());
    assert.deepStrictEqual(
      ui.map(h => h.chunk.path),
      ['src/ui/button.tsx']
    );
    assert.strictEqual((await searchIndex(s, embedder, 'function', { limit: 2 }, signal())).length, 2);
  });

  test('results show location, symbol and a snippet', () => {
    const hit: SearchHit = {
      chunk: { id: 1, path: 'a.ts', startLine: 10, endLine: 12, symbol: 'Store.save', kind: 'method', text: 'save() {\n  return 1;\n}' },
      score: 1,
      via: ['semantic'],
    };
    assert.strictEqual(formatHits([hit]), '1. a.ts:10-12  method Store.save\nsave() {\n  return 1;\n}');
  });

  test('semantic_search is offered only while the index can search, and reports its state', async () => {
    let available = false;
    const codebase: CodebaseSearch = {
      state: () =>
        available
          ? { available: true, note: 'the index is still being built (40%)' }
          : { available: false, note: 'the workspace index is off' },
      search: async (q, opts) => searchIndex(await store(), embedder, q, opts, signal()),
    };
    const base = ctxFor(makeWorkspace());
    const ctx = { ...base, host: { ...base.host, codebase } };
    assert.strictEqual(semanticSearchTool.available!(ctx.host), false);
    await assert.rejects(semanticSearchTool.execute({ query: 'x' }, ctx), /not available \(the workspace index is off\)/);
    available = true;
    assert.strictEqual(semanticSearchTool.available!(ctx.host), true);
    const r = await semanticSearchTool.execute({ query: 'renew the login session', limit: 1 }, ctx);
    assert.match(
      r.content,
      /^1 result for "renew the login session":\n\(the index is still being built \(40%\)\)\n\n1\. src\/auth\/session\.ts:1-6 {2}function refreshSession/
    );
  });

  test('@codebase is a special reference; the prompt explains semantic_search', () => {
    assert.deepStrictEqual(
      findMentions('@codebase where is auth?').map(m => m.target),
      ['codebase']
    );
    const prompt = buildSystemPrompt({
      env: { os: 'test' },
      mode: 'agent',
      hasTools: true,
      toolNames: ['semantic_search', 'grep'],
      editorBudgetChars: 1000,
    });
    assert.match(prompt, /## Searching the codebase\n.*start with semantic_search/);
    const without = buildSystemPrompt({ env: { os: 'test' }, mode: 'agent', hasTools: true, toolNames: ['grep'], editorBudgetChars: 1000 });
    assert.doesNotMatch(without, /Searching the codebase/);
  });
});
