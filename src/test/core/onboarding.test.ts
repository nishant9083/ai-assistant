import * as assert from 'assert';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { recommendModels } from '../../core/capabilities/recommend';
import { OllamaProvider } from '../../core/providers/ollama';

const GB = 1024 ** 3;

suite('onboarding: recommended models', () => {
  test('sized to memory, with a smaller alternative and a completion model', () => {
    const at = (gb: number) => recommendModels(gb * GB);
    assert.strictEqual(at(4)[0].id, 'qwen3:1.7b');
    assert.strictEqual(at(8)[0].id, 'qwen3:4b');
    assert.strictEqual(at(16)[0].id, 'qwen3:8b');
    assert.strictEqual(at(64)[0].id, 'qwen3:14b');
    const r = at(16);
    assert.ok(r[0].primary);
    assert.strictEqual(r[1].id, 'qwen3:4b');
    assert.strictEqual(r.at(-1)?.purpose, 'completion');
    assert.strictEqual(at(4).filter(m => m.purpose === 'chat').length, 1, 'no smaller tier below the smallest');
  });
});

suite('onboarding: Ollama pull', () => {
  function server(lines: object[], status = 200): Promise<{ url: string; close(): void; body: () => string }> {
    let body = '';
    const srv = http.createServer((req, res) => {
      req.on('data', d => (body += d));
      req.on('end', () => {
        res.writeHead(status, { 'Content-Type': 'application/x-ndjson' });
        for (const l of lines) {
          res.write(JSON.stringify(l) + '\n');
        }
        res.end();
      });
    });
    return new Promise(resolve =>
      srv.listen(0, '127.0.0.1', () =>
        resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close(), body: () => body })
      )
    );
  }

  test('streams progress', async () => {
    const s = await server([
      { status: 'pulling manifest' },
      { status: 'pulling abc', total: 200, completed: 50 },
      { status: 'pulling abc', total: 200, completed: 200 },
      { status: 'success' },
    ]);
    try {
      const seen: { status: string; fraction?: number }[] = [];
      await new OllamaProvider({ baseUrl: s.url }).pull('qwen3:4b', p => seen.push(p));
      assert.deepStrictEqual(JSON.parse(s.body()), { model: 'qwen3:4b', stream: true });
      assert.deepStrictEqual(
        seen.map(p => p.fraction),
        [undefined, 0.25, 1, undefined]
      );
      assert.strictEqual(seen.at(-1)?.status, 'success');
    } finally {
      s.close();
    }
  });

  test('reports errors from the stream', async () => {
    const s = await server([{ status: 'pulling manifest' }, { error: 'pull model manifest: file does not exist' }]);
    try {
      await assert.rejects(
        new OllamaProvider({ baseUrl: s.url }).pull('nope:1b', () => undefined),
        /file does not exist/
      );
    } finally {
      s.close();
    }
  });
});
