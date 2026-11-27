/**
 * Message protocol between a host and the chat webview. Type-only, imported by both sides.
 */
import type { AgentEvent } from '../agent/events';
import type { ChatMode, ModelSummary, SessionMeta } from './models';
import type { ApprovalDecision, ApprovalRequest, CheckpointInfo, PermissionMode } from './permissions';
import type { Message } from './messages';

export interface ConnectionState {
  status: 'connecting' | 'connected' | 'error';
  provider: string;
  baseUrl: string;
  error?: string;
  version?: string;
}

export interface SessionView {
  id: string;
  title: string;
  messages: Message[];
  checkpoints?: CheckpointInfo[];
}

export interface WebviewState {
  connection: ConnectionState;
  models: ModelSummary[];
  currentModel: string;
  session: SessionView;
  sessions: SessionMeta[];
  busy: boolean;
  /** mode selected for the current session */
  mode: ChatMode;
  /** whether a workspace folder is open (tools need one) */
  hasWorkspace: boolean;
  permissionMode: PermissionMode;
  /** approvals waiting for the user in this session */
  approvals: ApprovalRequest[];
  settings: { showThinking: boolean };
}

export type ToWebview =
  | { type: 'state'; state: Partial<WebviewState> }
  | { type: 'agent_event'; sessionId: string; event: AgentEvent }
  | { type: 'prefill'; text: string; send?: boolean }
  | { type: 'show_history'; visible?: boolean }
  | { type: 'focus_input' };

export type FromWebview =
  | { type: 'ready' }
  | { type: 'send'; text: string }
  | { type: 'stop' }
  | { type: 'new_chat' }
  | { type: 'open_session'; id: string }
  | { type: 'delete_session'; id: string }
  | { type: 'rename_session'; id: string; title: string }
  | { type: 'select_model'; model: string }
  | { type: 'select_mode'; mode: ChatMode }
  | { type: 'select_permission_mode'; mode: PermissionMode }
  | { type: 'approval_response'; id: string; decision: ApprovalDecision }
  | { type: 'undo_turn'; turnId: string }
  | { type: 'open_diff'; path: string; proposed: string }
  | { type: 'open_file'; path: string; line?: number }
  | { type: 'open_terminal'; command: string; cwd?: string }
  | { type: 'refresh_models' }
  | { type: 'open_settings' }
  | { type: 'insert_code'; code: string }
  | { type: 'new_file'; code: string; language?: string };
