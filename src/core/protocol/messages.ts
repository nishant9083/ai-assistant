/**
 * Provider-neutral conversation model shared by core, hosts and the webview.
 * Must stay free of runtime dependencies (type-only + tiny helpers) so the webview can import it.
 */

export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface TextPart {
  type: 'text';
  text: string;
}

export interface ThinkingPart {
  type: 'thinking';
  text: string;
}

export interface ImagePart {
  type: 'image';
  mimeType: string;
  /** base64 without data: prefix */
  data: string;
  /** file name or caption, e.g. "shot.png" or "page 3 (scanned page)" */
  label?: string;
  /** the document this image was taken from (e.g. a PDF page); shown with that attachment, not on its own */
  from?: string;
  /** the inline @reference that attached it, e.g. "@docs/shot.png" */
  mention?: string;
}

/** Content the user attached to a message (file, folder listing, selection, problems). */
export interface AttachmentPart {
  type: 'attachment';
  kind: 'file' | 'folder' | 'selection' | 'problems' | 'codebase';
  /** short label for the chip, e.g. "app.ts" or "Selection (app.ts:10-20)" */
  label: string;
  path?: string;
  content: string;
  truncated?: boolean;
  /** short extra info for the chip, e.g. "PDF, pages 1-5 of 40" */
  detail?: string;
  /** the inline @reference in the message text that attached it, e.g. "@src/app.ts" (no chip is shown for it) */
  mention?: string;
}

export interface ToolCallPart {
  type: 'tool_call';
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ToolResultMeta {
  /** unified diff of a file change */
  diff?: string;
  path?: string;
  added?: number;
  removed?: number;
  exitCode?: number | null;
  timedOut?: boolean;
  command?: string;
  cwd?: string;
  /** run_command: the shell it ran in ("Git Bash") and its executable */
  shell?: string;
  shellPath?: string;
  /** run_command: workspace environments that were active, e.g. "Python venv .venv" */
  envs?: string;
  /** run_command: the background job it became */
  job?: number;
  /** ask_user: the answers, or dismissed */
  answers?: { question: string; answer: string; custom?: boolean }[];
  dismissed?: boolean;
}

export interface ToolResultPart {
  type: 'tool_result';
  callId: string;
  name: string;
  content: string;
  isError?: boolean;
  /** images the tool returned (a picture read with read_file, an MCP screenshot, …) */
  images?: ImagePart[];
  /** one-line description of the call, e.g. "Read src/app.ts" */
  summary?: string;
  durationMs?: number;
  meta?: ToolResultMeta;
  /** how the call was approved */
  approval?: { by: 'rule' | 'mode' | 'classifier' | 'user' | 'session'; detail?: string };
}

export type Part = TextPart | ThinkingPart | ImagePart | AttachmentPart | ToolCallPart | ToolResultPart;

/** How an attachment is presented to the model. */
export function renderAttachment(p: AttachmentPart): string {
  const attrs = `kind="${p.kind}"${p.path ? ` path="${p.path}"` : ''}${p.mention ? ` mention="${p.mention}"` : ''}${p.truncated ? ' truncated="true"' : ''}`;
  return `<attachment ${attrs}>\n${p.content}\n</attachment>`;
}

export interface Usage {
  promptTokens?: number;
  completionTokens?: number;
  /** generation speed measured by the provider */
  tokensPerSecond?: number;
}

export type MessageStatus = 'complete' | 'cancelled' | 'error';

export interface Message {
  id: string;
  role: Role;
  parts: Part[];
  createdAt: number;
  model?: string;
  usage?: Usage;
  status?: MessageStatus;
  /** error text when status === 'error' */
  error?: string;
}

export function textOf(message: Pick<Message, 'parts'>): string {
  return message.parts
    .filter((p): p is TextPart => p.type === 'text')
    .map(p => p.text)
    .join('');
}

let counter = 0;
export function newId(prefix = 'm'): string {
  counter = (counter + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
