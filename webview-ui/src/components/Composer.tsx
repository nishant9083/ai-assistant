import { ClipboardEvent, DragEvent, KeyboardEvent, ReactNode, useEffect, useRef, useState } from 'react';
import { findMentions, mentionToken, SPECIAL_MENTIONS } from '../../../src/core/context/mentions';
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

const BUILTIN_ACTIONS = new Set(['compact', 'new', 'retry', 'export', 'jobs']);

const CHIP_ICON: Record<AttachmentRef['kind'], string> = {
  file: 'file',
  folder: 'folder',
  selection: 'selection',
  problems: 'warning',
  image: 'file-media',
  codebase: 'database',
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

const MENTION_ICON: Record<MentionItem['kind'], string> = {
  file: 'file',
  folder: 'folder',
  selection: 'selection',
  problems: 'warning',
  codebase: 'database',
};

/** The inline token a mention picked from the @ popup becomes. */
function tokenFor(m: MentionItem): string {
  if (m.kind === 'problems' || m.kind === 'codebase') {
    return `@${m.kind}`;
  }
  if (m.kind === 'selection') {
    // "Current file" is a concrete file; "Selection" stays live (whatever is selected when sending)
    return m.label === 'Selection' || !m.detail ? '@selection' : mentionToken(m.detail);
  }
  return mentionToken(m.kind === 'folder' ? `${m.path!.replace(/\/$/, '')}/` : m.path!);
}

const isSpecial = (target: string) => (SPECIAL_MENTIONS as readonly string[]).includes(target);

/** The text with known @tokens wrapped in <mark>, for the highlight layer behind the textarea. */
function highlight(text: string, known: Set<string>): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of findMentions(text)) {
    if (!known.has(m.raw) && !isSpecial(m.target)) {
      continue;
    }
    out.push(text.slice(at, m.start), <mark key={m.start}>{m.raw}</mark>);
    at = m.end;
  }
  // a trailing newline needs a character after it, or the layer is one line shorter than the textarea
  out.push(text.slice(at) + '​');
  return out;
}

interface MenuItem {
  key: string;
  label: string;
  detail?: string;
  icon: string;
  pick: () => void;
}

