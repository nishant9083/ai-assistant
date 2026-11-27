import { KeyboardEvent, useEffect, useRef, useState } from 'react';
import type { UiState } from '../state';
import { post } from '../vscode';
import { ModeSelector } from './ModeSelector';
import { ModelPicker } from './ModelPicker';
import { PermissionSelector } from './PermissionSelector';

const PLACEHOLDER = {
  ask: 'Ask a question about your code…',
  plan: 'Describe what you want to build or change…',
  agent: 'Describe a task for the agent…',
};

function ContextMeter({ usage }: { usage: UiState['lastUsage'] }) {
  if (!usage) {
    return null;
  }
  const used = (usage.usage.promptTokens ?? 0) + (usage.usage.completionTokens ?? 0);
  const pct = Math.min(100, Math.round((used / usage.contextWindow) * 100));
  const r = 7;
  const circ = 2 * Math.PI * r;
  return (
    <span className={`context-meter ${pct > 80 ? 'warn' : ''}`} title={`Context: ${used.toLocaleString()} / ${usage.contextWindow.toLocaleString()} tokens (${pct}%)`}>
      <svg width="18" height="18" viewBox="0 0 18 18">
        <circle cx="9" cy="9" r={r} className="track" />
        <circle cx="9" cy="9" r={r} className="fill" strokeDasharray={`${(pct / 100) * circ} ${circ}`} transform="rotate(-90 9 9)" />
      </svg>
      <span>{pct}%</span>
    </span>
  );
}

export function Composer({ state }: { state: UiState }) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  const connected = state.connection.status === 'connected';

  const resize = () => {
    const el = ref.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = Math.min(el.scrollHeight, 240) + 'px';
    }
  };

  useEffect(resize, [text]);
  useEffect(() => ref.current?.focus(), [state.focusNonce]);
  useEffect(() => {
    if (!state.prefill) {
      return;
    }
    if (state.prefill.send) {
      post({ type: 'send', text: state.prefill.text });
    } else {
      setText(t => (t ? t + '\n' : '') + state.prefill!.text);
      ref.current?.focus();
    }
  }, [state.prefill?.nonce]);

  const send = () => {
    if (!text.trim() || state.busy) {
      return;
    }
    post({ type: 'send', text });
    setText('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  return (
    <div className="composer">
      <div className="composer-box">
        <textarea
          ref={ref}
          value={text}
          rows={1}
          placeholder={connected ? `${PLACEHOLDER[state.mode]}  (Enter to send, Shift+Enter for new line)` : 'Waiting for model server…'}
          onChange={e => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="composer-bar">
          <ModeSelector
            mode={state.mode}
            model={state.models.find(m => m.id === state.currentModel)}
            models={state.models}
            disabled={state.busy}
          />
          {state.mode === 'agent' && <PermissionSelector mode={state.permissionMode} />}
          <ModelPicker models={state.models} current={state.currentModel} disabled={!connected} />
          <span className="spacer" />
          <ContextMeter usage={state.lastUsage} />
          {state.busy ? (
            <button className="send-btn stop" title="Stop" onClick={() => post({ type: 'stop' })}>
              <span className="codicon codicon-debug-stop" />
            </button>
          ) : (
            <button className="send-btn" title="Send" disabled={!text.trim() || !connected} onClick={send}>
              <span className="codicon codicon-send" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
