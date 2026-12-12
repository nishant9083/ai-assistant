import { memo, useEffect, useRef, useState } from 'react';
import type { ImagePart, ToolCallPart, ToolResultPart } from '../../../src/core/protocol/messages';
import type { ApprovalRequest } from '../../../src/core/protocol/permissions';
import type { QuestionRequest } from '../../../src/core/protocol/questions';
import type { ToolRun } from '../state';
import { post } from '../vscode';
import { ApprovalCard } from './ApprovalCard';
import { DiffView } from './DiffView';
import { AnsweredQuestions, QuestionCard } from './QuestionCard';

const ICONS: Record<string, string> = {
  read_file: 'file',
  list_dir: 'folder-opened',
  glob: 'files',
  grep: 'search',
  get_diagnostics: 'warning',
  todo_write: 'checklist',
  ask_user: 'question',
  edit_file: 'edit',
  write_file: 'new-file',
  run_command: 'terminal',
  web_search: 'globe',
  web_fetch: 'link-external',
  tool_search: 'tools',
  find_symbol: 'symbol-class',
  file_outline: 'list-tree',
  go_to_definition: 'go-to-file',
  find_references: 'references',
  call_hierarchy: 'call-incoming',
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
              t.status === 'completed'
                ? 'codicon-pass-filled'
                : t.status === 'in_progress'
                  ? 'codicon-circle-large-filled'
                  : 'codicon-circle-large'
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

const APPROVAL_LABEL: Record<string, string> = {
  rule: 'allowed by rule',
  session: 'allowed for this chat',
  classifier: 'auto-approved',
  user: 'approved',
};

function LiveOutput({ text }: { text: string }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.scrollTop = ref.current.scrollHeight;
    }
  }, [text]);
  return (
    <pre className="tool-output live" ref={ref}>
      {text}
    </pre>
  );
}

/** Images a tool returned to the model: thumbnails, click one to enlarge. */
function ToolImages({ images }: { images: ImagePart[] }) {
  const [enlarged, setEnlarged] = useState<number | undefined>();
  return (
    <div className="tool-images">
      {enlarged !== undefined && images[enlarged] ? (
        <button className="tool-image-full" onClick={() => setEnlarged(undefined)} title="Click to shrink">
          <img src={`data:${images[enlarged].mimeType};base64,${images[enlarged].data}`} alt="Image the tool returned" />
        </button>
      ) : (
        images.map((img, i) => (
          <button key={i} className="tool-image-thumb" onClick={() => setEnlarged(i)} title="Seen by the model — click to enlarge">
            <img src={`data:${img.mimeType};base64,${img.data}`} alt="Image the tool returned" />
          </button>
        ))
      )}
    </div>
  );
}

