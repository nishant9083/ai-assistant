import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { buildSystemPrompt } from '../../core/agent/systemPrompt';
import { runCommandTool } from '../../core/tools/builtin/runCommand';
import { activateEnvs, describeEnvs, detectProjectEnvs } from '../../core/util/projectEnv';
import { availableShells, listShells, pickShell, ShellProbe } from '../../core/util/shell';
import { ctxFor, makeWorkspace } from './tools.test';

function machine(platform: NodeJS.Platform, files: string[], env: Record<string, string> = {}): ShellProbe {
  const set = new Set(files.map(f => (platform === 'win32' ? f.toLowerCase() : f)));
  return { platform, env, exists: p => set.has(platform === 'win32' ? p.toLowerCase() : p) };
}

const WIN_ENV = {
  Path: 'C:\\Windows\\System32;C:\\Program Files\\Git\\cmd;C:\\Program Files\\PowerShell\\7',
  PATHEXT: '.COM;.EXE;.BAT;.CMD',
  SystemRoot: 'C:\\Windows',
  ProgramFiles: 'C:\\Program Files',
  ComSpec: 'C:\\Windows\\System32\\cmd.exe',
};
const WIN_ALL = [
  'C:\\Windows\\System32\\cmd.exe',
  'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  'C:\\Windows\\System32\\bash.exe', // WSL launcher, never offered
  'C:\\Program Files\\Git\\cmd\\git.exe',
  'C:\\Program Files\\Git\\bin\\bash.exe',
  'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
];

suite('Choosing the shell per command', () => {
  test('lists every installed shell once, the default first', () => {
    const shells = listShells('auto', machine('win32', WIN_ALL, WIN_ENV));
    assert.deepStrictEqual(
      shells.map(s => s.id),
      ['bash', 'pwsh', 'powershell', 'cmd']
    );
    assert.strictEqual(shells[0].label, 'Git Bash');
    assert.ok(!shells.some(s => /system32\\bash\.exe$/i.test(s.path)));

    const pwshFirst = listShells('pwsh', machine('win32', WIN_ALL, WIN_ENV));
    assert.deepStrictEqual(
      pwshFirst.map(s => s.id),
      ['pwsh', 'bash', 'powershell', 'cmd']
    );

    const linux = listShells('', machine('linux', ['/bin/bash', '/bin/sh', '/usr/bin/zsh'], { PATH: '/usr/bin:/bin' }));
    assert.deepStrictEqual(
      linux.map(s => s.id),
      ['bash', 'zsh', 'sh']
    );
  });

  test('picks a shell by id, alias or label; empty means the default', () => {
    const shells = listShells('auto', machine('win32', WIN_ALL, WIN_ENV));
    assert.strictEqual(pickShell(shells, undefined)?.id, 'bash');
    assert.strictEqual(pickShell(shells, '')?.id, 'bash');
    assert.strictEqual(pickShell(shells, 'gitbash')?.id, 'bash');
    assert.strictEqual(pickShell(shells, 'PowerShell 7')?.id, 'pwsh');
    assert.strictEqual(pickShell(shells, 'powershell')?.id, 'powershell');
    assert.strictEqual(pickShell(shells, 'cmd.exe')?.id, 'cmd');
    assert.strictEqual(pickShell(shells, 'fish'), undefined);
  });

  test('the system prompt lists the shells and the active environments', () => {
    const prompt = buildSystemPrompt({
      env: {
        os: 'Windows',
        shell: 'Git Bash (C:\\Git\\bin\\bash.exe)',
        shellSyntax: 'POSIX.',
        shells: [
          { id: 'bash', label: 'Git Bash', path: 'C:\\Git\\bin\\bash.exe', syntax: 'POSIX.' },
          { id: 'pwsh', label: 'PowerShell 7', path: 'C:\\pwsh.exe', syntax: 'PowerShell.' },
        ],
        commandEnvs: 'Python venv .venv',
      },
      mode: 'agent',
      hasTools: true,
      toolNames: ['run_command'],
      editorBudgetChars: 1000,
    });
    assert.match(prompt, /Shells for run_command .*default: bash/);
    assert.match(prompt, /- `pwsh`: PowerShell 7 \(C:\\pwsh\.exe\) — PowerShell\./);
    assert.match(prompt, /Active in every run_command \(no need to activate\): Python venv \.venv/);

    const noTool = buildSystemPrompt({
      env: {
        os: 'Windows',
        shell: 'Git Bash (x)',
        shells: [
          { id: 'bash', label: 'Git Bash', path: 'x', syntax: '' },
          { id: 'cmd', label: 'cmd', path: 'y', syntax: '' },
        ],
        commandEnvs: 'x',
      },
      mode: 'ask',
      hasTools: true,
      toolNames: ['read_file'],
      editorBudgetChars: 1000,
    });
    assert.doesNotMatch(noTool, /Shells for run_command|Active in every run_command/);
  });
});

