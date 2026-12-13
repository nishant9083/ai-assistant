import * as assert from 'assert';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { batches, BATCH_INPUTS, Embedder, normalize } from '../../core/index/embedder';
import { pulledModelRole } from '../../core/capabilities/pulled';
import { embeddingFormat, pickEmbeddingModel } from '../../core/index/embeddingModels';
import { OllamaProvider } from '../../core/providers/ollama';
import { OpenAICompatibleProvider } from '../../core/providers/openaiCompatible';
import { EmbedRequest, LLMProvider, ModelCapabilities, ModelInfo } from '../../core/providers/types';

/** A server that answers every POST with handle(path, body) as JSON, and records the requests. */
async function jsonServer(handle: (path: string, body: Record<string, unknown>) => unknown) {
  const requests: { path: string; body: Record<string, unknown> }[] = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', d => (raw += d));
    req.on('end', () => {
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      requests.push({ path: req.url ?? '', body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(handle(req.url ?? '', body)));
    });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return { url, requests, close: () => srv.close() };
}

const caps = (embedding: boolean): ModelCapabilities => ({
  completion: !embedding,
  tools: false,
  vision: false,
  thinking: false,
  insert: false,
  embedding,
  remote: false,
  source: 'reported',
});

suite('core: embeddings', () => {
  test('Ollama embeds through /api/embed, truncating long inputs', async () => {
    const s = await jsonServer((_p, body) => ({ embeddings: (body.input as string[]).map((_, i) => [i, 1]) }));
    try {
      const v = await new OllamaProvider({ baseUrl: s.url }).embed(
        { model: 'embeddinggemma', input: ['a', 'b'] },
        new AbortController().signal
      );
      assert.deepStrictEqual(v, [
        [0, 1],
        [1, 1],
      ]);
      assert.strictEqual(s.requests[0].path, '/api/embed');
      assert.deepStrictEqual(s.requests[0].body, { model: 'embeddinggemma', input: ['a', 'b'], truncate: true });
    } finally {
      s.close();
    }
  });

  test('OpenAI-compatible embeds through /embeddings and keeps the input order', async () => {
    const s = await jsonServer(() => ({
      data: [
        { embedding: [2], index: 1 },
        { embedding: [1], index: 0 },
      ],
    }));
    try {
      const p = new OpenAICompatibleProvider({ baseUrl: `${s.url}/v1` });
      const v = await p.embed({ model: 'text-embedding-nomic', input: ['x', 'y'] }, new AbortController().signal);
      assert.deepStrictEqual(v, [[1], [2]]);
      assert.strictEqual(s.requests[0].path, '/v1/embeddings');
      // embedding models are recognised by name: no chat probe
      const c = await p.getCapabilities('text-embedding-nomic-embed-text-v1.5');
      assert.ok(c.embedding && !c.completion);
      assert.strictEqual(s.requests.length, 1);
    } finally {
      s.close();
    }
  });

  test('a server that returns the wrong number of vectors is an error', async () => {
    const s = await jsonServer(() => ({ embeddings: [[1]] }));
    try {
      await assert.rejects(
        new OllamaProvider({ baseUrl: s.url }).embed({ model: 'llama3', input: ['a', 'b'] }, new AbortController().signal),
        /returned no embeddings — is it an embedding model\?/
      );
    } finally {
      s.close();
    }
  });

  test('each model gets its query and document format', () => {
    assert.strictEqual(embeddingFormat('embeddinggemma:latest').query('auth'), 'task: code retrieval | query: auth');
    assert.strictEqual(embeddingFormat('embeddinggemma').document('code', 'src/a.ts'), 'title: src/a.ts | text: code');
    assert.strictEqual(embeddingFormat('nomic-embed-text').query('auth'), 'search_query: auth');
    assert.strictEqual(embeddingFormat('nomic-embed-text').document('code'), 'search_document: code');
    assert.match(embeddingFormat('qwen3-embedding:0.6b').query('auth'), /^Instruct: .*\nQuery:auth$/);
    assert.strictEqual(embeddingFormat('some-other-model').query('auth'), 'auth');
    assert.strictEqual(embeddingFormat('some-other-model').document('code', 'a.ts'), 'a.ts\ncode');
  });

  test('picks the configured model if installed, else a recommended one, else any', () => {
    const m = (id: string, embedding = true): ModelInfo => ({ id, provider: 'ollama', capabilities: caps(embedding) });
    const installed = [m('qwen3:8b', false), m('mxbai-embed-large:latest'), m('nomic-embed-text:latest')];
    assert.strictEqual(pickEmbeddingModel(installed, 'mxbai-embed-large'), 'mxbai-embed-large:latest');
    assert.strictEqual(pickEmbeddingModel(installed, ''), 'nomic-embed-text:latest'); // recommended before others
    assert.strictEqual(pickEmbeddingModel(installed, 'not-installed'), 'nomic-embed-text:latest');
    assert.strictEqual(pickEmbeddingModel([m('qwen3:8b', false)], ''), undefined);
  });

  test('batches by count and size; vectors are normalized and formatted per model', async () => {
    const many = Array.from({ length: BATCH_INPUTS + 3 }, (_, i) => `t${i}`);
    assert.deepStrictEqual(
      batches(many).map(b => b.length),
      [BATCH_INPUTS, 3]
    );
    assert.deepStrictEqual(
      batches(['a'.repeat(20_000), 'b'.repeat(20_000)]).map(b => b.length),
      [1, 1]
    );
    const n = normalize([3, 4]);
    assert.ok(Math.abs(n[0] - 0.6) < 1e-6 && Math.abs(n[1] - 0.8) < 1e-6);

    const seen: EmbedRequest[] = [];
    const provider = {
      displayName: 'fake',
      async embed(req: EmbedRequest) {
        seen.push(req);
        return req.input.map(() => [1, 1]);
      },
    } as unknown as LLMProvider;
    const e = new Embedder(() => provider, 'nomic-embed-text');
    const docs = await e.embedDocuments([{ text: 'code', title: 'a.ts' }], new AbortController().signal);
    assert.strictEqual(seen[0].input[0], 'search_document: a.ts\ncode');
    assert.ok(Math.abs(docs[0][0] - Math.SQRT1_2) < 1e-6);
    await e.embedQuery('where is auth', new AbortController().signal);
    assert.strictEqual(seen[1].input[0], 'search_query: where is auth');
    assert.strictEqual(e.dimensions, 2);
  });

  test('vectors of different lengths, or a provider without embeddings, are errors', async () => {
    let calls = 0;
    const provider = {
      displayName: 'fake',
      async embed(req: EmbedRequest) {
        calls++;
        return req.input.map(() => (calls === 1 ? [1, 2] : [1, 2, 3]));
      },
    } as unknown as LLMProvider;
    const e = new Embedder(() => provider, 'm');
    await e.embedQuery('a', new AbortController().signal);
    await assert.rejects(e.embedQuery('b', new AbortController().signal), /vectors of different lengths \(2 and 3\)/);
    const none = new Embedder(() => ({ displayName: 'Plain' }) as unknown as LLMProvider, 'm');
    await assert.rejects(none.embedQuery('a', new AbortController().signal), /Plain does not support embeddings/);
  });
});

suite('core: after a model download', () => {
  const info = (id: string, embedding: boolean): ModelInfo => ({ id, provider: 'ollama', capabilities: caps(embedding) });
  const models = [info('qwen3:8b', false), info('embeddinggemma:latest', true)];
  const peek = (id: string) => models.find(m => m.id === id)?.capabilities;

  test('finds the installed name and uses an embedding model for the index, whatever it was downloaded for', () => {
    assert.deepStrictEqual(pulledModelRole(models, 'embeddinggemma', 'chat', peek), { id: 'embeddinggemma:latest', role: 'embedding' });
    assert.deepStrictEqual(pulledModelRole(models, 'qwen3:8b', 'chat', peek), { id: 'qwen3:8b', role: 'chat' });
    assert.deepStrictEqual(pulledModelRole(models, 'qwen3:8b', 'completion', peek), { id: 'qwen3:8b', role: 'completion' });
    // not listed (yet): keep the name and the purpose
    assert.deepStrictEqual(pulledModelRole(models, 'other', 'chat', peek), { id: 'other', role: 'chat' });
  });
});
