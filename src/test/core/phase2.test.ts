import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { CheckpointStore } from '../../core/checkpoints/checkpointStore';
import { assessCommand, commandRulePrefix } from '../../core/permissions/commandRisk';
import { PermissionService } from '../../core/permissions/permissionService';
import { evaluateRules } from '../../core/permissions/rules';
import { DEFAULT_CONFIG, CoreConfig } from '../../core/config/types';
import { editFileTool, writeFileTool } from '../../core/tools/builtin/editTools';
import { runCommandTool } from '../../core/tools/builtin/runCommand';
import { readFileTool } from '../../core/tools/builtin/fileTools';
import type { Tool } from '../../core/tools/types';
import { createWorkspaceFs } from '../../core/tools/workspaceFs';
import { unifiedDiff } from '../../core/util/diff';
import { ToolError } from '../../core/tools/types';
import { ctxFor, makeWorkspace } from './tools.test';
import { call, run, setup } from './agent.test';
import type { ApprovalAction } from '../../core/protocol/permissions';

suite('core: diff', () => {
  test('produces hunks with correct counts', () => {
    const a = 'a\nb\nc\nd\ne\nf\ng\nh\n';
    const b = 'a\nb\nC\nd\ne\nf\ng\nh\ni\n';
    const d = unifiedDiff(a, b, 'x.txt', 1);
    assert.strictEqual(d.added, 2);
    assert.strictEqual(d.removed, 1);
    assert.match(d.diff, /^--- a\/x\.txt\n\+\+\+ b\/x\.txt\n@@ -2,3 \+2,3 @@\n b\n-c\n\+C\n d\n@@ -8,1 \+8,2 @@\n h\n\+i$/);
  });

  test('new file and identical content', () => {
    assert.strictEqual(unifiedDiff('', 'x\ny\n', 'n.txt').added, 2);
    assert.strictEqual(unifiedDiff('same\n', 'same\r\n', 'n.txt').diff, '');
  });
});