suite('Workspace language environments', () => {
  test('finds a venv (Windows layout), a conda env and node_modules/.bin', () => {
    const win = detectProjectEnvs('C:\\proj', machine('win32', ['C:\\proj\\.venv\\pyvenv.cfg', 'C:\\proj\\node_modules\\.bin']));
    assert.deepStrictEqual(
      win.map(e => [e.kind, e.bin[0]]),
      [
        ['venv', 'C:\\proj\\.venv\\Scripts'],
        ['node', 'C:\\proj\\node_modules\\.bin'],
      ]
    );
    assert.strictEqual(describeEnvs(win), 'Python venv .venv, node_modules/.bin');

    const conda = detectProjectEnvs('/p', machine('linux', ['/p/.conda/conda-meta']));
    assert.strictEqual(conda[0].kind, 'conda');
    assert.deepStrictEqual(conda[0].bin, ['/p/.conda/bin']);
    assert.strictEqual(conda[0].vars.CONDA_PREFIX, '/p/.conda');

    assert.deepStrictEqual(detectProjectEnvs('/p', machine('linux', [])), []);
    assert.deepStrictEqual(detectProjectEnvs(undefined), []);
  });

  test('activation updates the existing Path key on Windows, without duplicates', () => {
    const envs = detectProjectEnvs('C:\\proj', machine('win32', ['C:\\proj\\venv\\pyvenv.cfg']));
    const out = activateEnvs({ Path: 'C:\\proj\\venv\\scripts;C:\\Windows', PYTHONHOME: 'C:\\Py' }, envs, 'win32');
    assert.strictEqual(out.Path, 'C:\\proj\\venv\\Scripts;C:\\Windows');
    assert.strictEqual(out.PATH, undefined);
    assert.strictEqual(out.PYTHONHOME, undefined);
    assert.strictEqual(out.VIRTUAL_ENV, 'C:\\proj\\venv');

    const posix = activateEnvs({ PATH: '/usr/bin' }, detectProjectEnvs('/p', machine('linux', ['/p/.venv/pyvenv.cfg'])), 'linux');
    assert.strictEqual(posix.PATH, '/p/.venv/bin:/usr/bin');
  });
});

suite('run_command with a chosen shell', () => {
  test('runs in the requested shell and reports it', async function () {
    this.timeout(30000);
    const shells = availableShells('');
    const ctx = { ...ctxFor(makeWorkspace()), shells };
    for (const s of shells) {
      const r = await runCommandTool.execute({ command: 'echo hello', shell: s.id }, ctx);
      assert.match(r.content, /hello/, `${s.label}: ${r.content}`);
      assert.match(r.content, new RegExp(`shell ${s.id} \\(`));
      assert.strictEqual(r.meta?.shell, s.label);
      assert.strictEqual(r.meta?.shellPath, s.path);
    }
  });

  test('an unavailable shell is an error naming the available ones', async () => {
    const ctx = { ...ctxFor(makeWorkspace()), shells: availableShells('') };
    await assert.rejects(
      runCommandTool.execute({ command: 'echo x', shell: 'nushell' }, ctx),
      /"nushell" is not available.*Use one of: \w+ \(/
    );
  });

  test("activates the workspace's virtual environment", async function () {
    this.timeout(30000);
    const root = makeWorkspace();
    const bin = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(root, '.venv', 'pyvenv.cfg'), 'home = x\n');
    const cmd = 'node -e "console.log(process.env.VIRTUAL_ENV + \'|\' + process.env.PATH)"';
    const r = await runCommandTool.execute({ command: cmd }, ctxFor(root));
    assert.ok(r.content.includes(path.join(root, '.venv')), r.content);
    assert.match(r.content, /active: Python venv \.venv/);
    assert.strictEqual(r.meta?.envs, 'Python venv .venv');

    const off = await runCommandTool.execute({ command: cmd }, { ...ctxFor(root), activateEnvs: false });
    assert.match(off.content, /undefined\|/);
  });
});
