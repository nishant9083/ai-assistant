import type { Message, ToolCallPart, Usage } from '../protocol/messages';

export interface ModelCapabilities {
  completion: boolean;
  tools: boolean;
  vision: boolean;
  thinking: boolean;
  /** fill-in-the-middle (inline completions) */
  insert: boolean;
  embedding: boolean;
  /** maximum context window the model supports */
  contextLength?: number;
  parameterSize?: string;
  quantization?: string;
  family?: string;
  /** model runs on a remote service (e.g. Ollama `:cloud` models) */
  remote: boolean;
  /** where the capability data came from */
  source: 'reported' | 'inferred' | 'override';
}

export interface ModelInfo {
  id: string;
  provider: string;
  sizeBytes?: number;
  modifiedAt?: string;
  /** present when the listing endpoint already reports capabilities */
  capabilities?: ModelCapabilities;
}

export interface RunningModel {
  id: string;
  sizeBytes: number;
  vramBytes: number;
  contextLength?: number;
}

export interface JsonSchema {
  type: string;
  properties?: Record<string, unknown>;
  required?: string[];
  [k: string]: unknown;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: JsonSchema;
}

export interface ChatOptions {
  temperature?: number;
  /** context window to allocate (Ollama `num_ctx`) */
  numCtx?: number;
  maxTokens?: number;
  /** request reasoning output from thinking models */
  think?: boolean;
  /** constrain output to JSON */
  format?: 'json';
}

export interface ChatRequest {
  model: string;
  system?: string;
  messages: Message[];
  tools?: ToolSpec[];
  options?: ChatOptions;
}

export type ChatChunk =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool_call'; call: ToolCallPart }
  | { type: 'usage'; usage: Usage }
  | { type: 'done'; reason?: string };

export interface GenerateRequest {
  model: string;
  prompt: string;
  /** text after the cursor, for fill-in-the-middle */
  suffix?: string;
  system?: string;
  raw?: boolean;
  options?: ChatOptions & { stop?: string[]; topP?: number };
}

export interface EmbedRequest {
  model: string;
  input: string[];
}

/** Names of common embedding models, for servers that don't say which models embed. */
export const EMBEDDING_NAME = /embed|(^|[/:_-])(bge|e5|gte|minilm|arctic-embed|jina-embeddings)([/:_.-]|$)/i;

export interface LLMProvider {
  readonly id: string;
  readonly displayName: string;
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  getCapabilities(model: string, signal?: AbortSignal): Promise<ModelCapabilities>;
  chat(req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatChunk>;
  generate?(req: GenerateRequest, signal: AbortSignal): Promise<string>;
  /** one vector per input, in order (embedding models only; see core/index) */
  embed?(req: EmbedRequest, signal: AbortSignal): Promise<number[][]>;
  runningModels?(signal?: AbortSignal): Promise<RunningModel[]>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly kind: 'connection' | 'http' | 'model' | 'aborted' | 'unknown',
    readonly status?: number
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/**
 * The response stream ended before the server's final message (or broke off with a network error):
 * the reply is incomplete, so say so instead of treating it as finished.
 */
export function incompleteReplyError(server: string, cause?: unknown): ProviderError {
  const detail = cause instanceof Error ? ` (${cause.message})` : '';
  return new ProviderError(
    `The connection to ${server} closed before the model finished its reply${detail}, so the reply is incomplete. ` +
      'The server may have stopped (crash, out of memory, restart), or a proxy or tunnel in between dropped the connection — ' +
      "check the server's log, then try again.",
    'connection'
  );
}

export function isAbortError(err: unknown): boolean {
  return (err instanceof ProviderError && err.kind === 'aborted') || (err instanceof Error && err.name === 'AbortError');
}
