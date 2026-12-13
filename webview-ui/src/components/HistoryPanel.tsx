import { useMemo, useState } from 'react';
import type { SessionMeta } from '../../../src/core/protocol/models';
import { post } from '../vscode';

function groupOf(ts: number): string {
  const day = 86_400_000;
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  if (ts >= startOfToday) {
    return 'Today';
  }
  if (ts >= startOfToday - day) {
    return 'Yesterday';
  }
  if (ts >= startOfToday - 7 * day) {
    return 'Previous 7 days';
  }
  if (ts >= startOfToday - 30 * day) {
    return 'Previous 30 days';
  }
  return 'Older';
}

function Item({ s, active, onClose }: { s: SessionMeta; active: boolean; onClose: () => void }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(s.title);
  if (editing) {
    return (
      <div className="history-item editing">
        <input
          autoFocus
          value={title}
          onChange={e => setTitle(e.target.value)}
          onBlur={() => setEditing(false)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              post({ type: 'rename_session', id: s.id, title });
              setEditing(false);
            } else if (e.key === 'Escape') {
              setEditing(false);
            }
          }}
        />
      </div>
    );
  }
  return (
    <div
      className={`history-item ${active ? 'active' : ''}`}
      onClick={() => {
        post({ type: 'open_session', id: s.id });
        onClose();
      }}
      title={s.title}
    >
      <span className="history-title">{s.title}</span>
      <span className="history-actions">
        <button
          className="icon-btn"
          title="Export as Markdown"
          onClick={e => {
            e.stopPropagation();
            post({ type: 'export_session', id: s.id });
          }}
        >
          <span className="codicon codicon-export" />
        </button>
        <button
          className="icon-btn"
          title="Rename"
          onClick={e => {
            e.stopPropagation();
            setTitle(s.title);
            setEditing(true);
          }}
        >
          <span className="codicon codicon-edit" />
        </button>
        <button
          className="icon-btn"
          title="Delete"
          onClick={e => {
            e.stopPropagation();
            post({ type: 'delete_session', id: s.id });
          }}
        >
          <span className="codicon codicon-trash" />
        </button>
      </span>
    </div>
  );
}

export function HistoryPanel({
  sessions,
  currentId,
  workspaceId,
  onClose,
}: {
  sessions: SessionMeta[];
  currentId: string;
  workspaceId?: string;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [onlyWorkspace, setOnlyWorkspace] = useState(!!workspaceId);
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out = new Map<string, SessionMeta[]>();
    for (const s of sessions) {
      if (q && !s.title.toLowerCase().includes(q)) {
        continue;
      }
      if (onlyWorkspace && workspaceId && s.workspaceId !== workspaceId) {
        continue;
      }
      const g = groupOf(s.updatedAt);
      out.set(g, [...(out.get(g) ?? []), s]);
    }
    return [...out.entries()];
  }, [sessions, query, onlyWorkspace, workspaceId]);

  return (
    <div className="history-panel">
      <div className="history-header">
        <span className="codicon codicon-search" />
        <input
          autoFocus
          placeholder="Search chats"
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => e.key === 'Escape' && onClose()}
        />
        {workspaceId && (
          <button
            className={`icon-btn ${onlyWorkspace ? 'on' : ''}`}
            title={
              onlyWorkspace
                ? 'Showing chats from this workspace — click to show all'
                : 'Showing all chats — click to show only this workspace'
            }
            onClick={() => setOnlyWorkspace(v => !v)}
          >
            <span className="codicon codicon-root-folder" />
          </button>
        )}
        <button className="icon-btn" title="Close" onClick={onClose}>
          <span className="codicon codicon-close" />
        </button>
      </div>
      <div className="history-list">
        {groups.length === 0 && <div className="popup-empty">{query ? 'No matching chats' : 'No chats yet'}</div>}
        {groups.map(([g, items]) => (
          <div key={g}>
            <div className="history-group">{g}</div>
            {items.map(s => (
              <Item key={s.id} s={s} active={s.id === currentId} onClose={onClose} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
