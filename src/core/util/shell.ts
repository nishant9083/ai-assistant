/**
 * Shell selection for run_command — the single source of truth used to spawn commands
 * and to tell the model (system prompt, command classifier) which syntax to write.
 *
 * Setting `commands.shell`:
 *   ""/"auto"  → Windows: Git Bash → PowerShell 7 → Windows PowerShell → cmd
 *                macOS/Linux: bash → zsh → PowerShell 7 → sh
 *   a name     → gitbash | bash | zsh | sh | fish | pwsh | powershell | cmd
 *   a path     → absolute path to one of those executables
 * A configured shell that can't be found falls back to "auto" with a warning.
 */
import * as fs from 'fs';
import * as path from 'path';

export type ShellKind = 'bash' | 'zsh' | 'sh' | 'fish' | 'pwsh' | 'powershell' | 'cmd';

export const SHELL_NAMES = ['auto', 'gitbash', 'bash', 'zsh', 'sh', 'fish', 'pwsh', 'powershell', 'cmd'] as const;

export interface ResolvedShell {
  /** what the model passes as run_command's `shell` argument: bash (Git Bash on Windows), zsh, sh, fish, pwsh, powershell, cmd */
  id: ShellKind;
  kind: ShellKind;
  /** executable to spawn */
  path: string;
  /** human name, e.g. "Git Bash", "PowerShell 7" */
  label: string;
  /** syntax guidance for the model */
  syntax: string;
  /** where the choice came from */
  source: 'setting' | 'auto';
  /** set when the configured shell could not be used */
  warning?: string;
}

/** Everything the resolver reads from the machine (injectable for tests). */
export interface ShellProbe {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  exists(p: string): boolean;
}

export const realProbe = (): ShellProbe => ({
  platform: process.platform,
  env: process.env,
  exists: p => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  },
});

// ------------------------------------------------------------------ lookup helpers

function envVar(probe: ShellProbe, name: string): string | undefined {
  if (probe.platform !== 'win32') {
    return probe.env[name];
  }
  // Windows env names are case-insensitive ("Path" vs "PATH")
  const key = Object.keys(probe.env).find(k => k.toLowerCase() === name.toLowerCase());
  return key ? probe.env[key] : undefined;
}

const pathFor = (probe: ShellProbe) => (probe.platform === 'win32' ? path.win32 : path.posix);

/** Launchers that are not real shells for our purpose (WSL's bash.exe, Store app stubs). */
function isWindowsStub(p: string, probe: ShellProbe): boolean {
  const lower = p.toLowerCase();
  const sysRoot = (envVar(probe, 'SystemRoot') ?? 'C:\\Windows').toLowerCase();
  return lower.includes('\\windowsapps\\') || (/\\(bash|wsl)\.exe$/.test(lower) && lower.startsWith(sysRoot));
}

/** Find an executable on PATH (PATHEXT-aware on Windows). */
export function which(name: string, probe: ShellProbe): string | undefined {
  const p = pathFor(probe);
  const dirs = (envVar(probe, 'PATH') ?? '').split(probe.platform === 'win32' ? ';' : ':').filter(Boolean);
  const exts =
    probe.platform === 'win32' && !p.extname(name)
      ? (envVar(probe, 'PATHEXT') ?? '.EXE;.CMD;.BAT;.COM')
          .split(';')
          .filter(Boolean)
          .map(e => e.toLowerCase())
      : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = p.join(dir.replace(/^"|"$/g, ''), name + ext);
      if (probe.exists(full) && !(probe.platform === 'win32' && isWindowsStub(full, probe))) {
        return full;
      }
    }
  }
  return undefined;
}

/** Git for Windows' bash (bin\bash.exe, which sets up the MSYS environment). */
export function findGitBash(probe: ShellProbe): string | undefined {
  if (probe.platform !== 'win32') {
    return undefined;
  }
  const p = path.win32;
  const roots: string[] = [];
  const git = which('git', probe);
  if (git) {
    // <root>\cmd\git.exe, <root>\bin\git.exe or <root>\mingw64\bin\git.exe
    let dir = p.dirname(git);
    if (/\\mingw(32|64)\\bin$/i.test(dir)) {
      dir = p.dirname(dir);
    }
    roots.push(p.dirname(dir));
  }
  for (const v of ['ProgramW6432', 'ProgramFiles', 'ProgramFiles(x86)']) {
    const base = envVar(probe, v);
    if (base) {
      roots.push(p.join(base, 'Git'));
    }
  }
  const local = envVar(probe, 'LOCALAPPDATA');
  if (local) {
    roots.push(p.join(local, 'Programs', 'Git'));
  }
  const home = envVar(probe, 'USERPROFILE');
  if (home) {
    roots.push(p.join(home, 'scoop', 'apps', 'git', 'current'));
  }
  for (const root of roots) {
    const bash = p.join(root, 'bin', 'bash.exe');
    if (probe.exists(bash)) {
      return bash;
    }
  }
  // a Git bash.exe on PATH (e.g. <root>\usr\bin)
  const onPath = which('bash', probe);
  return onPath && /\\git\\/i.test(onPath) ? onPath : undefined;
}

