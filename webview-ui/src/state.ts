import type { Message, ToolResultPart, Usage } from '../../src/core/protocol/messages';
import type { MentionItem, PickedFile, ToWebview, WebviewState } from '../../src/core/protocol/webview';

export interface ToolRun {
  callId: string;
  name: string;
  summary: string;
  status: 'running' | 'done' | 'error';
  result?: ToolResultPart;
  /** live output (commands) */
  output?: string;
}

export interface Notice {
  id: number;
  level: 'info' | 'warning';
  code?: string;
  message: string;
}

export interface UiState extends WebviewState {
  /** live tool executions of the running turn */
  toolRuns: Record<string, ToolRun>;
  notices: Notice[];
  ready: boolean;
  /** assistant message currently streaming */
  pending: Message | null;
  lastUsage?: { usage: Usage; contextWindow: number };
  historyOpen: boolean;
  mcpOpen: boolean;
  /** composer text injected by the host */
  prefill?: { text: string; send?: boolean; nonce: number };
  focusNonce: number;
  mentionResults?: { requestId: number; items: MentionItem[] };
  /** files picked with "Upload from computer…", to add as chips */
  picked?: { files: PickedFile[]; nonce: number };
  /** user message being edited in the composer */
  editing?: { messageId: string; text: string; nonce: number };
}

export const initialState: UiState = {
  ready: false,
  connection: { status: 'connecting', provider: 'Ollama', baseUrl: '' },
  models: [],
  currentModel: '',
  session: { id: '', title: '', messages: [] },
  sessions: [],
  busy: false,
  mode: 'agent',
  hasWorkspace: true,
  permissionMode: 'manual',
  approvals: [],
  questions: [],
  canPullModels: false,
  recommendedModels: [],
  rulesFiles: [],
  toolRuns: {},
  notices: [],
  settings: { showThinking: true },
  pending: null,
  historyOpen: false,
  mcpOpen: false,
  mcpServers: [],
  slashCommands: [],
  focusNonce: 0,
};

export type Action =
  | ToWebview
  | { type: 'toggle_history'; open?: boolean }
  | { type: 'toggle_mcp'; open?: boolean }
  | { type: 'start_edit'; messageId: string; text: string }
  | { type: 'cancel_edit' };

function appendDelta(m: Message, kind: 'text' | 'thinking', text: string): Message {
  const parts = m.parts.slice();
  const last = parts[parts.length - 1];
  if (last && last.type === kind) {
    parts[parts.length - 1] = { ...last, text: last.text + text };
  } else {
    parts.push({ type: kind, text });
  }
  return { ...m, parts };
}

function ensurePending(s: UiState, messageId: string, model?: string): Message {
  if (s.pending && s.pending.id === messageId) {
    return s.pending;
  }
  return { id: messageId, role: 'assistant', parts: [], createdAt: Date.now(), model };
}

export function reducer(s: UiState, a: Action): UiState {
  switch (a.type) {
    case 'state': {
      const next: UiState = { ...s, ...a.state, ready: true };
      if (a.state.session) {
        if (a.state.session.id !== s.session.id) {
          next.editing = undefined;
          next.pending = null;
          next.lastUsage = undefined;
          next.toolRuns = {};
          next.notices = [];
        } else if (s.pending && a.state.session.messages.some(m => m.id === s.pending!.id)) {
          next.pending = null;
        }
      }
      if (a.state.busy === false && s.pending && !next.session.messages.some(m => m.id === s.pending!.id)) {
        // turn ended without a persisted message (e.g. cancelled before any output)
        next.pending = null;
      }
      return next;
    }
    case 'agent_event': {
      if (a.sessionId !== s.session.id) {
        return s;
      }
      const ev = a.event;
      switch (ev.type) {
        case 'turn_start':
          return { ...s, notices: [], toolRuns: {} };
        case 'notice':
          return { ...s, notices: [...s.notices, { id: Date.now() + Math.random(), level: ev.level, code: ev.code, message: ev.message }] };
        case 'tool_start':
          return {
            ...s,
            toolRuns: { ...s.toolRuns, [ev.callId]: { callId: ev.callId, name: ev.name, summary: ev.summary, status: 'running' } },
          };
        case 'tool_output': {
          const prev = s.toolRuns[ev.callId];
          if (!prev) {
            return s;
          }
          const output = ((prev.output ?? '') + ev.chunk).slice(-100_000);
          return { ...s, toolRuns: { ...s.toolRuns, [ev.callId]: { ...prev, output } } };
        }
        case 'tool_end': {
          const prev = s.toolRuns[ev.result.callId];
          return {
            ...s,
            toolRuns: {
              ...s.toolRuns,
              [ev.result.callId]: {
                callId: ev.result.callId,
                name: ev.result.name,
                summary: ev.result.summary ?? prev?.summary ?? ev.result.name,
                status: ev.result.isError ? 'error' : 'done',
                result: ev.result,
                output: prev?.output,
              },
            },
          };
        }
        case 'message_start':
          return { ...s, pending: { id: ev.messageId, role: 'assistant', parts: [], createdAt: Date.now(), model: ev.model } };
        case 'text_delta':
          return { ...s, pending: appendDelta(ensurePending(s, ev.messageId), 'text', ev.text) };
        case 'thinking_delta':
          return { ...s, pending: appendDelta(ensurePending(s, ev.messageId), 'thinking', ev.text) };
        case 'tool_call': {
          const p = ensurePending(s, ev.messageId);
          return { ...s, pending: { ...p, parts: [...p.parts, ev.call] } };
        }
        case 'usage':
          return { ...s, lastUsage: { usage: ev.usage, contextWindow: ev.contextWindow } };
        case 'message_end': {
          const exists = s.session.messages.some(m => m.id === ev.message.id);
          const keep = ev.message.parts.length > 0 || ev.message.status === 'error';
          return {
            ...s,
            pending: null,
            session: exists || !keep ? s.session : { ...s.session, messages: [...s.session.messages, ev.message] },
          };
        }
        default:
          return s;
      }
    }
    case 'prefill':
      return { ...s, prefill: { text: a.text, send: a.send, nonce: Date.now() } };
    case 'focus_input':
      return { ...s, focusNonce: s.focusNonce + 1, historyOpen: false };
    case 'show_history':
      return { ...s, historyOpen: a.visible ?? !s.historyOpen, mcpOpen: false };
    case 'show_mcp':
      return { ...s, mcpOpen: a.visible ?? !s.mcpOpen, historyOpen: false };
    case 'toggle_mcp':
      return { ...s, mcpOpen: a.open ?? !s.mcpOpen };
    case 'mention_results':
      return { ...s, mentionResults: { requestId: a.requestId, items: a.items } };
    case 'picked_files':
      return { ...s, picked: { files: a.files, nonce: Date.now() } };
    case 'start_edit':
      return { ...s, editing: { messageId: a.messageId, text: a.text, nonce: Date.now() } };
    case 'cancel_edit':
      return { ...s, editing: undefined };
    case 'toggle_history':
      return { ...s, historyOpen: a.open ?? !s.historyOpen };
    default:
      return s;
  }
}
