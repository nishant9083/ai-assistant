import { Message, newId, renderAttachment } from '../protocol/messages';
import { toolImageCaption } from '../util/images';
import {
  ChatChunk,
  ChatRequest,
  GenerateRequest,
  LLMProvider,
  ModelCapabilities,
  ModelInfo,
  ProviderError,
  incompleteReplyError,
  EmbedRequest,
  EMBEDDING_NAME,
} from './types';

export interface OpenAICompatibleOptions {
  /** e.g. http://localhost:1234/v1 (LM Studio), http://localhost:8080/v1 (llama.cpp) */
  baseUrl: string;
  apiKey?: string;
  displayName?: string;
}

interface OAIMessage {
  role: string;
  content: string | { type: string; text?: string; image_url?: { url: string } }[] | null;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
  name?: string;
}

/** Convert neutral messages to the OpenAI chat format. */
export function toOpenAIMessages(messages: Message[]): OAIMessage[] {
  const out: OAIMessage[] = [];
  for (const m of messages) {
    if (m.role === 'tool') {
      for (const p of m.parts) {
        if (p.type === 'tool_result') {
          out.push({ role: 'tool', tool_call_id: p.callId, content: p.content });
        }
      }
      // tool messages are text-only in this API: images follow as a user message, after all results
      for (const p of m.parts) {
        if (p.type === 'tool_result' && p.images?.length) {
          out.push({
            role: 'user',
            content: [
              { type: 'text', text: toolImageCaption(p) },
              ...p.images.map(i => ({ type: 'image_url', image_url: { url: `data:${i.mimeType};base64,${i.data}` } })),
            ],
          });
        }
      }
      continue;
    }
    const texts: string[] = [];
    const images: string[] = [];
    const calls: OAIMessage['tool_calls'] = [];
    for (const p of m.parts) {
      if (p.type === 'text') {
        texts.push(p.text);
      } else if (p.type === 'attachment') {
        texts.unshift(renderAttachment(p));
      } else if (p.type === 'image') {
        images.push(`data:${p.mimeType};base64,${p.data}`);
      } else if (p.type === 'tool_call') {
        calls.push({ id: p.id, type: 'function', function: { name: p.name, arguments: JSON.stringify(p.args) } });
      }
    }
    const text = texts.join('\n\n');
    const msg: OAIMessage = {
      role: m.role,
      content: images.length
        ? [{ type: 'text', text }, ...images.map(url => ({ type: 'image_url', image_url: { url } }))]
        : text || (calls.length ? null : ''),
    };
    if (calls.length) {
      msg.tool_calls = calls;
    }
    out.push(msg);
  }
  return out;
}

/**
 * Any server speaking the OpenAI Chat Completions API: LM Studio, llama.cpp server, vLLM, Jan,
 * LocalAI — and (with an API key) hosted services.
 */
export class OpenAICompatibleProvider implements LLMProvider {
  readonly id = 'openai-compatible';
  readonly displayName: string;
  private readonly baseUrl: string;
  private readonly capsCache = new Map<string, ModelCapabilities>();

  constructor(private readonly opts: OpenAICompatibleOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.displayName = opts.displayName ?? 'OpenAI-compatible';
  }

