// Runs inside VS Code (npm test): the language-server tools against VS Code's built-in TypeScript support.
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { VsCodeCodeIntel } from '../host/vscode/codeIntel';

const STORE = `export class Store {
  save(item: string): string {
    return persist(item);
  }
}

export function persist(x: string): string {
  return x.trim();
}
`;

const APP = `import { Store, persist } from './store';

export function main(): string {
  const s = new Store();
  return s.save('a') + persist('b');
}
`;

suite('Code navigation (language servers)', function () {
  this.timeout(60000);
  let dir: string;
  let store: string;
  let app: string;
  const intel = new VsCodeCodeIntel(() => []);

  suiteSetup(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-intel-'));
    store = path.join(dir, 'store.ts');
    app = path.join(dir, 'app.ts');
    fs.writeFileSync(store, STORE);
    fs.writeFileSync(app, APP);
    fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true }, include: ['*.ts'] }));
    // open both so the TypeScript server loads the project, then wait until it answers
    await vscode.workspace.openTextDocument(app);
    await vscode.workspace.openTextDocument(store);
    for (let i = 0; i < 60; i++) {
      // ready once a cross-file lookup works (the project is loaded, not just the open file)
      const defs = await intel.definitions(app, 5, 26);
      if (defs.some(d => d.path.toLowerCase() === store.toLowerCase())) {
        break;
      }
      await new Promise(r => setTimeout(r, 500));
    }
  });

  test('file outline with nested members', async () => {
    const symbols = await intel.documentSymbols(store);
    const cls = symbols.find(s => s.name === 'Store');
    assert.strictEqual(cls?.kind, 'class');
    assert.strictEqual(cls?.line, 1);
    assert.deepStrictEqual(
      cls?.children?.map(c => [c.kind, c.name, c.line]),
      [['method', 'save', 2]]
    );
    assert.ok(symbols.some(s => s.name === 'persist' && s.kind === 'function' && s.line === 7));
  });

  test('definition across files', async () => {
    // app.ts line 5: "  return s.save('a') + persist('b');" — persist at column 26
    const defs = await intel.definitions(app, 5, 26);
    assert.ok(
      defs.some(d => d.path.toLowerCase() === store.toLowerCase() && d.line === 7),
      JSON.stringify(defs)
    );
  });

  test('references across files, with and without the declaration', async () => {
    const all = await intel.references(store, 7, 17, true);
    const lines = all.map(r => `${path.basename(r.path)}:${r.line}`).sort();
    assert.ok(lines.includes('store.ts:7') && lines.includes('store.ts:3') && lines.includes('app.ts:5'), lines.join(' '));
    const uses = await intel.references(store, 7, 17, false);
    assert.ok(!uses.some(r => r.path.toLowerCase() === store.toLowerCase() && r.line === 7));
  });

  test('callers of a function', async () => {
    const res = await intel.calls(store, 7, 17, 'incoming');
    assert.strictEqual(res?.item.name, 'persist');
    const callers = res!.calls.map(c => c.symbol.name).sort();
    assert.deepStrictEqual(callers, ['main', 'save']);
  });

  test('workspace symbols', async () => {
    const found = await intel.workspaceSymbols('persist');
    assert.ok(
      found.some(s => s.name === 'persist' && s.path.toLowerCase() === store.toLowerCase()),
      JSON.stringify(found)
    );
  });
});
