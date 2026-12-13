import { memo, useState } from 'react';
import { findMentions } from '../../../src/core/context/mentions';
import type { Message, Part, ToolResultPart } from '../../../src/core/protocol/messages';
import type { ApprovalRequest } from '../../../src/core/protocol/permissions';
import type { QuestionRequest } from '../../../src/core/protocol/questions';
import type { ToolRun } from '../state';
import { post } from '../vscode';
import { BotIcon } from './BotIcon';
import { Markdown } from './Markdown';
import { ToolCard } from './ToolCard';

export interface ToolContext {
  results: Map<string, ToolResultPart>;
  runs: Record<string, ToolRun>;
  /** pending approvals by call id */
  approvals: Map<string, ApprovalRequest>;
  /** pending ask_user questions by call id */
  questions: Map<string, QuestionRequest>;
  /** a turn is running (unresolved calls may still execute) */
  active: boolean;
  /** start editing a user message */
  onEdit?(messageId: string, text: string): void;
}

/** Hide prompt-based tool call markup (compat mode) from the rendered text. */
/** HTML-escape, and escape what Markdown would treat as formatting (e.g. `_` in file names). */
const escapeInline = (s: string) => s.replace(/[&<>"'_*`~[\]\\]/g, c => `&#${c.charCodeAt(0)};`);

/** Replace the inline @references that attached something with pills (clickable for files). */
function withMentionPills(text: string, inline: Map<string, { path?: string }>): string {
  if (!inline.size) {
    return text;
  }
  let out = '';
  let at = 0;
  for (const m of findMentions(text)) {
    const hit = inline.get(m.raw);
    if (!hit) {
      continue;
    }
    const attrs = hit.path
      ? ` class="mention-pill clickable" data-path="${escapeInline(hit.path)}" title="Open ${escapeInline(hit.path)}"`
      : ' class="mention-pill"';
    out += text.slice(at, m.start) + `<span${attrs}>${escapeInline(m.raw)}</span>`;
    at = m.end;
  }
  return out + text.slice(at);
}

function stripToolMarkup(text: string): string {
  return text.replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, '').trim();
}

function Thinking({ text, streaming }: { text: string; streaming: boolean }) {
  return (
    <details className="thinking" open={streaming}>
      <summary>
        <span className={`codicon ${streaming ? 'codicon-loading codicon-modifier-spin' : 'codicon-lightbulb'}`} />
        {streaming ? 'Thinking…' : 'Thought process'}
      </summary>
      <div className="thinking-body">{text}</div>
    </details>
  );
}

function PartView({
  part,
  streaming,
  showThinking,
  isLast,
  tools,
}: {
  part: Part;
  streaming: boolean;
  showThinking: boolean;
  isLast: boolean;
  tools: ToolContext;
}) {
  switch (part.type) {
    case 'text': {
      const text = stripToolMarkup(part.text);
      return text ? <Markdown text={text} /> : null;
    }
    case 'thinking':
      return showThinking ? <Thinking text={part.text} streaming={streaming && isLast} /> : null;
    case 'tool_call':
      return (
        <ToolCard
          call={part}
          result={tools.results.get(part.id)}
          run={tools.runs[part.id]}
          approval={tools.approvals.get(part.id)}
          question={tools.questions.get(part.id)}
          interrupted={!tools.active}
        />
      );
    case 'image':
      return <img className="msg-image" src={`data:${part.mimeType};base64,${part.data}`} alt="attachment" />;
    default:
      return null;
  }
}

function CopyButton({ message }: { message: Message }) {
  const [done, setDone] = useState(false);
  const text = message.parts
    .filter(p => p.type === 'text')
    .map(p => (p as { text: string }).text)
    .join('');
  if (!text) {
    return null;
  }
  return (
    <button
      className="icon-btn"
      title="Copy message"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        })
      }
    >
      <span className={`codicon ${done ? 'codicon-check' : 'codicon-copy'}`} />
    </button>
  );
}

