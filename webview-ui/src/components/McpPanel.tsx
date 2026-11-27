import { useState } from 'react';
import type { McpServerView } from '../../../src/core/protocol/mcp';
import { post } from '../vscode';

const STATUS: Record<McpServerView['status'], { label: string; cls: string }> = {
  running: { label: 'Running', cls: 'ok' },
  starting: { label: 'Starting…', cls: 'busy' },
  stopped: { label: 'Stopped', cls: 'off' },
  disabled: { label: 'Disabled', cls: 'off' },
  untrusted: { label: 'Needs trust', cls: 'warn' },
  error: { label: 'Error', cls: 'bad' },
};

function Server({ s }: { s: McpServerView }) {
  const [open, setOpen] = useState(false);
  const act = (action: 'start' | 'stop' | 'restart' | 'enable' | 'disable' | 'trust' | 'log') =>
    post({ type: 'mcp_action', server: s.name, action });
  const st = STATUS[s.status];
  const enabledTools = s.tools.filter(t => t.enabled).length;
  return (
    <div className="mcp-server">
      <div className="mcp-row">
        <button className="mcp-toggle" onClick={() => setOpen(o => !o)} title={s.target}>
          <span className={`codicon codicon-chevron-${open ? 'down' : 'right'}`} />
          <span className={`dot ${st.cls}`} />
          <span className="mcp-name">{s.name}</span>
          <span className="muted mcp-meta">
            {st.label}
            {s.status === 'running' && ` · ${enabledTools}/${s.tools.length} tools`}
          </span>
        </button>
        <span className="mcp-actions">
          {s.status === 'untrusted' && (
            <button className="btn small" onClick={() => act('trust')}>
              Trust…
            </button>
          )}
          {(s.status === 'running' || s.status === 'error' || s.status === 'stopped') && (
            <button className="icon-btn" title={s.status === 'running' ? 'Restart' : 'Start'} onClick={() => act('restart')}>
              <span className={`codicon codicon-${s.status === 'running' ? 'debug-restart' : 'play'}`} />
            </button>
          )}
          {s.status === 'running' && (
            <button className="icon-btn" title="Stop" onClick={() => act('stop')}>
              <span className="codicon codicon-debug-stop" />
            </button>
          )}
          <button className="icon-btn" title="Show log" onClick={() => act('log')}>
            <span className="codicon codicon-output" />
          </button>
          <button
            className="icon-btn"
            title={s.status === 'disabled' ? 'Enable server' : 'Disable server'}
            onClick={() => act(s.status === 'disabled' ? 'enable' : 'disable')}
          >
            <span className={`codicon codicon-${s.status === 'disabled' ? 'circle-slash' : 'pass'}`} />
          </button>
        </span>
      </div>
      {s.error && <div className="mcp-error">{s.error}</div>}
      {open && (
        <div className="mcp-details">
          <div className="muted mcp-source">
            {s.transport} · {s.source}
            {s.scope === 'workspace' ? ' (workspace)' : ' (user)'}
            <div className="mcp-target">{s.target}</div>
          </div>
          {s.tools.length > 0 && (
            <ul className="mcp-tools">
              {s.tools.map(t => (
                <li key={t.name} title={t.description}>
                  <label>
                    <input
                      type="checkbox"
                      checked={t.enabled}
                      onChange={e => post({ type: 'mcp_toggle_tool', server: s.name, tool: t.name, enabled: e.target.checked })}
                    />
                    <span className="mcp-tool-name">{t.name}</span>
                    {t.readOnly && <span className="tag">read-only</span>}
                  </label>
                  {t.description && <div className="muted mcp-tool-desc">{t.description}</div>}
                </li>
              ))}
            </ul>
          )}
          {s.prompts.length > 0 && (
            <div className="muted mcp-prompts">
              Prompts (use with /): {s.prompts.map(p => p.name).join(', ')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function McpPanel({ servers, onClose }: { servers: McpServerView[]; onClose: () => void }) {
  const running = servers.filter(s => s.status === 'running');
  const tools = running.reduce((n, s) => n + s.tools.filter(t => t.enabled).length, 0);
  return (
    <div className="history-panel mcp-panel">
      <div className="history-header">
        <span className="codicon codicon-plug" />
        <strong className="mcp-title">MCP servers</strong>
        <span className="muted mcp-summary">
          {running.length}/{servers.length} running · {tools} tools
        </span>
        <span className="spacer" />
        <button className="icon-btn" title="Reload configuration" onClick={() => post({ type: 'mcp_reload' })}>
          <span className="codicon codicon-refresh" />
        </button>
        <button className="icon-btn" title="Add or edit servers" onClick={() => post({ type: 'mcp_open_config' })}>
          <span className="codicon codicon-add" />
        </button>
        <button className="icon-btn" title="Close" onClick={onClose}>
          <span className="codicon codicon-close" />
        </button>
      </div>
      <div className="history-list">
        {servers.length === 0 ? (
          <div className="mcp-empty">
            <p>No MCP servers configured.</p>
            <p className="muted">
              CodePilot reads <code>.vscode/mcp.json</code>, <code>.mcp.json</code>, <code>.cursor/mcp.json</code>,{' '}
              <code>.codepilot/mcp.json</code>, <code>~/.codepilot/mcp.json</code>, your VS Code user MCP config and the{' '}
              <code>ai-assistant.mcp.servers</code> setting.
            </p>
            <button className="btn" onClick={() => post({ type: 'mcp_open_config' })}>
              Add a server
            </button>
          </div>
        ) : (
          servers.map(s => <Server key={s.name} s={s} />)
        )}
        <div className="muted mcp-foot">
          MCP tools follow your permission mode: read-only tools run freely, others ask unless allowed by a rule such as{' '}
          <code>mcp__server__*</code>.
        </div>
      </div>
    </div>
  );
}