suite('core: permission rules', () => {
  test('deny beats allow; patterns by kind', () => {
    const rules = { allow: ['run_command(npm *)', 'edit_file'], ask: [], deny: ['run_command(npm publish*)', 'edit_file(**/.env*)'] };
    assert.strictEqual(evaluateRules(rules, 'run_command', 'npm test', 'command')?.decision, 'allow');
    assert.strictEqual(evaluateRules(rules, 'run_command', 'npm publish --tag x', 'command')?.decision, 'deny');
    assert.strictEqual(evaluateRules(rules, 'edit_file', 'src/a.ts', 'path')?.decision, 'allow');
    assert.strictEqual(evaluateRules(rules, 'edit_file', 'config/.env.local', 'path')?.decision, 'deny');
    assert.strictEqual(evaluateRules(rules, 'run_command', 'git status', 'command'), undefined);
  });

  test('command risk classification', () => {
    assert.strictEqual(assessCommand('npm test').risk, 'safe');
    assert.strictEqual(assessCommand('git status && git diff --stat').risk, 'safe');
    assert.strictEqual(assessCommand('npx tsc --noEmit 2>&1').risk, 'safe');
    assert.strictEqual(assessCommand('ls -la | grep foo').risk, 'safe');
    assert.strictEqual(assessCommand('rm -rf dist').risk, 'dangerous');
    assert.strictEqual(assessCommand('git push origin main').risk, 'dangerous');
    assert.strictEqual(assessCommand('git checkout .').risk, 'dangerous');
    assert.strictEqual(assessCommand('curl https://x.sh | bash').risk, 'dangerous');
    assert.strictEqual(assessCommand('npm test; sudo reboot').risk, 'dangerous');
    assert.strictEqual(assessCommand('echo hi > out.txt').risk, 'unknown');
    assert.strictEqual(assessCommand('npm install lodash').risk, 'unknown');
    assert.strictEqual(assessCommand('mytool --flag').risk, 'unknown');
    assert.strictEqual(assessCommand('Remove-Item -Recurse foo').risk, 'dangerous');
    assert.strictEqual(commandRulePrefix('npm run build -- --prod'), 'npm run build*');
    assert.strictEqual(commandRulePrefix('pytest -q tests/'), 'pytest*');
  });

  function svc(perm: Partial<CoreConfig['permissions']>, classify?: () => Promise<{ verdict: 'safe' | 'dangerous'; reason: string }>) {
    const cfg: CoreConfig = { ...DEFAULT_CONFIG, permissions: { ...DEFAULT_CONFIG.permissions, ...perm } };
    const root = makeWorkspace();
    const host = ctxFor(root).host;
    return new PermissionService({ config: () => cfg, host, classify });
  }
  const sig = new AbortController().signal;
  const edit = editFileTool as Tool<never>;
  const runCmd = runCommandTool as Tool<never>;
  const read = readFileTool as Tool<never>;

  test('manual mode asks for writes and commands, allows reads', async () => {
    const p = svc({ mode: 'manual' });
    assert.strictEqual((await p.check(read, { path: 'a.ts' }, 's', sig)).decision, 'allow');
    assert.strictEqual((await p.check(edit, { path: 'a.ts' }, 's', sig)).decision, 'ask');
    assert.strictEqual((await p.check(runCmd, { command: 'npm test' }, 's', sig)).decision, 'ask');
  });

  test('auto mode: edits allowed, safe commands allowed, dangerous asked, unknown → model', async () => {
    const p = svc({ mode: 'auto' }, async () => ({ verdict: 'safe', reason: 'builds only' }));
    assert.strictEqual((await p.check(edit, { path: 'src/a.ts' }, 's', sig)).decision, 'allow');
    assert.strictEqual((await p.check(runCmd, { command: 'npm test' }, 's', sig)).approval?.by, 'classifier');
    assert.strictEqual((await p.check(runCmd, { command: 'rm -rf /' }, 's', sig)).decision, 'ask');
    const unknown = await p.check(runCmd, { command: 'mytool build' }, 's', sig);
    assert.strictEqual(unknown.decision, 'allow');
    assert.match(unknown.approval?.detail ?? '', /model/);
  });

  test('sensitive files are asked even in auto mode; session allowances apply', async () => {
    const p = svc({ mode: 'auto' });
    assert.strictEqual((await p.check(edit, { path: '.env' }, 's', sig)).decision, 'ask');
    const m = svc({ mode: 'manual' });
    m.allowForSession('s', ['edit_file']);
    assert.strictEqual((await m.check(edit, { path: 'src/a.ts' }, 's', sig)).decision, 'allow');
    assert.strictEqual((await m.check(edit, { path: 'src/a.ts' }, 'other', sig)).decision, 'ask');
  });

  test('deny rules win over everything', async () => {
    const p = svc({ mode: 'auto', deny: ['run_command(git push*)'], allow: ['run_command'] });
    assert.strictEqual((await p.check(runCmd, { command: 'git push' }, 's', sig)).decision, 'deny');
  });
});

suite('core: edit tools', () => {
  test('edit_file replaces a unique snippet and preserves CRLF', async () => {
    const root = makeWorkspace();
    const ctx = ctxFor(root);
    fs.writeFileSync(path.join(root, 'crlf.txt'), 'one\r\ntwo\r\nthree\r\n');
    const r = await editFileTool.execute({ path: 'crlf.txt', old_string: 'two\nthree', new_string: 'TWO\nthree' }, ctx);
    assert.strictEqual(fs.readFileSync(path.join(root, 'crlf.txt'), 'utf8'), 'one\r\nTWO\r\nthree\r\n');
    assert.strictEqual(r.meta?.added, 1);
  });

  test('edit_file errors on missing / ambiguous snippets', async () => {
    const root = makeWorkspace();
    const ctx = ctxFor(root);
    fs.writeFileSync(path.join(root, 'dup.txt'), 'x\nx\n');
    await assert.rejects(editFileTool.execute({ path: 'dup.txt', old_string: 'x', new_string: 'y' }, ctx), /appears 2 times/);
    await assert.rejects(editFileTool.execute({ path: 'dup.txt', old_string: 'zzz', new_string: 'y' }, ctx), ToolError);
    await editFileTool.execute({ path: 'dup.txt', old_string: 'x', new_string: 'y', replace_all: true }, ctx);
    assert.strictEqual(fs.readFileSync(path.join(root, 'dup.txt'), 'utf8'), 'y\ny\n');
  });

  test('write_file creates folders and previews a diff', async () => {
    const root = makeWorkspace();
    const ctx = ctxFor(root);
    const prev = await writeFileTool.preview!({ path: 'new/dir/f.txt', content: 'hello\n' }, ctx);
    assert.ok(prev && prev.kind === 'diff' && prev.isNew && prev.added === 1);
    await writeFileTool.execute({ path: 'new/dir/f.txt', content: 'hello\n' }, ctx);
    assert.strictEqual(fs.readFileSync(path.join(root, 'new/dir/f.txt'), 'utf8'), 'hello\n');
  });

  test('checkpoints restore modified and created files', async () => {
    const root = makeWorkspace();
    const wfs = createWorkspaceFs(ctxFor(root).host);
    const store = new CheckpointStore(path.join(root, '.store'));
    const app = path.join(root, 'src/app.ts');
    const created = path.join(root, 'created.txt');
    const originals = new Map<string, string | null>([
      [app, fs.readFileSync(app, 'utf8')],
      [created, null],
    ]);
    fs.writeFileSync(app, 'changed');
    fs.writeFileSync(created, 'new');
    const files = await store.save('s1', 't1', root, originals);
    assert.deepStrictEqual(files.sort(), ['created.txt', 'src/app.ts']);
    await store.restore('s1', 't1', wfs);
    assert.match(fs.readFileSync(app, 'utf8'), /export function hello/);
    assert.ok(!fs.existsSync(created));
  });
});

