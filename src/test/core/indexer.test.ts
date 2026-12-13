import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Embedder } from '../../core/index/embedder';
import { indexableText, listIndexFiles } from '../../core/index/files';
import { IndexStatus, WorkspaceIndexer } from '../../core/index/indexer';
import { IndexStore, quantize, similarity } from '../../core/index/store';
import { normalize } from '../../core/index/embedder';
import { EmbedRequest, LLMProvider, ProviderError } from '../../core/providers/types';

const silent = { info() {}, warn() {}, error() {} };
const tmp = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

/** Deterministic fake embeddings: a vector from the words in the text (3 dims: auth / db / ui). */
function fakeProvider(opts: { fail?: () => ProviderError | undefined } = {}) {
  const requests: EmbedRequest[] = [];
  const provider = {
    displayName: 'fake',
    async embed(req: EmbedRequest) {
      const err = opts.fail?.();
      if (err) {
        throw err;
      }
      requests.push(req);
      return req.input.map(t => [
        /auth|login|token/i.test(t) ? 1 : 0.01,
        /database|sql|query/i.test(t) ? 1 : 0.01,
        /button|render|ui/i.test(t) ? 1 : 0.01,
      ]);
    },
  } as unknown as LLMProvider;
  return { provider, requests };
}

function workspace(files: Record<string, string>): string {
  const root = tmp('cp-index-ws-');
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

const selection = () => ({ extraIgnores: [], exclude: [], maxFileBytes: 512 * 1024 });

function indexer(root: string, provider: LLMProvider, extra: Partial<ConstructorParameters<typeof WorkspaceIndexer>[0]> = {}) {
  return new WorkspaceIndexer({
    root,
    dir: path.join(tmp('cp-index-store-'), 'idx'),
    embedder: new Embedder(() => provider, 'fake-embed'),
    selection,
    isBusy: () => false,
    log: silent,
    ...extra,
  });
}

/** Resolves when the indexer reaches a state matching `pred`. */
function reach(ix: WorkspaceIndexer, pred: (s: IndexStatus) => boolean, timeout = 10_000): Promise<IndexStatus> {
  return new Promise((resolve, reject) => {
    if (pred(ix.status)) {
      return resolve(ix.status);
    }
    const t = setTimeout(() => reject(new Error(`timed out in state ${JSON.stringify(ix.status)}`)), timeout);
    const off = ix.onStatus(s => {
      if (pred(s)) {
        clearTimeout(t);
        off();
        resolve(s);
      }
    });
  });
}

const AUTH = 'export function login(user: string, token: string) {\n  return checkToken(token) && user.length > 0;\n}\n';
const DB = 'export function runQuery(sql: string) {\n  return database.execute(sql);\n}\n';
const UI = 'export function renderButton(label: string) {\n  return `<button>${label}</button>`;\n}\n';

suite('core: workspace index', () => {
  test('file selection skips ignored, generated, binary and oversized files', async () => {
    const root = workspace({
      'src/a.ts': AUTH,
      'node_modules/x/index.js': DB,
      'package-lock.json': '{}',
      'yarn.lock': 'x',
      'dist/out.js': UI,
      'logo.png': 'not really a png',
      'big.txt': 'x'.repeat(2000),
      'ignored/me.ts': UI,
      '.gitignore': 'ignored/\n',
    });
    const { files } = await listIndexFiles(root, { extraIgnores: [], exclude: [], maxFileBytes: 1000 });
    assert.deepStrictEqual(files.map(f => f.rel).sort(), ['.gitignore', 'src/a.ts']);
    assert.strictEqual(indexableText('x'.repeat(10_000)), false); // minified: one huge line
    assert.strictEqual(indexableText(AUTH), true);
  });

  test('quantized vectors keep the similarity order', () => {
    const q = normalize([1, 0.2, 0]);
    const a = quantize(normalize([0.9, 0.1, 0]));
    const b = quantize(normalize([0, 1, 0.1]));
    assert.ok(similarity(q, a) > 0.95 && similarity(q, a) > similarity(q, b));
  });

  test('the store saves, reopens, finds nearest chunks, and starts empty for another model', async () => {
    const dir = path.join(tmp('cp-store-'), 'idx');
    const s = await IndexStore.open(dir, 'm1');
    s.putFile(
      'a.ts',
      { hash: 'h1', size: 1, mtimeMs: 1 },
      [{ startLine: 1, endLine: 3, text: 'auth', symbol: 'login' }],
      [normalize([1, 0, 0])]
    );
    s.putFile('b.ts', { hash: 'h2', size: 1, mtimeMs: 1 }, [{ startLine: 1, endLine: 2, text: 'db' }], [normalize([0, 1, 0])]);
    await s.save();

    const again = await IndexStore.open(dir, 'm1');
    assert.strictEqual(again.chunkCount, 2);
    const hits = again.nearest(normalize([0.9, 0.1, 0]), 1);
    assert.strictEqual(hits[0].chunk.path, 'a.ts');
    assert.strictEqual(hits[0].chunk.symbol, 'login');
    again.removeFile('a.ts');
    assert.strictEqual(again.nearest(normalize([1, 0, 0]), 5).length, 1);

    assert.strictEqual((await IndexStore.open(dir, 'other-model')).chunkCount, 0);
  });

  test('indexes the workspace, then only what changed; deletions are removed', async function () {
    this.timeout(30_000);
    const root = workspace({ 'src/auth.ts': AUTH, 'src/db.ts': DB, 'README.md': '# Project\n\nA test project.\n' });
    const { provider, requests } = fakeProvider();
    const ix = indexer(root, provider);
    await ix.start();
    const ready = await reach(ix, s => s.state === 'ready');
    assert.deepStrictEqual(ready.state === 'ready' && [ready.files, ready.chunks], [3, 3]);
    // chunks are embedded as documents, labelled with their file and symbol
    assert.ok(requests.flatMap(r => r.input).some(t => t === 'src/auth.ts\nfunction login\n' + AUTH.trimEnd()));

    const top = ix.index!.nearest(
      await new Embedder(() => provider, 'fake-embed').embedQuery('where is the login token check', new AbortController().signal),
      1
    );
    assert.strictEqual(top[0].chunk.path, 'src/auth.ts');

    // a restart re-embeds nothing
    const before = requests.length;
    const ix2 = new WorkspaceIndexer({ ...ix['deps'], embedder: new Embedder(() => provider, 'fake-embed') });
    await ix2.start();
    await reach(ix2, s => s.state === 'ready');
    assert.strictEqual(requests.length, before);

    // a change and a deletion
    fs.writeFileSync(path.join(root, 'src/ui.ts'), UI);
    fs.rmSync(path.join(root, 'src/db.ts'));
    ix2.fileChanged(path.join(root, 'src/ui.ts'));
    ix2.fileDeleted(path.join(root, 'src/db.ts'));
    await reach(ix2, s => s.state === 'ready' && s.files === 3 && !ix2.index!.files.has('src/db.ts'));
    assert.ok(ix2.index!.files.has('src/ui.ts'));
    assert.strictEqual(requests.length, before + 1);
    ix.dispose();
    ix2.dispose();
  });

  test('pauses while the chat is busy', async function () {
    this.timeout(30_000);
    const root = workspace({ 'a.ts': AUTH });
    const { provider, requests } = fakeProvider();
    let busy = true;
    const ix = indexer(root, provider, { isBusy: () => busy });
    void ix.start();
    await reach(ix, s => s.state === 'indexing' && s.paused);
    assert.strictEqual(requests.length, 0);
    busy = false;
    await reach(ix, s => s.state === 'ready');
    assert.strictEqual(requests.length, 1);
    ix.dispose();
  });

  test('asks before indexing a large workspace', async function () {
    this.timeout(30_000);
    const root = workspace({ 'a.ts': AUTH, 'b.ts': DB, 'c.ts': UI });
    const { provider, requests } = fakeProvider();
    const ix = indexer(root, provider, { largeWorkspaceFiles: 2 });
    await ix.start();
    assert.deepStrictEqual(ix.status, { state: 'confirm', files: 3 });
    assert.strictEqual(requests.length, 0);
    await ix.confirmLarge();
    await reach(ix, s => s.state === 'ready');
    ix.dispose();
  });

  test('an unreachable server is reported and retried; a model problem is not retried', async function () {
    this.timeout(30_000);
    const root = workspace({ 'a.ts': AUTH });
    const down = indexer(root, fakeProvider({ fail: () => new ProviderError('Cannot reach Ollama', 'connection') }).provider);
    await down.start();
    assert.deepStrictEqual(down.status, { state: 'error', message: 'Cannot reach Ollama', retrying: true });
    down.dispose();
    const bad = indexer(root, fakeProvider({ fail: () => new ProviderError('not an embedding model', 'model') }).provider);
    await bad.start();
    assert.deepStrictEqual(bad.status, { state: 'error', message: 'not an embedding model', retrying: false });
    bad.dispose();
  });
});
