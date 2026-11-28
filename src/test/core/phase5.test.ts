import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expandPromptCommand, loadPromptCommands } from '../../core/context/promptCommands';
import { readSse, toOpenAIMessages } from '../../core/providers/openaiCompatible';
import { cleanCompletion, trimSuffixOverlap } from '../../core/util/completion';

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      chunks.forEach(ch => c.enqueue(enc.encode(ch)));
      c.close();
    },
  });
}

suite('core: prompt commands', () => {
  test('built-in commands expand with arguments and carry their mode', () => {
    const e = expandPromptCommand('/fix the null check', loadPromptCommands(undefined, os.tmpdir()));
    assert.ok(e);
    assert.strictEqual(e.command.mode, 'agent');
    assert.ok(e.command.attachProblems);
    assert.match(e.text, /Fix the problems[\s\S]*the null check$/);
    assert.strictEqual(expandPromptCommand('/unknown x', loadPromptCommands(undefined, os.tmpdir())), undefined);
    assert.strictEqual(expandPromptCommand('not a command', loadPromptCommands(undefined, os.tmpdir())), undefined);
  });

  test('prompt files with front matter override and extend commands', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-prompts-'));
    const dir = path.join(root, '.codepilot', 'prompts');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'review.md'),
      '---\ndescription: Review for security\nmode: plan\n---\nReview this for security issues: $ARGUMENTS'
    );
    fs.writeFileSync(path.join(dir, 'explain.md'), 'Explain like I am five.');
    const cmds = loadPromptCommands(root, os.tmpdir());
    const review = cmds.find(c => c.name === 'review')!;
    assert.strictEqual(review.description, 'Review for security');
    assert.strictEqual(review.mode, 'plan');
    assert.strictEqual(expandPromptCommand('/review auth.ts', cmds)!.text, 'Review this for security issues: auth.ts');
    assert.strictEqual(expandPromptCommand('/explain', cmds)!.text, 'Explain like I am five.');
  });
});

suite('core: OpenAI-compatible provider', () => {
  test('converts tool calls, tool results, attachments and images', () => {
    const out = toOpenAIMessages([
      {
        id: '1',
        role: 'user',
        createdAt: 0,
        parts: [
          { type: 'attachment', kind: 'file', label: 'a', path: 'a.ts', content: 'x' },
          { type: 'text', text: 'look' },
          { type: 'image', mimeType: 'image/png', data: 'AAA' },
        ],
      },
      { id: '2', role: 'assistant', createdAt: 0, parts: [{ type: 'tool_call', id: 'c1', name: 'read_file', args: { path: 'a.ts' } }] },
      { id: '3', role: 'tool', createdAt: 0, parts: [{ type: 'tool_result', callId: 'c1', name: 'read_file', content: 'data' }] },
    ]);
    const content = out[0].content as { type: string; text?: string; image_url?: { url: string } }[];
    assert.match(content[0].text!, /^<attachment kind="file" path="a\.ts">[\s\S]*look$/);
    assert.strictEqual(content[1].image_url!.url, 'data:image/png;base64,AAA');
    assert.strictEqual(out[1].content, null);
    assert.deepStrictEqual(out[1].tool_calls, [
      { id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } },
    ]);
    assert.deepStrictEqual(out[2], { role: 'tool', tool_call_id: 'c1', content: 'data' });
  });

  test('SSE parser handles split events and CRLF', async () => {
    const out: string[] = [];
    for await (const d of readSse(streamOf(['data: {"a":1}\n\nda', 'ta: {"a":2}\r\n\r\n', 'data: [DONE]\n\n']))) {
      out.push(d);
    }
    assert.deepStrictEqual(out, ['{"a":1}', '{"a":2}', '[DONE]']);
  });
});

suite('core: inline completion helpers', () => {
  test('removes duplicated closing characters', () => {
    assert.strictEqual(trimSuffixOverlap('foo(a, b))', ')'), 'foo(a, b)');
    assert.strictEqual(trimSuffixOverlap('"hello"', '";'), '"hello');
    assert.strictEqual(trimSuffixOverlap('abc', ''), 'abc');
  });

  test('strips fences, FIM tokens and repeated line prefix', () => {
    assert.strictEqual(cleanCompletion('```ts\nreturn 1;\n```', ''), 'return 1;');
    assert.strictEqual(cleanCompletion('x = 1<|fim_suffix|>', ''), 'x = 1');
    assert.strictEqual(cleanCompletion('const a = 5;', '  const a'), ' = 5;');
  });
});
