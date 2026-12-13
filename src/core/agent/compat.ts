/**
 * Prompt-based ("compat") tool calling for models without native tool support.
 * Tools are described in the system prompt; the model writes <tool_call>{json}</tool_call>
 * blocks in its reply; results are sent back as user messages with <tool_result> blocks.
 * Experimental: reliability depends heavily on the model.
 */
import { ImagePart, Message, newId, Part, ToolCallPart } from '../protocol/messages';
import { toolImageCaption } from '../util/images';
import type { ToolSpec } from '../providers/types';

const CALL_RE = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g;

export function compatToolPrompt(tools: ToolSpec[]): string {
  const list = tools.map(t => `## ${t.name}\n${t.description}\nParameters (JSON schema): ${JSON.stringify(t.parameters)}`).join('\n\n');
  return `# Tools
You can call tools to inspect the workspace. To call a tool, write exactly this (one block per call):

<tool_call>
{"name": "TOOL_NAME", "arguments": {"param": "value"}}
</tool_call>

Rules:
- The JSON must be valid. Use only the tools listed below.
- After writing your tool call(s), STOP your reply and wait. The results will arrive in the next message inside <tool_result> blocks.
- Never invent tool results. When you have enough information, answer normally without any <tool_call> block.

${list}`;
}

function parseJsonLoose(raw: string): unknown {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    // common small-model mistake: trailing commas
    return JSON.parse(cleaned.replace(/,\s*([}\]])/g, '$1'));
  }
}

export interface ParsedCalls {
  calls: ToolCallPart[];
  /** blocks that could not be parsed, reported back to the model */
  errors: string[];
}

export function parseCompatCalls(text: string): ParsedCalls {
  const calls: ToolCallPart[] = [];
  const errors: string[] = [];
  for (const m of text.matchAll(CALL_RE)) {
    try {
      const obj = parseJsonLoose(m[1]) as { name?: unknown; arguments?: unknown; parameters?: unknown };
      if (typeof obj?.name !== 'string') {
        throw new Error('missing "name"');
      }
      const args = (obj.arguments ?? obj.parameters ?? {}) as Record<string, unknown>;
      calls.push({ type: 'tool_call', id: newId('call'), name: obj.name, args });
    } catch (e) {
      errors.push(`Could not parse tool call ${m[1].slice(0, 200)}: ${(e as Error).message}`);
    }
  }
  return { calls, errors };
}

/** Rewrite native-format history so a model without tool support can follow it. */
export function toCompatHistory(messages: Message[]): Message[] {
  return messages.map(m => {
    if (m.role === 'tool') {
      const results = m.parts.filter((p): p is Extract<Part, { type: 'tool_result' }> => p.type === 'tool_result');
      const text = results
        .map(r => {
          const caption = r.images?.length ? `\n${toolImageCaption(r)}` : '';
          return `<tool_result name="${r.name}"${r.isError ? ' error="true"' : ''}>\n${r.content}${caption}\n</tool_result>`;
        })
        .join('\n\n');
      const images: ImagePart[] = results.flatMap(r => r.images ?? []);
      return { ...m, role: 'user', parts: [{ type: 'text', text }, ...images] };
    }
    if (m.role === 'assistant' && m.parts.some(p => p.type === 'tool_call')) {
      const text = m.parts
        .filter(p => p.type === 'text')
        .map(p => (p as { text: string }).text)
        .join('');
      if (text.includes('<tool_call>')) {
        return { ...m, parts: [{ type: 'text', text }] };
      }
      const calls = m.parts
        .filter(p => p.type === 'tool_call')
        .map(p => {
          const c = p as ToolCallPart;
          return `<tool_call>\n${JSON.stringify({ name: c.name, arguments: c.args })}\n</tool_call>`;
        })
        .join('\n');
      return { ...m, parts: [{ type: 'text', text: (text ? text + '\n' : '') + calls }] };
    }
    return m;
  });
}