  private async request(path: string, init: RequestInit & { signal?: AbortSignal }): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(this.baseUrl + path, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          ...(this.opts.apiKey ? { Authorization: `Bearer ${this.opts.apiKey}` } : {}),
        },
      });
    } catch (err) {
      if (init.signal?.aborted) {
        throw new ProviderError('Request cancelled', 'aborted');
      }
      throw new ProviderError(`Cannot reach ${this.displayName} at ${this.baseUrl} (${(err as Error).message})`, 'connection');
    }
    if (!res.ok) {
      let detail = '';
      try {
        const body = await res.text();
        const j = JSON.parse(body) as { error?: { message?: string } | string };
        detail = typeof j.error === 'string' ? j.error : (j.error?.message ?? body);
      } catch {
        // ignore
      }
      throw new ProviderError(detail || `HTTP ${res.status}`, res.status === 404 ? 'model' : 'http', res.status);
    }
    return res;
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    // LM Studio's REST API reports type / context / tool support; fall back to /models
    const lmstudio = await this.lmStudioModels(signal).catch(() => undefined);
    if (lmstudio) {
      return lmstudio;
    }
    const res = await this.request('/models', { method: 'GET', signal });
    const data = (await res.json()) as { data?: { id: string }[] };
    return (data.data ?? []).map(m => ({ id: m.id, provider: this.id }));
  }

  private async lmStudioModels(signal?: AbortSignal): Promise<ModelInfo[] | undefined> {
    const root = this.baseUrl.replace(/\/v1$/, '');
    if (root === this.baseUrl) {
      return undefined;
    }
    const res = await fetch(`${root}/api/v0/models`, { signal });
    if (!res.ok) {
      return undefined;
    }
    const data = (await res.json()) as {
      data?: { id: string; type?: string; max_context_length?: number; capabilities?: string[]; state?: string }[];
    };
    if (!data.data) {
      return undefined;
    }
    return data.data.map(m => {
      const embeds = m.type === 'embeddings';
      const caps: ModelCapabilities = {
        completion: !embeds,
        tools: (m.capabilities ?? []).includes('tool_use'),
        vision: m.type === 'vlm',
        thinking: false,
        insert: false,
        embedding: embeds,
        contextLength: m.max_context_length,
        remote: false,
        source: 'reported',
      };
      this.capsCache.set(m.id, caps);
      return { id: m.id, provider: this.id, capabilities: caps };
    });
  }

  /**
   * Capabilities are not part of the OpenAI API. Probe tool support once with a tiny request;
   * the result is cached. Overrides in settings take precedence (handled by CapabilityService).
   */
  async getCapabilities(model: string, signal?: AbortSignal): Promise<ModelCapabilities> {
    const hit = this.capsCache.get(model);
    if (hit) {
      return hit;
    }
    if (EMBEDDING_NAME.test(model)) {
      // an embedding model: no chat, so no tool probe
      const caps: ModelCapabilities = {
        completion: false,
        tools: false,
        vision: false,
        thinking: false,
        insert: false,
        embedding: true,
        remote: false,
        source: 'inferred',
      };
      this.capsCache.set(model, caps);
      return caps;
    }
    let tools = true;
    try {
      await this.request('/chat/completions', {
        method: 'POST',
        signal,
        body: JSON.stringify({
          model,
          max_tokens: 1,
          messages: [{ role: 'user', content: 'hi' }],
          tools: [{ type: 'function', function: { name: 'noop', description: 'no-op', parameters: { type: 'object', properties: {} } } }],
        }),
      });
    } catch (err) {
      if (err instanceof ProviderError && err.kind !== 'connection' && /tool|function/i.test(err.message)) {
        tools = false;
      } else if (err instanceof ProviderError && err.kind === 'connection') {
        throw err;
      }
    }
    const caps: ModelCapabilities = {
      completion: true,
      tools,
      vision: /vision|vl\b|-vl|llava|gpt-4o|gemma-3|pixtral/i.test(model),
      thinking: /r1|reason|think|qwq/i.test(model),
      insert: false,
      embedding: /embed/i.test(model),
      remote: !/localhost|127\.0\.0\.1|0\.0\.0\.0/.test(this.baseUrl),
      source: 'inferred',
    };
    this.capsCache.set(model, caps);
    return caps;
  }

  async *chat(req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatChunk> {
    const messages: OAIMessage[] = [];
    if (req.system) {
      messages.push({ role: 'system', content: req.system });
    }
    messages.push(...toOpenAIMessages(req.messages));
    const body: Record<string, unknown> = {
      model: req.model,
      messages,
      stream: true,
      stream_options: { include_usage: true },
    };
    if (req.options?.temperature !== undefined) {
      body.temperature = req.options.temperature;
    }
    if (req.options?.maxTokens) {
      body.max_tokens = req.options.maxTokens;
    }
    if (req.options?.format === 'json') {
      body.response_format = { type: 'json_object' };
    }
    if (req.tools?.length) {
      body.tools = req.tools.map(t => ({ type: 'function', function: t }));
    }

    const res = await this.request('/chat/completions', { method: 'POST', body: JSON.stringify(body), signal });
    if (!res.body) {
      throw new ProviderError('Empty response', 'http');
    }
    const calls = new Map<number, { id: string; name: string; args: string }>();
    const started = Date.now();
    let completionTokens = 0;
    let usageSent = false;
    // the stream is complete once the server sends [DONE] or a finish_reason (some servers omit [DONE])
    let finished = false;
    try {
      for await (const data of readSse(res.body)) {
        if (data === '[DONE]') {
          finished = true;
          break;
        }
        const j = JSON.parse(data) as {
          choices?: {
            delta?: {
              content?: string | null;
              reasoning_content?: string | null;
              reasoning?: string | null;
              tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[];
            };
            finish_reason?: string | null;
          }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number };
          error?: { message?: string };
        };
        if (j.error) {
          throw new ProviderError(j.error.message ?? 'stream error', 'model');
        }
        if (j.choices?.[0]?.finish_reason) {
          finished = true;
        }
        const delta = j.choices?.[0]?.delta;
        const reasoning = delta?.reasoning_content ?? delta?.reasoning;
        if (reasoning) {
          yield { type: 'thinking', text: reasoning };
        }
        if (delta?.content) {
          completionTokens++;
          yield { type: 'text', text: delta.content };
        }
        for (const tc of delta?.tool_calls ?? []) {
          const cur = calls.get(tc.index) ?? { id: tc.id ?? newId('call'), name: '', args: '' };
          if (tc.id) {
            cur.id = tc.id;
          }
          cur.name += tc.function?.name ?? '';
          cur.args += tc.function?.arguments ?? '';
          calls.set(tc.index, cur);
        }
        if (j.usage) {
          usageSent = true;
          const secs = (Date.now() - started) / 1000;
          yield {
            type: 'usage',
            usage: {
              promptTokens: j.usage.prompt_tokens,
              completionTokens: j.usage.completion_tokens,
              tokensPerSecond: j.usage.completion_tokens && secs > 0 ? j.usage.completion_tokens / secs : undefined,
            },
          };
        }
      }
    } catch (err) {
      if (signal.aborted) {
        throw new ProviderError('Request cancelled', 'aborted');
      }
      // a network error mid-stream ("terminated", "socket hang up"), not an error the server reported
      throw err instanceof ProviderError || err instanceof SyntaxError ? err : incompleteReplyError(this.displayName, err);
    }
    if (signal.aborted) {
      throw new ProviderError('Request cancelled', 'aborted');
    }
    if (!finished) {
      throw incompleteReplyError(this.displayName);
    }
    for (const c of [...calls.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1])) {
      let args: Record<string, unknown>;
      try {
        args = c.args ? (JSON.parse(c.args) as Record<string, unknown>) : {};
      } catch {
        args = { _raw: c.args };
      }
      yield { type: 'tool_call', call: { type: 'tool_call', id: c.id, name: c.name, args } };
    }
    if (!usageSent) {
      yield { type: 'usage', usage: { completionTokens } };
    }
    yield { type: 'done' };
  }

  /** /v1/embeddings */
  async embed(req: EmbedRequest, signal: AbortSignal): Promise<number[][]> {
    const res = await this.request('/embeddings', {
      method: 'POST',
      signal,
      body: JSON.stringify({ model: req.model, input: req.input, encoding_format: 'float' }),
    });
    const data = (await res.json()) as { data?: { embedding: number[]; index?: number }[] };
    if (!Array.isArray(data.data) || data.data.length !== req.input.length) {
      throw new ProviderError(`${req.model} returned no embeddings — is it an embedding model?`, 'model');
    }
    return [...data.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map(d => d.embedding);
  }

  async generate(req: GenerateRequest, signal: AbortSignal): Promise<string> {
    if (req.suffix !== undefined) {
      // FIM via the legacy completions endpoint (supported by llama.cpp server, vLLM, LM Studio for some models)
      const res = await this.request('/completions', {
        method: 'POST',
        signal,
        body: JSON.stringify({
          model: req.model,
          prompt: req.prompt,
          suffix: req.suffix,
          max_tokens: req.options?.maxTokens ?? 128,
          temperature: req.options?.temperature ?? 0.1,
          stop: req.options?.stop,
        }),
      });
      const data = (await res.json()) as { choices?: { text?: string }[] };
      return data.choices?.[0]?.text ?? '';
    }
    let text = '';
    for await (const chunk of this.chat(
      {
        model: req.model,
        system: req.system,
        messages: [{ id: newId('m'), role: 'user', createdAt: Date.now(), parts: [{ type: 'text', text: req.prompt }] }],
        options: { temperature: req.options?.temperature, maxTokens: req.options?.maxTokens },
      },
      signal
    )) {
      if (chunk.type === 'text') {
        text += chunk.text;
      }
    }
    return text;
  }
}

/** Server-sent events: yields the `data:` payload of each event. */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.search(/\r?\n\r?\n/)) >= 0) {
        const event = buffer.slice(0, idx);
        buffer = buffer.slice(buffer[idx] === '\r' ? idx + 4 : idx + 2);
        const data = event
          .split(/\r?\n/)
          .filter(l => l.startsWith('data:'))
          .map(l => l.slice(5).replace(/^ /, ''))
          .join('\n');
        if (data) {
          yield data;
        }
      }
    }
    const rest = buffer.trim();
    if (rest.startsWith('data:')) {
      yield rest.slice(5).trim();
    }
  } finally {
    reader.releaseLock();
  }
}
