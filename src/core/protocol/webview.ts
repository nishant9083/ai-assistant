/**
 * Message protocol between a host and the chat webview. Type-only, imported by both sides.
 */
import type { AgentEvent } from '../agent/events';
import type { ChatMode, ModelSummary, SessionMeta } from './models';
import type { ApprovalDecision, ApprovalRequest, CheckpointInfo, PermissionMode } from './permissions';
import type { QuestionRequest, QuestionResponse } from './questions';
import type { RecommendedModel } from '../capabilities/recommend';
import type { McpServerView } from './mcp';
import type { Message } from './messages';

export interface ConnectionState {
  status: 'connecting' | 'connected' | 'error';
  provider: string;
  baseUrl: string;
  error?: string;
  version?: string;
}

/** A model download in progress (Ollama). */
export interface PullState {
  model: string;
  status: string;
  /** 0–1 when known */
  fraction?: number;
  error?: string;
}

export interface SessionView {
  id: string;
  title: string;
  messages: Message[];
  checkpoints?: CheckpointInfo[];
  summary?: { text: string; upToMessageId: string; messageCount: number };
}

export interface SlashCommandInfo {
  name: string;
  description: string;
  source: 'builtin' | 'prompt-file' | 'skill' | 'agent' | 'mcp';
  /** for MCP prompts */
  server?: string;
  prompt?: string;
}

/** What a downloaded model is for. */
export type ModelPurpose = 'chat' | 'completion' | 'embedding';

/** Something the user attached in the composer (resolved by the host when sending). */
export type AttachmentRef = (
  | { kind: 'file'; path: string }
  | { kind: 'folder'; path: string }
  | { kind: 'selection' }
  | { kind: 'problems'; path?: string }
  | { kind: 'image'; mimeType: string; data: string; name: string }
  /** search the workspace index with the message text (@codebase) */
  | { kind: 'codebase'; query: string }
) & {
  /** set for inline @references found in the message text (no chip is shown for them) */
  mention?: string;
};

/** A file the user picked with "Upload from computer…", ready to show as a chip. */
export interface PickedFile {
  ref: AttachmentRef;
  label: string;
  title?: string;
}

export interface MentionItem {
  kind: 'file' | 'folder' | 'selection' | 'problems' | 'codebase';
  label: string;
  path?: string;
  detail?: string;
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
  /** project instruction files in use (AGENTS.md, …) */
  rulesFiles: string[];
  /** id of the current workspace (to filter history) */
  workspaceId?: string;
  mcpServers: McpServerView[];
  /** slash commands available in the composer */
  slashCommands: SlashCommandInfo[];
  /** approvals waiting for the user in this session */
  approvals: ApprovalRequest[];
  /** ask_user questions waiting for the user in this session */
  questions: QuestionRequest[];
  /** the provider can download models (Ollama) */
  canPullModels: boolean;
  /** suggested models for this machine (shown when none are installed) */
  recommendedModels: RecommendedModel[];
  pull?: PullState;
  settings: { showThinking: boolean };
}

export type ToWebview =
  | { type: 'state'; state: Partial<WebviewState> }
  | { type: 'agent_event'; sessionId: string; event: AgentEvent }
  | { type: 'prefill'; text: string; send?: boolean }
  | { type: 'show_history'; visible?: boolean }
  | { type: 'show_mcp'; visible?: boolean }
  | { type: 'focus_input' }
  | { type: 'mention_results'; requestId: number; items: MentionItem[] }
  | { type: 'picked_files'; files: PickedFile[] };

export type FromWebview =
  | { type: 'ready' }
  | { type: 'send'; text: string; attachments?: AttachmentRef[] }
  | { type: 'edit_message'; messageId: string; text: string; attachments?: AttachmentRef[] }
  | { type: 'retry' }
  | { type: 'compact' }
  | { type: 'export_session'; id?: string }
  | { type: 'search_mentions'; query: string; requestId: number }
  | { type: 'pick_files' }
  | { type: 'show_jobs' }
  | { type: 'mcp_action'; server: string; action: 'start' | 'stop' | 'restart' | 'enable' | 'disable' | 'trust' | 'log' }
  | { type: 'mcp_toggle_tool'; server: string; tool: string; enabled: boolean }
  | { type: 'mcp_open_config' }
  | { type: 'mcp_reload' }
  | { type: 'run_mcp_prompt'; server: string; prompt: string }
  | { type: 'stop' }
  | { type: 'new_chat' }
  | { type: 'open_session'; id: string }
  | { type: 'delete_session'; id: string }
  | { type: 'rename_session'; id: string; title: string }
  | { type: 'select_model'; model: string }
  /** tokens: 0 = automatic */
  | { type: 'set_context'; model: string; tokens: number }
  | { type: 'select_mode'; mode: ChatMode }
  | { type: 'select_permission_mode'; mode: PermissionMode }
  | { type: 'approval_response'; id: string; decision: ApprovalDecision }
  | { type: 'question_response'; id: string; response: QuestionResponse }
  | { type: 'undo_turn'; turnId: string }
  | { type: 'open_diff'; path: string; proposed: string }
  | { type: 'open_file'; path: string; line?: number }
  | { type: 'open_terminal'; command: string; cwd?: string; shellPath?: string }
  | { type: 'refresh_models' }
  | { type: 'pull_model'; model: string; purpose?: ModelPurpose }
  | { type: 'cancel_pull' }
  | { type: 'open_external'; url: string }
  | { type: 'open_settings' }
  | { type: 'insert_code'; code: string }
  | { type: 'new_file'; code: string; language?: string };
