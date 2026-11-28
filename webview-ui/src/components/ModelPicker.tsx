import { useEffect, useRef, useState } from 'react';
import type { ModelSummary } from '../../../src/core/protocol/models';
import { post } from '../vscode';
import { BotIcon } from './BotIcon';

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
      <span
        className="badge text"
        title={`Context used by CodePilot / model maximum${model.contextOverride ? ' (size set by you)' : ' (automatic)'}`}
      >
        {formatTokens(model.effectiveContext)}
        {model.contextOverride ? '*' : ''}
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

const CONTEXT_PRESETS = [4096, 8192, 16384, 32768, 65536, 131072, 262144];
const MIN_CONTEXT = 2048;

/** Context window for the current model: automatic, a preset, or a custom number. */
function ContextSetting({ model }: { model: ModelSummary }) {
  const max = model.capabilities?.contextLength;
  const presets = CONTEXT_PRESETS.filter(n => !max || n <= max);
  if (max && !presets.includes(max)) {
    presets.push(max);
  }
  const override = model.contextOverride;
  const [custom, setCustom] = useState(override !== undefined && !presets.includes(override));
  const [draft, setDraft] = useState(String(override ?? model.effectiveContext));

  const apply = (tokens: number) => post({ type: 'set_context', model: model.id, tokens });
  const draftValue = Number(draft);
  const draftValid = Number.isInteger(draftValue) && draftValue >= MIN_CONTEXT && (!max || draftValue <= max);
  const value = custom ? 'custom' : String(override ?? 0);

  return (
    <div className="context-setting" onClick={e => e.stopPropagation()}>
      <label className="context-setting-row">
        <span>Context window</span>
        <select
          value={value}
          onChange={e => {
            if (e.target.value === 'custom') {
              setCustom(true);
              return;
            }
            setCustom(false);
            apply(Number(e.target.value));
          }}
        >
          <option value="0">Auto ({formatTokens(model.autoContext)})</option>
          {presets.map(n => (
            <option key={n} value={String(n)}>
              {formatTokens(n)}
              {n === max ? ' (model max)' : ''}
            </option>
          ))}
          <option value="custom">Custom…</option>
        </select>
      </label>
      {custom && (
        <form
          className="context-setting-row"
          onSubmit={e => {
            e.preventDefault();
            if (draftValid) {
              apply(draftValue);
            }
          }}
        >
          <input
            type="number"
            min={MIN_CONTEXT}
            max={max}
            step={1024}
            value={draft}
            onChange={e => setDraft(e.target.value)}
            aria-label="Context window in tokens"
          />
          <button type="submit" className="btn" disabled={!draftValid || draftValue === override}>
            Set
          </button>
        </form>
      )}
      <div className="context-setting-hint">
        {max ? `Model limit ${formatTokens(max)} tokens. ` : ''}
        {model.provider === 'ollama'
          ? 'Larger windows need more memory and can push the model onto the CPU; Ollama reloads the model when this changes.'
          : 'Load the model in your server with at least this context size.'}
      </div>
    </div>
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
        <BotIcon size={14} className="model-picker-bot" />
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
          {currentModel && <ContextSetting key={currentModel.id} model={currentModel} />}
        </div>
      )}
      {currentModel && !open && <CapabilityBadges model={currentModel} />}
    </div>
  );
}
