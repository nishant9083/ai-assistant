import { useState } from 'react';
import type { ApprovalAction, ApprovalRequest } from '../../../src/core/protocol/permissions';
import { post } from '../vscode';
import { DiffView } from './DiffView';

const VERB: Record<string, string> = {
  write: 'Allow this change?',
  execute: 'Run this command?',
  read: 'Allow reading?',
  network: 'Allow network access?',
};

export function ApprovalCard({ request }: { request: ApprovalRequest }) {
  const [denying, setDenying] = useState(false);
  const [feedback, setFeedback] = useState('');
  const respond = (action: ApprovalAction, fb?: string) =>
    post({ type: 'approval_response', id: request.id, decision: { action, feedback: fb } });
  const p = request.preview;

  return (
    <div className="approval">
      <div className="approval-head">
        <span className="codicon codicon-shield" />
        <strong>{VERB[request.risk] ?? 'Allow this action?'}</strong>
      </div>
      <div className="approval-reason muted">{request.reason}</div>

      {p?.kind === 'diff' && (
        <div className="approval-preview">
          <div className="approval-file">
            <span className="codicon codicon-file" /> {p.path}
            {p.isNew && <span className="tag">new file</span>}
            <span className="diff-stat">
              <span className="add">+{p.added}</span> <span className="del">-{p.removed}</span>
            </span>
            {p.proposed !== undefined && (
              <button className="link-btn" onClick={() => post({ type: 'open_diff', path: p.path, proposed: p.proposed! })}>
                Open diff
              </button>
            )}
          </div>
          <DiffView diff={p.diff} maxLines={200} />
        </div>
      )}
      {p?.kind === 'command' && (
        <div className="approval-preview">
          {p.shell && (
            <div className="muted approval-shell">
              <span className="codicon codicon-terminal" /> {p.shell}
            </div>
          )}
          <pre className="command-line">
            <span className="muted">{p.cwd === '.' ? '' : `${p.cwd} `}$ </span>
            {p.command}
          </pre>
        </div>
      )}
      {p?.kind === 'args' && (
        <div className="approval-preview">
          <pre className="tool-args">{JSON.stringify(p.args, null, 2)}</pre>
        </div>
      )}

      {denying ? (
        <div className="approval-deny">
          <input
            autoFocus
            placeholder="Tell the agent what to do instead (optional)"
            value={feedback}
            onChange={e => setFeedback(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                respond('deny', feedback);
              } else if (e.key === 'Escape') {
                setDenying(false);
              }
            }}
          />
          <button className="btn danger" onClick={() => respond('deny', feedback)}>
            Deny
          </button>
          <button className="btn secondary" onClick={() => setDenying(false)}>
            Back
          </button>
        </div>
      ) : (
        <div className="approval-actions">
          <button className="btn" onClick={() => respond('allow_once')} title="Allow just this once">
            Allow
          </button>
          <button className="btn secondary" onClick={() => respond('allow_session')} title={request.suggestedRules.join(', ')}>
            Allow {request.suggestedLabel} for this chat
          </button>
          <button
            className="btn secondary"
            onClick={() => respond('allow_always')}
            title={`Save rule: ${request.suggestedRules.join(', ')}`}
          >
            Always
          </button>
          <span className="spacer" />
          <button className="btn secondary" onClick={() => setDenying(true)}>
            Deny…
          </button>
        </div>
      )}
    </div>
  );
}
