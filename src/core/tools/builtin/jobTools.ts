/**
 * command_output / stop_command: follow and stop background jobs (see tools/jobs.ts).
 */
import { describeJob } from '../jobs';
import { Tool, ToolContext, ToolError, truncate } from '../types';

function jobs(ctx: ToolContext) {
  if (!ctx.jobs) {
    throw new ToolError('Background jobs are not available here.');
  }
  return ctx.jobs;
}

function noSuchJob(ctx: ToolContext, id: number): ToolError {
  const list = jobs(ctx).list();
  return new ToolError(
    `There is no background job #${id}.${list.length ? ` Jobs: ${list.map(j => `#${j.id} (${j.status}) ${j.command}`).join('; ')}.` : ' No jobs have been started.'}`
  );
}

const MAX_WAIT_S = 60;

export const commandOutputTool: Tool<{ job_id: number; wait_seconds?: number }> = {
  name: 'command_output',
  description:
    'New output of a background job (a command started with run_command background: true, or moved to the background at its timeout) since you last read it, and whether it is still running. Use wait_seconds to wait for more output, e.g. while a server starts.',
  parameters: {
    type: 'object',
    properties: {
      job_id: { type: 'integer', description: 'The job id run_command returned' },
      wait_seconds: {
        type: 'integer',
        description: `Wait up to this many seconds for new output or the end of the job (default 0, max ${MAX_WAIT_S})`,
      },
    },
    required: ['job_id'],
  },
  risk: 'none',
  modes: ['agent'],
  deferrable: true,
  summarize: a => `Output of job #${a.job_id}`,
  async execute(a, ctx) {
    const reg = jobs(ctx);
    if (!reg.get(a.job_id)) {
      throw noSuchJob(ctx, a.job_id);
    }
    await reg.waitForOutput(a.job_id, Math.max(0, Math.min(MAX_WAIT_S, a.wait_seconds ?? 0)) * 1000, ctx.signal);
    const r = reg.readNew(a.job_id)!;
    return {
      content: truncate(`${describeJob(r.info)}\n${r.text.trim() ? r.text.trim() : '(no new output)'}`, ctx.maxResultChars),
    };
  },
};

export const stopCommandTool: Tool<{ job_id: number }> = {
  name: 'stop_command',
  description: 'Stop a background job (and the processes it started), e.g. a server you started and no longer need.',
  parameters: {
    type: 'object',
    properties: { job_id: { type: 'integer', description: 'The job id run_command returned' } },
    required: ['job_id'],
  },
  risk: 'none',
  modes: ['agent'],
  deferrable: true,
  summarize: a => `Stop job #${a.job_id}`,
  async execute(a, ctx) {
    const reg = jobs(ctx);
    const before = reg.get(a.job_id);
    if (!before) {
      throw noSuchJob(ctx, a.job_id);
    }
    const last = reg.readNew(a.job_id)?.text.trim();
    const info = reg.stop(a.job_id)!;
    const note =
      before.status === 'running'
        ? 'Stopped.'
        : `It had already ${before.status === 'exited' ? `exited (code ${before.exitCode ?? '?'})` : 'been stopped'}.`;
    return {
      content: truncate(`${note} ${describeJob(info)}${last ? `\nLast output:\n${last}` : ''}`, ctx.maxResultChars),
    };
  },
};
