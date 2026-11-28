import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readNdjson } from '../../core/providers/ndjson';
import { globToRegExp, IgnoreMatcher, PathError, resolveInWorkspace } from '../../core/tools/fsutil';
import { globTool, listDirTool, readFileTool } from '../../core/tools/builtin/fileTools';
import { grepTool } from '../../core/tools/builtin/grep';
import { todoTool } from '../../core/tools/builtin/misc';
import { ToolContext, validateArgs } from '../../core/tools/types';
import { parseCompatCalls, toCompatHistory } from '../../core/agent/compat';
import type { Host } from '../../core/host';
import { createWorkspaceFs } from '../../core/tools/workspaceFs';

const silent = { info() {}, warn() {}, error() {} };

export function makeWorkspace(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codepilot-test-'));
  const files: Record<string, string> = {
    'src/app.ts': 'export function hello() {\n  return "hi";\n}\n',
    'src/util/math.ts': 'export const add = (a: number, b: number) => a + b;\n',
    'README.md': '# Demo\nHello world\n',
    'node_modules/pkg/index.js': 'function hello() {}\n',
    'secret.log': 'hello from log\n',
    '.gitignore': '*.log\n',
  };
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return root;
}

export function ctxFor(root: string): ToolContext {
  const host: Host = {
    name: 'cli',
    log: silent,
    storageDir: () => root,
    workspaceRoot: () => root,
    workspaceId: () => 'w',
    environment: async () => ({ os: 'test' }),
  };
  return {
    workspaceRoot: root,
    signal: new AbortController().signal,
    host,
    maxResultChars: 20000,
    fs: createWorkspaceFs(host),
    beforeWrite: async () => undefined,
    emit: () => undefined,
    commandTimeoutMs: 30000,
    vision: false,
  };
}

suite('core: ndjson', () => {
  test('handles lines split across and merged within chunks', async () => {
    const enc = new TextEncoder();
    const chunks = ['{"a":1}\n{"a"', ':2}\n{"a":3}', '\n'];
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        chunks.forEach(ch => c.enqueue(enc.encode(ch)));
        c.close();
      },
    });
    const out: unknown[] = [];
    for await (const v of readNdjson(stream)) {
      out.push(v);
    }
    assert.deepStrictEqual(out, [{ a: 1 }, { a: 2 }, { a: 3 }]);
  });
});

suite('core: fsutil', () => {
  test('globToRegExp', () => {
    assert.ok(globToRegExp('**/*.ts').test('src/a/b.ts'));
    assert.ok(globToRegExp('**/*.ts').test('b.ts'));
    assert.ok(!globToRegExp('src/*.ts').test('src/a/b.ts'));
    assert.ok(globToRegExp('*.{js,ts}').test('x.js'));
  });

  test('IgnoreMatcher honours negation and dir-only rules', () => {
    const m = new IgnoreMatcher(['node_modules/', '*.log', '!keep.log']);
    assert.ok(m.ignores('node_modules', true));
    assert.ok(m.ignores('a/b.log', false));
    assert.ok(!m.ignores('keep.log', false));
    assert.ok(!m.ignores('node_modules', false));
  });

  test('resolveInWorkspace blocks escapes', () => {
    const root = path.resolve('/ws');
    assert.strictEqual(resolveInWorkspace(root, 'a/b'), path.join(root, 'a', 'b'));
    assert.throws(() => resolveInWorkspace(root, '../etc/passwd'), PathError);
    assert.throws(() => resolveInWorkspace(undefined, 'a'), PathError);
  });

  test('validateArgs coerces numeric strings and reports missing keys', () => {
    const schema = { type: 'object', properties: { n: { type: 'integer' }, s: { type: 'string' } }, required: ['s'] };
    const args: Record<string, unknown> = { n: '5', s: 'x' };
    assert.strictEqual(validateArgs(schema, args), undefined);
    assert.strictEqual(args.n, 5);
    assert.match(validateArgs(schema, { n: 1 }) ?? '', /Missing required/);
  });
});

suite('core: read-only tools', () => {
  const root = makeWorkspace();
  const ctx = ctxFor(root);

  test('read_file with range and line numbers', async () => {
    const r = await readFileTool.execute({ path: 'src/app.ts', start_line: 2, end_line: 2 }, ctx);
    assert.match(r.content, /2\t {2}return "hi";/);
    assert.match(r.content, /showing lines 2-2/);
  });

  test('read_file outside workspace fails', async () => {
    await assert.rejects(readFileTool.execute({ path: '../x' }, ctx), PathError);
  });

  test('list_dir skips ignored entries', async () => {
    const r = await listDirTool.execute({}, ctx);
    assert.match(r.content, /src\//);
    assert.doesNotMatch(r.content, /node_modules/);
    assert.doesNotMatch(r.content, /secret\.log/);
  });

  test('glob finds files at any depth', async () => {
    const r = await globTool.execute({ pattern: '*.ts' }, ctx);
    assert.match(r.content, /2 file\(s\)/);
    assert.match(r.content, /src\/util\/math\.ts/);
  });

  test('grep (built-in search) respects ignores', async () => {
    const r = await grepTool.execute({ pattern: 'hello' }, ctx);
    assert.match(r.content, /src\/app\.ts:1:/);
    assert.match(r.content, /README\.md:2:/);
    assert.doesNotMatch(r.content, /node_modules|secret\.log/);
  });

  test('todo_write validates items', async () => {
    const r = await todoTool.execute(
      {
        todos: [
          { content: 'a', status: 'completed' },
          { content: 'b', status: 'pending' },
        ],
      },
      ctx
    );
    assert.match(r.content, /\[x\] a\n\[ \] b/);
    await assert.rejects(todoTool.execute({ todos: [{ content: 'a', status: 'nope' as never }] }, ctx));
  });
});

suite('core: compat tool calling', () => {
  test('parses tool_call blocks, tolerating fences and trailing commas', () => {
    const text =
      'Let me look.\n<tool_call>\n```json\n{"name": "read_file", "arguments": {"path": "a.ts",}}\n```\n</tool_call>\n<tool_call>{bad}</tool_call>';
    const { calls, errors } = parseCompatCalls(text);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].name, 'read_file');
    assert.deepStrictEqual(calls[0].args, { path: 'a.ts' });
    assert.strictEqual(errors.length, 1);
  });

  test('converts tool messages to user text', () => {
    const out = toCompatHistory([
      { id: '1', role: 'assistant', createdAt: 0, parts: [{ type: 'tool_call', id: 'c', name: 'grep', args: { pattern: 'x' } }] },
      { id: '2', role: 'tool', createdAt: 0, parts: [{ type: 'tool_result', callId: 'c', name: 'grep', content: 'r' }] },
    ]);
    assert.strictEqual(out[0].parts[0].type, 'text');
    assert.match((out[0].parts[0] as { text: string }).text, /<tool_call>/);
    assert.strictEqual(out[1].role, 'user');
    assert.match((out[1].parts[0] as { text: string }).text, /<tool_result name="grep">/);
  });
});
