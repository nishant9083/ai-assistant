import * as assert from 'assert';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { OllamaProvider } from '../../core/providers/ollama';
import { OpenAICompatibleProvider } from '../../core/providers/openaiCompatible';
import { ChatChunk, LLMProvider, ProviderError } from '../../core/providers/types';

/** A server that writes `chunks` and then ends the response, or (cut) destroys the connection. */
function server(chunks: string[], opts: { cut?: boolean; type?: string } = {}): Promise<{ url: string; close(): void }> {
  const srv = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': opts.type ?? 'application/x-ndjson' });
      for (const c of chunks) {
        res.write(c);
      }
      if (opts.cut) {
        setTimeout(() => res.destroy(), 20);
      } else {
        res.end();
      }
    });
  });
  return new Promise(resolve =>
    srv.listen(0, '127.0.0.1', () =>
      resolve({
        url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`,
        close: () => {
          srv.closeAllConnections();
          srv.close();
        },
      })
    )
  );
}

async function collect(p: LLMProvider): Promise<{ text: string; chunks: ChatChunk[]; error?: unknown }> {
  const chunks: ChatChunk[] = [];
  try {
    for await (const c of p.chat({ model: 'm', messages: [] }, new AbortController().signal)) {
      chunks.push(c);
    }
  } catch (error) {
    return { text: textOf(chunks), chunks, error };
  }
  return { text: textOf(chunks), chunks };
}

const textOf = (chunks: ChatChunk[]) => chunks.map(c => (c.type === 'text' ? c.text : '')).join('');
const ndjson = (o: object) => JSON.stringify(o) + '\n';
const sse = (o: object | string) => `data: ${typeof o === 'string' ? o : JSON.stringify(o)}\n\n`;

function assertIncomplete(error: unknown) {
  assert.ok(error instanceof ProviderError, `expected a ProviderError, got ${String(error)}`);
  assert.strictEqual(error.kind, 'connection');
  assert.match(error.message, /closed before the model finished its reply.*incomplete/);
}

suite('core: replies that end unexpectedly', () => {
  test('Ollama: a stream without the final "done" message is reported, partial text kept', async () => {
    const s = await server([ndjson({ message: { content: 'Hello ' } }), ndjson({ message: { content: 'wor' } })]);
    try {
      const r = await collect(new OllamaProvider({ baseUrl: s.url }));
      assert.strictEqual(r.text, 'Hello wor');
      assertIncomplete(r.error);
      assert.match((r.error as Error).message, /Ollama/);
      assert.ok(!r.chunks.some(c => c.type === 'done'));
    } finally {
      s.close();
    }
  });

  test('Ollama: a connection dropped mid-stream is reported', async () => {
    const s = await server([ndjson({ message: { content: 'Hello' } })], { cut: true });
    try {
      const r = await collect(new OllamaProvider({ baseUrl: s.url }));
      assert.strictEqual(r.text, 'Hello');
      assertIncomplete(r.error);
    } finally {
      s.close();
    }
  });

  test('Ollama: a complete stream still finishes normally', async () => {
    const s = await server([ndjson({ message: { content: 'Hi' } }), ndjson({ done: true, done_reason: 'stop', eval_count: 1 })]);
    try {
      const r = await collect(new OllamaProvider({ baseUrl: s.url }));
      assert.strictEqual(r.error, undefined);
      assert.ok(r.chunks.some(c => c.type === 'done'));
    } finally {
      s.close();
    }
  });

  test('OpenAI-compatible: complete with [DONE] or a finish_reason, reported otherwise', async () => {
    const delta = (content: string, finish_reason: string | null = null) => sse({ choices: [{ delta: { content }, finish_reason }] });
    const type = 'text/event-stream';
    const provider = (url: string) => new OpenAICompatibleProvider({ baseUrl: url, displayName: 'LM Studio' });

    const done = await server([delta('Hi'), sse('[DONE]')], { type });
    const finishOnly = await server([delta('Hi'), delta('', 'stop')], { type });
    const ended = await server([delta('Hi')], { type });
    const cut = await server([delta('Hi')], { type, cut: true });
    try {
      assert.strictEqual((await collect(provider(done.url))).error, undefined);
      assert.strictEqual((await collect(provider(finishOnly.url))).error, undefined);

      const r1 = await collect(provider(ended.url));
      assert.strictEqual(r1.text, 'Hi');
      assertIncomplete(r1.error);
      assert.match((r1.error as Error).message, /LM Studio/);

      assertIncomplete((await collect(provider(cut.url))).error);
    } finally {
      [done, finishOnly, ended, cut].forEach(s => s.close());
    }
  });
});
