import { memo, useState } from 'react';
import type { Message, Part } from '../../../src/core/protocol/messages';
import { Markdown } from './Markdown';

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

function PartView({ part, streaming, showThinking, isLast }: { part: Part; streaming: boolean; showThinking: boolean; isLast: boolean }) {
  switch (part.type) {
    case 'text':
      return <Markdown text={part.text} />;
    case 'thinking':
      return showThinking ? <Thinking text={part.text} streaming={streaming && isLast} /> : null;
    case 'tool_call':
      return (
        <div className="tool-chip">
          <span className="codicon codicon-tools" /> {part.name}
        </div>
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
}: {
  message: Message;
  streaming?: boolean;
  showThinking: boolean;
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
    <div className={`msg msg-assistant ${streaming ? 'streaming' : ''}`}>
      {empty && streaming && (
        <div className="typing">
          <span />
          <span />
          <span />
        </div>
      )}
      {message.parts.map((p, i) => (
        <PartView key={i} part={p} streaming={streaming} showThinking={showThinking} isLast={i === message.parts.length - 1} />
      ))}
      {message.status === 'cancelled' && <div className="msg-note">Stopped</div>}
      {message.status === 'error' && (
        <div className="msg-error">
          <span className="codicon codicon-error" /> {message.error || 'Something went wrong'}
        </div>
      )}
      {!streaming && (
        <div className="msg-footer">
          {message.model && <span className="msg-model">{message.model}</span>}
          {message.usage?.tokensPerSecond && <span className="msg-model">{Math.round(message.usage.tokensPerSecond)} tok/s</span>}
          <CopyButton message={message} />
        </div>
      )}
    </div>
  );
});
