import { useEffect, useRef, useState } from 'react';
import type { ChatMode, ModelSummary } from '../../../src/core/protocol/models';
import { post } from '../vscode';

export const MODE_INFO: Record<ChatMode, { label: string; icon: string; description: string }> = {
  ask: { label: 'Ask', icon: 'comment-discussion', description: 'Questions about code. Can look at files, never changes anything.' },
  plan: { label: 'Plan', icon: 'list-ordered', description: 'Investigates the codebase and writes a step-by-step plan.' },
  agent: { label: 'Agent', icon: 'rocket', description: 'Works through a task autonomously using tools.' },
};

export function ModeSelector({
  mode,
  model,
  models,
  disabled,
}: {
  mode: ChatMode;
  model: ModelSummary | undefined;
  models: ModelSummary[];
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const availability = model?.modes.find(m => m.mode === mode);
  const unavailable = availability && !availability.available;
  const compat = availability?.compat;

  useEffect(() => {
    if (!open) {
      return;
    }
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const toolModels = models.filter(m => m.capabilities?.tools).map(m => m.id);
  const info = MODE_INFO[mode];

  return (
    <div className="mode-selector" ref={ref}>
      <button
        className={`chip-btn ${unavailable ? 'warn' : ''}`}
        disabled={disabled}
        onClick={() => setOpen(o => !o)}
        title={unavailable ? `${availability?.reason} — will answer in Ask mode` : info.description}
      >
        <span className={`codicon codicon-${unavailable ? 'warning' : info.icon}`} />
        <span>{info.label}</span>
        {compat && <span className="tag">compat</span>}
        <span className="codicon codicon-chevron-down" />
      </button>
      {open && (
        <div className="popup mode-popup">
          <div className="popup-header">
            <span>Mode</span>
          </div>
          {(Object.keys(MODE_INFO) as ChatMode[]).map(m => {
            const a = model?.modes.find(x => x.mode === m);
            const ok = !a || a.available;
            return (
              <button
                key={m}
                className={`mode-item ${m === mode ? 'active' : ''} ${ok ? '' : 'disabled'}`}
                onClick={() => {
                  post({ type: 'select_mode', mode: m });
                  setOpen(false);
                }}
              >
                <span className={`codicon codicon-${MODE_INFO[m].icon}`} />
                <div className="mode-item-text">
                  <div className="mode-item-title">
                    {MODE_INFO[m].label}
                    {a?.compat && <span className="tag">experimental</span>}
                  </div>
                  <div className="muted">{MODE_INFO[m].description}</div>
                  {!ok && (
                    <div className="mode-item-note">
                      {a?.reason}.{' '}
                      {toolModels.length
                        ? `Models with tool support: ${toolModels.slice(0, 3).join(', ')}`
                        : 'Try a tool-capable model such as qwen2.5-coder:7b, qwen3:8b or llama3.1:8b'}
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
