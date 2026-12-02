import { Message, newId, Part, renderAttachment } from '../protocol/messages';
import { readNdjson } from './ndjson';
import { toolImageCaption } from '../util/images';
import {
  ChatChunk,
  ChatRequest,
  GenerateRequest,
  LLMProvider,
  ModelCapabilities,
  ModelInfo,
  ProviderError,
  RunningModel,
  incompleteReplyError,
  EmbedRequest,
} from './types';

interface OllamaMessage {
  role: string;
  content: string;
  thinking?: string;
  images?: string[];
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[];
  tool_name?: string;
}

interface OllamaChatLine {
  message?: OllamaMessage;
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  eval_duration?: number;
  error?: string;
}

interface OllamaTagModel {
  name: string;
  model?: string;
  size?: number;
  modified_at?: string;
  remote_host?: string;
  details?: {
    family?: string;
    parameter_size?: string;
    quantization_level?: string;
    context_length?: number;
  };
  capabilities?: string[];
}

export interface OllamaProviderOptions {
  baseUrl: string;
  /** extra headers, e.g. for a proxy */
  headers?: Record<string, string>;
}

export class OllamaProvider implements LLMProvider {
  readonly id = 'ollama';
  readonly displayName = 'Ollama';
  private readonly baseUrl: string;

  constructor(private readonly opts: OllamaProviderOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
  }

  // ---------------------------------------------------------------- HTTP

