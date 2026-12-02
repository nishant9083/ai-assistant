// Runs inside VS Code (npm test): what the status bar menu and tooltip say about the workspace index.
import * as assert from 'assert';
import { describeIndex } from '../host/vscode/modelStatusBar';

suite('Status bar: workspace index', () => {
  test('off is not mentioned; missing model and errors are explained', () => {
    assert.strictEqual(describeIndex({ kind: 'off' }), undefined);
    assert.deepStrictEqual(describeIndex({ kind: 'no-model' }), {
      icon: 'warning',
      text: 'No embedding model installed',
      detail: 'The index needs one to turn code into vectors.',
    });
    const down = describeIndex({
      kind: 'on',
      model: 'embeddinggemma',
      status: { state: 'error', message: 'Cannot reach Ollama', retrying: true },
    });
    assert.strictEqual(down?.text, 'Embedding server unreachable — retrying');
    assert.strictEqual(down?.detail, 'Cannot reach Ollama');
  });

  test('progress, pause, confirmation and ready', () => {
    const on = (status: Parameters<typeof describeIndex>[0] & { kind: 'on' }) => describeIndex(status);
    assert.deepStrictEqual(on({ kind: 'on', model: 'm', status: { state: 'indexing', done: 1210, total: 2690, paused: false } }), {
      icon: 'sync~spin',
      text: 'Indexing 44%',
      detail: '1,210 / 2,690 files · m',
    });
    assert.match(
      on({ kind: 'on', model: 'm', status: { state: 'indexing', done: 5, total: 10, paused: true } })!.text,
      /^Paused while the model answers · 50%$/
    );
    assert.match(
      on({ kind: 'on', model: 'm', status: { state: 'confirm', files: 23000 } })!.text,
      /^23,000 files to index — waiting for your OK$/
    );
    const ready = on({ kind: 'on', model: 'm', status: { state: 'ready', files: 830, chunks: 12340, updatedAt: Date.now() } })!;
    assert.strictEqual(ready.text, 'Ready · 12,340 chunks in 830 files');
    assert.strictEqual(ready.detail, 'm · updated just now');
  });
});
