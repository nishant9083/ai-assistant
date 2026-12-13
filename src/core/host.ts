/**
 * Everything core needs from the environment it runs in (VS Code extension today, CLI later).
 * Core code must only talk to the outside world through this interface.
 */
import type { SearchHit, SearchOptions } from './index/search';

/** Where the built-in skills and agents are, and which the user switched off. */
export interface BuiltinSource {
  /** folder with skills/<name>/SKILL.md and agents/<name>.md */
  dir: string;
  /** names switched off */
  disabled?: string[];
}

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
  /** the user's home folder (filled by core when the host leaves it out) */
  home?: string;
  /** CodePilot's user folder, ~/.codepilot (filled by core) */
  userDir?: string;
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

/** A code symbol (class, function, …) as reported by a language server. Lines are 1-based. */
export interface SymbolInfo {
  name: string;
  /** lower-case kind: class, function, method, interface, variable, … */
  kind: string;
  /** absolute path */
  path: string;
  line: number;
  endLine?: number;
  /** enclosing symbol, e.g. the class of a method */
  container?: string;
  /** e.g. a function signature or type */
  detail?: string;
  /** nested symbols (file outline only) */
  children?: SymbolInfo[];
}

/** A position in a file. Lines and columns are 1-based. */
export interface CodeLocation {
  /** absolute path */
  path: string;
  line: number;
  column: number;
  endLine?: number;
}

export interface CallInfo {
  symbol: SymbolInfo;
  /** lines in the caller (incoming) or in the current function (outgoing) where the calls are */
  lines: number[];
}

/**
 * Code navigation backed by language servers (in VS Code: the installed language extensions).
 * Positions are 1-based. Every method resolves to empty results when no language support is available.
 */
export interface CodeIntel {
  workspaceSymbols(query: string, signal?: AbortSignal): Promise<SymbolInfo[]>;
  documentSymbols(path: string): Promise<SymbolInfo[]>;
  definitions(path: string, line: number, column: number): Promise<CodeLocation[]>;
  references(path: string, line: number, column: number, includeDeclaration: boolean): Promise<CodeLocation[]>;
  /** undefined when there is no callable at that position */
  calls(
    path: string,
    line: number,
    column: number,
    direction: 'incoming' | 'outgoing'
  ): Promise<{ item: SymbolInfo; calls: CallInfo[] } | undefined>;
}

/** Search in the workspace index (semantic + keyword); see core/index. */
export interface CodebaseSearch {
  /** whether a search can run now; note says e.g. that the index is still being built */
  state(): { available: boolean; note?: string };
  search(query: string, opts: SearchOptions, signal: AbortSignal): Promise<SearchHit[]>;
}

export interface Host {
  readonly name: 'vscode' | 'cli';
  log: Logger;
  /** compiler / linter problems; optional (a CLI may not have them) */
  diagnostics?(path?: string): Promise<DiagnosticInfo[]>;
  /** code navigation through language servers; optional */
  codeIntel?: CodeIntel;
  /** the workspace index, when the host has one switched on */
  codebase?: CodebaseSearch;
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
  /** the user's home folder, where ~/.codepilot is; default os.homedir() */
  homeDir?(): string;
  /** CodePilot's built-in skills and agents (a folder with skills/ and agents/); undefined when switched off */
  builtins?(): BuiltinSource | undefined;
  /** stable id for the current workspace (used to group sessions) */
  workspaceId(): string | undefined;
  environment(): Promise<EnvironmentInfo>;
}
