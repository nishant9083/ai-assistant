import { memo, useState } from 'react';
import type { ToolCallPart, ToolResultPart } from '../../../src/core/protocol/messages';
import type { ToolRun } from '../state';

const ICONS: Record<string, string> = {
  read_file: 'file',
  list_dir: 'folder-opened',
  glob: 'files',
  grep: 'search',
  get_diagnostics: 'warning',
  todo_write: 'checklist',
};

export interface TodoItem {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export function TodoList({ todos }: { todos: TodoItem[] }) {
  return (
    <ul className="todo-list">
      {todos.map((t, i) => (
        <li key={i} className={`todo ${t.status}`}>
          <span
            className={`codicon ${
              t.status === 'completed' ? 'codicon-pass-filled' : t.status === 'in_progress' ? 'codicon-circle-large-filled' : 'codicon-circle-large'
            }`}
          />
          <span>{t.content}</span>
        </li>
      ))}
    </ul>
  );
}

export function todosOf(call: ToolCallPart): TodoItem[] | undefined {
  const t = (call.args as { todos?: unknown }).todos;
  return Array.isArray(t) ? (t as TodoItem[]).filter(x => x && typeof x.content === 'string') : undefined;
}

function formatDuration(ms?: number): string {
  if (ms === undefined) {
    return '';
  }
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

export const ToolCard = memo(function ToolCard({
  call,
  result,
  run,
  interrupted,
}: {
  call: ToolCallPart;
  result?: ToolResultPart;
  run?: ToolRun;
  /** turn ended without a result for this call */
  interrupted: boolean;
}) {
  const [open, setOpen] = useState(false);
  const res = result ?? run?.result;
  const status = res ? (res.isError ? 'error' : 'done') : run?.status === 'running' ? 'running' : interrupted ? 'skipped' : 'pending';
  const summary = res?.summary ?? run?.summary ?? call.name;

  if (call.name === 'todo_write' && status !== 'error') {
    const todos = todosOf(call);
    if (todos) {
      return (
        <div className="tool-card todo-card">
          <div className="tool-head static">
            <span className="codicon codicon-checklist" />
            <span className="tool-summary">Tasks</span>
          </div>
          <TodoList todos={todos} />
        </div>
      );
    }
  }

  const icon =
    status === 'running' || status === 'pending'
      ? 'codicon-loading codicon-modifier-spin'
      : status === 'error'
        ? 'codicon-error'
        : `codicon-${ICONS[call.name] ?? 'tools'}`;

  return (
    <div className={`tool-card ${status}`}>
      <button className="tool-head" onClick={() => setOpen(o => !o)} disabled={!res} title={res ? 'Show details' : undefined}>
        <span className={`codicon ${icon}`} />
        <span className="tool-summary">{summary}</span>
        {status === 'skipped' && <span className="muted">not run</span>}
        {res?.durationMs !== undefined && <span className="muted tool-time">{formatDuration(res.durationMs)}</span>}
        {res && <span className={`codicon codicon-chevron-${open ? 'up' : 'down'}`} />}
      </button>
      {open && res && (
        <div className="tool-body">
          {Object.keys(call.args).length > 0 && <pre className="tool-args">{JSON.stringify(call.args, null, 2)}</pre>}
          <pre className="tool-output">{res.content.length > 20000 ? res.content.slice(0, 20000) + '\n…' : res.content}</pre>
        </div>
      )}
    </div>
  );
});
