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
  /** shell used by run_command, e.g. "Git Bash (C:\...\bash.exe)" (filled by core, see util/shell.ts) */
  shell?: string;
  /** syntax guidance for that shell */
  shellSyntax?: string;
  /** every shell run_command can use, the default first (filled by core) */
  shells?: { id: string; label: string; path: string; syntax: string }[];
  /** workspace environments activated in commands, e.g. "Python venv .venv" (filled by core) */
  commandEnvs?: string;
  workspaceName?: string;
  workspaceRoot?: string;
  activeEditor?: EditorContext;
}

export interface DiagnosticInfo {
  /** workspace-relative path */
  path: string;
  line: number;
  column: number;
  severity: 'error' | 'warning' | 'info' | 'hint';
  message: string;
  source?: string;
}

export interface Host {
  readonly name: 'vscode' | 'cli';
  log: Logger;
  /** compiler / linter problems; optional (a CLI may not have them) */
  diagnostics?(path?: string): Promise<DiagnosticInfo[]>;
  /** path to a ripgrep binary if available */
  ripgrepPath?(): string | undefined;
  /** extra ignore globs from host settings (e.g. files.exclude) */
  extraIgnores?(): string[];
  /** read a file, preferring unsaved editor content; undefined if it does not exist */
  readText?(abs: string): Promise<string | undefined>;
  /** write a file through the editor (keeps open documents and undo in sync) */
  writeText?(abs: string, content: string): Promise<void>;
  deleteFile?(abs: string): Promise<void>;
  /** directory for sessions, checkpoints, caches */
  storageDir(): string;
  workspaceRoot(): string | undefined;
  /** stable id for the current workspace (used to group sessions) */
  workspaceId(): string | undefined;
  environment(): Promise<EnvironmentInfo>;
}
