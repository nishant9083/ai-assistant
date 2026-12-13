import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Agent } from '../../core/agent/agent';
import type { AgentEvent } from '../../core/agent/events';
import { buildSystemPrompt } from '../../core/agent/systemPrompt';
import { CapabilityService } from '../../core/capabilities/capabilityService';
import type { CheckpointStore } from '../../core/checkpoints/checkpointStore';
import { CoreConfig, DEFAULT_CONFIG } from '../../core/config/types';
import type { Host } from '../../core/host';
import { ApprovalBroker } from '../../core/permissions/approvalBroker';
import { PermissionService } from '../../core/permissions/permissionService';
import type { Message } from '../../core/protocol/messages';
import type { ChatChunk, LLMProvider, ModelCapabilities } from '../../core/providers/types';
import { pruneScratch, removeScratch, scratchDirFor } from '../../core/sessions/scratch';
import { editFileTool, writeFileTool } from '../../core/tools/builtin/editTools';
import { globTool, listDirTool, readFileTool } from '../../core/tools/builtin/fileTools';
import { grepTool } from '../../core/tools/builtin/grep';
import { runCommandTool } from '../../core/tools/builtin/runCommand';
import { displayPath, PathError, resolveToolPath } from '../../core/tools/fsutil';
import { ToolRegistry } from '../../core/tools/registry';
import type { Tool, ToolContext } from '../../core/tools/types';
import { createWorkspaceFs } from '../../core/tools/workspaceFs';
import { call, user } from './agent.test';
import { ctxFor, makeWorkspace } from './tools.test';

const tmp = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function scratchCtx(): { ctx: ToolContext; root: string; scratch: string } {
  const root = makeWorkspace();
  const scratch = path.join(tmp('cp-storage-'), 'scratch', 's1');
  const base = ctxFor(root);
  return { root, scratch, ctx: { ...base, scratchDir: scratch, fs: createWorkspaceFs(base.host, scratch) } };
}

suite('core: scratch folder paths', () => {
  const root = path.resolve(os.tmpdir(), 'ws');
  const scratch = path.resolve(os.tmpdir(), 'store', 'scratch', 's1');

  test('the $CODEPILOT_SCRATCH prefix (any shell spelling) and absolute paths reach the scratch folder', () => {
    for (const p of [
      '$CODEPILOT_SCRATCH/a/b.txt',
      '${CODEPILOT_SCRATCH}/a/b.txt',
      '%CODEPILOT_SCRATCH%\\a\\b.txt',
      '$env:CODEPILOT_SCRATCH/a/b.txt',
    ]) {
      assert.deepStrictEqual(resolveToolPath(root, scratch, p), { abs: path.join(scratch, 'a', 'b.txt'), scratch: true }, p);
    }
    assert.deepStrictEqual(resolveToolPath(root, scratch, '$CODEPILOT_SCRATCH'), { abs: scratch, scratch: true });
    const absolute = path.join(scratch, 'x.py');
    assert.deepStrictEqual(resolveToolPath(root, scratch, absolute), { abs: absolute, scratch: true });
    assert.deepStrictEqual(resolveToolPath(root, scratch, absolute.replace(/\\/g, '/')), { abs: absolute, scratch: true });
  });

  test('relative paths stay in the workspace; escapes are refused', () => {
    assert.deepStrictEqual(resolveToolPath(root, scratch, 'src/a.ts'), { abs: path.join(root, 'src', 'a.ts'), scratch: false });
    // $CODEPILOT_WORKSPACE (what commands see) means the workspace root
    assert.deepStrictEqual(resolveToolPath(root, scratch, '$CODEPILOT_WORKSPACE/src'), { abs: path.join(root, 'src'), scratch: false });
    assert.deepStrictEqual(resolveToolPath(root, scratch, '$CODEPILOT_WORKSPACE'), { abs: root, scratch: false });
    assert.throws(() => resolveToolPath(root, scratch, '$CODEPILOT_SCRATCH/../other'), /leaves the scratch folder/);
    assert.throws(() => resolveToolPath(root, scratch, path.resolve(os.tmpdir(), 'elsewhere')), /outside the workspace.*CODEPILOT_SCRATCH/);
    // without a scratch folder the prefix is an error, not a folder named "$CODEPILOT_SCRATCH" in the project
    assert.throws(() => resolveToolPath(root, undefined, '$CODEPILOT_SCRATCH/x'), PathError);
    // scratch works even without a workspace
    assert.strictEqual(resolveToolPath(undefined, scratch, '$CODEPILOT_SCRATCH/x').scratch, true);
  });

  test('paths are shown relative to the workspace or as $CODEPILOT_SCRATCH/…', () => {
    assert.strictEqual(displayPath(root, scratch, path.join(scratch, 'n', 'notes.md')), '$CODEPILOT_SCRATCH/n/notes.md');
    assert.strictEqual(displayPath(root, scratch, scratch), '$CODEPILOT_SCRATCH');
    assert.strictEqual(displayPath(root, scratch, path.join(root, 'src', 'a.ts')), 'src/a.ts');
  });
});

