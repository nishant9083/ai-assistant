import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import type { CodeIntel, CodeLocation, SymbolInfo } from '../../core/host';
import {
  callHierarchyTool,
  fileOutlineTool,
  findReferencesTool,
  findSymbolTool,
  goToDefinitionTool,
  locateSymbol,
} from '../../core/tools/builtin/codeTools';
import { searchTools, shortDescription, toolSearchTool, toolSignature } from '../../core/tools/builtin/toolSearch';
import type { Tool, ToolContext } from '../../core/tools/types';
import { buildSystemPrompt } from '../../core/agent/systemPrompt';
import { call, run, setup } from './agent.test';
import { ctxFor, makeWorkspace } from './tools.test';

const SOURCE = [
  'export class Store {',
  '  save(item: Item) {',
  '    return persist(item);',
  '  }',
  '}',
  '',
  'function persist(x: Item) {',
  '  return x;',
  '}',
].join('\n');

/** A fake language server for one file; records the positions it is asked about. */
function fakeIntel(file: string): CodeIntel & { asked: { line: number; column: number }[] } {
  const asked: { line: number; column: number }[] = [];
  const sym = (name: string, kind: string, line: number, endLine?: number, container?: string): SymbolInfo => ({
    name,
    kind,
    path: file,
    line,
    endLine,
    container,
  });
  return {
    asked,
    async workspaceSymbols(query) {
      return [
        sym('persist', 'function', 7, 9),
        sym('Store', 'class', 1, 5),
        sym('save', 'method', 2, 4, 'Store'),
        sym('StoreError', 'class', 20),
      ].filter(s => s.name.toLowerCase().includes(query.toLowerCase()));
    },
    async documentSymbols() {
      return [{ ...sym('Store', 'class', 1, 5), children: [sym('save', 'method', 2, 4, 'Store')] }, sym('persist', 'function', 7, 9)];
    },
    async definitions(_p, line, column) {
      asked.push({ line, column });
      return [{ path: file, line: 7, column: 10 }];
    },
    async references(_p, line, column, includeDeclaration) {
      asked.push({ line, column });
      const refs: CodeLocation[] = [{ path: file, line: 3, column: 12 }];
      return includeDeclaration ? [{ path: file, line: 7, column: 10 }, ...refs] : refs;
    },
    async calls(_p, line, column, direction) {
      asked.push({ line, column });
      return direction === 'incoming'
        ? { item: sym('persist', 'function', 7, 9), calls: [{ symbol: sym('save', 'method', 2, 4, 'Store'), lines: [3] }] }
        : { item: sym('persist', 'function', 7, 9), calls: [] };
    },
  };
}

function workspace(): { root: string; ctx: ToolContext; intel: ReturnType<typeof fakeIntel> } {
  const root = makeWorkspace();
  const file = path.join(root, 'store.ts');
  fs.writeFileSync(file, SOURCE);
  const intel = fakeIntel(file);
  const base = ctxFor(root);
  return { root, intel, ctx: { ...base, host: { ...base.host, codeIntel: intel } } };
}

suite('core: code navigation tools', () => {
  test('a symbol is located by line and name (columns are found, nearby lines are tried)', async () => {
    const { ctx } = workspace();
    assert.deepStrictEqual((await locateSymbol(ctx, 'store.ts', 3, 'persist')).column, 12);
    assert.strictEqual((await locateSymbol(ctx, 'store.ts', 6, 'persist')).line, 7); // the line after
    assert.strictEqual((await locateSymbol(ctx, 'store.ts', 2, 'Store.save')).column, 3);
    // a whole word only: "persist" is not found inside "persistence"
    await assert.rejects(locateSymbol(ctx, 'store.ts', 1, 'Missing'), /"Missing" was not found on or near line 1 of store\.ts/);
  });

  test('find_symbol ranks exact names first and filters by kind', async () => {
    const { ctx } = workspace();
    const r = await findSymbolTool.execute({ query: 'store' }, ctx);
    assert.match(r.content, /^2 symbols matching "store":\nclass Store — store\.ts:1-5\nclass StoreError — store\.ts:20/);
    const methods = await findSymbolTool.execute({ query: 'save', kind: 'method' }, ctx);
    assert.match(methods.content, /method Store\.save — store\.ts:2-4/);
    const none = await findSymbolTool.execute({ query: 'nothing' }, ctx);
    assert.match(none.content, /No symbols match "nothing"\. No results\. The language may have no language extension installed/);
  });

  test('file_outline nests members under their class', async () => {
    const { ctx } = workspace();
    const r = await fileOutlineTool.execute({ path: 'store.ts' }, ctx);
    assert.strictEqual(r.content, 'store.ts (9 lines)\nclass Store  1-5\n  method save  2-4\nfunction persist  7-9');
  });

  test('definition, references and callers, with source previews', async () => {
    const { ctx, intel } = workspace();
    const def = await goToDefinitionTool.execute({ path: 'store.ts', line: 3, symbol: 'persist' }, ctx);
    assert.strictEqual(def.content, 'Definition of persist:\nstore.ts\n  7: function persist(x: Item) {');
    assert.deepStrictEqual(intel.asked[0], { line: 3, column: 12 });

    const refs = await findReferencesTool.execute({ path: 'store.ts', line: 7, symbol: 'persist' }, ctx);
    assert.strictEqual(
      refs.content,
      '2 references to persist in 1 file:\nstore.ts\n  3: return persist(item);\n  7: function persist(x: Item) {'
    );

    const callers = await callHierarchyTool.execute({ path: 'store.ts', line: 7, symbol: 'persist' }, ctx);
    assert.strictEqual(callers.content, 'Callers of function persist (store.ts:7-9):\nmethod Store.save — store.ts:2-4 (call at line 3)');
    const callees = await callHierarchyTool.execute({ path: 'store.ts', line: 7, symbol: 'persist', direction: 'outgoing' }, ctx);
    assert.match(callees.content, /Calls made by function persist .*\nnone found\./);
  });

  test('without language support the tools say so', async () => {
    const root = makeWorkspace();
    await assert.rejects(findSymbolTool.execute({ query: 'x' }, ctxFor(root)), /Code navigation is not available here/);
  });
});

