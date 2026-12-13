import * as assert from 'assert';
import { expandVariables, fingerprint, mergeSources, parseJsonc, parseSource } from '../../core/mcp/config';
import { mcpToolName } from '../../core/mcp/manager';
import { evaluateRules } from '../../core/permissions/rules';

suite('core: MCP config', () => {
  test('parses JSONC with comments, trailing commas and URLs in strings', () => {
    const v = parseJsonc('{\n // c\n "a": "http://x/y", /* b */ "b": [1, 2,],\n}') as { a: string; b: number[] };
    assert.deepStrictEqual(v, { a: 'http://x/y', b: [1, 2] });
  });

  test('normalizes VS Code, Claude and Cursor formats', () => {
    const vscode = parseSource({
      label: '.vscode/mcp.json',
      scope: 'workspace',
      json: {
        servers: { a: { type: 'stdio', command: 'npx', args: ['x'] }, b: { type: 'http', url: 'https://h/mcp' } },
        inputs: [{ id: 't', type: 'promptString' }],
      },
    });
    assert.deepStrictEqual(
      vscode.map(s => [s.name, s.transport]),
      [
        ['a', 'stdio'],
        ['b', 'http'],
      ]
    );
    assert.strictEqual(vscode[0].inputs[0].id, 't');
    const claude = parseSource({
      label: '.mcp.json',
      scope: 'workspace',
      json: { mcpServers: { c: { command: 'uvx', args: ['srv'] }, d: { type: 'sse', url: 'http://s' } } },
    });
    assert.deepStrictEqual(
      claude.map(s => [s.name, s.transport]),
      [
        ['c', 'stdio'],
        ['d', 'sse'],
      ]
    );
    const cursor = parseSource({
      label: '.cursor/mcp.json',
      scope: 'workspace',
      json: { mcpServers: { e: { url: 'http://u' }, off: { command: 'x', disabled: true } } },
    });
    assert.deepStrictEqual(
      cursor.map(s => [s.name, s.transport]),
      [['e', 'auto-http']]
    );
  });

  test('later sources override earlier ones by name', () => {
    const merged = mergeSources([
      { label: 'user', scope: 'user', json: { mcpServers: { x: { command: 'a' }, y: { command: 'b' } } } },
      { label: 'ws', scope: 'workspace', json: { servers: { x: { command: 'c' } } } },
    ]);
    const x = merged.find(s => s.name === 'x')!;
    assert.strictEqual(x.command, 'c');
    assert.strictEqual(x.scope, 'workspace');
    assert.strictEqual(merged.length, 2);
  });

  test('expands variables and inputs', async () => {
    process.env.CP_TEST_VAR = 'envval';
    const out = await expandVariables('${workspaceFolder}/${env:CP_TEST_VAR}/${input:k}/${unknown}', {
      workspaceFolder: '/ws',
      home: '/home',
      resolveInput: async id => `in-${id}`,
    });
    assert.strictEqual(out, '/ws/envval/in-k/${unknown}');
    await assert.rejects(expandVariables('${input:x}', { home: '', resolveInput: async () => undefined }));
  });

  test('trust fingerprint changes when the command changes', () => {
    const [a] = parseSource({ label: 'l', scope: 'workspace', json: { servers: { s: { command: 'node', args: ['a.js'] } } } });
    const [b] = parseSource({ label: 'l', scope: 'workspace', json: { servers: { s: { command: 'node', args: ['evil.js'] } } } });
    assert.notStrictEqual(fingerprint(a, '/ws'), fingerprint(b, '/ws'));
    assert.strictEqual(fingerprint(a, '/ws'), fingerprint({ ...a }, '/ws'));
  });

  test('tool names are sanitized and rules support wildcards', () => {
    assert.strictEqual(mcpToolName('my server', 'get.thing'), 'mcp__my_server__get_thing');
    assert.ok(mcpToolName('s', 'x'.repeat(100)).length <= 64);
    const rules = { allow: ['mcp__github__*'], ask: [], deny: ['mcp__github__delete_*'] };
    assert.strictEqual(evaluateRules(rules, 'mcp__github__list_issues', undefined, 'none')?.decision, 'allow');
    assert.strictEqual(evaluateRules(rules, 'mcp__github__delete_repo', undefined, 'none')?.decision, 'deny');
    assert.strictEqual(evaluateRules(rules, 'mcp__other__x', undefined, 'none'), undefined);
  });
});