function firstExisting(cands: string[], probe: ShellProbe): string | undefined {
  return cands.find(c => probe.exists(c));
}

/** Locate a shell by name; undefined if not installed. */
function locate(name: string, probe: ShellProbe): string | undefined {
  const win = probe.platform === 'win32';
  switch (name) {
    case 'gitbash':
      return win ? findGitBash(probe) : locate('bash', probe);
    case 'bash':
      return win
        ? findGitBash(probe)
        : (which('bash', probe) ?? firstExisting(['/bin/bash', '/usr/bin/bash', '/usr/local/bin/bash', '/opt/homebrew/bin/bash'], probe));
    case 'zsh':
      return which('zsh', probe) ?? (win ? undefined : firstExisting(['/bin/zsh', '/usr/bin/zsh'], probe));
    case 'sh':
      return which('sh', probe) ?? (win ? undefined : firstExisting(['/bin/sh'], probe));
    case 'fish':
      return which('fish', probe);
    case 'pwsh':
      return (
        which('pwsh', probe) ??
        (win
          ? firstExisting([path.win32.join(envVar(probe, 'ProgramFiles') ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe')], probe)
          : undefined)
      );
    case 'powershell': {
      if (!win) {
        return locate('pwsh', probe);
      }
      const sys = path.win32.join(envVar(probe, 'SystemRoot') ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      return probe.exists(sys) ? sys : which('powershell', probe);
    }
    case 'cmd': {
      if (!win) {
        return undefined;
      }
      const spec = envVar(probe, 'ComSpec');
      return spec && probe.exists(spec) ? spec : which('cmd', probe);
    }
  }
  return undefined;
}

/** Shell kind from an executable path. */
export function kindFromPath(file: string): ShellKind | undefined {
  const base = path.win32
    .basename(path.posix.basename(file))
    .toLowerCase()
    .replace(/\.exe$/, '');
  const known: Record<string, ShellKind> = {
    bash: 'bash',
    zsh: 'zsh',
    sh: 'sh',
    dash: 'sh',
    ash: 'sh',
    fish: 'fish',
    pwsh: 'pwsh',
    powershell: 'powershell',
    cmd: 'cmd',
  };
  return known[base];
}

// ------------------------------------------------------------------ description

function describe(kind: ShellKind, probe: ShellProbe): { label: string; syntax: string } {
  const win = probe.platform === 'win32';
  switch (kind) {
    case 'bash':
    case 'zsh':
    case 'sh': {
      const name = kind === 'bash' && win ? 'Git Bash' : kind;
      const base = 'POSIX shell syntax (&&, ||, |, $VAR, export VAR=…).';
      return {
        label: name,
        syntax: win
          ? `${base} This is bash, not cmd: backslash is an escape character, so write paths with forward slashes (C:/Users/me or /c/Users/me), never C:\\Users\\me; use ls, cat, grep instead of dir, type, findstr. Windows programs (node, npm, git, python, …) run normally. Paths in the cwd argument and other tool arguments should be relative to the workspace root.`
          : base,
      };
    }
    case 'fish':
      return {
        label: 'fish',
        syntax: 'fish syntax: $VAR, set -x VAR value (not export), (cmd) instead of $(cmd); && and || work in fish 3+.',
      };
    case 'pwsh':
      return {
        label: 'PowerShell 7',
        syntax:
          'PowerShell syntax: $env:VAR, ; or && between commands, cmdlets like Get-ChildItem / Select-String; Unix tools like grep, sed, head may not exist.',
      };
    case 'powershell':
      return {
        label: win ? 'Windows PowerShell 5.1' : 'PowerShell',
        syntax:
          'Windows PowerShell 5.1 syntax: $env:VAR; separate commands with ; — && and || are NOT supported (use `cmd1; if ($?) { cmd2 }`); Unix tools like grep, sed, head may not exist.',
      };
    case 'cmd':
      return { label: 'Command Prompt (cmd.exe)', syntax: 'cmd.exe syntax: %VAR%, && and ||, dir, type, findstr; no Unix tools.' };
  }
}

// ------------------------------------------------------------------ resolution

function autoShell(probe: ShellProbe): { kind: ShellKind; path: string } {
  const order: string[] = probe.platform === 'win32' ? ['gitbash', 'pwsh', 'powershell', 'cmd'] : ['bash', 'zsh', 'pwsh', 'sh'];
  for (const name of order) {
    const found = locate(name, probe);
    if (found) {
      return { kind: name === 'gitbash' ? 'bash' : (kindFromPath(found) ?? (name as ShellKind)), path: found };
    }
  }
  return probe.platform === 'win32' ? { kind: 'cmd', path: 'cmd.exe' } : { kind: 'sh', path: '/bin/sh' };
}

export function resolveShell(setting: string | undefined, probe: ShellProbe = realProbe()): ResolvedShell {
  const raw = (setting ?? '').trim().replace(/^"|"$/g, '');
  const name = raw.toLowerCase().replace(/[\s_-]/g, '');
  let warning: string | undefined;

  if (raw && name !== 'auto') {
    const isPath = /[\\/]/.test(raw);
    if (isPath) {
      const kind = kindFromPath(raw);
      if (!kind) {
        warning = `Shell "${raw}" is not supported (use bash, zsh, sh, fish, pwsh, powershell or cmd).`;
      } else if (!probe.exists(raw)) {
        warning = `Shell "${raw}" was not found.`;
      } else {
        return { id: kind, kind, path: raw, source: 'setting', ...describe(kind, probe) };
      }
    } else if (!(SHELL_NAMES as readonly string[]).includes(name)) {
      warning = `Unknown shell "${raw}". Use one of: ${SHELL_NAMES.join(', ')}, or a path to the executable.`;
    } else {
      const found = locate(name, probe);
      if (found) {
        const kind = name === 'gitbash' || name === 'bash' ? 'bash' : (kindFromPath(found) ?? (name as ShellKind));
        return { id: kind, kind, path: found, source: 'setting', ...describe(kind, probe) };
      }
      warning = `Shell "${raw}" is not installed on this machine.`;
    }
  }

  const auto = autoShell(probe);
  return {
    ...auto,
    id: auto.kind,
    source: 'auto',
    ...describe(auto.kind, probe),
    ...(warning ? { warning: `${warning} Using ${describe(auto.kind, probe).label} instead.` } : {}),
  };
}

const cache = new Map<string, ResolvedShell>();

/** Resolved shell for the current machine, cached per setting value. */
export function currentShell(setting: string | undefined): ResolvedShell {
  const key = (setting ?? '').trim();
  let hit = cache.get(key);
  if (!hit) {
    hit = resolveShell(key);
    cache.set(key, hit);
  }
  return hit;
}

export function clearShellCache(): void {
  cache.clear();
  listCache.clear();
}

/**
 * Every shell installed on this machine that run_command can use, the default (from the setting)
 * first. The model picks one per command with run_command's `shell` argument.
 */
export function listShells(setting: string | undefined, probe: ShellProbe = realProbe()): ResolvedShell[] {
  const out: ResolvedShell[] = [resolveShell(setting, probe)];
  const names =
    probe.platform === 'win32' ? ['gitbash', 'pwsh', 'powershell', 'cmd', 'zsh', 'fish'] : ['bash', 'zsh', 'fish', 'sh', 'pwsh'];
  const same = (a: string, b: string) => (probe.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  for (const name of names) {
    const found = locate(name, probe);
    if (!found) {
      continue;
    }
    const kind = name === 'gitbash' || name === 'bash' ? 'bash' : (kindFromPath(found) ?? (name as ShellKind));
    // one entry per id (the model addresses shells by id) and per executable
    if (out.some(s => s.id === kind || same(s.path, found))) {
      continue;
    }
    out.push({ id: kind, kind, path: found, source: 'auto', ...describe(kind, probe) });
  }
  return out;
}

const listCache = new Map<string, ResolvedShell[]>();

/** listShells for the current machine, cached per setting value. */
export function availableShells(setting: string | undefined): ResolvedShell[] {
  const key = (setting ?? '').trim();
  let hit = listCache.get(key);
  if (!hit) {
    hit = listShells(key);
    listCache.set(key, hit);
  }
  return hit;
}

const ALIASES: Record<string, ShellKind> = {
  gitbash: 'bash',
  git: 'bash',
  powershell7: 'pwsh',
  ps7: 'pwsh',
  windowspowershell: 'powershell',
  powershell51: 'powershell',
  ps: 'powershell',
  cmdexe: 'cmd',
  commandprompt: 'cmd',
};

/**
 * The shell the model asked for (by id, alias, label or executable name) among the available ones.
 * An empty request means the default (the first). undefined when it isn't available.
 */
export function pickShell(shells: ResolvedShell[], requested: string | undefined): ResolvedShell | undefined {
  const norm = (v: string) => v.toLowerCase().replace(/[\s_.()-]/g, '');
  const want = norm(requested ?? '');
  if (!want || want === 'default' || want === 'auto') {
    return shells[0];
  }
  const id = ALIASES[want] ?? (/[\\/]/.test(requested!) ? kindFromPath(requested!.trim()) : undefined) ?? want;
  return shells.find(s => s.id === id) ?? shells.find(s => norm(s.label) === want);
}

/** "bash (Git Bash), pwsh (PowerShell 7)" — for error messages. */
export function shellChoices(shells: { id: string; label: string }[]): string {
  return shells.map(s => `${s.id} (${s.label})`).join(', ');
}

/** One-line description for prompts: "Git Bash (C:\…\bash.exe)". */
export function shellSummary(s: ResolvedShell): string {
  return `${s.label} (${s.path})`;
}

// ------------------------------------------------------------------ invocation

export interface ShellInvocation {
  file: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

const WORD_END = new Set([' ', '\t', '\n', ';', '&', '|', '<', '>', '(', ')', '`', '"', "'"]);

/**
 * POSIX shells on Windows (Git Bash): unquoted `C:\Users\me` loses its backslashes (`C:Usersme`),
 * because `\` is bash's escape character. Models write such paths constantly, and bash would
 * destroy them anyway, so rewrite unquoted drive paths to forward slashes: C:/Users/me.
 * `\ ` (escaped space) is kept. Quoted text is left alone — bash keeps its backslashes.
 * Returns the command unchanged when there is nothing to fix.
 */
export function fixWindowsPathsForPosixShell(command: string): string {
  let out = '';
  let quote: '"' | "'" | undefined;
  let i = 0;
  while (i < command.length) {
    const ch = command[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        out += command[++i];
      } else if (ch === quote) {
        quote = undefined;
      }
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    const atWordStart = i === 0 || WORD_END.has(command[i - 1]) || command[i - 1] === '=';
    if (atWordStart && /^[A-Za-z]:\\/.test(command.slice(i, i + 3))) {
      // an unquoted drive path: convert until the end of the word
      out += command.slice(i, i + 2);
      i += 2;
      while (i < command.length && !WORD_END.has(command[i])) {
        if (command[i] === '\\') {
          if (command[i + 1] === ' ') {
            out += '\\ '; // escaped space inside the path
            i += 2;
            continue;
          }
          while (command[i + 1] === '\\') {
            i++; // C:\\Users → C:/Users
          }
          out += '/';
        } else {
          out += command[i];
        }
        i++;
      }
      continue;
    }
    if (ch === '\\' && i + 1 < command.length) {
      out += ch + command[i + 1]; // other escapes stay as written
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** True when commands for this shell need fixWindowsPathsForPosixShell. */
export function needsWindowsPathFix(s: ResolvedShell, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' && (s.kind === 'bash' || s.kind === 'zsh' || s.kind === 'sh' || s.kind === 'fish');
}

/** How to run one command line non-interactively with the given shell. */
export function shellInvocation(s: ResolvedShell, command: string, platform: NodeJS.Platform = process.platform): ShellInvocation {
  switch (s.kind) {
    case 'cmd':
      // same quoting Node uses for `shell: true`
      return { file: s.path, args: ['/d', '/s', '/c', `"${command}"`], windowsVerbatimArguments: true };
    case 'pwsh':
    case 'powershell': {
      // -EncodedCommand avoids every command-line quoting problem; progress bars off, UTF-8 output
      const script = `$ProgressPreference='SilentlyContinue'; try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}\n${command}`;
      const args = ['-NoLogo', '-NoProfile', '-NonInteractive'];
      if (platform === 'win32') {
        args.push('-ExecutionPolicy', 'Bypass'); // so npm.ps1 & co. work
      }
      args.push('-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64'));
      return { file: s.path, args };
    }
    default:
      return { file: s.path, args: ['-c', command] };
  }
}

/** A shell offered to the model (see EnvironmentInfo.shells). */
export interface ShellOption {
  id: string;
  label: string;
  path: string;
  syntax: string;
}

const warned = new Set<string>();

/**
 * Environment info with the shell run_command really uses (never the editor's terminal setting),
 * so the system prompt and the command classifier always match what gets spawned.
 */
export function withShell<T extends { shell?: string; shellSyntax?: string; shells?: ShellOption[] }>(
  env: T,
  setting: string | undefined,
  log?: { info(msg: string): void; warn(msg: string): void }
): T {
  const s = currentShell(setting);
  const note = s.warning ?? `run_command shell: ${shellSummary(s)} [${s.source}]`;
  if (log && !warned.has(note)) {
    warned.add(note);
    if (s.warning) {
      log.warn(s.warning);
    } else {
      log.info(note);
    }
  }
  const shells = availableShells(setting).map(o => ({ id: o.id, label: o.label, path: o.path, syntax: o.syntax }));
  return { ...env, shell: shellSummary(s), shellSyntax: s.syntax, shells };
}
