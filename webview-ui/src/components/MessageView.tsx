import { memo, useState } from 'react';
import type { Message, Part, ToolResultPart } from '../../../src/core/protocol/messages';
import type { ApprovalRequest } from '../../../src/core/protocol/permissions';
import type { ToolRun } from '../state';
import { Markdown } from './Markdown';
import { ToolCard } from './ToolCard';

export interface ToolContext {
  results: Map<string, ToolResultPart>;
  runs: Record<string, ToolRun>;
  /** pending approvals by call id */
  approvals: Map<string, ApprovalRequest>;
  /** a turn is running (unresolved calls may still execute) */
  active: boolean;
}

/** Hide prompt-based tool call markup (compat mode) from the rendered text. */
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
  const text = message.parts.filter(p => p.type === 'text').map(p => (p as { text: string }).text).join('');
  if (!text) {
    return null;
  }
  return (
    <button
      className="icon-btn"
      title="Copy message"
      onClick={() => void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1200); })}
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
  tools,
}: {
  message: Message;
  streaming?: boolean;
  showThinking: boolean;
  /** footer (model, speed, copy) only on the last assistant message of a turn */
  showFooter?: boolean;
  tools: ToolContext;
}) {
  if (message.role === 'user') {
    const text = message.parts.filter(p => p.type === 'text').map(p => (p as { text: string }).text).join('');
    return (
      <div className="msg msg-user">
        <Markdown text={text} />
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
        <PartView key={i} part={p} streaming={streaming} showThinking={showThinking} isLast={i === message.parts.length - 1} tools={tools} />
      ))}
      {message.status === 'cancelled' && <div className="msg-note">Stopped</div>}
      {message.status === 'error' && (
        <div className="msg-error">
          <span className="codicon codicon-error" /> {message.error || 'Something went wrong'}
        </div>
      )}
      {!streaming && showFooter && (
        <div className="msg-footer">
          {message.model && <span className="msg-model">{message.model}</span>}
          {message.usage?.tokensPerSecond && <span className="msg-model">{Math.round(message.usage.tokensPerSecond)} tok/s</span>}
          <CopyButton message={message} />
        </div>
      )}
    </div>
  );
});
