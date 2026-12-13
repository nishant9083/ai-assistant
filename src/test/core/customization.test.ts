import * as assert from 'assert';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Agent } from '../../core/agent/agent';
import type { AgentEvent } from '../../core/agent/events';
import { buildSystemPrompt } from '../../core/agent/systemPrompt';
import { CapabilityService } from '../../core/capabilities/capabilityService';
import { expandPromptCommand, loadPromptCommands } from '../../core/context/promptCommands';
import { agentAllowsTool, capMode, loadAgents } from '../../core/customization/agents';
import { fmList, parseFrontMatter } from '../../core/customization/frontMatter';
import { loadSkills, skillFiles } from '../../core/customization/skills';
import type { CodeIntel, Host } from '../../core/host';
import { registerBuiltinTools } from '../../core/tools/builtin';
import { ToolRegistry } from '../../core/tools/registry';
import { PermissionService } from '../../core/permissions/permissionService';
import type { Message, ToolResultPart } from '../../core/protocol/messages';
import { runAgentTool, skillTool } from '../../core/tools/builtin/customTools';
import { readFileTool } from '../../core/tools/builtin/fileTools';
import { writeFileTool } from '../../core/tools/builtin/editTools';
import { displayPath, resolveToolPath } from '../../core/tools/fsutil';
import type { Tool } from '../../core/tools/types';
import { call, setup as setupAgent, user } from './agent.test';

