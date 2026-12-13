import { estimateTokens, messageTokens } from '../agent/agent';
import type { Message } from '../protocol/messages';
import { completeText, LlmDeps, utilityModel } from './llm';

const SUMMARY_SYSTEM = `You compress a conversation between a user and an AI coding agent so the agent can continue the work with only your summary.

Write a concise but complete summary in Markdown with these sections (omit empty ones):
- **Goal**: what the user wants overall.
- **Decisions & constraints**: preferences, requirements, rejected approaches.
- **Work done**: files created/changed (with paths) and what changed, commands run and their outcome.
- **Current state**: what works, what is failing, relevant error messages.
- **Next steps**: open tasks or questions.

Keep exact file paths, function names, error messages and values. Do not invent anything. Max ~400 words.`;

/** Plain-text transcript of messages for summarization. */
export function transcript(messages: Message[], maxChars: number): string {
  const lines: string[] = [];
  for (const m of messages) {
    for (const p of m.parts) {
      switch (p.type) {
        case 'text':
          if (p.text.trim()) {
            lines.push(`${m.role.toUpperCase()}: ${p.text.trim()}`);
          }
          break;
        case 'attachment':
          lines.push(`USER ATTACHED ${p.kind} ${p.path ?? p.label}: ${p.content.slice(0, 600)}`);
          break;
        case 'tool_call':
          lines.push(`AGENT CALLED ${p.name} ${JSON.stringify(p.args).slice(0, 300)}`);
          break;
        case 'tool_result':
          lines.push(
            `RESULT (${p.name}${p.isError ? ', error' : ''}${p.images?.length ? `, ${p.images.length} image(s)` : ''}): ${p.content.slice(0, 500)}`
          );
          break;
      }
    }
  }
  let text = lines.join('\n');
  if (text.length > maxChars) {
    // keep the most recent part; the oldest content matters least
    text = '… (earlier part omitted)\n' + text.slice(text.length - maxChars);
  }
  return text;
}

export interface CompactionPlan {
  /** messages [0, splitIndex) are summarized; the rest are kept verbatim */
  splitIndex: number;
}

/**
 * Decide whether (and where) to compact. `messages` are the messages after any existing summary.
 * Compacts when they exceed `threshold` of `budgetTokens`, keeping recent turns worth up to
 * `keepRatio` of the budget, always splitting at a user message and keeping the last user message.
 */
export function planCompaction(
  messages: Message[],
  budgetTokens: number,
  opts: { threshold?: number; keepRatio?: number; force?: boolean } = {}
): CompactionPlan | undefined {
  const threshold = opts.threshold ?? 0.75;
  const keepRatio = opts.keepRatio ?? 0.35;
  const total = messages.reduce((n, m) => n + messageTokens(m), 0);
  if (!opts.force && total <= budgetTokens * threshold) {
    return undefined;
  }
  const userIdx = messages.map((m, i) => (m.role === 'user' ? i : -1)).filter(i => i >= 0);
  if (userIdx.length === 0) {
    return undefined;
  }
  const lastUser = userIdx[userIdx.length - 1];
  // walk back over user-message boundaries while the kept tail fits
  let split = lastUser;
  let kept = messages.slice(lastUser).reduce((n, m) => n + messageTokens(m), 0);
  for (let k = userIdx.length - 2; k >= 0; k--) {
    const candidate = userIdx[k];
    const extra = messages.slice(candidate, split).reduce((n, m) => n + messageTokens(m), 0);
    if (kept + extra > budgetTokens * keepRatio) {
      break;
    }
    kept += extra;
    split = candidate;
  }
  if (opts.force && split === 0 && messages.length > 1) {
    split = lastUser;
  }
  return split > 0 ? { splitIndex: split } : undefined;
}

export async function summarizeConversation(
  deps: LlmDeps,
  o: { messages: Message[]; previousSummary?: string; signal: AbortSignal }
): Promise<string> {
  const model = utilityModel(deps.config());
  const ctx = deps.capabilities.effectiveContext(model);
  const budgetChars = Math.floor((ctx - 1500) * 3.5 * 0.8);
  const prev = o.previousSummary ? `Summary of the conversation before this part:\n${o.previousSummary}\n\n` : '';
  const body = transcript(o.messages, Math.max(4000, budgetChars - prev.length));
  return completeText(deps, {
    model,
    system: SUMMARY_SYSTEM,
    user: `${prev}Conversation to summarize:\n${body}\n\nWrite the summary now.`,
    signal: o.signal,
    options: { maxTokens: 900 },
  });
}

export { estimateTokens };
