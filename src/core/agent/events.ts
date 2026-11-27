import type { Message, ToolCallPart, Usage } from '../protocol/messages';

/**
 * Events emitted while running a turn. UIs (webview, VS Code chat participant, CLI)
 * are renderers of this stream.
 */
export type AgentEvent =
  | { type: 'turn_start'; turnId: string }
  | { type: 'message_start'; messageId: string; role: 'assistant'; model: string }
  | { type: 'text_delta'; messageId: string; text: string }
  | { type: 'thinking_delta'; messageId: string; text: string }
  | { type: 'tool_call'; messageId: string; call: ToolCallPart }
  | { type: 'usage'; messageId: string; usage: Usage; contextWindow: number }
  | { type: 'message_end'; message: Message }
  | { type: 'error'; message: string; kind?: string }
  | { type: 'turn_end'; turnId: string; status: 'complete' | 'cancelled' | 'error' };
