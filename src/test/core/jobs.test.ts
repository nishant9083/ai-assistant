import * as assert from 'assert';
import { replyProblem } from '../../core/agent/agent';
import { buildSystemPrompt } from '../../core/agent/systemPrompt';
import { newId } from '../../core/protocol/messages';
import { commandOutputTool, stopCommandTool } from '../../core/tools/builtin/jobTools';
import { runCommandTool } from '../../core/tools/builtin/runCommand';
import { BackgroundJobs, describeJob, OutputLog } from '../../core/tools/jobs';
import { ctxFor, makeWorkspace } from './tools.test';

/** A node one-liner that prints, waits, prints again: like a server starting and logging. */
const SERVER = `node -e "console.log('starting'); setTimeout(() => console.log('listening on 8000'), 1500); setInterval(() => {}, 1000)"`;

const ctxWithJobs = () => {
  const jobs = new BackgroundJobs();
  return { jobs, ctx: { ...ctxFor(makeWorkspace()), jobs, sessionId: 's1' } };
};

suite('core: background jobs', () => {
  test('the output log keeps head and tail and knows what is new', () => {
    const log = new OutputLog();
    log.append('abc');
    const first = log.since(0);
    assert.deepStrictEqual(first, { text: 'abc', next: 3 });
    log.append('def');
    assert.deepStrictEqual(log.since(first.next), { text: 'def', next: 6 });
    assert.deepStrictEqual(log.since(6), { text: '', next: 6 });
    // past the kept tail: a note where output was dropped
    const big = new OutputLog();
    big.append('H'.repeat(20_000));
    big.append('x'.repeat(250_000));
    big.append('END');
    assert.match(big.text(), /^H{20000}\n… \[\d+ characters omitted\] …\nx+END$/);
    assert.match(big.since(25_000).text, /^\n… \[\d+ characters omitted\] …\nx+END$/);
  });

  test('background: true returns after the startup output with a job id; the job keeps running', async function () {
    this.timeout(30_000);
    const { jobs, ctx } = ctxWithJobs();
    const r = await runCommandTool.execute({ command: SERVER, background: true }, ctx);
    assert.match(r.content, /started in the background: job #1/);
    assert.match(r.content, /starting/);
    assert.match(r.content, /Read its new output with command_output \(job_id 1\)/);
    assert.ok(!r.isError);
    assert.strictEqual(r.meta?.job, 1);
    assert.strictEqual(jobs.get(1)?.status, 'running');
    assert.strictEqual(jobs.get(1)?.sessionId, 's1');

    // already-seen output is not repeated; nothing new yet
    const quiet = await commandOutputTool.execute({ job_id: 1 }, ctx);
    assert.match(quiet.content, /^#1 running .*\n\(no new output\)$/);

    const stopped = await stopCommandTool.execute({ job_id: 1 }, ctx);
    assert.match(stopped.content, /^Stopped\. #1 stopped after/);
    assert.strictEqual(jobs.get(1)?.status, 'stopped');
    assert.strictEqual(jobs.running, 0);
    // the process is really gone
    const pid = jobs.get(1)!.pid!;
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 50 && alive(); i++) {
      await new Promise(r => setTimeout(r, 100));
    }
    assert.ok(!alive(), `process ${pid} still running`);
  });

  test('a command still running at its timeout is moved to the background, not killed', async function () {
    this.timeout(30_000);
    const { jobs, ctx } = ctxWithJobs();
    const r = await runCommandTool.execute({ command: SERVER, timeout_seconds: 1 }, ctx);
    assert.match(r.content, /still running after 1s — moved to the background, not killed: job #1/);
    assert.match(r.content, /starting/);
    assert.ok(!r.isError);

    // later output arrives through command_output (waiting for it)
    const later = await commandOutputTool.execute({ job_id: 1, wait_seconds: 10 }, ctx);
    assert.match(later.content, /listening on 8000/);
    jobs.stopAll();
  });

  test('a job that ends on its own reports its exit code; unknown ids list the jobs', async function () {
    this.timeout(30_000);
    const { jobs, ctx } = ctxWithJobs();
    await runCommandTool.execute(
      { command: `node -e "setTimeout(() => { console.log('done'); process.exit(3) }, 1500)"`, timeout_seconds: 1 },
      ctx
    );
    const out = await commandOutputTool.execute({ job_id: 1, wait_seconds: 10 }, ctx);
    assert.match(out.content, /done/);
    for (let i = 0; i < 50 && jobs.get(1)?.status === 'running'; i++) {
      await new Promise(r => setTimeout(r, 100));
    }
    assert.match(describeJob(jobs.get(1)!), /^#1 exited \(code 3\) after/);
    await assert.rejects(commandOutputTool.execute({ job_id: 9 }, ctx), /There is no background job #9\. Jobs: #1 \(exited\)/);
  });

  test('deleting a chat stops its jobs only', () => {
    const jobs = new BackgroundJobs();
    const fake = (pid: number) => ({ pid, exitCode: null, signalCode: null, once() {} }) as never;
    jobs.adopt(fake(1_000_001), new OutputLog(), { command: 'a', cwd: '.', shell: 'bash', sessionId: 's1' }, 0);
    jobs.adopt(fake(1_000_002), new OutputLog(), { command: 'b', cwd: '.', shell: 'bash', sessionId: 's2' }, 0);
    jobs.stopSession('s1');
    assert.deepStrictEqual(
      jobs.list().map(j => [j.command, j.status]),
      [
        ['a', 'stopped'],
        ['b', 'running'],
      ]
    );
    jobs.clearEnded();
    assert.strictEqual(jobs.list().length, 1);
  });

  test('the agent is told to use background for servers', () => {
    const prompt = buildSystemPrompt({
      env: { os: 'test' },
      mode: 'agent',
      hasTools: true,
      toolNames: ['run_command'],
      editorBudgetChars: 1000,
    });
    assert.match(prompt, /use run_command with background: true; don't use `&` or `nohup`/);
    assert.match(runCommandTool.description, /set background: true/);
  });
});

suite('core: replies with nothing to show', () => {
  const msg = (parts: object[]) => ({ id: newId('m'), role: 'assistant' as const, createdAt: 0, parts: parts as never });
  test('empty and thinking-only replies are recognised', () => {
    assert.strictEqual(replyProblem(msg([])), 'an empty reply');
    assert.strictEqual(replyProblem(msg([{ type: 'text', text: '  ' }])), 'an empty reply');
    assert.strictEqual(
      replyProblem(msg([{ type: 'thinking', text: 'the answer…' }])),
      'a reply with only thinking (no answer, no tool call)'
    );
    assert.strictEqual(
      replyProblem(
        msg([
          { type: 'thinking', text: 'x' },
          { type: 'text', text: 'hi' },
        ])
      ),
      undefined
    );
    assert.strictEqual(replyProblem(msg([{ type: 'tool_call', id: 'c', name: 'grep', args: {} }])), undefined);
  });
});