suite('core: tool search (deferred tools)', () => {
  const tools = [findSymbolTool, fileOutlineTool, findReferencesTool, callHierarchyTool] as unknown as Tool<never>[];

  test('signatures and short descriptions for the prompt', () => {
    assert.strictEqual(
      toolSignature(findReferencesTool as unknown as Tool<never>),
      'find_references(path, line, symbol, include_declaration?)'
    );
    assert.strictEqual(shortDescription('Does a thing. More detail here.'), 'Does a thing.');
  });

  test('finds tools by keywords, names or select:', () => {
    assert.strictEqual(searchTools(tools, 'find references')[0].name, 'find_references');
    assert.strictEqual(searchTools(tools, 'who calls this function')[0].name, 'call_hierarchy');
    assert.deepStrictEqual(
      searchTools(tools, 'file_outline, call_hierarchy').map(t => t.name),
      ['file_outline', 'call_hierarchy']
    );
    assert.deepStrictEqual(
      searchTools(tools, 'select:find_symbol').map(t => t.name),
      ['find_symbol']
    );
    assert.deepStrictEqual(searchTools(tools, 'kubernetes'), []);
  });

  test('tool_search loads the matches and describes their parameters', async () => {
    const loaded: string[] = [];
    const ctx = { ...ctxFor(makeWorkspace()), deferredTools: () => tools, loadTools: (n: string[]) => loaded.push(...n) };
    const r = await toolSearchTool.execute({ query: 'outline' }, ctx);
    assert.deepStrictEqual(loaded, ['file_outline']);
    assert.match(
      r.content,
      /Loaded 1 tool; call it from your next step\.\n\n## file_outline\n.*\nParameters:\n {2}- path \(string\): File path/
    );
  });

  test('the prompt lists deferred tools in one line each', () => {
    const prompt = buildSystemPrompt({
      env: { os: 'test' },
      mode: 'agent',
      hasTools: true,
      toolNames: ['read_file', 'find_symbol', 'tool_search'],
      deferredTools: [{ signature: 'find_symbol(query, kind?, limit?)', description: 'Find classes by name.' }],
      editorBudgetChars: 1000,
    });
    assert.match(prompt, /## More tools\n.*tool_search.*\n- find_symbol\(query, kind\?, limit\?\) — Find classes by name\./);
    assert.match(prompt, /## Navigating code/);
  });

  test('in the agent loop, deferred tools are sent only after tool_search loads them', async () => {
    const {
      agent,
      provider,
      tools: registry,
    } = setup([[call('tool_search', { query: 'outline' })], [call('file_outline', { path: 'x.ts' })], [{ type: 'text', text: 'done' }]]);
    const outline: Tool<never> = { ...(fileOutlineTool as unknown as Tool<never>), execute: async () => ({ content: 'outline!' }) };
    registry.register(outline);
    const { messages } = await run(agent);
    const offered = provider.requests.map(r => (r.tools ?? []).map(t => t.name));
    assert.ok(!offered[0].includes('file_outline') && offered[0].includes('tool_search') && offered[0].includes('echo'));
    assert.ok(offered[1].includes('file_outline'));
    assert.match(provider.requests[0].system ?? '', /- file_outline\(path\) — The structure of a source file/);
    const results = messages.filter(m => m.role === 'tool').flatMap(m => m.parts);
    assert.ok(results.some(p => p.type === 'tool_result' && p.content === 'outline!'));
  });

  test('with tool search off, every tool is sent and tool_search is not', async () => {
    const { agent, provider, tools: registry } = setup([[{ type: 'text', text: 'done' }]], { config: { toolSearch: false } });
    registry.register(fileOutlineTool as unknown as Tool<never>);
    await run(agent);
    const offered = (provider.requests[0].tools ?? []).map(t => t.name);
    assert.ok(offered.includes('file_outline') && !offered.includes('tool_search'));
  });
});
