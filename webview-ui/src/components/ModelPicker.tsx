import { useEffect, useRef, useState } from 'react';
import type { ModelSummary } from '../../../src/core/protocol/models';
import { post } from '../vscode';

export function formatTokens(n: number): string {
  return n >= 1024 ? `${Math.round(n / 1024)}K` : String(n);
}

const PROCESSOR_LABEL: Record<string, string> = {
  gpu: 'GPU',
  mixed: 'GPU+CPU',
  cpu: 'CPU',
  remote: 'Cloud',
};

export function CapabilityBadges({ model }: { model: ModelSummary }) {
  const c = model.capabilities;
  return (
    <span className="badges">
      {c?.tools && (
        <span className="badge" title="Supports tool calling (agent mode)">
          <span className="codicon codicon-tools" />
        </span>
      )}
      {c?.vision && (
        <span className="badge" title="Understands images">
          <span className="codicon codicon-eye" />
        </span>
      )}
      {c?.thinking && (
        <span className="badge" title="Reasoning / thinking model">
          <span className="codicon codicon-lightbulb" />
        </span>
      )}
      {c?.insert && (
        <span className="badge" title="Fill-in-the-middle (inline completions)">
          <span className="codicon codicon-arrow-right" />
        </span>
      )}
      <span className="badge text" title={`Context used by CodePilot / model maximum`}>
        {formatTokens(model.effectiveContext)}
        {c?.contextLength && c.contextLength !== model.effectiveContext ? `/${formatTokens(c.contextLength)}` : ''}
      </span>
      {PROCESSOR_LABEL[model.runtime.processor] && (
        <span className="badge text" title="Where the model runs (from the last time it was loaded)">
          {PROCESSOR_LABEL[model.runtime.processor]}
        </span>
      )}
    </span>
  );
}

export function ModelPicker({ models, current, disabled }: { models: ModelSummary[]; current: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const currentModel = models.find(m => m.id === current);

  useEffect(() => {
    if (!open) {
      return;
    }
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  return (
    <div className="model-picker" ref={ref}>
      <button className="chip-btn" disabled={disabled} onClick={() => setOpen(o => !o)} title="Select model">
        <span className="codicon codicon-hubot" />
        <span className="model-name">{current || 'Select model'}</span>
        <span className="codicon codicon-chevron-down" />
      </button>
      {open && (
        <div className="popup model-popup">
          <div className="popup-header">
            <span>Models</span>
            <button className="icon-btn" title="Refresh models" onClick={() => post({ type: 'refresh_models' })}>
              <span className="codicon codicon-refresh" />
            </button>
          </div>
          {models.length === 0 && <div className="popup-empty">No models found</div>}
          {models.map(m => {
            const agent = m.modes.find(x => x.mode === 'agent');
            return (
              <button
                key={m.id}
                className={`model-item ${m.id === current ? 'active' : ''}`}
                onClick={() => {
                  post({ type: 'select_model', model: m.id });
                  setOpen(false);
                }}
              >
                <div className="model-item-row">
                  <span className="model-item-name">{m.id}</span>
                  {m.capabilities?.parameterSize && <span className="muted">{m.capabilities.parameterSize}</span>}
                </div>
                <div className="model-item-row">
                  <CapabilityBadges model={m} />
                  {m.runtime.tokensPerSecond && <span className="muted">~{Math.round(m.runtime.tokensPerSecond)} tok/s</span>}
                </div>
                {agent && !agent.available && <div className="model-item-note">Chat only — {agent.reason}</div>}
              </button>
            );
          })}
        </div>
      )}
      {currentModel && !open && <CapabilityBadges model={currentModel} />}
    </div>
  );
}