/** The + menu: upload from the computer, or search workspace files / folders / selection / problems. */
function AttachMenu({
  results,
  onSearch,
  onPick,
  onUpload,
  onClose,
}: {
  results: MentionItem[];
  onSearch: (q: string) => void;
  onPick: (m: MentionItem) => void;
  onUpload: () => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => onSearch(''), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onClose();
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [onClose]);
  const items: MenuItem[] = [
    { key: 'upload', label: 'Upload from computer…', detail: 'any file: PDF, image, text…', icon: 'cloud-upload', pick: onUpload },
    ...results.map((m, i) => ({
      key: `${m.kind}:${m.path ?? m.label}:${i}`,
      label: m.label,
      detail: m.detail,
      icon: MENTION_ICON[m.kind],
      pick: () => onPick(m),
    })),
  ];
  useEffect(() => setSel(0), [results]);
  return (
    <div className="popup attach-menu" ref={box}>
      <input
        autoFocus
        className="attach-search"
        placeholder="Search files and folders to attach"
        value={q}
        onChange={e => {
          setQ(e.target.value);
          onSearch(e.target.value);
        }}
        onKeyDown={e => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setSel(s => (s + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            items[sel]?.pick();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
      />
      <div className="attach-items">
        {items.map((it, i) => (
          <button
            key={it.key}
            className={`mention-item ${i === sel ? 'active' : ''} ${it.key === 'upload' ? 'upload' : ''}`}
            onMouseDown={e => {
              e.preventDefault();
              it.pick();
            }}
            onMouseEnter={() => setSel(i)}
          >
            <span className={`codicon codicon-${it.icon}`} />
            <span className="mention-label">{it.label}</span>
            {it.detail && <span className="mention-detail">{it.detail}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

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
  const [menuOpen, setMenuOpen] = useState(false);
  /** tokens inserted from the @ popup (highlighted, deleted as a whole) */
  const [known, setKnown] = useState<Set<string>>(new Set());
  const lastRequest = useRef(0);
  const ref = useRef<HTMLTextAreaElement>(null);
  const layer = useRef<HTMLDivElement>(null);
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
      // references in the edited message were real ones: keep them highlighted
      setKnown(new Set(findMentions(state.editing.text).map(m => m.raw)));
      setChips([]);
      ref.current?.focus();
    }
    // runs once per edit request (identified by its nonce)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.editing?.nonce]);
  useEffect(() => {
    for (const f of state.picked?.files ?? []) {
      addChip({ ref: f.ref, label: f.label, title: f.title });
    }
    // runs once per pick (identified by its nonce)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.picked?.nonce]);

  // ------------------------------------------------------------ popups

  function addChip(chip: Omit<Chip, 'key'>) {
    setChips(cs => {
      const id = 'path' in chip.ref ? `${chip.ref.kind}:${chip.ref.path}` : `${chip.ref.kind}:${chip.label}:${cs.length}`;
      return cs.some(c => c.key === id) ? cs : [...cs, { ...chip, key: id }];
    });
  }

  /** From the + menu: an attachment chip. */
  const chipFor = (m: MentionItem) => {
    if (m.kind === 'codebase') {
      // searches with the message text, so it lives in the text: put the token in front
      const next = text.includes('@codebase') ? text : `@codebase ${text}`;
      setText(next);
      setKnown(k => new Set(k).add('@codebase'));
    } else if (m.kind === 'file' || m.kind === 'folder') {
      addChip({ ref: { kind: m.kind, path: m.path! }, label: m.label, title: m.path });
    } else {
      addChip({ ref: { kind: m.kind }, label: m.kind === 'problems' ? 'Problems' : m.label, title: m.detail });
    }
    setMenuOpen(false);
    ref.current?.focus();
  };

  /** From the @ popup: an inline token replacing the typed "@query". */
  const pickMention = (m: MentionItem) => {
    if (!popup) {
      return;
    }
    const token = tokenFor(m);
    const caret = ref.current?.selectionStart ?? text.length;
    const after = text.slice(caret);
    const insert = token + (after.startsWith(' ') ? '' : ' ');
    const next = text.slice(0, popup.start) + insert + after;
    setText(next);
    setKnown(k => new Set(k).add(token));
    setPopup(null);
    const pos = popup.start + insert.length;
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(pos, pos);
    });
  };

  const searchMentions = (query: string) => {
    const id = ++requestCounter;
    lastRequest.current = id;
    post({ type: 'search_mentions', query, requestId: id });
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
      case 'jobs':
        post({ type: 'show_jobs' });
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
          icon: { mcp: 'plug', 'prompt-file': 'file-text', skill: 'lightbulb', agent: 'hubot', builtin: 'symbol-event' }[c.source],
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
      icon: MENTION_ICON[m.kind],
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
    const m = /(^|[\s([{'])@([^\s@"]*)$/.exec(before);
    if (m && !known.has(`@${m[2]}`)) {
      const start = caret - m[2].length - 1;
      setPopup({ kind: 'mention', query: m[2], start });
      searchMentions(m[2]);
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
    setKnown(new Set());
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
    // a reference is deleted as a whole
    const el = ref.current;
    if (e.key === 'Backspace' && el && el.selectionStart === el.selectionEnd) {
      const caret = el.selectionStart;
      const token = findMentions(text.slice(0, caret)).find(m => m.end === caret && (known.has(m.raw) || isSpecial(m.target)));
      if (token) {
        e.preventDefault();
        setText(text.slice(0, token.start) + text.slice(caret));
        requestAnimationFrame(() => el.setSelectionRange(token.start, token.start));
        return;
      }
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
        <div className="composer-input">
          <div className="composer-highlight" ref={layer} aria-hidden="true">
            {highlight(text, known)}
          </div>
          <textarea
            ref={ref}
            value={text}
            rows={1}
            placeholder={
              connected ? `${PLACEHOLDER[state.mode]}  (@ to reference, + to attach, / for commands)` : 'Waiting for model server…'
            }
            onChange={e => {
              setText(e.target.value);
              updatePopup(e.target.value, e.target.selectionStart);
            }}
            onScroll={e => {
              if (layer.current) {
                layer.current.scrollTop = e.currentTarget.scrollTop;
              }
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onBlur={() => setTimeout(() => setPopup(null), 150)}
          />
        </div>
        {menuOpen && (
          <AttachMenu
            results={state.mentionResults?.requestId === lastRequest.current ? state.mentionResults.items : []}
            onSearch={searchMentions}
            onPick={chipFor}
            onUpload={() => {
              setMenuOpen(false);
              post({ type: 'pick_files' });
            }}
            onClose={() => setMenuOpen(false)}
          />
        )}
        <div className="composer-bar">
          <button
            className={`icon-btn ${menuOpen ? 'active' : ''}`}
            title="Attach files, folders, selection or problems — or upload from your computer"
            onMouseDown={e => e.preventDefault()}
            onClick={() => setMenuOpen(o => !o)}
          >
            <span className="codicon codicon-add" />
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
