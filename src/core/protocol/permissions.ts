/** Permission / approval types shared by core, hosts and the webview (type-only). */

export type ToolRisk = 'none' | 'read' | 'write' | 'execute' | 'network';

export type PermissionMode = 'manual' | 'auto' | 'custom';

export type ApprovalPreview =
  | {
      kind: 'diff';
      path: string;
      diff: string;
      isNew: boolean;
      added: number;
      removed: number;
      /** full new content (omitted when large) */ proposed?: string;
    }
  | { kind: 'command'; command: string; cwd: string; shell?: string }
  | { kind: 'args'; args: Record<string, unknown> };

export interface ApprovalRequest {
  id: string;
  sessionId: string;
  callId: string;
  tool: string;
  summary: string;
  risk: ToolRisk;
  /** why the user is being asked */
  reason: string;
  preview?: ApprovalPreview;
  /** rules that "allow for session" / "always allow" would add */
  suggestedRules: string[];
  /** human label for the suggested rules, e.g. "all file edits" or "`npm test` commands" */
  suggestedLabel: string;
}

export type ApprovalAction = 'allow_once' | 'allow_session' | 'allow_always' | 'deny';

export interface ApprovalDecision {
  action: ApprovalAction;
  /** optional note for the model when denying */
  feedback?: string;
}

/** How a tool call ended up being allowed (shown on the tool card). */
export interface ApprovalInfo {
  by: 'rule' | 'mode' | 'classifier' | 'user' | 'session';
  detail?: string;
}

export interface CheckpointInfo {
  turnId: string;
  /** id of the user message that started the turn */
  userMessageId?: string;
  files: string[];
  createdAt: number;
  restored?: boolean;
}
