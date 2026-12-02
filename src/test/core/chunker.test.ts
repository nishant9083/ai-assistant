import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { chunkFile, MAX_CHUNK_CHARS } from '../../core/index/chunker';
import { languageOf } from '../../core/index/treeSitter';
import { fileOutlineTool } from '../../core/tools/builtin/codeTools';
import { ctxFor, makeWorkspace } from './tools.test';

const symbols = async (file: string, text: string) => (await chunkFile(file, text)).chunks.map(c => c.symbol);

/** A function body of about `lines` lines. */
const body = (lines: number, indent = '    ') =>
  Array.from({ length: lines }, (_, i) => `${indent}const value${i} = compute(${i}) + offset * ${i}; // step ${i}`).join('\n');

suite('core: chunking for the index', () => {
  test('languages by file extension', () => {
    assert.strictEqual(languageOf('src/a.ts'), 'typescript');
    assert.strictEqual(languageOf('App.TSX'), 'tsx');
    assert.strictEqual(languageOf('lib/x.h'), 'cpp');
    assert.strictEqual(languageOf('notes.md'), undefined);
  });

  test('TypeScript: one chunk per definition, named with its container; tiny neighbours merged', async function () {
    this.timeout(20000);
    const src = [
      "import { x } from './x';",
      '',
      'export class Store {',
      '  private items: string[] = [];',
      '  save(item: string): void {',
      body(12, '    '),
      '  }',
      '}',
      '',
      'export const helper = (s: string) => s.trim();',
      'export const other = (s: string) => s.length;',
      '',
      'export interface Options {',
      '  verbose: boolean;',
      '}',
    ].join('\n');
    const r = await chunkFile('src/store.ts', src);
    assert.strictEqual(r.method, 'syntax');
    assert.deepStrictEqual(
      r.chunks.map(c => [c.symbol, c.startLine, c.endLine]),
      [
        ['Store', 3, 19],
        ['helper, other, Options', 21, 26],
      ]
    );
    assert.deepStrictEqual(
      r.definitions?.map(d => [d.kind, d.name, d.children.map(c => c.name)]),
      [
        ['class', 'Store', ['save']],
        ['function', 'helper', []],
        ['function', 'other', []],
        ['interface', 'Options', []],
      ]
    );
  });

  test('a big class becomes a header plus its methods; a long function is split into parts', async function () {
    this.timeout(20000);
    const methods = Array.from({ length: 4 }, (_, i) => [`  method${i}(): number {`, body(20), '    return 1;', '  }'].join('\n'));
    const src = ['export class Big {', '  field = 1;', ...methods, '}', '', 'function huge() {', body(140), '}'].join('\n');
    const r = await chunkFile('big.ts', src);
    const syms = r.chunks.map(c => c.symbol);
    assert.strictEqual(syms[0], 'Big');
    assert.match(r.chunks[0].text, /export class Big \{\n {2}field = 1;\n {2}…\n\}/);
    assert.deepStrictEqual(syms.slice(1, 5), ['Big.method0', 'Big.method1', 'Big.method2', 'Big.method3']);
    const parts = syms.filter(s => s?.startsWith('huge'));
    assert.ok(parts.length >= 3, syms.join(' | '));
    assert.match(parts[0]!, /^huge \(part 1\/\d+\)$/);
    assert.ok(r.chunks.every(c => c.text.length <= MAX_CHUNK_CHARS));
  });

  test('Python decorators, Go methods and types, Rust impls', async function () {
    this.timeout(20000);
    const py = [
      'import os',
      '',
      '@dataclass',
      'class Point:',
      '    x: int',
      body(10, '    '),
      '',
      'def area(p):',
      body(10),
      '    return p.x',
    ].join('\n');
    assert.deepStrictEqual(await symbols('geo.py', py), ['Point', 'area']);
    const pyChunks = (await chunkFile('geo.py', py)).chunks;
    assert.match(pyChunks[0].text, /^@dataclass\nclass Point:/);

    const go = [
      'package main',
      '',
      'type Server struct {',
      Array.from({ length: 10 }, (_, i) => `\tField${i} int // the ${i}th setting of the server, with a description`).join('\n'),
      '}',
      '',
      'func (s *Server) Start() error {',
      body(10, '\t'),
      '\treturn nil',
      '}',
    ].join('\n');
    assert.deepStrictEqual(await symbols('main.go', go), ['Server', 'Start']);

    const rust = [
      'struct Point { x: i32 }',
      '',
      'impl Display for Point {',
      '    fn fmt(&self) -> String {',
      body(12, '        '),
      '    }',
      '}',
    ].join('\n');
    const r = await chunkFile('point.rs', rust);
    assert.deepStrictEqual(
      r.definitions?.map(d => [d.kind, d.name]),
      [
        ['struct', 'Point'],
        ['impl', 'Display for Point'],
      ]
    );
  });

  test('code between definitions gets its own chunk when it has substance', async function () {
    this.timeout(20000);
    const src = ['const a = 1;', 'const b = 2;', 'const c = 3;', 'register(a, b, c);', '', 'function f() {', body(15), '}'].join('\n');
    const r = await chunkFile('setup.js', src);
    assert.deepStrictEqual(
      r.chunks.map(c => [c.symbol, c.startLine, c.endLine]),
      [
        [undefined, 1, 4],
        ['f', 6, 22],
      ]
    );
  });

  test('Markdown sections with their heading path; other text in overlapping windows', async () => {
    const md = [
      '# Guide',
      'Intro text.',
      '',
      '## Install',
      ...Array(20).fill('Install details here.'),
      '',
      '```sh',
      '# not a heading',
      '```',
      '## Use',
      ...Array(20).fill('Usage details here.'),
    ].join('\n');
    const r = await chunkFile('README.md', md);
    assert.strictEqual(r.method, 'markdown');
    assert.deepStrictEqual(
      r.chunks.map(c => c.symbol),
      ['Guide', 'Guide > Install', 'Guide > Use']
    );

    const plain = Array.from({ length: 130 }, (_, i) => `line ${i + 1}`).join('\n');
    const w = await chunkFile('data.txt', plain);
    assert.strictEqual(w.method, 'lines');
    assert.deepStrictEqual(
      w.chunks.map(c => [c.startLine, c.endLine]),
      [
        [1, 60],
        [53, 112],
        [105, 130],
      ]
    );
  });

  test('file_outline falls back to the parser when no language server answers', async function () {
    this.timeout(20000);
    const root = makeWorkspace();
    fs.writeFileSync(
      path.join(root, 'store.py'),
      ['class Store:', '    def save(self):', '        pass', '', 'def main():', '    pass'].join('\n')
    );
    const r = await fileOutlineTool.execute({ path: 'store.py' }, ctxFor(root));
    assert.strictEqual(
      r.content,
      'store.py (6 lines) — from the parser (no language server answered)\nclass Store  1-3\n  function save  2-3\nfunction main  5-6'
    );
  });
});