suite('core: tools in the scratch folder', () => {
  test('write, edit, read, list, find and search files there', async () => {
    const { ctx, scratch, root } = scratchCtx();
    const w = await writeFileTool.execute({ path: '$CODEPILOT_SCRATCH/tmp/check.py', content: 'print("hello scratch")\n' }, ctx);
    assert.match(w.content, /Created \$CODEPILOT_SCRATCH\/tmp\/check\.py/);
    assert.ok(fs.existsSync(path.join(scratch, 'tmp', 'check.py')));
    assert.ok(!fs.existsSync(path.join(root, 'tmp')), 'nothing written to the workspace');

    await editFileTool.execute({ path: '$CODEPILOT_SCRATCH/tmp/check.py', old_string: 'hello', new_string: 'bye' }, ctx);
    const r = await readFileTool.execute({ path: '$CODEPILOT_SCRATCH/tmp/check.py' }, ctx);
    assert.match(r.content, /^\$CODEPILOT_SCRATCH\/tmp\/check\.py \(2 lines\)\n1\tprint\("bye scratch"\)/);

    const l = await listDirTool.execute({ path: '$CODEPILOT_SCRATCH' }, ctx);
    assert.strictEqual(l.content, '$CODEPILOT_SCRATCH/\n  tmp/\n  tmp/check.py');
    const g = await globTool.execute({ pattern: '*.py', path: '$CODEPILOT_SCRATCH' }, ctx);
    assert.match(g.content, /1 file\(s\)\n\$CODEPILOT_SCRATCH\/tmp\/check\.py/);
    const s = await grepTool.execute(
      { pattern: 'bye', path: '$CODEPILOT_SCRATCH' },
      { ...ctx, host: { ...ctx.host, ripgrepPath: undefined } }
    );
    assert.match(s.content, /^\$CODEPILOT_SCRATCH\/tmp\/check\.py:1: print\("bye scratch"\)/);
  });

  test('list_dir on an unused scratch folder says it is empty', async () => {
    const { ctx } = scratchCtx();
    await assert.rejects(listDirTool.execute({ path: '$CODEPILOT_SCRATCH' }, ctx), /scratch folder is empty/);
  });

  test('run_command explains a missing working directory instead of failing to spawn the shell', async () => {
    const { ctx } = scratchCtx();
    await assert.rejects(
      runCommandTool.execute({ command: 'echo hi', cwd: 'no/such/dir' }, ctx),
      /Working directory "no\/such\/dir" does not exist/
    );
  });

  test('run_command gets CODEPILOT_SCRATCH and can run in the folder', async function () {
    this.timeout(20000);
    const { ctx, scratch } = scratchCtx();
    const r = await runCommandTool.execute(
      {
        command: 'node -e "console.log(JSON.stringify([process.env.CODEPILOT_SCRATCH, process.cwd(), process.env.CODEPILOT_WORKSPACE]))"',
        cwd: '$CODEPILOT_SCRATCH',
      },
      ctx
    );
    assert.ok(!r.isError, r.content);
    const [scratchEnv, cwd, workspaceEnv] = JSON.parse(r.content.slice(r.content.lastIndexOf('\n') + 1)) as [string, string, string];
    assert.strictEqual(fs.realpathSync(scratchEnv), fs.realpathSync(scratch));
    assert.strictEqual(fs.realpathSync(cwd), fs.realpathSync(scratch));
    assert.strictEqual(fs.realpathSync(workspaceEnv), fs.realpathSync(ctx.workspaceRoot!));
    assert.match(r.content, /cwd \$CODEPILOT_SCRATCH, shell /);
    assert.strictEqual(r.meta?.cwd, '$CODEPILOT_SCRATCH');
  });
});

