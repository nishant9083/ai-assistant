import { Fragment, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { Message, ToolCallPart, ToolResultPart } from '../../src/core/protocol/messages';
import type { ApprovalRequest, CheckpointInfo } from '../../src/core/protocol/permissions';
import type { QuestionRequest } from '../../src/core/protocol/questions';
import { BotIcon } from './components/BotIcon';
import { Composer } from './components/Composer';
import { Markdown } from './components/Markdown';
import { HistoryPanel } from './components/HistoryPanel';
import { McpPanel } from './components/McpPanel';
import { MessageView, ToolContext } from './components/MessageView';
import { MODE_INFO } from './components/ModeSelector';
import { ModelSetup, PullBanner } from './components/Onboarding';
import { TodoItem, TodoList, todosOf } from './components/ToolCard';
import { initialState, reducer, UiState } from './state';
import { onMessage, post } from './vscode';

function ConnectionBanner({ state }: { state: UiState }) {
  const c = state.connection;
  if (c.status !== 'error') {
    return null;
  }
  return (
    <div className="banner error">
      <span className="codicon codicon-plug" />
      <div className="banner-body">
        <strong>Cannot reach {c.provider}</strong>
        <div className="muted">{c.error}</div>
        <div className="muted">
          {c.provider === 'Ollama' ? (
            <>
              Make sure Ollama is installed and running (start the Ollama app, or run <code>ollama serve</code>), or change the server URL
              in settings.{' '}
              <button className="link-btn" onClick={() => post({ type: 'open_external', url: 'https://ollama.com/download' })}>
                Install Ollama
              </button>
            </>
          ) : (
            <>
              Make sure {c.provider} is running at <code>{c.baseUrl}</code> with its server enabled, or change the URL in settings.
            </>
          )}
        </div>
      </div>
      <div className="banner-actions">
        <button className="btn" onClick={() => post({ type: 'refresh_models' })}>
          Retry
        </button>
        <button className="btn secondary" onClick={() => post({ type: 'open_settings' })}>
          Settings
        </button>
      </div>
    </div>
  );
}

function EmptyState({ state }: { state: UiState }) {
  const model = state.models.find(m => m.id === state.currentModel);
  const modeAvail = model?.modes.find(m => m.mode === state.mode);
  return (
    <div className="empty">
      <BotIcon size={44} className="empty-logo" />
      <h2>CodePilot</h2>
      <p className="muted">
        <span className={`codicon codicon-${MODE_INFO[state.mode].icon}`} /> {MODE_INFO[state.mode].label} mode —{' '}
        {MODE_INFO[state.mode].description}
      </p>
      {state.rulesFiles.length > 0 && (
        <p className="muted rules-note" title="These instruction files are included in every request">
          <span className="codicon codicon-book" /> Using {state.rulesFiles.join(', ')}
        </p>
      )}
      <ModelSetup state={state} />
      {model && modeAvail && !modeAvail.available && (
        <p className="hint">
          <span className="codicon codicon-info" /> {modeAvail.reason}, so this chat will use Ask mode. Choose a model with the{' '}
          <span className="codicon codicon-tools" /> badge for Plan and Agent.
        </p>
      )}
      {!state.hasWorkspace && state.mode !== 'ask' && (
        <p className="hint">
          <span className="codicon codicon-folder" /> Open a folder so the agent can explore your project.
        </p>
      )}
      <ul className="tips">
        <li>Switch between Ask, Plan and Agent with the mode picker below.</li>
        <li>
          Type <kbd>@</kbd> to attach files, folders, the selection or problems; paste or drop images for vision models.
        </li>
        <li>
          Add an <code>AGENTS.md</code> to your project to give CodePilot standing instructions.
        </li>
        <li>
          Select code and press <kbd>Ctrl+Alt+L</kbd> to add it to the chat.
        </li>
      </ul>
    </div>
  );
}

function Notices({ state }: { state: UiState }) {
  if (state.notices.length === 0) {
    return null;
  }
  return (
    <>
      {state.notices.map(n => (
        <div key={n.id} className={`notice ${n.level}`}>
          <span className={`codicon codicon-${n.level === 'warning' ? 'warning' : 'info'}`} />
          <span className="notice-text">{n.message}</span>
          {n.code === 'step_limit' && !state.busy && (
            <button className="btn" onClick={() => post({ type: 'send', text: 'continue' })}>
              Continue
            </button>
          )}
        </div>
      ))}
    </>
  );
}

function SummaryDivider({ summary }: { summary: NonNullable<UiState['session']['summary']> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="summary-divider">
      <button className="summary-head" onClick={() => setOpen(o => !o)}>
        <span className="codicon codicon-fold" />
        <span>{summary.messageCount} earlier messages summarized — the model now sees the summary instead of the messages above</span>
        <span className={`codicon codicon-chevron-${open ? 'up' : 'down'}`} />
      </button>
      {open && <Markdown text={summary.text} className="summary-body" />}
    </div>
  );
}

function CheckpointBar({ cp, busy }: { cp: CheckpointInfo; busy: boolean }) {
  const n = cp.files.length;
  return (
    <div className={`checkpoint ${cp.restored ? 'restored' : ''}`}>
      <span className={`codicon codicon-${cp.restored ? 'discard' : 'files'}`} />
      <span className="checkpoint-text" title={cp.files.join('\n')}>
        {cp.restored ? 'Reverted' : 'Changed'} {n} file{n === 1 ? '' : 's'}: {cp.files.slice(0, 3).join(', ')}
        {n > 3 ? ` +${n - 3} more` : ''}
      </span>
      {!cp.restored && (
        <button
          className="link-btn"
          disabled={busy}
          onClick={() => post({ type: 'undo_turn', turnId: cp.turnId })}
          title="Restore these files to how they were before this turn"
        >
          <span className="codicon codicon-discard" /> Undo
        </button>
      )}
    </div>
  );
}

function latestTodos(messages: Message[], pending: Message | null): TodoItem[] | undefined {
  const all = pending ? [...messages, pending] : messages;
  for (let i = all.length - 1; i >= 0; i--) {
    const m = all[i];
    if (m.role === 'user') {
      // only show tasks from the current conversation stretch
      continue;
    }
    for (let j = m.parts.length - 1; j >= 0; j--) {
      const p = m.parts[j];
      if (p.type === 'tool_call' && p.name === 'todo_write') {
        return todosOf(p as ToolCallPart);
      }
    }
  }
  return undefined;
}

function TodoPanel({ todos }: { todos: TodoItem[] }) {
  const [open, setOpen] = useState(true);
  const done = todos.filter(t => t.status === 'completed').length;
  return (
    <div className="todo-panel">
      <button className="todo-panel-head" onClick={() => setOpen(o => !o)}>
        <span className="codicon codicon-checklist" />
        <span>
          Tasks {done}/{todos.length}
        </span>
        <span className="spacer" />
        <span className={`codicon codicon-chevron-${open ? 'down' : 'up'}`} />
      </button>
      {open && <TodoList todos={todos} />}
    </div>
  );
}

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const listRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  useEffect(() => {
    const off = onMessage(dispatch);
    post({ type: 'ready' });
    return off;
  }, []);

  const onScroll = () => {
    const el = listRef.current;
    if (el) {
      stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    }
  };

  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stickToBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [state.session.messages, state.pending, state.toolRuns, state.notices, state.approvals, state.questions]);

  useEffect(() => {
    stickToBottom.current = true;
  }, [state.session.id]);

  const messages = state.session.messages;
  const showEmpty = messages.length === 0 && !state.pending;

  const tools: ToolContext = useMemo(() => {
    const results = new Map<string, ToolResultPart>();
    for (const m of messages) {
      if (m.role === 'tool') {
        for (const p of m.parts) {
          if (p.type === 'tool_result') {
            results.set(p.callId, p);
          }
        }
      }
    }
    const approvals = new Map<string, ApprovalRequest>(state.approvals.map(a => [a.callId, a]));
    const questions = new Map<string, QuestionRequest>(state.questions.map(q => [q.callId, q]));
    return {
      results,
      runs: state.toolRuns,
      active: state.busy,
      approvals,
      questions,
      onEdit: (messageId: string, text: string) => dispatch({ type: 'start_edit', messageId, text }),
    };
  }, [messages, state.toolRuns, state.busy, state.approvals, state.questions]);

  const lastAssistantIdx = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant') {
        return i;
      }
    }
    return -1;
  }, [messages]);

  /** checkpoint bars, shown after the last message of the turn that made the changes */
  const checkpointsAt = useMemo(() => {
    const map = new Map<number, CheckpointInfo[]>();
    for (const cp of state.session.checkpoints ?? []) {
      const start = messages.findIndex(m => m.id === cp.userMessageId);
      if (start < 0) {
        continue;
      }
      let end = start;
      for (let i = start + 1; i < messages.length && messages[i].role !== 'user'; i++) {
        end = i;
      }
      map.set(end, [...(map.get(end) ?? []), cp]);
    }
    return map;
  }, [messages, state.session.checkpoints]);

  /** index of the last assistant message before each user message / end → shows the footer */
  const footerAt = useMemo(() => {
    const set = new Set<number>();
    let lastAssistant = -1;
    messages.forEach((m, i) => {
      if (m.role === 'assistant') {
        lastAssistant = i;
      } else if (m.role === 'user' && lastAssistant >= 0) {
        set.add(lastAssistant);
        lastAssistant = -1;
      }
    });
    if (lastAssistant >= 0 && !state.busy) {
      set.add(lastAssistant);
    }
    return set;
  }, [messages, state.busy]);

  const todos = useMemo(() => latestTodos(messages, state.pending), [messages, state.pending]);
  const showTodos = !!todos?.length && (state.busy || todos.some(t => t.status !== 'completed'));

  return (
    <div className="app">
      {state.historyOpen && (
        <HistoryPanel
          sessions={state.sessions}
          workspaceId={state.workspaceId}
          currentId={state.session.id}
          onClose={() => dispatch({ type: 'toggle_history', open: false })}
        />
      )}
      {state.mcpOpen && <McpPanel servers={state.mcpServers} onClose={() => dispatch({ type: 'toggle_mcp', open: false })} />}
      <ConnectionBanner state={state} />
      <PullBanner state={state} />
      <div className="messages" ref={listRef} onScroll={onScroll}>
        {!state.ready ? null : showEmpty ? (
          <EmptyState state={state} />
        ) : (
          <>
            {messages.map((m, i) => (
              <Fragment key={m.id}>
                <MessageView
                  message={m}
                  showThinking={state.settings.showThinking}
                  showFooter={footerAt.has(i)}
                  canRetry={i === lastAssistantIdx && !state.busy}
                  tools={tools}
                />
                {checkpointsAt.get(i)?.map(cp => (
                  <CheckpointBar key={cp.turnId} cp={cp} busy={state.busy} />
                ))}
                {state.session.summary?.upToMessageId === m.id && <SummaryDivider summary={state.session.summary} />}
              </Fragment>
            ))}
            {state.pending && (
              <MessageView message={state.pending} streaming showThinking={state.settings.showThinking} showFooter={false} tools={tools} />
            )}
            {state.busy && !state.pending && (
              <div className="msg msg-assistant streaming">
                <div className="typing">
                  <span />
                  <span />
                  <span />
                </div>
              </div>
            )}
            <Notices state={state} />
          </>
        )}
      </div>
      {showTodos && <TodoPanel todos={todos!} />}
      <Composer state={state} onCancelEdit={() => dispatch({ type: 'cancel_edit' })} />
    </div>
  );
}