export const ToolCard = memo(function ToolCard({
  call,
  result,
  run,
  approval,
  question,
  interrupted,
}: {
  call: ToolCallPart;
  result?: ToolResultPart;
  run?: ToolRun;
  approval?: ApprovalRequest;
  /** pending ask_user questions for this call */
  question?: QuestionRequest;
  /** turn ended without a result for this call */
  interrupted: boolean;
}) {
  const res = result ?? run?.result;
  const isCommand = call.name === 'run_command';
  const isEdit = call.name === 'edit_file' || call.name === 'write_file';
  const [open, setOpen] = useState(false);
  const status = approval
    ? 'awaiting'
    : res
      ? res.isError
        ? 'error'
        : 'done'
      : run?.status === 'running'
        ? 'running'
        : interrupted
          ? 'skipped'
          : 'pending';
  const summary = res?.summary ?? run?.summary ?? call.name;

  if (call.name === 'ask_user' && (question || (res && !res.isError))) {
    return (
      <div className={`tool-card question-card ${question ? 'awaiting' : 'done'}`}>
        <div className="tool-head static">
          <span className="codicon codicon-question" />
          <span className="tool-summary">{question ? 'Waiting for your answer' : summary}</span>
        </div>
        {question ? (
          <QuestionCard request={question} />
        ) : (
          <AnsweredQuestions answers={res?.meta?.answers} dismissed={res?.meta?.dismissed} />
        )}
      </div>
    );
  }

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
      : status === 'awaiting'
        ? 'codicon-shield'
        : status === 'error'
          ? 'codicon-error'
          : `codicon-${ICONS[call.name] ?? 'tools'}`;

  const liveOutput = isCommand && status === 'running' && run?.output;
  const diff = res?.meta?.diff;
  // file edits show their diff by default; other results stay collapsed
  const expanded = open || (isEdit && !!diff && !res?.isError) || !!liveOutput;
  const canToggle = !!res && !approval;
  const by = res?.approval?.by;

  return (
    <div className={`tool-card ${status}`}>
      <button className="tool-head" onClick={() => setOpen(o => !o)} disabled={!canToggle} title={canToggle ? 'Show details' : undefined}>
        <span className={`codicon ${icon}`} />
        <span className="tool-summary">{summary}</span>
        {res?.meta?.added !== undefined && (
          <span className="diff-stat">
            <span className="add">+{res.meta.added}</span> <span className="del">-{res.meta.removed}</span>
          </span>
        )}
        {isCommand && (res?.meta?.shell || typeof call.args.shell === 'string') && (
          <span className="muted tool-shell" title={res?.meta?.shellPath ?? 'Shell'}>
            <span className="codicon codicon-terminal" />
            {res?.meta?.shell ?? String(call.args.shell)}
          </span>
        )}
        {isCommand && res?.meta?.job !== undefined && (
          <span className="exit job" title="Still running in the background — /jobs to see or stop it">
            background #{res.meta.job}
          </span>
        )}
        {isCommand && res?.meta && res.meta.exitCode !== undefined && !res.meta.timedOut && (
          <span className={`exit ${res.meta.exitCode === 0 ? 'ok' : 'bad'}`}>exit {res.meta.exitCode ?? '?'}</span>
        )}
        {status === 'skipped' && <span className="muted">not run</span>}
        {status === 'awaiting' && <span className="muted">needs approval</span>}
        {by && by !== 'mode' && APPROVAL_LABEL[by] && (
          <span className="muted approval-by" title={res?.approval?.detail}>
            {APPROVAL_LABEL[by]}
          </span>
        )}
        {res?.durationMs !== undefined && <span className="muted tool-time">{formatDuration(res.durationMs)}</span>}
        {canToggle && <span className={`codicon codicon-chevron-${expanded ? 'up' : 'down'}`} />}
      </button>

      {approval && <ApprovalCard request={approval} />}

      {liveOutput && <LiveOutput text={run!.output!} />}

      {res?.images && res.images.length > 0 && <ToolImages images={res.images} />}

      {expanded && res && !liveOutput && (
        <div className="tool-body">
          {isEdit && diff ? (
            <>
              <DiffView diff={diff} />
              {res.meta?.path && (
                <div className="tool-actions">
                  <button className="link-btn" onClick={() => post({ type: 'open_file', path: res.meta!.path! })}>
                    Open file
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              {!isCommand && Object.keys(call.args).length > 0 && <pre className="tool-args">{JSON.stringify(call.args, null, 2)}</pre>}
              <pre className="tool-output">{res.content.length > 20000 ? res.content.slice(0, 20000) + '\n…' : res.content}</pre>
              {isCommand && res.meta?.command && (
                <div className="tool-actions">
                  <button
                    className="link-btn"
                    onClick={() =>
                      post({ type: 'open_terminal', command: res.meta!.command!, cwd: res.meta!.cwd, shellPath: res.meta!.shellPath })
                    }
                  >
                    Open in terminal{res.meta.shell ? ` (${res.meta.shell})` : ''}
                  </button>
                  {res.meta.envs && <span className="muted">Active: {res.meta.envs}</span>}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
});
