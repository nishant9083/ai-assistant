/**
 * Everything core needs from the environment it runs in (VS Code extension today, CLI later).
 * Core code must only talk to the outside world through this interface.
 */

export interface Logger {
  info(msg: string, ...args: unknown[]): void;
  warn(msg: string, ...args: unknown[]): void;
  error(msg: string, ...args: unknown[]): void;
}

export interface EditorContext {
  /** workspace-relative or absolute path */
  path: string;
  languageId?: string;
  selection?: { startLine: number; endLine: number; text: string };
  /** full file text (host may omit for large files) */
  content?: string;
}

export interface EnvironmentInfo {
  os: string;
  shell?: string;
  workspaceName?: string;
  workspaceRoot?: string;
  activeEditor?: EditorContext;
}

export interface Host {
  readonly name: 'vscode' | 'cli';
  log: Logger;
  /** directory for sessions, checkpoints, caches */
  storageDir(): string;
  workspaceRoot(): string | undefined;
  /** stable id for the current workspace (used to group sessions) */
  workspaceId(): string | undefined;
  environment(): Promise<EnvironmentInfo>;
}
