import { spawn } from 'child_process';
import { stat } from 'fs/promises';
import { commandRulePrefix } from '../../permissions/commandRisk';
import { activateEnvs, describeEnvs, detectProjectEnvs } from '../../util/projectEnv';
import {
  availableShells,
  fixWindowsPathsForPosixShell,
  needsWindowsPathFix,
  pickShell,
  ResolvedShell,
  shellChoices,
  shellInvocation,
} from '../../util/shell';
import { ensureScratch, SCRATCH_VAR, WORKSPACE_VAR } from '../../sessions/scratch';
import { shownPath, toolPath } from '../paths';
import { Tool, ToolContext, ToolError, truncate } from '../types';

interface RunArgs {
  command: string;
  shell?: string;
  cwd?: string;
  timeout_seconds?: number;
}

/** The shell the model asked for, or a ToolError naming the ones it can use. */
function shellFor(a: RunArgs, ctx: ToolContext): ResolvedShell {
  const shells = ctx.shells?.length ? ctx.shells : availableShells('');
  const s = pickShell(shells, a.shell);
  if (!s) {
    throw new ToolError(`Shell "${a.shell}" is not available on this machine. Use one of: ${shellChoices(shells)}.`);
  }
  return s;
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\r(?!\n)/g;
const MAX_KEEP = 200_000;

function killTree(pid: number | undefined): void {
  if (!pid) {
    return;
  }
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      process.kill(-pid, 'SIGTERM');
      setTimeout(() => {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          // already gone
        }
      }, 2000);
    }
  } catch {
    // already gone
  }
}