  private async request(path: string, init: RequestInit & { signal?: AbortSignal }): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(this.baseUrl + path, {
        ...init,
        headers: { 'Content-Type': 'application/json', ...this.opts.headers, ...(init.headers as Record<string, string>) },
      });
    } catch (err) {
      if (init.signal?.aborted) {
        throw new ProviderError('Request cancelled', 'aborted');
      }
      throw new ProviderError(`Cannot reach Ollama at ${this.baseUrl}. Is it running? (${(err as Error).message})`, 'connection');
    }
    if (!res.ok) {
      let detail = '';
      try {
        const body = await res.text();
        detail = (JSON.parse(body) as { error?: string }).error ?? body;
      } catch {
        // ignore
      }
      const kind = res.status === 404 || /model|support/i.test(detail) ? 'model' : 'http';
      throw new ProviderError(detail || `Ollama returned HTTP ${res.status}`, kind, res.status);
    }
    return res;
  }

  private async getJson<T>(path: string, signal?: AbortSignal, body?: unknown): Promise<T> {
    const res = await this.request(path, {
      method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    return (await res.json()) as T;
  }

  // ---------------------------------------------------------------- models

  async version(signal?: AbortSignal): Promise<string> {
    const v = await this.getJson<{ version: string }>('/api/version', signal);
    return v.version;
  }

  /** Download a model (`ollama pull`), reporting progress (0–1 once sizes are known). */
  async pull(model: string, onProgress: (p: { status: string; fraction?: number }) => void, signal?: AbortSignal): Promise<void> {
    const res = await this.request('/api/pull', { method: 'POST', body: JSON.stringify({ model, stream: true }), signal });
    if (!res.body) {
      throw new ProviderError('Ollama sent no pull progress', 'http');
    }
    for await (const line of readNdjson<{ status?: string; total?: number; completed?: number; error?: string }>(res.body)) {
      if (line.error) {
        throw new ProviderError(line.error, 'model');
      }
      const fraction = line.total ? Math.min(1, (line.completed ?? 0) / line.total) : undefined;
      onProgress({ status: line.status ?? '', fraction });
    }
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const data = await this.getJson<{ models: OllamaTagModel[] }>('/api/tags', signal);
    return (data.models ?? []).map(m => ({
      id: m.name,
      provider: this.id,
      sizeBytes: m.size,
      modifiedAt: m.modified_at,
      capabilities: m.capabilities ? this.capsFromTag(m) : undefined,
    }));
  }

  private capsFromTag(m: OllamaTagModel): ModelCapabilities {
    const c = new Set(m.capabilities ?? []);
    return {
      completion: c.has('completion'),
      tools: c.has('tools'),
      vision: c.has('vision'),
      thinking: c.has('thinking'),
      insert: c.has('insert'),
      embedding: c.has('embedding'),
      contextLength: m.details?.context_length,
      parameterSize: m.details?.parameter_size,
      quantization: m.details?.quantization_level,
      family: m.details?.family,
      remote: isRemote(m.name, m.remote_host),
      source: 'reported',
    };
  }

  async getCapabilities(model: string, signal?: AbortSignal): Promise<ModelCapabilities> {
    const info = await this.getJson<{
      capabilities?: string[];
      template?: string;
      details?: OllamaTagModel['details'];
      model_info?: Record<string, unknown>;
      remote_host?: string;
    }>('/api/show', signal, { model });

    let contextLength: number | undefined;
    for (const [k, v] of Object.entries(info.model_info ?? {})) {
      if (k.endsWith('.context_length') && typeof v === 'number') {
        contextLength = v;
      }
    }
    contextLength ??= info.details?.context_length;

    const base = {
      contextLength,
      parameterSize: info.details?.parameter_size,
      quantization: info.details?.quantization_level,
      family: info.details?.family,
      remote: isRemote(model, info.remote_host),
    };

    if (info.capabilities) {
      const c = new Set(info.capabilities);
      return {
        ...base,
        completion: c.has('completion'),
        tools: c.has('tools'),
        vision: c.has('vision'),
        thinking: c.has('thinking'),
        insert: c.has('insert'),
        embedding: c.has('embedding'),
        source: 'reported',
      };
    }

    // Older Ollama: infer from the prompt template.
    const t = info.template ?? '';
    return {
      ...base,
      completion: true,
      tools: /\.Tools\b/.test(t),
      vision: false,
      thinking: /\.Think\b/.test(t),
      insert: /\.Suffix\b/.test(t),
      embedding: false,
      source: 'inferred',
    };
  }

  async runningModels(signal?: AbortSignal): Promise<RunningModel[]> {
    const data = await this.getJson<{
      models: { name: string; size: number; size_vram: number; context_length?: number }[];
    }>('/api/ps', signal);
    return (data.models ?? []).map(m => ({
      id: m.name,
      sizeBytes: m.size,
      vramBytes: m.size_vram,
      contextLength: m.context_length,
    }));
  }

  // ---------------------------------------------------------------- chat

  async *chat(req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatChunk> {
    const messages: OllamaMessage[] = [];
    if (req.system) {
      messages.push({ role: 'system', content: req.system });
    }
    for (const m of req.messages) {
      messages.push(...toOllamaMessages(m));
    }

    const body: Record<string, unknown> = {
      model: req.model,
      messages,
      stream: true,
      options: buildOptions(req.options),
    };
    if (req.tools?.length) {
      body.tools = req.tools.map(t => ({ type: 'function', function: t }));
    }
    if (req.options?.think !== undefined) {
      body.think = req.options.think;
    }
    if (req.options?.format) {
      body.format = req.options.format;
    }

    const res = await this.request('/api/chat', { method: 'POST', body: JSON.stringify(body), signal });
    if (!res.body) {
      throw new ProviderError('Empty response from Ollama', 'http');
    }

    try {
      for await (const line of readNdjson<OllamaChatLine>(res.body)) {
        if (line.error) {
          throw new ProviderError(line.error, 'model');
        }
        const msg = line.message;
        if (msg?.thinking) {
          yield { type: 'thinking', text: msg.thinking };
        }
        if (msg?.content) {
          yield { type: 'text', text: msg.content };
        }
        for (const tc of msg?.tool_calls ?? []) {
          yield {
            type: 'tool_call',
            call: {
              type: 'tool_call',
              id: newId('call'),
              name: tc.function.name,
              args: normalizeArgs(tc.function.arguments),
            },
          };
        }
        if (line.done) {
          const tps = line.eval_count && line.eval_duration ? line.eval_count / (line.eval_duration / 1e9) : undefined;
          yield {
            type: 'usage',
            usage: {
              promptTokens: line.prompt_eval_count,
              completionTokens: line.eval_count,
              tokensPerSecond: tps,
            },
          };
          yield { type: 'done', reason: line.done_reason };
          return;
        }
      }
    } catch (err) {
      if (signal.aborted) {
        throw new ProviderError('Request cancelled', 'aborted');
      }
      // a network error mid-stream ("terminated", "socket hang up"), not an error Ollama reported
      throw err instanceof ProviderError || err instanceof SyntaxError ? err : incompleteReplyError('Ollama', err);
    }
    if (signal.aborted) {
      throw new ProviderError('Request cancelled', 'aborted');
    }
    // the stream ended without Ollama's final "done" message
    throw incompleteReplyError('Ollama');
  }

  /** /api/embed; inputs longer than the model's context are truncated by Ollama */
  async embed(req: EmbedRequest, signal: AbortSignal): Promise<number[][]> {
    const res = await this.request('/api/embed', {
      method: 'POST',
      signal,
      body: JSON.stringify({ model: req.model, input: req.input, truncate: true }),
    });
    const data = (await res.json()) as { embeddings?: number[][] };
    if (!Array.isArray(data.embeddings) || data.embeddings.length !== req.input.length) {
      throw new ProviderError(`${req.model} returned no embeddings — is it an embedding model?`, 'model');
    }
    return data.embeddings;
  }

  async generate(req: GenerateRequest, signal: AbortSignal): Promise<string> {
    const body: Record<string, unknown> = {
      model: req.model,
      prompt: req.prompt,
      stream: false,
      options: { ...buildOptions(req.options), stop: req.options?.stop, top_p: req.options?.topP },
    };
    if (req.suffix !== undefined) {
      body.suffix = req.suffix;
    }
    if (req.system) {
      body.system = req.system;
    }
    if (req.raw) {
      body.raw = true;
    }
    if (req.options?.think !== undefined) {
      body.think = req.options.think;
    }
    const res = await this.request('/api/generate', { method: 'POST', body: JSON.stringify(body), signal });
    const data = (await res.json()) as { response?: string };
    return data.response ?? '';
  }
}

function isRemote(name: string, remoteHost?: string): boolean {
  return !!remoteHost || /[:-]cloud$/.test(name);
}

function buildOptions(o: ChatRequest['options']): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (o?.temperature !== undefined) {
    out.temperature = o.temperature;
  }
  if (o?.numCtx) {
    out.num_ctx = o.numCtx;
  }
  if (o?.maxTokens) {
    out.num_predict = o.maxTokens;
  }
  return out;
}

function normalizeArgs(a: unknown): Record<string, unknown> {
  if (typeof a === 'string') {
    try {
      return JSON.parse(a) as Record<string, unknown>;
    } catch {
      return { _raw: a };
    }
  }
  return (a as Record<string, unknown>) ?? {};
}

/** Convert one neutral message into one or more Ollama messages. */
export function toOllamaMessages(m: Message): OllamaMessage[] {
  if (m.role === 'tool') {
    const results = m.parts.filter((p): p is Extract<Part, { type: 'tool_result' }> => p.type === 'tool_result');
    const out: OllamaMessage[] = results.map(p => ({ role: 'tool', content: p.content, tool_name: p.name }));
    // images go in a user message after the results: chat templates often drop images on tool messages
    for (const p of results) {
      if (p.images?.length) {
        out.push({ role: 'user', content: toolImageCaption(p), images: p.images.map(i => i.data) });
      }
    }
    return out;
  }
  const out: OllamaMessage = { role: m.role, content: '' };
  const attachments: string[] = [];
  for (const p of m.parts) {
    switch (p.type) {
      case 'text':
        out.content += p.text;
        break;
      case 'attachment':
        attachments.push(renderAttachment(p));
        break;
      case 'image':
        (out.images ??= []).push(p.data);
        break;
      case 'tool_call':
        (out.tool_calls ??= []).push({ function: { name: p.name, arguments: p.args } });
        break;
      // thinking is not sent back; tool results only live on tool messages
    }
  }
  if (attachments.length) {
    out.content = [...attachments, out.content].filter(Boolean).join('\n\n');
  }
  return [out];
}
