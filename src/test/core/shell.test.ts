import * as assert from 'assert';
import { spawnSync } from 'child_process';
import * as path from 'path';
import { fromPosixDrivePath, resolveInWorkspace } from '../../core/tools/fsutil';
import {
  fixWindowsPathsForPosixShell,
  kindFromPath,
  needsWindowsPathFix,
  resolveShell,
  shellInvocation,
  ShellProbe,
  which,
} from '../../core/util/shell';
import { buildSystemPrompt } from '../../core/agent/systemPrompt';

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
const WIN_BASE = [
  'C:\\Windows\\System32\\cmd.exe',
  'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  'C:\\Windows\\System32\\bash.exe',
];
const GIT = ['C:\\Program Files\\Git\\cmd\\git.exe', 'C:\\Program Files\\Git\\bin\\bash.exe'];
const PWSH = ['C:\\Program Files\\PowerShell\\7\\pwsh.exe'];

suite('Shell resolution', () => {
  test('Windows auto: Git Bash first', () => {
    const s = resolveShell('auto', machine('win32', [...WIN_BASE, ...GIT, ...PWSH], WIN_ENV));
    assert.strictEqual(s.kind, 'bash');
    assert.strictEqual(s.label, 'Git Bash');
    assert.strictEqual(s.path.toLowerCase(), 'c:\\program files\\git\\bin\\bash.exe');
  });

  test('Windows auto: Git found via git.exe on PATH in a custom location', () => {
    const env = { ...WIN_ENV, Path: 'C:\\Windows\\System32;E:\\Tools\\Git\\mingw64\\bin' };
    const s = resolveShell(
      '',
      machine('win32', [...WIN_BASE, 'E:\\Tools\\Git\\mingw64\\bin\\git.exe', 'E:\\Tools\\Git\\bin\\bash.exe'], env)
    );
    assert.strictEqual(s.path, 'E:\\Tools\\Git\\bin\\bash.exe');
  });

  test('Windows auto without Git: pwsh, then Windows PowerShell, then cmd — never WSL bash', () => {
    assert.strictEqual(resolveShell('auto', machine('win32', [...WIN_BASE, ...PWSH], WIN_ENV)).kind, 'pwsh');
    const ps = resolveShell('auto', machine('win32', WIN_BASE, WIN_ENV));
    assert.strictEqual(ps.kind, 'powershell');
    assert.match(ps.syntax, /NOT supported/);
    assert.strictEqual(resolveShell('auto', machine('win32', ['C:\\Windows\\System32\\cmd.exe'], WIN_ENV)).kind, 'cmd');
    assert.strictEqual(resolveShell('bash', machine('win32', WIN_BASE, WIN_ENV)).kind, 'powershell'); // WSL bash.exe ignored
  });

  test('macOS / Linux auto: bash, then zsh, then sh', () => {
    const env = { PATH: '/usr/local/bin:/usr/bin:/bin', SHELL: '/bin/zsh' };
    assert.strictEqual(resolveShell('auto', machine('darwin', ['/bin/bash', '/bin/zsh', '/bin/sh'], env)).path, '/bin/bash');
    assert.strictEqual(resolveShell('auto', machine('linux', ['/usr/bin/zsh', '/bin/sh'], env)).kind, 'zsh');
    const sh = resolveShell('auto', machine('linux', ['/bin/sh'], env));
    assert.strictEqual(sh.kind, 'sh');
    assert.strictEqual(sh.label, 'sh');
  });

  test('named and path settings; invalid ones fall back to auto with a warning', () => {
    const win = machine('win32', [...WIN_BASE, ...GIT, ...PWSH], WIN_ENV);
    assert.strictEqual(resolveShell('pwsh', win).kind, 'pwsh');
    assert.strictEqual(resolveShell('PowerShell', win).kind, 'powershell');
    assert.strictEqual(resolveShell('cmd', win).kind, 'cmd');
    assert.strictEqual(resolveShell('git-bash', win).label, 'Git Bash');
    const byPath = resolveShell('C:\\Program Files\\PowerShell\\7\\pwsh.exe', win);
    assert.strictEqual(byPath.source, 'setting');
    assert.strictEqual(byPath.kind, 'pwsh');

    const missing = resolveShell('fish', win);
    assert.strictEqual(missing.source, 'auto');
    assert.strictEqual(missing.kind, 'bash');
    assert.match(missing.warning ?? '', /not installed.*Using Git Bash/);
    assert.match(resolveShell('nushell', win).warning ?? '', /Unknown shell/);
    assert.match(resolveShell('C:\\tools\\nu.exe', win).warning ?? '', /not supported/);
    assert.strictEqual(resolveShell('cmd', machine('linux', ['/bin/bash'], { PATH: '/bin' })).kind, 'bash');
  });

  test('which honours PATHEXT and case-insensitive Path on Windows', () => {
    const p = machine('win32', ['C:\\Program Files\\Git\\cmd\\git.exe'], WIN_ENV);
    assert.strictEqual(which('git', p), 'C:\\Program Files\\Git\\cmd\\git.exe');
    assert.strictEqual(kindFromPath('/usr/bin/dash'), 'sh');
    assert.strictEqual(kindFromPath('C:\\x\\PowerShell.EXE'), 'powershell');
  });

  test('system prompt names the real shell and its syntax', () => {
    const prompt = buildSystemPrompt({
      env: { os: 'Windows', shell: 'Git Bash (C:\\Git\\bin\\bash.exe)', shellSyntax: 'POSIX shell syntax.' },
      mode: 'agent',
      hasTools: true,
      editorBudgetChars: 1000,
    });
    assert.match(prompt, /- Shell for run_command: Git Bash \(C:\\Git\\bin\\bash\.exe\) — POSIX shell syntax\./);
  });

  test('this machine: auto shell runs a command with quotes and exit codes', function () {
    this.timeout(30000);
    const s = resolveShell('auto');
    const cmd =
      s.kind === 'cmd'
        ? 'echo "a b" & exit 3'
        : s.kind === 'pwsh' || s.kind === 'powershell'
          ? 'Write-Output "a b"; exit 3'
          : 'echo "a b"; exit 3';
    const inv = shellInvocation(s, cmd);
    const r = spawnSync(inv.file, inv.args, {
      windowsVerbatimArguments: inv.windowsVerbatimArguments,
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.match(r.stdout, /a b/, `${s.label}: ${r.stderr}`);
    assert.strictEqual(r.status, 3);
  });
});

suite('POSIX drive paths on Windows', () => {
  test('converts /c/…, /cygdrive/c/… and /mnt/c/… to drive paths', () => {
    assert.strictEqual(fromPosixDrivePath('/c/Users/me/proj/tools', 'win32'), 'C:\\Users\\me\\proj\\tools');
    assert.strictEqual(fromPosixDrivePath('/cygdrive/d/x', 'win32'), 'D:\\x');
    assert.strictEqual(fromPosixDrivePath('/mnt/e', 'win32'), 'E:\\');
    assert.strictEqual(fromPosixDrivePath('/src/app', 'win32'), '/src/app');
    assert.strictEqual(fromPosixDrivePath('/c/Users', 'linux'), '/c/Users');
  });

  test('resolveInWorkspace accepts a Git Bash style path inside the workspace', function () {
    if (process.platform !== 'win32') {
      this.skip();
    }
    const root = path.resolve('.');
    const posix = '/' + root[0].toLowerCase() + root.slice(2).replace(/\\/g, '/') + '/src';
    assert.strictEqual(resolveInWorkspace(root, posix).toLowerCase(), path.join(root, 'src').toLowerCase());
    assert.throws(() => resolveInWorkspace(root, '/c/Windows'), /outside the workspace/);
  });
});

suite('Windows paths in Git Bash commands', () => {
  const fix = fixWindowsPathsForPosixShell;
  const raw = String.raw;

  test('unquoted drive paths get forward slashes', () => {
    assert.strictEqual(
      fix(raw`dir C:\Users\ados_nishant\AppData\Local\Tesseract-OCR`),
      'dir C:/Users/ados_nishant/AppData/Local/Tesseract-OCR'
    );
    assert.strictEqual(fix(raw`ls D:\a\b && cat E:\x.txt|wc -l`), 'ls D:/a/b && cat E:/x.txt|wc -l');
    assert.strictEqual(fix(raw`PATH=C:\tools\bin:$PATH foo --out=D:\build`), raw`PATH=C:/tools/bin:$PATH foo --out=D:/build`);
    assert.strictEqual(fix(raw`ls C:\\Users\\me`), 'ls C:/Users/me');
    assert.strictEqual(fix(raw`ls C:\Program\ Files\Git`), raw`ls C:/Program\ Files/Git`);
  });

  test('quoted text, other escapes and non-paths are untouched', () => {
    for (const cmd of [
      raw`ls 'C:\Users\me'`,
      raw`ls "C:\Users\me"`,
      raw`echo "say \"C:\x\""`,
      raw`grep -E 'a\.b' src`,
      raw`echo a\ b`,
      raw`printf 'x\n'`,
      raw`echo abc:\d`,
      'npm test',
    ]) {
      assert.strictEqual(fix(cmd), cmd);
    }
  });

  test('only POSIX shells on Windows are fixed', () => {
    const bash = resolveShell('auto', machine('win32', [...WIN_BASE, ...GIT], WIN_ENV));
    const pwsh = resolveShell('auto', machine('win32', [...WIN_BASE, ...PWSH], WIN_ENV));
    assert.strictEqual(needsWindowsPathFix(bash, 'win32'), true);
    assert.strictEqual(needsWindowsPathFix(pwsh, 'win32'), false);
    assert.strictEqual(needsWindowsPathFix(bash, 'linux'), false);
  });
});
