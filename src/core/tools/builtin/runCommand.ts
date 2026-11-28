import { spawn } from 'child_process';
import * as path from 'path';
import { commandRulePrefix } from '../../permissions/commandRisk';
import { currentShell, fixWindowsPathsForPosixShell, needsWindowsPathFix, shellInvocation } from '../../util/shell';
import { resolveInWorkspace, toPosix } from '../fsutil';
import { Tool, ToolError, truncate } from '../types';

interface RunArgs {
  command: string;
  cwd?: string;
  timeout_seconds?: number;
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
    "Run a shell command in the workspace (non-interactive, no stdin) and return its output and exit code. Use it for builds, tests, linters, git inspection and project scripts. Do NOT start long-running servers or watch modes — they will be killed at the timeout. Use the shell syntax of the environment's shell.",
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'The command line to run' },
      cwd: { type: 'string', description: 'Working directory relative to the workspace root (default: root)' },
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
    const cwd = resolveInWorkspace(ctx.workspaceRoot, a.cwd);
    return { kind: 'command', command: a.command, cwd: toPosix(path.relative(ctx.workspaceRoot!, cwd)) || '.' };
  },
  async execute(a, ctx) {
    if (!a.command?.trim()) {
      throw new ToolError('command is empty.');
    }
    const cwd = resolveInWorkspace(ctx.workspaceRoot, a.cwd);
    const timeoutMs = Math.min(1800, Math.max(1, a.timeout_seconds ?? ctx.commandTimeoutMs / 1000)) * 1000;
    const started = Date.now();
    const shell = ctx.shell ?? currentShell('');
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
          ...process.env,
          CI: '1',
          FORCE_COLOR: '0',
          NO_COLOR: '1',
          GIT_PAGER: 'cat',
          PAGER: 'cat',
          GIT_TERMINAL_PROMPT: '0',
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
        const rel = toPosix(path.relative(ctx.workspaceRoot!, cwd)) || '.';
        resolve({
          content: truncate(
            `$ ${command}\n${rewritten ? `[Windows paths rewritten with forward slashes for ${shell.label}; write them that way yourself]\n` : ''}[${status}, ${secs}s, cwd ${rel}]\n${output.trim() || '(no output)'}`,
            ctx.maxResultChars
          ),
          isError: !!errMsg || cancelled || timedOut || code !== 0,
          meta: { exitCode: code, timedOut, command: a.command, cwd: rel },
        });
      };
      proc.on('error', err => finish(null, err.message));
      proc.on('close', code => finish(code));
    });
  },
};
