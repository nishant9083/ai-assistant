import type { UiState } from '../state';
import { post } from '../vscode';

/** Shown when the server is reachable but has no chat models: one-click downloads sized to this machine. */
export function ModelSetup({ state }: { state: UiState }) {
  if (state.connection.status !== 'connected' || state.models.length > 0) {
    return null;
  }
  if (!state.canPullModels) {
    return (
      <p className="muted">
        No chat models found on {state.connection.provider}. Load a model there (with its server enabled), then refresh.
      </p>
    );
  }
  const busy = !!state.pull && !state.pull.error;
  return (
    <div className="model-setup">
      <strong>Get a model to start</strong>
      <p className="muted">Nothing is installed in Ollama yet. These run well on this machine:</p>
      <ul>
        {state.recommendedModels.map(r => (
          <li key={r.id} className={r.primary ? 'primary' : ''}>
            <div className="setup-model">
              <span className="setup-name">
                {r.primary && <span className="codicon codicon-star-full" />} {r.id}
                <span className="muted"> · {r.size}</span>
              </span>
              <span className="muted setup-note">{r.note}</span>
            </div>
            <button
              className={`btn${r.primary ? '' : ' secondary'}`}
              disabled={busy}
              onClick={() => post({ type: 'pull_model', model: r.id, purpose: r.purpose })}
            >
              Download
            </button>
          </li>
        ))}
      </ul>
      <p className="muted small">
        Or run <code>ollama pull &lt;model&gt;</code> in a terminal and press refresh. Browse more at{' '}
        <button className="link-btn" onClick={() => post({ type: 'open_external', url: 'https://ollama.com/library' })}>
          ollama.com/library
        </button>
        .
      </p>
    </div>
  );
}

/** Download progress (or failure) of a model pull. */
export function PullBanner({ state }: { state: UiState }) {
  const p = state.pull;
  if (!p) {
    return null;
  }
  const pct = p.fraction !== undefined ? Math.round(p.fraction * 100) : undefined;
  return (
    <div className={`banner ${p.error ? 'error' : 'info'}`}>
      <span className={`codicon ${p.error ? 'codicon-error' : 'codicon-cloud-download'}`} />
      <div className="banner-body">
        <strong>{p.error ? `Could not download ${p.model}` : `Downloading ${p.model}`}</strong>
        {p.error ? (
          <div className="muted">{p.error}</div>
        ) : (
          <>
            <div className="muted">
              {p.status}
              {pct !== undefined ? ` — ${pct}%` : ''}
            </div>
            <div className="progress">
              <div
                className={`progress-bar${pct === undefined ? ' indeterminate' : ''}`}
                style={pct !== undefined ? { width: `${pct}%` } : undefined}
              />
            </div>
          </>
        )}
      </div>
      {!p.error && (
        <div className="banner-actions">
          <button className="btn secondary" onClick={() => post({ type: 'cancel_pull' })}>
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}