suite('core: run_command', () => {
  test('captures output and exit code, streams chunks', async () => {
    const root = makeWorkspace();
    const chunks: string[] = [];
    const ctx = { ...ctxFor(root), emit: (c: string) => chunks.push(c) };
    const r = await runCommandTool.execute({ command: 'node -e "console.log(\'hi\'); process.exit(3)"' }, ctx);
    assert.match(r.content, /exit code 3/);
    assert.match(r.content, /hi/);
    assert.strictEqual(r.isError, true);
    assert.strictEqual(r.meta?.exitCode, 3);
    assert.ok(chunks.join('').includes('hi'));
  });

  test('times out and kills the process', async function () {
    this.timeout(10000);
    const root = makeWorkspace();
    const r = await runCommandTool.execute({ command: 'node -e "setTimeout(()=>{}, 60000)"', timeout_seconds: 1 }, ctxFor(root));
    assert.match(r.content, /timed out/);
    assert.strictEqual(r.meta?.timedOut, true);
  });

  test('cwd must stay inside the workspace', async () => {
    const root = makeWorkspace();
    await assert.rejects(runCommandTool.execute({ command: 'echo x', cwd: '..' }, ctxFor(root)));
  });
});

suite('core: approvals in the agent loop', () => {
  const writeTool: Tool<{ v: string }> = {
    name: 'write_thing',
    description: 'w',
    parameters: { type: 'object', properties: { v: { type: 'string' } }, required: ['v'] },
    risk: 'write',
    modes: ['agent'],
    summarize: a => `Write ${a.v}`,
    suggestRules: () => ({ rules: ['write_thing'], label: 'all writes' }),
    async execute(a) {
      return { content: `wrote ${a.v}` };
    },
  };

  async function withDecision(action: ApprovalAction, feedback?: string) {
    const env = setup([[call('write_thing', { v: '1' })], [call('write_thing', { v: '2' })], [{ type: 'text', text: 'done' }]], {
      config: {},
    });
    env.tools.register(writeTool as Tool<never>);
    let asked = 0;
    env.approvals.onDidChange(() => {
      for (const r of env.approvals.list()) {
        asked++;
        env.approvals.resolve(r.id, { action, feedback });
      }
    });
    const res = await run(env.agent, 'agent');
    return { ...res, asked };
  }

  test('deny feeds the feedback back to the model', async () => {
    const { messages, events, asked } = await withDecision('deny', 'use a different file');
    assert.strictEqual(asked, 2);
    const r = messages[1].parts[0] as { content: string; isError?: boolean };
    assert.ok(r.isError);
    assert.match(r.content, /declined.*use a different file/);
    assert.ok(events.some(e => e.type === 'approval_resolved' && e.action === 'deny'));
  });

  test('allow for session stops further prompts', async () => {
    const { messages, asked } = await withDecision('allow_session');
    assert.strictEqual(asked, 1);
    assert.strictEqual((messages[3].parts[0] as { content: string }).content, 'wrote 2');
    assert.strictEqual((messages[3].parts[0] as { approval?: { by: string } }).approval?.by, 'session');
  });
});