export const runCommandTool: Tool<RunArgs> = {
  name: 'run_command',
  description:
    "Run a shell command in the workspace (non-interactive, no stdin) and return its output and exit code. Use it for builds, tests, linters, git inspection and project scripts. Do NOT start long-running servers or watch modes — they will be killed at the timeout. Pick the shell with `shell` (the shells available are listed in the environment; default: the first) and write that shell's syntax — if a command fails because of the shell, another shell may do it more easily. The project's Python virtual environment / conda environment and node_modules/.bin are already active in every shell. To try something out, write a throwaway script to $CODEPILOT_SCRATCH/ and run it with cwd $CODEPILOT_SCRATCH, so nothing is left in the workspace; such a script reaches project files through $CODEPILOT_WORKSPACE (the workspace root).",
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: "The command line to run, in the chosen shell's syntax" },
      shell: {
        type: 'string',
        description:
          'Shell to run it in, by id: bash (Git Bash on Windows), zsh, sh, fish, pwsh, powershell or cmd — only the ones listed as available. Default: the first available shell',
      },
      cwd: {
        type: 'string',
        description: 'Working directory relative to the workspace root (default: root), or $CODEPILOT_SCRATCH for your scratch folder',
      },
      timeout_seconds: { type: 'integer', description: 'Kill the command after this many seconds (default from settings, max 1800)' },
    },
    required: ['command'],
  },
  risk: 'execute',
  modes: ['agent'],
  ruleKind: 'command',
  ruleTarget: a => a.command,
  suggestRules: a => {
    const prefix = commandRulePrefix(a.command);
    return { rules: [`run_command(${prefix})`], label: `commands starting with \`${prefix.replace(/\*$/, '').trim()}\`` };
  },
  summarize: a => `Run ${a.command}`,
  async preview(a, ctx) {
    const shell = pickShell(ctx.shells?.length ? ctx.shells : availableShells(''), a.shell);
    return { kind: 'command', command: a.command, cwd: shownPath(ctx, toolPath(ctx, a.cwd).abs), shell: shell?.label };
  },
  async execute(a, ctx) {
    if (!a.command?.trim()) {
      throw new ToolError('command is empty.');
    }
    const shell = shellFor(a, ctx);
    const target = toolPath(ctx, a.cwd);
    const cwd = target.abs;
    if (ctx.scratchDir) {
      // created on demand, so scripts can write into it straight away
      await ensureScratch(ctx.scratchDir);
    }
    // a missing cwd makes spawn fail with "<shell> ENOENT", which reads as if the shell were missing
    if (!(await stat(cwd).catch(() => undefined))?.isDirectory()) {
      throw new ToolError(
        `Working directory "${a.cwd}" does not exist. Use a folder relative to the workspace root, or $CODEPILOT_SCRATCH.`
      );
    }
    const timeoutMs = Math.min(1800, Math.max(1, a.timeout_seconds ?? ctx.commandTimeoutMs / 1000)) * 1000;
    const started = Date.now();
    const envs = ctx.activateEnvs === false ? [] : detectProjectEnvs(ctx.workspaceRoot);
    const command = needsWindowsPathFix(shell) ? fixWindowsPathsForPosixShell(a.command) : a.command;
    const rewritten = command !== a.command;

    return new Promise(resolve => {
      let head = '';
      let tail = '';
      let total = 0;
      const append = (s: string) => {
        total += s.length;
        if (head.length < MAX_KEEP / 4) {
          head += s;
        } else {
          tail = (tail + s).slice(-MAX_KEEP * 0.75);
        }
      };

      const inv = shellInvocation(shell, command);
      const proc = spawn(inv.file, inv.args, {
        cwd,
        windowsVerbatimArguments: inv.windowsVerbatimArguments,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...activateEnvs(process.env, envs),
          CI: '1',
          FORCE_COLOR: '0',
          NO_COLOR: '1',
          GIT_PAGER: 'cat',
          PAGER: 'cat',
          GIT_TERMINAL_PROMPT: '0',
          // forward slashes work in every shell, including Git Bash
          ...(ctx.scratchDir ? { [SCRATCH_VAR]: ctx.scratchDir.replace(/\\/g, '/') } : {}),
          ...(ctx.workspaceRoot ? { [WORKSPACE_VAR]: ctx.workspaceRoot.replace(/\\/g, '/') } : {}),
        },
      });

      let timedOut = false;
      let cancelled = false;
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(proc.pid);
      }, timeoutMs);
      const onAbort = () => {
        cancelled = true;
        killTree(proc.pid);
      };
      ctx.signal.addEventListener('abort', onAbort, { once: true });

      const onData = (d: Buffer) => {
        const s = d.toString('utf8').replace(ANSI, '');
        append(s);
        ctx.emit(s);
      };
      proc.stdout?.on('data', onData);
      proc.stderr?.on('data', onData);

      let finished = false;
      const finish = (code: number | null, errMsg?: string) => {
        if (finished) {
          return;
        }
        finished = true;
        clearTimeout(timer);
        ctx.signal.removeEventListener('abort', onAbort);
        const output = tail ? `${head}\n… [${total - head.length - tail.length} characters omitted] …\n${tail}` : head;
        const secs = ((Date.now() - started) / 1000).toFixed(1);
        let status: string;
        if (errMsg) {
          status = `failed to start: ${errMsg}`;
        } else if (cancelled) {
          status = 'cancelled by the user';
        } else if (timedOut) {
          status = `timed out after ${timeoutMs / 1000}s and was killed`;
        } else {
          status = `exit code ${code}`;
        }
        const rel = shownPath(ctx, cwd);
        const envText = describeEnvs(envs);
        resolve({
          content: truncate(
            `$ ${command}\n${rewritten ? `[Windows paths rewritten with forward slashes for ${shell.label}; write them that way yourself]\n` : ''}[${status}, ${secs}s, cwd ${rel}, shell ${shell.id} (${shell.label})${envText ? `, active: ${envText}` : ''}]\n${output.trim() || '(no output)'}`,
            ctx.maxResultChars
          ),
          isError: !!errMsg || cancelled || timedOut || code !== 0,
          meta: {
            exitCode: code,
            timedOut,
            command: a.command,
            cwd: rel,
            shell: shell.label,
            shellPath: shell.path,
            ...(envText ? { envs: envText } : {}),
          },
        });
      };
      proc.on('error', err => finish(null, err.message));
      proc.on('close', code => finish(code));
    });
  },
};
