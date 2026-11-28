import { ClipboardEvent, DragEvent, KeyboardEvent, useEffect, useRef, useState } from 'react';
import type { AttachmentRef, MentionItem } from '../../../src/core/protocol/webview';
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

interface Chip {
  key: string;
  ref: AttachmentRef;
  label: string;
  title?: string;
}

const BUILTIN_ACTIONS = new Set(['compact', 'new', 'retry', 'export']);

const CHIP_ICON: Record<AttachmentRef['kind'], string> = {
  file: 'file',
  folder: 'folder',
  selection: 'selection',
  problems: 'warning',
  image: 'file-media',
};

function ContextMeter({ usage, busy }: { usage: UiState['lastUsage']; busy: boolean }) {
  if (!usage) {
    return null;
  }
  const used = (usage.usage.promptTokens ?? 0) + (usage.usage.completionTokens ?? 0);
  const pct = Math.min(100, Math.round((used / usage.contextWindow) * 100));
  const r = 7;
  const circ = 2 * Math.PI * r;
  return (
    <button
      className={`context-meter ${pct > 80 ? 'warn' : ''}`}
      disabled={busy}
      onClick={() => post({ type: 'compact' })}
      title={`Context: ${used.toLocaleString()} / ${usage.contextWindow.toLocaleString()} tokens (${pct}%)\nOlder messages are summarized automatically when it gets full.\nClick to summarize now.`}
    >
      <svg width="18" height="18" viewBox="0 0 18 18">
        <circle cx="9" cy="9" r={r} className="track" />
        <circle cx="9" cy="9" r={r} className="fill" strokeDasharray={`${(pct / 100) * circ} ${circ}`} transform="rotate(-90 9 9)" />
      </svg>
      <span>{pct}%</span>
    </button>
  );
}

let requestCounter = 0;

