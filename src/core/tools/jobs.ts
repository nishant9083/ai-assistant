/**
 * Background jobs: commands that keep running (servers, watch modes) — started with
 * run_command's `background`, or moved here when they are still running at their timeout.
 * The agent reads their output with command_output and stops them with stop_command; the user sees
 * and stops them with /jobs. Jobs survive a stopped turn; the host stops them when the chat that
 * started them is deleted and when it shuts down.
 */
import { ChildProcess, spawn } from 'child_process';

/** Output kept per job: the start (often the most useful part) and the latest. */
const KEEP_HEAD = 20_000;
const KEEP_TAIL = 200_000;

/** Kill a process and everything it started. */
export function killTree(pid: number | undefined): void {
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

/**
 * A command's output: the first KEEP_HEAD characters and the last KEEP_TAIL, with positions counted
 * over everything written, so a reader can ask for what is new since its last read.
 */
export class OutputLog {
  private head = '';
  private tail = '';
  /** position (in the whole output) where `tail` starts */
  private tailStart = 0;
  total = 0;

  append(s: string): void {
    if (this.head.length < KEEP_HEAD) {
      const room = KEEP_HEAD - this.head.length;
      this.head += s.slice(0, room);
      s = s.slice(room);
      this.total = this.head.length;
      this.tailStart = this.total;
      if (!s) {
        return;
      }
    }
    this.tail += s;
    this.total += s.length;
    if (this.tail.length > KEEP_TAIL) {
      const drop = this.tail.length - KEEP_TAIL;
      this.tail = this.tail.slice(drop);
      this.tailStart += drop;
    }
  }

  /** Everything kept, with a note where output was dropped. */
  text(): string {
    const gap = this.tailStart - this.head.length;
    return gap > 0 ? `${this.head}\n… [${gap} characters omitted] …\n${this.tail}` : this.head + this.tail;
  }

  /** Output written since position `from` (and the position to read from next time). */
  since(from: number): { text: string; next: number } {
    if (from >= this.total) {
      return { text: '', next: this.total };
    }
    let out = '';
    if (from < this.head.length) {
      out += this.head.slice(from);
      from = this.head.length;
    }
    if (from < this.tailStart) {
      out += `\n… [${this.tailStart - from} characters omitted] …\n`;
      from = this.tailStart;
    }
    out += this.tail.slice(from - this.tailStart);
    return { text: out, next: this.total };
  }
}

export type JobStatus = 'running' | 'exited' | 'stopped';

export interface JobInfo {
  id: number;
  command: string;
  /** as shown to the model: workspace-relative or $CODEPILOT_SCRATCH/… */
  cwd: string;
  /** shell label, e.g. "Git Bash" */
  shell: string;
  /** the chat that started it */
  sessionId?: string;
  pid?: number;
  startedAt: number;
  status: JobStatus;
  exitCode?: number | null;
  endedAt?: number;
}

interface Job extends JobInfo {
  proc: ChildProcess;
  log: OutputLog;
  /** position up to which the agent has read the output */
  readTo: number;
}

export class BackgroundJobs {
  private readonly jobs = new Map<number, Job>();
  private nextId = 1;
  private readonly listeners = new Set<() => void>();

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const l of this.listeners) {
      l();
    }
  }

  /**
   * Take over a running process. Its output keeps going into `log` (the caller keeps feeding it);
   * `readTo` is how much of it the agent has already seen.
   */
  adopt(proc: ChildProcess, log: OutputLog, info: Pick<JobInfo, 'command' | 'cwd' | 'shell' | 'sessionId'>, readTo: number): JobInfo {
    const job: Job = { ...info, id: this.nextId++, pid: proc.pid, startedAt: Date.now(), status: 'running', proc, log, readTo };
    this.jobs.set(job.id, job);
    const ended = (code: number | null) => {
      if (job.status === 'running') {
        job.status = 'exited';
        job.exitCode = code;
      }
      job.endedAt ??= Date.now();
      this.changed();
    };
    if (proc.exitCode !== null || proc.signalCode !== null) {
      ended(proc.exitCode);
    } else {
      proc.once('close', ended);
    }
    this.changed();
    return this.info(job);
  }

  private info(j: Job): JobInfo {
    const { proc: _p, log: _l, readTo: _r, ...info } = j;
    return info;
  }

  list(): JobInfo[] {
    return [...this.jobs.values()].map(j => this.info(j));
  }

  get(id: number): JobInfo | undefined {
    const j = this.jobs.get(id);
    return j && this.info(j);
  }

  get running(): number {
    return [...this.jobs.values()].filter(j => j.status === 'running').length;
  }

  /** The agent's view: output it hasn't seen yet. */
  readNew(id: number): { info: JobInfo; text: string } | undefined {
    const j = this.jobs.get(id);
    if (!j) {
      return undefined;
    }
    const { text, next } = j.log.since(j.readTo);
    j.readTo = next;
    return { info: this.info(j), text };
  }

  /** All output kept (for the user). */
  output(id: number): string | undefined {
    return this.jobs.get(id)?.log.text();
  }

  /** Wait until the job writes more output or ends (or the time is up). */
  async waitForOutput(id: number, ms: number, signal?: AbortSignal): Promise<void> {
    const j = this.jobs.get(id);
    if (!j || j.status !== 'running' || j.log.total > j.readTo) {
      return;
    }
    const start = j.log.total;
    const until = Date.now() + ms;
    while (Date.now() < until && j.status === 'running' && j.log.total === start && !signal?.aborted) {
      await new Promise(r => setTimeout(r, 200));
    }
  }

  /** Stop a job (and the processes it started). */
  stop(id: number): JobInfo | undefined {
    const j = this.jobs.get(id);
    if (!j) {
      return undefined;
    }
    if (j.status === 'running') {
      j.status = 'stopped';
      j.endedAt = Date.now();
      killTree(j.pid);
      this.changed();
    }
    return this.info(j);
  }

  /** Stop the jobs a chat started (when it is deleted). */
  stopSession(sessionId: string): void {
    for (const j of this.jobs.values()) {
      if (j.sessionId === sessionId) {
        this.stop(j.id);
      }
    }
  }

  stopAll(): void {
    for (const j of this.jobs.values()) {
      this.stop(j.id);
    }
  }

  /** Forget jobs that have ended. */
  clearEnded(): void {
    for (const [id, j] of this.jobs) {
      if (j.status !== 'running') {
        this.jobs.delete(id);
      }
    }
    this.changed();
  }
}

/** "2m 05s" */
export function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) {
    return `${s}s`;
  }
  const m = Math.floor(s / 60);
  if (m < 60) {
    return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  }
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** One line about a job, e.g. "#2 running 1m 05s — npm run dev (Git Bash, cwd .)" */
export function describeJob(j: JobInfo): string {
  const elapsed = formatElapsed((j.endedAt ?? Date.now()) - j.startedAt);
  const state =
    j.status === 'running'
      ? `running ${elapsed}`
      : j.status === 'stopped'
        ? `stopped after ${elapsed}`
        : `exited (code ${j.exitCode ?? '?'}) after ${elapsed}`;
  return `#${j.id} ${state} — ${j.command} (${j.shell}, cwd ${j.cwd})`;
}
