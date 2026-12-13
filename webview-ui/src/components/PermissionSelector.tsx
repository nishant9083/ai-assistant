import { useEffect, useRef, useState } from 'react';
import type { PermissionMode } from '../../../src/core/protocol/permissions';
import { post } from '../vscode';

const INFO: Record<PermissionMode, { label: string; icon: string; description: string }> = {
  manual: { label: 'Manual', icon: 'shield', description: 'Ask before every file change and command.' },
  auto: {
    label: 'Auto',
    icon: 'zap',
    description: 'Apply edits and run safe commands automatically; ask only for risky actions.',
  },
  custom: { label: 'Custom', icon: 'settings', description: 'Only your allow rules run automatically; everything else asks.' },
};

export function PermissionSelector({ mode, disabled }: { mode: PermissionMode; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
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
  const info = INFO[mode];
  return (
    <div className="mode-selector" ref={ref}>
      <button className="chip-btn" disabled={disabled} onClick={() => setOpen(o => !o)} title={`Permissions: ${info.description}`}>
        <span className={`codicon codicon-${info.icon}`} />
        <span className="hide-narrow">{info.label}</span>
      </button>
      {open && (
        <div className="popup mode-popup">
          <div className="popup-header">
            <span>Permissions</span>
            <button className="icon-btn" title="Edit permission rules" onClick={() => post({ type: 'open_settings' })}>
              <span className="codicon codicon-gear" />
            </button>
          </div>
          {(Object.keys(INFO) as PermissionMode[]).map(m => (
            <button
              key={m}
              className={`mode-item ${m === mode ? 'active' : ''}`}
              onClick={() => {
                post({ type: 'select_permission_mode', mode: m });
                setOpen(false);
              }}
            >
              <span className={`codicon codicon-${INFO[m].icon}`} />
              <div className="mode-item-text">
                <div className="mode-item-title">{INFO[m].label}</div>
                <div className="muted">{INFO[m].description}</div>
              </div>
            </button>
          ))}
          <div className="popup-foot muted">Sensitive files (.env, keys, CI config) and deny rules always ask or block.</div>
        </div>
      )}
    </div>
  );
}
