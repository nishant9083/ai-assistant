import { useEffect, useLayoutEffect, useReducer, useRef } from 'react';
import { Composer } from './components/Composer';
import { HistoryPanel } from './components/HistoryPanel';
import { MessageView } from './components/MessageView';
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
          Make sure Ollama is installed and running (<code>ollama serve</code>), or change the server URL in settings.
        </div>
      </div>
      <div className="banner-actions">
        <button className="btn" onClick={() => post({ type: 'refresh_models' })}>Retry</button>
        <button className="btn secondary" onClick={() => post({ type: 'open_settings' })}>Settings</button>
      </div>
    </div>
  );
}

function EmptyState({ state }: { state: UiState }) {
  const model = state.models.find(m => m.id === state.currentModel);
  const agent = model?.modes.find(m => m.mode === 'agent');
  return (
    <div className="empty">
      <div className="empty-logo codicon codicon-hubot" />
      <h2>CodePilot</h2>
      <p className="muted">Local AI coding assistant</p>
      {state.connection.status === 'connected' && state.models.length === 0 && (
        <p className="muted">
          No chat models found. Pull one, e.g. <code>ollama pull qwen2.5-coder:7b</code>, then refresh.
        </p>
      )}
      {model && agent && !agent.available && (
        <p className="hint">
          <span className="codicon codicon-info" /> {model.id} can chat but has no tool support, so agent features will be
          unavailable with it.
        </p>
      )}
      <ul className="tips">
        <li>Ask about the open file or the current selection — it is included automatically.</li>
        <li>
          Select code and press <kbd>Ctrl+Alt+L</kbd> to add it to the chat.
        </li>
        <li>Switch models from the picker below; badges show what each model can do.</li>
      </ul>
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
  }, [state.session.messages, state.pending]);

  useEffect(() => {
    stickToBottom.current = true;
  }, [state.session.id]);

  const messages = state.session.messages;
  const showEmpty = messages.length === 0 && !state.pending;

  return (
    <div className="app">
      {state.historyOpen && (
        <HistoryPanel
          sessions={state.sessions}
          currentId={state.session.id}
          onClose={() => dispatch({ type: 'toggle_history', open: false })}
        />
      )}
      <ConnectionBanner state={state} />
      <div className="messages" ref={listRef} onScroll={onScroll}>
        {!state.ready ? null : showEmpty ? (
          <EmptyState state={state} />
        ) : (
          <>
            {messages.map(m => (
              <MessageView key={m.id} message={m} showThinking={state.settings.showThinking} />
            ))}
            {state.pending && <MessageView message={state.pending} streaming showThinking={state.settings.showThinking} />}
            {state.busy && !state.pending && (
              <div className="msg msg-assistant streaming">
                <div className="typing"><span /><span /><span /></div>
              </div>
            )}
          </>
        )}
      </div>
      <Composer state={state} />
    </div>
  );
}