function fileUriToPath(uri: string): string | undefined {
  if (!uri.startsWith('file:')) {
    return undefined;
  }
  let p = decodeURIComponent(uri.replace(/^file:\/\//, ''));
  if (/^\/[a-zA-Z]:/.test(p)) {
    p = p.slice(1);
  }
  return p;
}

export function Composer({ state, onCancelEdit }: { state: UiState; onCancelEdit: () => void }) {
  const [text, setText] = useState('');
  const [chips, setChips] = useState<Chip[]>([]);
  const [popup, setPopup] = useState<{ kind: 'mention' | 'slash'; query: string; start: number } | null>(null);
  const [selected, setSelected] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const lastRequest = useRef(0);
  const ref = useRef<HTMLTextAreaElement>(null);
  const connected = state.connection.status === 'connected';
  const model = state.models.find(m => m.id === state.currentModel);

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
    // runs once per prefill request (identified by its nonce), not when other fields change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.prefill?.nonce]);
  useEffect(() => {
    if (state.editing) {
      setText(state.editing.text);
      setChips([]);
      ref.current?.focus();
    }
    // runs once per edit request (identified by its nonce)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.editing?.nonce]);

  // ------------------------------------------------------------ popups

  const removeToken = () => {
    if (!popup) {
      return;
    }
    const caret = ref.current?.selectionStart ?? text.length;
    setText(text.slice(0, popup.start) + text.slice(caret));
    setPopup(null);
  };

  const addChip = (chip: Omit<Chip, 'key'>) =>
    setChips(cs => {
      const id = 'path' in chip.ref ? `${chip.ref.kind}:${chip.ref.path}` : `${chip.ref.kind}:${chip.label}:${cs.length}`;
      return cs.some(c => c.key === id) ? cs : [...cs, { ...chip, key: id }];
    });

  const pickMention = (m: MentionItem) => {
    removeToken();
    if (m.kind === 'file' || m.kind === 'folder') {
      addChip({ ref: { kind: m.kind, path: m.path! }, label: m.label, title: m.path });
    } else {
      addChip({ ref: { kind: m.kind }, label: m.kind === 'problems' ? 'Problems' : m.label, title: m.detail });
    }
    ref.current?.focus();
  };

  const runSlash = (name: string) => {
    const cmd = state.slashCommands.find(c => c.name === name);
    setPopup(null);
    if (cmd?.source === 'mcp') {
      setText('');
      post({ type: 'run_mcp_prompt', server: cmd.server!, prompt: cmd.prompt! });
      return;
    }
    if (!BUILTIN_ACTIONS.has(name)) {
      // prompt commands (e.g. /explain, prompt files) are sent with the message
      setText(`/${name} `);
      ref.current?.focus();
      return;
    }
    setText('');
    switch (name) {
      case 'compact':
        post({ type: 'compact' });
        break;
      case 'new':
        post({ type: 'new_chat' });
        break;
      case 'retry':
        post({ type: 'retry' });
        break;
      case 'export':
        post({ type: 'export_session' });
        break;
    }
  };

  // recomputed every render: cheap, and the pick callbacks always see the current state
  const items = (() => {
    if (!popup) {
      return [];
    }
    if (popup.kind === 'slash') {
      const q = popup.query.toLowerCase();
      return state.slashCommands
        .filter(c => c.name.toLowerCase().startsWith(q) || (q.length > 1 && c.name.toLowerCase().includes(q)))
        .map(c => ({
          key: c.name,
          label: `/${c.name}`,
          detail: c.description,
          icon: c.source === 'mcp' ? 'plug' : c.source === 'prompt-file' ? 'file-text' : 'symbol-event',
          pick: () => runSlash(c.name),
        }));
    }
    const res = state.mentionResults;
    if (!res || res.requestId !== lastRequest.current) {
      return [];
    }
    return res.items.map((m: MentionItem, i) => ({
      key: `${m.kind}:${m.path ?? m.label}:${i}`,
      label: m.label,
      detail: m.detail,
      icon: m.kind === 'file' ? 'file' : m.kind === 'folder' ? 'folder' : m.kind === 'problems' ? 'warning' : 'selection',
      pick: () => pickMention(m),
    }));
  })();

  useEffect(() => setSelected(0), [items.length, popup?.kind]);

  const updatePopup = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const slash = /^\/([\w.-]*)$/.exec(before);
    if (slash && !chips.length) {
      setPopup({ kind: 'slash', query: slash[1], start: 0 });
      return;
    }
    const m = /(^|\s)@([^\s@]*)$/.exec(before);
    if (m) {
      const start = caret - m[2].length - 1;
      setPopup({ kind: 'mention', query: m[2], start });
      const id = ++requestCounter;
      lastRequest.current = id;
      post({ type: 'search_mentions', query: m[2], requestId: id });
      return;
    }
    setPopup(null);
  };

  // ------------------------------------------------------------ send

  const send = () => {
    if ((!text.trim() && chips.length === 0) || state.busy) {
      return;
    }
    const slash = /^\/(\w+)\s*$/.exec(text.trim());
    if (slash && BUILTIN_ACTIONS.has(slash[1]) && !chips.length) {
      runSlash(slash[1]);
      return;
    }
    const attachments = chips.map(c => c.ref);
    if (state.editing) {
      post({ type: 'edit_message', messageId: state.editing.messageId, text, attachments: attachments.length ? attachments : undefined });
      onCancelEdit();
    } else {
      post({ type: 'send', text, attachments });
    }
    setText('');
    setChips([]);
    setPopup(null);
  };

  const cancelEdit = () => {
    setText('');
    onCancelEdit();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (popup && items.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setSelected(s => (s + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        items[selected]?.pick();
        return;
      }
    }
    if (e.key === 'Escape') {
      if (popup) {
        setPopup(null);
      } else if (state.editing) {
        cancelEdit();
      }
      return;
    }
    if (e.key === 'Backspace' && !text && chips.length) {
      setChips(cs => cs.slice(0, -1));
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  // ------------------------------------------------------------ paste / drop

  const addImage = (file: File) => {
    if (file.size > 8 * 1024 * 1024) {
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      const data = url.slice(url.indexOf(',') + 1);
      addChip({
        ref: { kind: 'image', mimeType: file.type || 'image/png', data, name: file.name || 'image' },
        label: file.name || 'Pasted image',
      });
    };
    reader.readAsDataURL(file);
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const images = [...e.clipboardData.items].filter(i => i.type.startsWith('image/'));
    if (images.length) {
      e.preventDefault();
      images.forEach(i => {
        const f = i.getAsFile();
        if (f) {
          addImage(f);
        }
      });
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const uris = (e.dataTransfer.getData('application/vnd.code.uri-list') || e.dataTransfer.getData('text/uri-list'))
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean);
    for (const u of uris) {
      const p = fileUriToPath(u);
      if (p) {
        const name = p.split(/[\\/]/).pop() || p;
        addChip({ ref: { kind: 'file', path: p }, label: name, title: p });
      }
    }
    [...e.dataTransfer.files].filter(f => f.type.startsWith('image/')).forEach(addImage);
  };

  const hasImage = chips.some(c => c.ref.kind === 'image');
  const visionWarning = hasImage && model && !model.capabilities?.vision;

  return (
    <div className="composer">
      {state.editing && (
        <div className="editing-banner">
          <span className="codicon codicon-edit" /> Editing an earlier message — sending replaces it and everything after it.
          <button className="link-btn" onClick={cancelEdit}>
            Cancel
          </button>
        </div>
      )}
      <div
        className={`composer-box ${dragOver ? 'drag' : ''}`}
        onDragOver={e => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        {popup && items.length > 0 && (
          <div className="popup mention-popup">
            {items.map((it, i) => (
              <button
                key={it.key}
                className={`mention-item ${i === selected ? 'active' : ''}`}
                onMouseDown={e => {
                  e.preventDefault();
                  it.pick();
                }}
                onMouseEnter={() => setSelected(i)}
              >
                <span className={`codicon codicon-${it.icon}`} />
                <span className="mention-label">{it.label}</span>
                {it.detail && <span className="mention-detail">{it.detail}</span>}
              </button>
            ))}
          </div>
        )}
        {chips.length > 0 && (
          <div className="chips">
            {chips.map(c => (
              <span key={c.key} className={`chip ${c.ref.kind === 'image' && visionWarning ? 'bad' : ''}`} title={c.title ?? c.label}>
                {c.ref.kind === 'image' ? (
                  <img className="chip-thumb" src={`data:${c.ref.mimeType};base64,${c.ref.data}`} alt="" />
                ) : (
                  <span className={`codicon codicon-${CHIP_ICON[c.ref.kind]}`} />
                )}
                <span className="chip-label">{c.label}</span>
                <button className="chip-x" title="Remove" onClick={() => setChips(cs => cs.filter(x => x.key !== c.key))}>
                  <span className="codicon codicon-close" />
                </button>
              </span>
            ))}
          </div>
        )}
        {visionWarning && <div className="composer-warning">{model!.id} can't see images — choose a model with the vision badge.</div>}
        <textarea
          ref={ref}
          value={text}
          rows={1}
          placeholder={connected ? `${PLACEHOLDER[state.mode]}  (@ to attach, / for commands)` : 'Waiting for model server…'}
          onChange={e => {
            setText(e.target.value);
            updatePopup(e.target.value, e.target.selectionStart);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onBlur={() => setTimeout(() => setPopup(null), 150)}
        />
        <div className="composer-bar">
          <button
            className="icon-btn"
            title="Attach context (@)"
            onClick={() => {
              const t = text && !text.endsWith(' ') ? text + ' @' : text + '@';
              setText(t);
              ref.current?.focus();
              updatePopup(t, t.length);
            }}
          >
            <span className="codicon codicon-mention" />
          </button>
          <ModeSelector mode={state.mode} model={model} models={state.models} disabled={state.busy} />
          {state.mode === 'agent' && <PermissionSelector mode={state.permissionMode} />}
          <ModelPicker models={state.models} current={state.currentModel} disabled={!connected} />
          <span className="spacer" />
          <ContextMeter usage={state.lastUsage} busy={state.busy} />
          {state.busy ? (
            <button className="send-btn stop" title="Stop" onClick={() => post({ type: 'stop' })}>
              <span className="codicon codicon-debug-stop" />
            </button>
          ) : (
            <button className="send-btn" title="Send" disabled={(!text.trim() && !chips.length) || !connected} onClick={send}>
              <span className="codicon codicon-send" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