function tmp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function put(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

suite('customization: front matter', () => {
  test('reads scalars, quotes, lists and block scalars', () => {
    const fm = parseFrontMatter(
      [
        '---',
        'name: pdf-tools',
        'description: "Fill PDF forms: use when a form is mentioned"',
        'tools: [Read, Grep]',
        'skills:',
        '  - one',
        '  - "two"',
        'long: >',
        '  folded',
        '  text',
        '---',
        '# Body',
      ].join('\n')
    );
    assert.strictEqual(fm.data.name, 'pdf-tools');
    assert.strictEqual(fm.data.description, 'Fill PDF forms: use when a form is mentioned');
    assert.deepStrictEqual(fm.data.tools, ['Read', 'Grep']);
    assert.deepStrictEqual(fm.data.skills, ['one', 'two']);
    assert.strictEqual(fm.data.long, 'folded text');
    assert.strictEqual(fm.body, '# Body');
    assert.deepStrictEqual(fmList(parseFrontMatter('---\ntools: Read, Bash\n---\nx'), 'tools'), ['Read', 'Bash']);
  });

  test('text without front matter is all body', () => {
    assert.deepStrictEqual(parseFrontMatter('just text'), { data: {}, body: 'just text' });
  });
});

suite('customization: skills and agents', () => {
  let home: string;
  let root: string;
  setup(() => {
    home = tmp('cp-home-');
    root = tmp('cp-ws-');
  });

  test('skills come from the user and project folders of CodePilot and other tools', () => {
    put(
      path.join(home, '.codepilot', 'skills', 'deploy', 'SKILL.md'),
      '---\nname: deploy\ndescription: Personal deploy steps\n---\nRun it.'
    );
    put(path.join(home, '.claude', 'skills', 'pdf', 'SKILL.md'), '---\ndescription: Work with PDFs\n---\nUse pdftk.');
    put(path.join(home, '.claude', 'skills', 'pdf', 'reference', 'forms.md'), 'forms');
    put(path.join(root, '.codepilot', 'skills', 'deploy', 'SKILL.md'), '---\ndescription: Project deploy\n---\nnpm run deploy');
    put(path.join(root, '.github', 'skills', 'hidden', 'SKILL.md'), '---\ndescription: x\ndisable-model-invocation: true\n---\nbody');
    put(path.join(root, '.agents', 'skills', 'empty', 'README.md'), 'not a skill');

    const skills = loadSkills({ root, home });
    assert.deepStrictEqual(
      skills.map(s => [s.name, s.scope]),
      [
        ['deploy', 'project'],
        ['hidden', 'project'],
        ['pdf', 'user'],
      ]
    );
    assert.strictEqual(skills[0].description, 'Project deploy');
    assert.strictEqual(skills[0].label, '.codepilot/skills/deploy');
    assert.strictEqual(skills[1].modelInvocable, false);
    assert.deepStrictEqual(skillFiles(skills[2]).files, ['reference/forms.md']);
  });

  test('agents: Claude Code and Copilot files, tool names mapped', () => {
    put(
      path.join(home, '.claude', 'agents', 'reviewer.md'),
      '---\nname: reviewer\ndescription: Reviews\ntools: Read, Grep, Glob\n---\nYou review.'
    );
    put(
      path.join(root, '.github', 'agents', 'fixer.agent.md'),
      '---\ndescription: Fixes\ntools: [edit, runCommands]\nmode: agent\nmodel: qwen3:14b\n---\nYou fix.'
    );
    put(path.join(root, '.codepilot', 'agents', 'README.md'), '# not an agent');
    put(path.join(root, '.codepilot', 'agents', 'empty.md'), '---\ndescription: no body\n---\n');

    const agents = loadAgents({ root, home });
    assert.deepStrictEqual(
      agents.map(a => a.name),
      ['fixer', 'reviewer']
    );
    const [fixer, reviewer] = agents;
    assert.strictEqual(fixer.mode, 'agent');
    assert.strictEqual(fixer.model, 'qwen3:14b');
    assert.strictEqual(fixer.instructions, 'You fix.');
    assert.ok(agentAllowsTool(reviewer, 'read_file') && agentAllowsTool(reviewer, 'grep') && agentAllowsTool(reviewer, 'glob'));
    assert.ok(!agentAllowsTool(reviewer, 'edit_file') && !agentAllowsTool(reviewer, 'run_command'));
    assert.ok(agentAllowsTool(reviewer, 'skill'), 'skills are always available');
    assert.ok(agentAllowsTool(fixer, 'write_file') && agentAllowsTool(fixer, 'command_output'));
    assert.ok(agentAllowsTool({ tools: ['mcp__github__*'] }, 'mcp__github__get_issue'));
    assert.ok(agentAllowsTool({ tools: ['mcp__github'] }, 'mcp__github__get_issue'));
    assert.ok(!agentAllowsTool({ tools: ['mcp__github'] }, 'mcp__jira__get_issue'));
    assert.ok(!agentAllowsTool({ disallowedTools: ['Bash'] }, 'run_command'));
    assert.ok(agentAllowsTool({}, 'anything'));
  });

  test('an agent never gets a more capable mode than its chat', () => {
    assert.strictEqual(capMode('agent', 'ask'), 'ask');
    assert.strictEqual(capMode('ask', 'agent'), 'ask');
    assert.strictEqual(capMode(undefined, 'plan'), 'plan');
  });

  test('skills, agents, prompt files and the creators are slash commands', () => {
    put(path.join(home, '.codepilot', 'skills', 'deploy', 'SKILL.md'), '---\ndescription: Deploy\n---\nRun ./deploy.sh');
    put(path.join(root, '.codepilot', 'agents', 'reviewer.md'), '---\ndescription: Reviews\nmode: ask\n---\nYou review.');
    put(path.join(root, '.github', 'prompts', 'summarize.prompt.md'), '---\ndescription: Sum up\nagent: plan\n---\nSummarize $ARGUMENTS');
    const cmds = loadPromptCommands(root, home);
    const names = cmds.map(c => c.name);
    for (const n of ['init', 'create-skill', 'create-agent', 'create-prompt', 'deploy', 'reviewer', 'summarize']) {
      assert.ok(names.includes(n), n);
    }

    const skill = expandPromptCommand('/deploy to staging', cmds)!;
    assert.match(skill.text, /Use the "deploy" skill/);
    assert.match(skill.text, /Run \.\/deploy\.sh/);
    assert.match(skill.text, /Request: to staging$/);

    const agent = expandPromptCommand('/reviewer check auth.ts', cmds)!;
    assert.strictEqual(agent.text, 'check auth.ts');
    assert.strictEqual(agent.command.agent, 'reviewer');
    assert.strictEqual(agent.command.mode, 'ask');
    assert.match(expandPromptCommand('/reviewer', cmds)!.text, /without a request/);

    const prompt = expandPromptCommand('/summarize the diff', cmds)!;
    assert.strictEqual(prompt.text, 'Summarize the diff');
    assert.strictEqual(prompt.command.mode, 'plan');
    assert.strictEqual(prompt.command.agent, undefined);

    assert.strictEqual(expandPromptCommand('/create-skill', cmds)!.command.mode, 'agent');
  });
});

suite('customization: built-in skills and agents', () => {
  const dir = path.resolve(__dirname, '../../../resources/builtin');
  const src = (extra: Partial<Parameters<typeof loadSkills>[0]> = {}) => ({
    root: undefined,
    home: tmp('cp-home-'),
    builtins: { dir },
    ...extra,
  });

  test('all of them load, with descriptions that say when to use them', () => {
    const skills = loadSkills(src());
    const agents = loadAgents(src());
    assert.deepStrictEqual(
      skills.map(s => s.name),
      [
        'api-testing',
        'browser',
        'code-review',
        'data-analysis',
        'database',
        'debugging',
        'dependency-upgrade',
        'docker',
        'documentation',
        'git',
        'office-documents',
        'pdf',
        'performance',
        'refactoring',
        'security',
        'writing-tests',
      ]
    );
    assert.deepStrictEqual(
      agents.map(a => a.name),
      ['debugger', 'explore', 'researcher', 'reviewer', 'test-writer']
    );
    for (const x of [...skills, ...agents]) {
      assert.strictEqual(x.scope, 'builtin', x.name);
      assert.match(x.description, /\bUse (when|whenever|for|after)\b/, `${x.name}: the description must say when to use it`);
      assert.ok(x.description.length <= 400, `${x.name}: description too long for the prompt`);
    }
  });

  test('agents only name real tools and skills; skills only link files that exist', () => {
    const registry = new ToolRegistry();
    const host = {
      name: 'cli',
      log: { info() {}, warn() {}, error() {} },
      storageDir: () => os.tmpdir(),
      workspaceRoot: () => undefined,
      workspaceId: () => undefined,
      environment: async () => ({ os: 'test' }),
      diagnostics: async () => [],
      codeIntel: {} as CodeIntel,
    } as Host;
    registerBuiltinTools(registry, host, {
      web: { enabled: () => true, config: () => ({ provider: 'duckduckgo', searxngUrl: '' }) as never },
    });
    const tools = registry.names();
    const skills = loadSkills(src());
    for (const a of loadAgents(src())) {
      for (const entry of a.tools ?? []) {
        assert.ok(
          tools.some(t => agentAllowsTool({ tools: [entry] }, t)),
          `${a.name}: unknown tool "${entry}"`
        );
      }
      for (const m of a.instructions.matchAll(/name "([\w-]+)"/g)) {
        assert.ok(
          skills.some(s => s.name === m[1]),
          `${a.name} refers to a missing skill ${m[1]}`
        );
      }
    }
    for (const s of skills) {
      const text = fs.readFileSync(s.file, 'utf8');
      for (const m of text.matchAll(/\]\(([^)#:]+)\)/g)) {
        assert.ok(fs.existsSync(path.join(s.dir, m[1])), `${s.name} links ${m[1]}, which does not exist`);
      }
    }
  });

  test("their names don't hide a built-in slash command", () => {
    const reserved = [
      'compact',
      'new',
      'retry',
      'export',
      'jobs',
      'explain',
      'fix',
      'doc',
      'refactor',
      'tests',
      'init',
      'create-skill',
      'create-agent',
      'create-prompt',
    ];
    for (const x of [...loadSkills(src()), ...loadAgents(src())]) {
      assert.ok(!reserved.includes(x.name), x.name);
    }
  });

  test("the user's own files replace them, and they can be switched off", () => {
    const home = tmp('cp-home-');
    put(path.join(home, '.codepilot', 'agents', 'reviewer.md'), '---\ndescription: My reviewer\n---\nReview my way.');
    const reviewer = loadAgents(src({ home })).find(a => a.name === 'reviewer')!;
    assert.strictEqual(reviewer.scope, 'user');
    assert.strictEqual(reviewer.description, 'My reviewer');

    const off = src({ builtins: { dir, disabled: ['Debugging', 'explore'] } });
    assert.ok(!loadSkills(off).some(s => s.name === 'debugging'));
    assert.ok(!loadAgents(off).some(a => a.name === 'explore'));
    assert.strictEqual(loadSkills({ root: undefined, home }).length, 0, 'none without the built-in source');

    const cmds = loadPromptCommands(undefined, home, { dir });
    assert.strictEqual(cmds.find(c => c.name === 'debugging')?.scope, 'builtin');
    assert.strictEqual(cmds.find(c => c.name === 'reviewer')?.scope, 'user');
  });

  test('small context windows get the short list', () => {
    const input = {
      env: { os: 'test' },
      mode: 'agent' as const,
      hasTools: true,
      toolNames: ['skill', 'run_agent'],
      editorBudgetChars: 1000,
      skills: [{ name: 'debugging', description: 'A method for bugs. Use when something is broken.' }],
      agents: [{ name: 'explore', description: 'Searches the code. Use for where-is questions.' }],
    };
    const full = buildSystemPrompt(input);
    const brief = buildSystemPrompt({ ...input, briefCatalog: true });
    assert.ok(full.includes('- debugging: A method for bugs. Use when something is broken.'));
    assert.ok(brief.includes('- debugging: A method for bugs.\n'));
    assert.ok(brief.includes('- explore: Searches the code.'));
  });
});

suite('customization: built-in skill scripts', function () {
  this.timeout(60_000);
  const skills = path.resolve(__dirname, '../../../resources/builtin/skills');
  const script = (skill: string, file: string) => path.join(skills, skill, 'scripts', file);
  const python = ['python3', 'python'].find(p => spawnSync(p, ['--version']).status === 0);
  // no __pycache__ folders next to the shipped scripts
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
  const run = (args: string[]) => {
    const r = spawnSync(python!, args, { encoding: 'utf8', env });
    // Python writes \r\n to a Windows console pipe
    return { code: r.status, out: r.stdout.replace(/\r\n/g, '\n'), err: r.stderr };
  };
  /** run Python code that writes test fixtures */
  const py = (code: string, ...args: string[]) => {
    const r = spawnSync(python!, ['-c', code, ...args], { encoding: 'utf8', env });
    assert.strictEqual(r.status, 0, r.stderr);
  };

  test('browse.mjs parses and explains a missing Playwright', () => {
    const file = script('browser', 'browse.mjs');
    assert.strictEqual(spawnSync(process.execPath, ['--check', file]).status, 0);
    const help = spawnSync(process.execPath, [file, '--help'], { encoding: 'utf8' });
    assert.match(help.stdout, /check <url>[\s\S]*flow <steps\.json>/);
    // run from an empty folder: Playwright may still be installed globally, so only check the outcome is sensible
    const r = spawnSync(process.execPath, [file, 'check', 'localhost:9'], { encoding: 'utf8', cwd: tmp('cp-pw-'), timeout: 45_000 });
    assert.match(r.stdout + r.stderr, /Playwright is not installed|could not (load|start)|RESULT/);
  });

  test('the Python scripts compile', function () {
    if (!python) {
      this.skip();
    }
    for (const [skill, file] of [
      ['pdf', 'pdf.py'],
      ['office-documents', 'office.py'],
      ['database', 'sqlite.py'],
    ]) {
      // compiled into a temporary file: py_compile ignores PYTHONDONTWRITEBYTECODE
      const out = path.join(tmp('cp-pyc-'), `${file}c`);
      const r = run([
        '-c',
        'import py_compile, sys; py_compile.compile(sys.argv[1], cfile=sys.argv[2], doraise=True)',
        script(skill, file),
        out,
      ]);
      assert.strictEqual(r.code, 0, `${file}: ${r.err}`);
    }
  });

  test('office.py reads Word, Excel and PowerPoint without packages', function () {
    if (!python) {
      this.skip();
    }
    const dir = tmp('cp-office-');
    py(
      `
import sys, zipfile, os
d = sys.argv[1]
W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
p = lambda t, s='': f'<w:p><w:pPr><w:pStyle w:val="{s}"/></w:pPr><w:r><w:t>{t}</w:t></w:r></w:p>' if s else f'<w:p><w:r><w:t>{t}</w:t></w:r></w:p>'
row = lambda cells: '<w:tr>' + ''.join(f'<w:tc>{p(c)}</w:tc>' for c in cells) + '</w:tr>'
with zipfile.ZipFile(os.path.join(d, 'a.docx'), 'w') as z:
    z.writestr('word/document.xml', f'<w:document {W}><w:body>{p("Plan", "Heading1")}{p("Body text")}<w:tbl>{row(["A", "B"])}{row(["1", "2"])}</w:tbl></w:body></w:document>')
S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
with zipfile.ZipFile(os.path.join(d, 'a.xlsx'), 'w') as z:
    z.writestr('xl/workbook.xml', f'<workbook {S}><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>')
    z.writestr('xl/_rels/workbook.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml" Type="x"/></Relationships>')
    z.writestr('xl/sharedStrings.xml', f'<sst {S}><si><t>When</t></si><si><t>Total</t></si></sst>')
    z.writestr('xl/styles.xml', f'<styleSheet {S}><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>')
    z.writestr('xl/worksheets/sheet1.xml', f'<worksheet {S}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" s="1"><v>46023</v></c><c r="B2"><f>1+2</f><v>3</v></c></row></sheetData></worksheet>')
P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
sp = lambda ph, t: f'<p:sp><p:nvSpPr><p:nvPr>{ph}</p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>{t}</a:t></a:r></a:p></p:txBody></p:sp>'
with zipfile.ZipFile(os.path.join(d, 'a.pptx'), 'w') as z:
    z.writestr('ppt/presentation.xml', f'<p:presentation {P}><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>')
    z.writestr('ppt/_rels/presentation.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Target="slides/slide1.xml" Type="x"/></Relationships>')
    z.writestr('ppt/slides/slide1.xml', f'<p:sld {P}><p:cSld><p:spTree>{sp(chr(60) + "p:ph type=" + chr(34) + "title" + chr(34) + "/>", "Roadmap")}{sp("", "Beta in Q1")}</p:spTree></p:cSld></p:sld>')
`,
      dir
    );
    const office = script('office-documents', 'office.py');
    const docx = run([office, 'read', path.join(dir, 'a.docx')]);
    assert.strictEqual(docx.code, 0, docx.err);
    assert.match(docx.out, /^# Plan\n\nBody text\n\n\| A \| B \|\n\|---\|---\|\n\| 1 \| 2 \|/);
    const xlsx = run([office, 'read', path.join(dir, 'a.xlsx'), '--formulas']);
    assert.match(xlsx.out, /## Sheet: Data \(2 rows x 2 columns\)[\s\S]*\| 2026-01-01 \| =1\+2 {2}→ 3 \|/);
    const csvOut = run([office, 'csv', path.join(dir, 'a.xlsx'), path.join(dir, 'csv')]);
    assert.strictEqual(csvOut.code, 0, csvOut.err);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'csv', 'Data.csv'), 'utf8').replace(/\r/g, ''), 'When,Total\n2026-01-01,3\n');
    assert.match(run([office, 'read', path.join(dir, 'a.pptx')]).out, /## Slide 1: Roadmap\n- Beta in Q1/);
    const bad = run([office, 'read', office]);
    assert.notStrictEqual(bad.code, 0);
    assert.match(bad.err, /not an Office Open XML file/);
  });

  test('sqlite.py inspects a database and refuses writes without --write', function () {
    if (!python) {
      this.skip();
    }
    const db = path.join(tmp('cp-db-'), 'app.db');
    py(
      `import sqlite3, sys
c = sqlite3.connect(sys.argv[1])
c.executescript("create table users(id integer primary key, email text not null); create index u_e on users(email); insert into users(email) values ('a@x.io'), ('b@x.io');")
c.commit()`,
      db
    );
    const sqlite = script('database', 'sqlite.py');
    assert.match(run([sqlite, 'tables', db]).out, /table users: 2 rows/);
    assert.match(
      run([sqlite, 'schema', db, 'users']).out,
      /CREATE TABLE users[\s\S]*columns: id INTEGER PK, email TEXT NOT NULL[\s\S]*CREATE INDEX u_e/
    );
    assert.match(run([sqlite, 'query', db, 'SELECT email FROM users ORDER BY id']).out, /a@x\.io[\s\S]*b@x\.io[\s\S]*\(2 rows\)/);
    const write = run([sqlite, 'query', db, 'DELETE FROM users']);
    assert.notStrictEqual(write.code, 0);
    assert.match(write.err, /read-only/);
    assert.match(run([sqlite, 'query', db, 'DELETE FROM users WHERE id = 1', '--write']).out, /1 row\(s\) changed/);
  });

  test('pdf.py works with PyMuPDF or pypdf, or says what to install', function () {
    if (!python) {
      this.skip();
    }
    const pdf = script('pdf', 'pdf.py');
    const backend = run([
      '-c',
      'import importlib.util as u; print(bool(u.find_spec("pymupdf") or u.find_spec("fitz") or u.find_spec("pypdf")))',
    ]);
    const dir = tmp('cp-pdf-');
    if (backend.out.trim() !== 'True') {
      const r = run([pdf, 'info', pdf]);
      assert.strictEqual(r.code, 3);
      assert.match(r.err, /pip install pymupdf/);
      return;
    }
    // a minimal one-page PDF with text, written by hand so the test needs no PDF library
    const content = 'BT /F1 18 Tf 72 720 Td (Hello PDF) Tj ET';
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let body = '%PDF-1.4\n';
    const offsets = objects.map((o, i) => {
      const at = body.length;
      body += `${i + 1} 0 obj\n${o}\nendobj\n`;
      return at;
    });
    const xref = body.length;
    body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    const file = path.join(dir, 'hello.pdf');
    fs.writeFileSync(file, body, 'latin1');

    const info = run([pdf, 'info', file]);
    assert.strictEqual(info.code, 0, info.err);
    assert.match(info.out, /pages: 1[\s\S]*text layer: yes/);
    assert.match(run([pdf, 'text', file]).out, /--- page 1 ---\nHello PDF/);
    assert.strictEqual(run([pdf, 'merge', path.join(dir, 'two.pdf'), file, file]).code, 0);
    assert.match(run([pdf, 'info', path.join(dir, 'two.pdf')]).out, /pages: 2/);
    assert.strictEqual(run([pdf, 'pages', path.join(dir, 'two.pdf'), '2', path.join(dir, 'one.pdf')]).code, 0);
    const outOfRange = run([pdf, 'pages', file, '5', path.join(dir, 'x.pdf')]);
    assert.match(outOfRange.err, /outside 1-1/);
    assert.match(run([pdf, 'fields', file]).out, /no fillable form fields/);
  });
});

suite('customization: the home folder', () => {
  const home = path.resolve(os.tmpdir(), 'cp-home-x');
  const userDir = path.join(home, '.codepilot');
  const root = path.resolve(os.tmpdir(), 'cp-ws-x');

  test('~ and $HOME reach ~/.codepilot, never a "~" folder in the workspace', () => {
    for (const p of [
      '~/.codepilot/skills/a/SKILL.md',
      '$HOME/.codepilot/skills/a/SKILL.md',
      '%USERPROFILE%\\.codepilot\\skills\\a\\SKILL.md',
    ]) {
      assert.deepStrictEqual(
        resolveToolPath(root, undefined, p, userDir),
        { abs: path.join(userDir, 'skills', 'a', 'SKILL.md'), scratch: false, user: true },
        p
      );
    }
    assert.strictEqual(resolveToolPath(root, undefined, path.join(userDir, 'agents'), userDir).user, true);
    assert.strictEqual(resolveToolPath(undefined, undefined, '~/.codepilot/rules.md', userDir).user, true);
    assert.throws(
      () => resolveToolPath(root, undefined, '~/notes.txt', userDir),
      /in your home folder, outside the workspace.*~\/\.codepilot/
    );
    assert.throws(() => resolveToolPath(root, undefined, '~', userDir), /home folder/);
    assert.throws(() => resolveToolPath(root, undefined, '~/.codepilot/../.ssh/id_rsa', userDir), /outside the workspace/);
    // a name that merely starts with "~" is a workspace file
    assert.strictEqual(resolveToolPath(root, undefined, '~backup.txt', userDir).abs, path.join(root, '~backup.txt'));
  });

  test('user folder paths are shown as ~/.codepilot/…', () => {
    assert.strictEqual(
      displayPath(root, undefined, path.join(userDir, 'skills', 'a', 'SKILL.md'), userDir),
      '~/.codepilot/skills/a/SKILL.md'
    );
    assert.strictEqual(displayPath(root, undefined, userDir, userDir), '~/.codepilot');
  });

  test('writing to ~/.codepilot always asks; reading does not', async () => {
    const cfg = setupAgent([]).cfg;
    cfg.permissions = { ...cfg.permissions, mode: 'auto' };
    const host: Host = {
      name: 'cli',
      log: { info() {}, warn() {}, error() {} },
      storageDir: () => os.tmpdir(),
      workspaceRoot: () => root,
      workspaceId: () => undefined,
      homeDir: () => home,
      environment: async () => ({ os: 'test' }),
    };
    const permissions = new PermissionService({ config: () => cfg, host });
    const signal = new AbortController().signal;
    const write = await permissions.check(
      writeFileTool as Tool<never>,
      { path: '~/.codepilot/skills/x/SKILL.md', content: 'x' },
      's',
      signal
    );
    assert.strictEqual(write.decision, 'ask');
    assert.match(write.reason, /CodePilot user folder/);
    const inWorkspace = await permissions.check(writeFileTool as Tool<never>, { path: 'src/a.ts', content: 'x' }, 's', signal);
    assert.strictEqual(inWorkspace.decision, 'allow');
    const read = await permissions.check(readFileTool as Tool<never>, { path: '~/.codepilot/rules.md' }, 's', signal);
    assert.strictEqual(read.decision, 'allow');
  });

  test('the system prompt names the home folder and ~/.codepilot', () => {
    const prompt = buildSystemPrompt({
      env: { os: 'test', home, userDir },
      mode: 'agent',
      hasTools: true,
      toolNames: ['read_file', 'write_file'],
      editorBudgetChars: 1000,
    });
    assert.ok(prompt.includes(`- Home folder: ${home} (~)`));
    assert.match(prompt, /CodePilot's user folder: .*skills\/<name>\/SKILL\.md.*File tools reach it as ~\/\.codepilot\/….*approval/);
  });
});

suite('customization: skills and agents in a turn', () => {
  let home: string;
  let root: string;

  function agentFor(script: Parameters<typeof setupAgent>[0]) {
    const env = setupAgent(script);
    env.tools.register(skillTool as Tool<never>);
    env.tools.register(runAgentTool as Tool<never>);
    const host: Host = {
      name: 'cli',
      log: { info() {}, warn() {}, error() {} },
      storageDir: () => tmp('cp-store-'),
      workspaceRoot: () => root,
      workspaceId: () => undefined,
      homeDir: () => home,
      environment: async () => ({ os: 'test' }),
    };
    const agent = new Agent({
      provider: () => env.provider,
      capabilities: new CapabilityService(
        () => env.provider,
        () => env.cfg
      ),
      config: () => env.cfg,
      host,
      tools: env.tools,
      permissions: new PermissionService({ config: () => env.cfg, host }),
      approvals: env.approvals,
    });
    return { ...env, agent };
  }

  async function run(agent: Agent, opts: { agent?: string } = {}, history: Message[] = [user('go')]) {
    const events: AgentEvent[] = [];
    for await (const ev of agent.runTurn(history, {
      model: 'm',
      mode: 'agent',
      signal: new AbortController().signal,
      sessionId: 's1',
      ...opts,
    })) {
      events.push(ev);
    }
    return events;
  }

  setup(() => {
    home = tmp('cp-home-');
    root = tmp('cp-ws-');
    put(
      path.join(home, '.codepilot', 'agents', 'scout.md'),
      '---\ndescription: Finds where things are\ntools: echo\n---\nYou are a scout. Report file paths.'
    );
  });

  test('run_agent runs the agent in its own context and returns its report', async () => {
    const { agent, provider } = agentFor([
      [call('run_agent', { agent: 'scout', task: 'find the parser' })],
      [call('echo', { value: 'a' })],
      [{ type: 'text', text: 'The parser is in src/parse.ts' }],
      [{ type: 'text', text: 'done' }],
    ]);
    const events = await run(agent);

    const [parent, child] = provider.requests;
    assert.match(parent.system ?? '', /## Agents[\s\S]*- scout: Finds where things are/);
    assert.ok(parent.tools?.some(t => t.name === 'run_agent'));
    // the subagent: its instructions, only its tools, a fresh context with just the task
    assert.match(child.system ?? '', /# Agent: scout[\s\S]*main agent started you[\s\S]*You are a scout/);
    assert.deepStrictEqual(
      child.tools?.map(t => t.name),
      ['echo']
    );
    assert.deepStrictEqual(
      child.messages.map(m => m.role),
      ['user']
    );

    const results = events.filter(e => e.type === 'tool_end').map(e => (e as { result: ToolResultPart }).result);
    assert.strictEqual(results.length, 1, 'only the parent call reaches the UI');
    assert.match(results[0].content, /The parser is in src\/parse\.ts[\s\S]*report from agent scout \(1 tool calls\)/);
    const output = events.filter(e => e.type === 'tool_output' && e.callId === results[0].callId).map(e => (e as { chunk: string }).chunk);
    assert.match(output.join(''), /→ Echo a/);
    // the subagent's messages are not part of the chat
    assert.deepStrictEqual(
      events.filter(e => e.type === 'message_end').map(e => (e as { message: Message }).message.role),
      ['assistant', 'tool', 'assistant']
    );
  });

  test("a subagent's approvals are shown on the run_agent call", async () => {
    const { agent, tools, approvals } = agentFor([
      [call('run_agent', { agent: 'scout', task: 'write it' })],
      [call('write_file', { path: 'out.txt', content: 'x' })],
      [{ type: 'text', text: 'wrote out.txt' }],
      [{ type: 'text', text: 'done' }],
    ]);
    tools.register(writeFileTool as Tool<never>);
    put(path.join(home, '.codepilot', 'agents', 'scout.md'), '---\ndescription: Writes\ntools: write_file\n---\nYou write.');
    approvals.onDidChange(() => approvals.list().forEach(r => approvals.resolve(r.id, { action: 'deny' })));
    const events = await run(agent);
    const runCall = events.find(e => e.type === 'tool_start' && e.name === 'run_agent') as { callId: string };
    const request = events.find(e => e.type === 'approval_request') as { request: { callId: string; summary: string } };
    assert.strictEqual(request.request.callId, runCall.callId);
    assert.match(request.request.summary, /^scout: /);
    assert.ok(!fs.existsSync(path.join(root, 'out.txt')));
  });

  test('an unknown agent is reported with the list of agents', async () => {
    const { agent, provider } = agentFor([[call('run_agent', { agent: 'nobody', task: 'x' })], [{ type: 'text', text: 'ok' }]]);
    const events = await run(agent);
    const result = (events.find(e => e.type === 'tool_end') as { result: ToolResultPart }).result;
    assert.ok(result.isError && /There is no agent "nobody"\. Agents: scout/.test(result.content));
    assert.ok(provider.requests.length === 2);
  });

  test('/agent runs the turn as that agent; skills are listed and loaded', async () => {
    put(path.join(home, '.codepilot', 'skills', 'release', 'SKILL.md'), '---\ndescription: How to release\n---\nTag, then publish.');
    const { agent, provider } = agentFor([[call('skill', { name: 'release' })], [{ type: 'text', text: 'ok' }]]);
    put(path.join(home, '.codepilot', 'agents', 'scout.md'), '---\ndescription: Finds\n---\nYou are a scout.');
    const events = await run(agent, { agent: 'scout' });
    const system = provider.requests[0].system ?? '';
    assert.match(system, /# Agent: scout[\s\S]*You are a scout/);
    assert.ok(!/main agent started you/.test(system), 'not a subagent');
    assert.match(system, /## Skills[\s\S]*- release: How to release/);
    // it is the only agent, so it has no one to delegate to
    assert.ok(!provider.requests[0].tools?.some(t => t.name === 'run_agent'));
    const result = (events.find(e => e.type === 'tool_end') as { result: ToolResultPart }).result;
    assert.match(result.content, /# Skill: release[\s\S]*Tag, then publish\./);
  });
});
