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
import { killTree, OutputLog } from '../jobs';
import { Tool, ToolContext, ToolError, truncate } from '../types';

interface RunArgs {
  command: string;
  shell?: string;
  cwd?: string;
  timeout_seconds?: number;
  background?: boolean;
}

/** With `background`, how long to collect startup output before returning. */
export const BACKGROUND_STARTUP_MS = 5000;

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

export const runCommandTool: Tool<RunArgs> = {
  name: 'run_command',
  description:
    "Run a shell command in the workspace (non-interactive, no stdin) and return its output and exit code. Use it for builds, tests, linters, git inspection and project scripts. For commands that keep running — servers, watch modes, dev servers — set background: true: you get the first seconds of output and a job id, and the command keeps running; read its output later with command_output and stop it with stop_command. A command still running at its timeout is moved to the background the same way (not killed). Pick the shell with `shell` (the shells available are listed in the environment; default: the first) and write that shell's syntax — if a command fails because of the shell, another shell may do it more easily. The project's Python virtual environment / conda environment and node_modules/.bin are already active in every shell. To try something out, write a throwaway script to $CODEPILOT_SCRATCH/ and run it with cwd $CODEPILOT_SCRATCH, so nothing is left in the workspace; such a script reaches project files through $CODEPILOT_WORKSPACE (the workspace root).",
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
      timeout_seconds: {
        type: 'integer',
        description:
          'Wait at most this many seconds (default from settings, max 1800); a command still running then is moved to the background',
      },
      background: {
        type: 'boolean',
        description: `Start a long-running command (server, watcher) in the background: returns after ${BACKGROUND_STARTUP_MS / 1000}s with its output so far and a job id`,
      },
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
  summarize: a => `Run ${a.command}${a.background ? ' (in the background)' : ''}`,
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

    // with background, return after the startup output; a job registry is needed to keep it running
    const waitMs = a.background && ctx.jobs ? Math.min(timeoutMs, BACKGROUND_STARTUP_MS) : timeoutMs;

    return new Promise(resolve => {
      const log = new OutputLog();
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
      let jobId: number | undefined;
      const rel = shownPath(ctx, cwd);
      const envText = describeEnvs(envs);

      const onAbort = () => {
        cancelled = true;
        killTree(proc.pid);
      };
      ctx.signal.addEventListener('abort', onAbort, { once: true });

      // output keeps going into the log after a move to the background; only the turn sees it live
      const onData = (d: Buffer) => {
        const s = d.toString('utf8').replace(ANSI, '');
        log.append(s);
        if (jobId === undefined) {
          ctx.emit(s);
        }
      };
      proc.stdout?.on('data', onData);
      proc.stderr?.on('data', onData);

      let finished = false;
      const header = (status: string) =>
        `$ ${command}\n${rewritten ? `[Windows paths rewritten with forward slashes for ${shell.label}; write them that way yourself]\n` : ''}[${status}, ${((Date.now() - started) / 1000).toFixed(1)}s, cwd ${rel}, shell ${shell.id} (${shell.label})${envText ? `, active: ${envText}` : ''}]\n`;
      const meta = (extra: object) => ({
        command: a.command,
        cwd: rel,
        shell: shell.label,
        shellPath: shell.path,
        ...(envText ? { envs: envText } : {}),
        ...extra,
      });

      const timer = setTimeout(() => {
        if (finished) {
          return;
        }
        if (!ctx.jobs) {
          // no job registry (e.g. a host without one): the old behaviour
          timedOut = true;
          killTree(proc.pid);
          return;
        }
        // still running: hand it over to the background jobs instead of killing it
        finished = true;
        ctx.signal.removeEventListener('abort', onAbort);
        const output = log.text();
        const job = ctx.jobs.adopt(proc, log, { command: a.command, cwd: rel, shell: shell.label, sessionId: ctx.sessionId }, log.total);
        jobId = job.id;
        const why = a.background
          ? 'started in the background'
          : `still running after ${waitMs / 1000}s — moved to the background, not killed`;
        resolve({
          content: truncate(
            `${header(`${why}: job #${job.id}`)}${output.trim() || '(no output yet)'}\n\n` +
              `Job #${job.id} keeps running. Read its new output with command_output (job_id ${job.id}); stop it with stop_command (job_id ${job.id}) when it is no longer needed.`,
            ctx.maxResultChars
          ),
          meta: meta({ job: job.id }),
        });
      }, waitMs);

      const finish = (code: number | null, errMsg?: string) => {
        if (finished) {
          return;
        }
        finished = true;
        clearTimeout(timer);
        ctx.signal.removeEventListener('abort', onAbort);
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
        resolve({
          content: truncate(`${header(status)}${log.text().trim() || '(no output)'}`, ctx.maxResultChars),
          isError: !!errMsg || cancelled || timedOut || code !== 0,
          meta: meta({ exitCode: code, timedOut }),
        });
      };
      proc.on('error', err => finish(null, err.message));
      proc.on('close', code => finish(code));
    });
  },
};
