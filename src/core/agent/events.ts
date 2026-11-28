import type { Message, ToolCallPart, ToolResultPart, Usage } from '../protocol/messages';
import type { ChatMode } from '../protocol/models';
import type { ApprovalAction, ApprovalRequest, CheckpointInfo } from '../protocol/permissions';
import type { QuestionRequest } from '../protocol/questions';

/**
 * Events emitted while running a turn. UIs (webview, VS Code chat participant, CLI)
 * are renderers of this stream.
 */
export type AgentEvent =
  | { type: 'turn_start'; turnId: string; mode: ChatMode; toolCalling: 'native' | 'compat' | 'none' }
  | { type: 'message_start'; messageId: string; role: 'assistant'; model: string }
  | { type: 'text_delta'; messageId: string; text: string }
  | { type: 'thinking_delta'; messageId: string; text: string }
  | { type: 'tool_call'; messageId: string; call: ToolCallPart }
  | { type: 'tool_start'; callId: string; name: string; summary: string }
  | { type: 'tool_end'; result: ToolResultPart }
  | { type: 'tool_output'; callId: string; chunk: string }
  | { type: 'approval_request'; request: ApprovalRequest }
  | { type: 'approval_resolved'; requestId: string; callId: string; action: ApprovalAction }
  | { type: 'question_request'; request: QuestionRequest }
  | { type: 'question_resolved'; requestId: string; callId: string; dismissed: boolean }
  | { type: 'files_changed'; checkpoint: CheckpointInfo }
  | {
      type: 'notice';
      level: 'info' | 'warning';
      code?: 'step_limit' | 'mode_fallback' | 'compat' | 'apply_nudge' | 'compacted' | 'repetition';
      message: string;
    }
  | { type: 'usage'; messageId: string; usage: Usage; contextWindow: number }
  | { type: 'message_end'; message: Message }
  | { type: 'error'; message: string; kind?: string }
  | { type: 'turn_end'; turnId: string; status: 'complete' | 'cancelled' | 'error' };
