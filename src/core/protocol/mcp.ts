/** MCP state shown in the UI (type-only). */

export type McpStatus = 'disabled' | 'untrusted' | 'stopped' | 'starting' | 'running' | 'error';

export interface McpToolView {
  /** name on the server */
  name: string;
  /** name as exposed to the model, e.g. mcp__github__create_issue */
  toolName: string;
  description?: string;
  enabled: boolean;
  readOnly: boolean;
}

export interface McpPromptArgument {
  name: string;
  description?: string;
  required?: boolean;
}

export interface McpPromptView {
  name: string;
  description?: string;
  arguments: McpPromptArgument[];
}

export interface McpServerView {
  name: string;
  status: McpStatus;
  error?: string;
  source: string;
  scope: 'user' | 'workspace';
  transport: string;
  /** command line or URL */
  target: string;
  tools: McpToolView[];
  prompts: McpPromptView[];
}