suite('core: scratch permissions and cleanup', () => {
  test('Manual mode: scratch reads and writes need no approval, deny rules still apply', async () => {
    const storage = tmp('cp-storage-');
    const root = makeWorkspace();
    const host: Host = {
      name: 'cli',
      log: { info() {}, warn() {}, error() {} },
      storageDir: () => storage,
      workspaceRoot: () => root,
      workspaceId: () => 'w',
      environment: async () => ({ os: 'test' }),
    };
    let cfg: CoreConfig = { ...DEFAULT_CONFIG, permissions: { ...DEFAULT_CONFIG.permissions, mode: 'manual', autoAllowReads: false } };
    const perms = new PermissionService({ config: () => cfg, host });
    const signal = new AbortController().signal;
    const check = (tool: Tool<never>, args: Record<string, unknown>) => perms.check(tool, args, 's1', signal);
    const write = writeFileTool as unknown as Tool<never>;

    assert.strictEqual((await check(write, { path: '$CODEPILOT_SCRATCH/a.txt', content: '' })).decision, 'allow');
    assert.strictEqual((await check(write, { path: path.join(scratchDirFor(storage, 's1'), '.env'), content: '' })).decision, 'allow');
    assert.strictEqual((await check(readFileTool as unknown as Tool<never>, { path: '$CODEPILOT_SCRATCH/a.txt' })).decision, 'allow');
    assert.strictEqual((await check(write, { path: 'src/a.txt', content: '' })).decision, 'ask');
    // another chat's scratch folder is not this chat's
    assert.strictEqual((await check(write, { path: path.join(scratchDirFor(storage, 'other'), 'a.txt'), content: '' })).decision, 'ask');

    cfg = { ...cfg, permissions: { ...cfg.permissions, deny: ['write_file(**/*.sh)'] } };
    assert.strictEqual((await check(write, { path: '$CODEPILOT_SCRATCH/run.sh', content: '' })).decision, 'deny');
  });

  test('scratch folders are removed with their chat; startup cleanup spares recent folders', async () => {
    const storage = tmp('cp-storage-');
    for (const id of ['keep', 'old', 'young']) {
      fs.mkdirSync(scratchDirFor(storage, id), { recursive: true });
      fs.writeFileSync(path.join(scratchDirFor(storage, id), 'f.txt'), id);
    }
    const old = new Date(Date.now() - 3 * 24 * 3600 * 1000);
    fs.utimesSync(scratchDirFor(storage, 'old'), old, old);
    assert.strictEqual(await pruneScratch(storage, ['keep']), 1);
    assert.ok(fs.existsSync(scratchDirFor(storage, 'keep')));
    assert.ok(fs.existsSync(scratchDirFor(storage, 'young')));
    assert.ok(!fs.existsSync(scratchDirFor(storage, 'old')));
    await removeScratch(storage, 'keep');
    assert.ok(!fs.existsSync(scratchDirFor(storage, 'keep')));
    assert.strictEqual(await pruneScratch(path.join(storage, 'missing'), []), 0);
  });

  test('the prompt explains the scratch folder only when the agent can write or run commands', () => {
    const base = {
      env: { os: 'test', workspaceRoot: 'D:\\proj' },
      hasTools: true,
      editorBudgetChars: 0,
      scratchDir: 'C:\\store\\scratch\\s1',
    };
    const agent = buildSystemPrompt({ ...base, mode: 'agent', toolNames: ['read_file', 'write_file', 'run_command'] });
    assert.match(agent, /## Scratch folder\nYou have a private scratch folder for this chat: C:\/store\/scratch\/s1\./);
    assert.match(agent, /environment variable CODEPILOT_SCRATCH/);
    assert.match(
      agent,
      /refer to project files by full path, e.g. D:\/proj\/data\.csv, or through the environment variable CODEPILOT_WORKSPACE/
    );
    assert.doesNotMatch(buildSystemPrompt({ ...base, mode: 'plan', toolNames: ['read_file', 'grep'] }), /Scratch folder/);
  });
});

// ------------------------------------------------------------------ agent end to end

const caps: ModelCapabilities = {
  completion: true,
  tools: true,
  vision: false,
  thinking: false,
  insert: false,
  embedding: false,
  remote: false,
  contextLength: 32768,
  source: 'reported',
};

suite('core: agent and the scratch folder', () => {
  test('in Manual mode the agent writes scratch files without asking and without a checkpoint', async () => {
    const storage = tmp('cp-storage-');
    const root = makeWorkspace();
    const script: ChatChunk[][] = [[call('write_file', { path: '$CODEPILOT_SCRATCH/notes.md', content: '# plan\n' })]];
    const provider: LLMProvider = {
      id: 'fake',
      displayName: 'Fake',
      listModels: async () => [{ id: 'm', provider: 'fake', capabilities: caps }],
      getCapabilities: async () => caps,
      async *chat() {
        for (const c of script.shift() ?? [{ type: 'text', text: 'done' }]) {
          yield c;
        }
        yield { type: 'done' };
      },
    };
    const cfg: CoreConfig = { ...DEFAULT_CONFIG, permissions: { ...DEFAULT_CONFIG.permissions, mode: 'manual' } };
    const host: Host = {
      name: 'cli',
      log: { info() {}, warn() {}, error() {} },
      storageDir: () => storage,
      workspaceRoot: () => root,
      workspaceId: () => 'w',
      environment: async () => ({ os: 'test' }),
    };
    const saved: Map<string, string | null>[] = [];
    const checkpoints = {
      save: async (_s: string, _t: string, _r: string | undefined, o: Map<string, string | null>) => (saved.push(o), []),
    };
    const tools = new ToolRegistry();
    tools.register(writeFileTool as unknown as Tool<never>);
    const agent = new Agent({
      provider: () => provider,
      capabilities: new CapabilityService(
        () => provider,
        () => cfg
      ),
      config: () => cfg,
      host,
      tools,
      permissions: new PermissionService({ config: () => cfg, host }),
      approvals: new ApprovalBroker(),
      checkpoints: checkpoints as unknown as CheckpointStore,
    });
    const events: AgentEvent[] = [];
    for await (const ev of agent.runTurn([user('plan it')] as Message[], {
      model: 'm',
      mode: 'agent',
      signal: new AbortController().signal,
      sessionId: 's9',
    })) {
      events.push(ev);
    }
    assert.ok(!events.some(e => e.type === 'approval_request'), 'no approval asked');
    assert.strictEqual(fs.readFileSync(path.join(scratchDirFor(storage, 's9'), 'notes.md'), 'utf8'), '# plan\n');
    assert.strictEqual(saved.length, 0, 'no checkpoint for scratch files');
  });
});
