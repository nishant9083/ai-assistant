// Runs inside VS Code (npm test): what the status bar menu and tooltip say about the workspace index.
import * as assert from 'assert';
import { dashboard, DASHBOARD_COMMANDS, describeIndex } from '../host/vscode/modelStatusBar';

suite('Status bar: dashboard hover', () => {
  const base = { model: 'qwen3.5:9b', modelDetail: '9B · tools · ctx 32K', inlineEnabled: true, permissionMode: 'manual' };

  test('shows model, inline suggestions, index and permissions, with actions as links', () => {
    const md = dashboard({ ...base, index: { kind: 'off' } });
    const v = md.value;
    assert.match(v, /^\| \*\*CodePilot\*\* \| \[\$\(gear\)\]\(command:workbench\.action\.openSettings\?/);
    assert.match(v, /\| \*\*Model\*\* \| qwen3\.5:9b · \[Change\]\(command:ai-assistant\.selectModel "Pick the chat model"\) \|/);
    assert.match(v, /<small>9B · tools · ctx 32K<\/small>/);
    assert.match(v, /\| \*\*Inline suggestions\*\* \| Enabled · \[Disable\]\(command:ai-assistant\.toggleInlineSuggestions/);
    assert.match(v, /\| \*\*Codebase semantic index\*\* \| Not enabled · \[Enable\]\(command:ai-assistant\.index\.enable/);
    assert.match(v, /\| \*\*Permissions\*\* \| Manual \|/);
    assert.deepStrictEqual(md.isTrusted, { enabledCommands: DASHBOARD_COMMANDS });
    assert.ok(md.supportThemeIcons && md.supportHtml);
  });

  test('background jobs are listed while there are any', () => {
    assert.doesNotMatch(dashboard({ ...base, index: { kind: 'off' } }).value, /Background jobs/);
    const v = dashboard({ ...base, index: { kind: 'off' }, jobs: { running: 1, total: 3 } }).value;
    assert.match(v, /\| \*\*Background jobs\*\* \| 1 running · 2 finished · \[Show\]\(command:ai-assistant\.showJobs/);
  });

  test('the index row follows its state', () => {
    const row = (index: Parameters<typeof dashboard>[0]['index']) => dashboard({ ...base, index }).value;
    assert.match(row({ kind: 'no-model' }), /No embedding model · \[Download\]\(command:ai-assistant\.index\.download_?[Mm]odel/);
    assert.match(
      row({ kind: 'on', model: 'e', status: { state: 'indexing', done: 3, total: 10, paused: true } }),
      /\$\(debug-pause\) ▰▰▰▱▱▱▱▱▱▱ 30%[\s\S]*3 \/ 10 files · paused while the model answers · e/
    );
    assert.match(
      row({ kind: 'on', model: 'e', status: { state: 'confirm', files: 25000 } }),
      /25,000 files · \[Index them\]\(command:ai-assistant\.index\.confirm/
    );
    assert.match(
      row({ kind: 'on', model: 'e', status: { state: 'ready', files: 2, chunks: 9, updatedAt: Date.now() } }),
      /\$\(check\) Ready · \[Rebuild\][\s\S]*9 chunks in 2 files · e · updated just now/
    );
    // a message with a pipe can't break the table
    assert.match(
      row({ kind: 'on', model: 'e', status: { state: 'error', message: 'a | b', retrying: false } }),
      /\[Retry\][\s\S]*a \\\| b/
    );
  });
});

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
