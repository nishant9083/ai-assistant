/**
 * /jobs and "CodePilot: Show Background Jobs": see the commands running in the background,
 * look at their output, stop them.
 */
import * as vscode from 'vscode';
import { BackgroundJobs, describeJob, JobInfo } from '../../core/tools/jobs';

type Item = vscode.QuickPickItem & { job?: JobInfo; action?: 'stopAll' | 'clear' };

export async function showJobs(jobs: BackgroundJobs): Promise<void> {
  const list = jobs.list().sort((a, b) => b.id - a.id);
  if (!list.length) {
    void vscode.window.showInformationMessage('CodePilot: no commands are running in the background.');
    return;
  }
  const running = list.filter(j => j.status === 'running');
  const items: Item[] = list.map(j => ({
    label: `${j.status === 'running' ? '$(sync~spin)' : j.status === 'stopped' ? '$(debug-stop)' : j.exitCode === 0 ? '$(check)' : '$(error)'} #${j.id} ${j.command}`,
    description: describeJob(j)
      .replace(/^#\d+ /, '')
      .replace(/ — .*$/, ''),
    detail: `${j.shell} · cwd ${j.cwd}${j.pid ? ` · pid ${j.pid}` : ''}`,
    job: j,
  }));
  items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
  if (running.length) {
    items.push({ label: `$(debug-stop) Stop all running (${running.length})`, action: 'stopAll' });
  }
  if (running.length < list.length) {
    items.push({ label: '$(clear-all) Clear finished jobs', action: 'clear' });
  }
  const picked = await vscode.window.showQuickPick(items, {
    title: 'CodePilot background jobs',
    placeHolder: `${running.length} running · pick a job to see its output or stop it`,
    matchOnDetail: true,
  });
  if (!picked) {
    return;
  }
  if (picked.action === 'stopAll') {
    jobs.stopAll();
    return;
  }
  if (picked.action === 'clear') {
    jobs.clearEnded();
    return;
  }
  const job = picked.job!;
  const choice = await vscode.window.showQuickPick(
    [
      { label: '$(output) Show output', id: 'output' },
      ...(jobs.get(job.id)?.status === 'running' ? [{ label: '$(debug-stop) Stop', id: 'stop' }] : []),
    ],
    { title: `#${job.id} ${job.command}` }
  );
  if (choice?.id === 'stop') {
    jobs.stop(job.id);
  } else if (choice?.id === 'output') {
    const doc = await vscode.workspace.openTextDocument({
      content: `# ${describeJob(jobs.get(job.id) ?? job)}\n# (a snapshot — run /jobs again for newer output)\n\n${jobs.output(job.id) ?? ''}`,
      language: 'log',
    });
    await vscode.window.showTextDocument(doc, { preview: true });
  }
}