export const MessageView = memo(function MessageView({
  message,
  streaming = false,
  showThinking,
  showFooter = true,
  canRetry = false,
  tools,
}: {
  message: Message;
  streaming?: boolean;
  showThinking: boolean;
  /** footer (model, speed, copy) only on the last assistant message of a turn */
  showFooter?: boolean;
  /** show "retry" on the final answer of the last turn */
  canRetry?: boolean;
  tools: ToolContext;
}) {
  if (message.role === 'user') {
    const text = message.parts
      .filter(p => p.type === 'text')
      .map(p => (p as { text: string }).text)
      .join('');
    // inline @references are shown as pills in the text; chips are for the other attachments
    const inline = new Map<string, { path?: string }>();
    for (const p of message.parts) {
      if ((p.type === 'attachment' || p.type === 'image') && p.mention) {
        inline.set(p.mention, { path: p.type === 'attachment' && (p.kind === 'file' || p.kind === 'folder') ? p.path : undefined });
      }
    }
    const attachments = message.parts.filter(p => (p.type === 'attachment' && !p.mention) || (p.type === 'image' && !p.mention && !p.from));
    return (
      <div className="msg msg-user">
        {attachments.length > 0 && (
          <div className="chips in-message">
            {attachments.map((p, i) =>
              p.type === 'image' ? (
                <img key={i} className="msg-thumb" src={`data:${p.mimeType};base64,${p.data}`} alt="attached image" />
              ) : p.type === 'attachment' ? (
                <span
                  key={i}
                  className={`chip ${p.path && p.kind === 'file' ? 'clickable' : ''}`}
                  title={p.path ?? p.label}
                  onClick={() => p.kind === 'file' && p.path && post({ type: 'open_file', path: p.path })}
                >
                  <span
                    className={`codicon codicon-${p.kind === 'file' ? 'file' : p.kind === 'folder' ? 'folder' : p.kind === 'problems' ? 'warning' : p.kind === 'codebase' ? 'database' : 'selection'}`}
                  />
                  <span className="chip-label">{p.label}</span>
                  {p.detail ? (
                    <span className="chip-detail"> · {p.detail}</span>
                  ) : (
                    p.truncated && <span className="muted"> (truncated)</span>
                  )}
                </span>
              ) : null
            )}
          </div>
        )}
        {text.trim() && <Markdown text={withMentionPills(text, inline)} />}
        {tools.onEdit && !tools.active && (
          <button className="icon-btn msg-edit" title="Edit and resend" onClick={() => tools.onEdit!(message.id, text)}>
            <span className="codicon codicon-edit" />
          </button>
        )}
      </div>
    );
  }
  if (message.role !== 'assistant') {
    return null;
  }
  const empty = message.parts.length === 0;
  return (
    <div className={`msg msg-assistant ${streaming ? 'streaming' : ''} ${showFooter ? '' : 'step'}`}>
      {empty && streaming && (
        <div className="typing">
          <span />
          <span />
          <span />
        </div>
      )}
      {message.parts.map((p, i) => (
        <PartView
          key={i}
          part={p}
          streaming={streaming}
          showThinking={showThinking}
          isLast={i === message.parts.length - 1}
          tools={tools}
        />
      ))}
      {message.status === 'cancelled' && <div className="msg-note">Stopped</div>}
      {message.status === 'error' && (
        <div className="msg-error">
          <span className="codicon codicon-error" /> {message.error || 'Something went wrong'}
        </div>
      )}
      {!streaming && showFooter && (
        <div className="msg-footer">
          <BotIcon size={13} className="msg-bot" />
          {message.model && <span className="msg-model">{message.model}</span>}
          {message.usage?.tokensPerSecond && <span className="msg-model">{Math.round(message.usage.tokensPerSecond)} tok/s</span>}
          <CopyButton message={message} />
          {canRetry && (
            <button className="icon-btn" title="Retry (run the last message again)" onClick={() => post({ type: 'retry' })}>
              <span className="codicon codicon-refresh" />
            </button>
          )}
        </div>
      )}
    </div>
  );
});
