import type { CapabilityService } from '../capabilities/capabilityService';
import type { CoreConfig } from '../config/types';
import { newId } from '../protocol/messages';
import type { ChatOptions, LLMProvider } from '../providers/types';

export interface LlmDeps {
  provider: () => LLMProvider;
  config: () => CoreConfig;
  capabilities: CapabilityService;
}

/** The small "utility" model for background jobs (titles, summaries), falling back to the chat model. */
export function utilityModel(cfg: CoreConfig): string {
  return cfg.models.utility || cfg.models.chat;
}

/** One-shot completion: system + single user message → text. Thinking is disabled for speed. */
export async function completeText(
  deps: LlmDeps,
  o: { model: string; system: string; user: string; signal: AbortSignal; options?: ChatOptions }
): Promise<string> {
  const caps = await deps.capabilities.get(o.model, o.signal).catch(() => undefined);
  let text = '';
  for await (const chunk of deps.provider().chat(
    {
      model: o.model,
      system: o.system,
      messages: [{ id: newId('m'), role: 'user', createdAt: Date.now(), parts: [{ type: 'text', text: o.user }] }],
      options: {
        temperature: 0.2,
        numCtx: deps.capabilities.effectiveContext(o.model),
        think: caps?.thinking ? false : undefined,
        ...o.options,
      },
    },
    o.signal
  )) {
    if (chunk.type === 'text') {
      text += chunk.text;
    }
  }
  return text.trim();
}
