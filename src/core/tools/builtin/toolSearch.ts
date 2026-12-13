/**
 * Deferred tools: rarely needed or numerous tools (code navigation, MCP tools) are not sent with
 * every request — their JSON schemas cost context. The system prompt lists them in one line each
 * (`toolSignature`), and the model loads the ones it needs with `tool_search`; they are offered
 * from its next step on. Calling a deferred tool directly also works.
 */
import type { JsonSchema } from '../../providers/types';
import { Tool, ToolError } from '../types';

const MAX_MATCHES = 5;

/** "find_references(path, line, symbol, include_declaration?)" */
export function toolSignature(t: Tool<never>): string {
  const props = Object.keys(t.parameters.properties ?? {});
  const required = new Set(t.parameters.required ?? []);
  return `${t.name}(${props.map(p => (required.has(p) ? p : `${p}?`)).join(', ')})`;
}

/** The first sentence of a description, at most ~120 characters. */
export function shortDescription(description: string): string {
  const first = description.split(/(?<=[.!?])\s/)[0].trim();
  return first.length > 120 ? `${first.slice(0, 117)}…` : first;
}

const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(w => w.length > 1);

/** Deferred tools matching a query: "select:a,b" by name, otherwise keywords against names and descriptions. */
export function searchTools(pool: Tool<never>[], query: string): Tool<never>[] {
  const q = query.trim();
  const select = /^select:(.*)$/i.exec(q);
  if (select) {
    const names = select[1]
      .split(',')
      .map(n => n.trim())
      .filter(Boolean);
    return pool.filter(t => names.includes(t.name));
  }
  // a tool name given as is
  const exact = pool.filter(t => q.split(/[\s,]+/).includes(t.name));
  if (exact.length) {
    return exact;
  }
  const terms = words(q);
  const scored = pool
    .map(t => {
      const nameWords = words(t.name);
      const descWords = new Set(words(t.description));
      let score = 0;
      for (const term of terms) {
        if (nameWords.includes(term)) {
          score += 3;
        } else if (nameWords.some(w => w.startsWith(term) || term.startsWith(w))) {
          score += 2;
        }
        if (descWords.has(term)) {
          score += 1;
        }
      }
      return { t, score };
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, MAX_MATCHES).map(x => x.t);
}

function describeParams(schema: JsonSchema): string {
  const props = (schema.properties ?? {}) as Record<string, { type?: string; description?: string; enum?: unknown[] }>;
  const required = new Set(schema.required ?? []);
  return Object.entries(props)
    .map(([name, p]) => {
      const type = p.enum ? p.enum.map(v => JSON.stringify(v)).join(' | ') : (p.type ?? 'any');
      return `  - ${name} (${type}${required.has(name) ? '' : ', optional'})${p.description ? `: ${p.description}` : ''}`;
    })
    .join('\n');
}

export const toolSearchTool: Tool<{ query: string }> = {
  name: 'tool_search',
  description:
    'Load tools that are listed under "More tools" in your instructions but not loaded yet. Search by keywords (e.g. "symbol references", "github issue") or give tool names ("find_symbol, file_outline"). The matching tools are described in the result and can be called from your next step.',
  parameters: {
    type: 'object',
    properties: { query: { type: 'string', description: 'Keywords, or tool names separated by commas' } },
    required: ['query'],
  },
  risk: 'none',
  modes: ['ask', 'plan', 'agent'],
  summarize: a => `Search tools: ${a.query}`,
  async execute(a, ctx) {
    const pool = ctx.deferredTools?.() ?? [];
    if (!pool.length) {
      throw new ToolError('There are no more tools to load; all available tools are already loaded.');
    }
    const found = searchTools(pool, a.query ?? '');
    if (!found.length) {
      return {
        content: `No tools match "${a.query}". Tools you can load: ${pool.map(t => t.name).join(', ')}.`,
      };
    }
    ctx.loadTools?.(found.map(t => t.name));
    const body = found.map(t => `## ${t.name}\n${t.description}\nParameters:\n${describeParams(t.parameters) || '  (none)'}`).join('\n\n');
    return {
      content: `Loaded ${found.length} tool${found.length === 1 ? '' : 's'}; call ${found.length === 1 ? 'it' : 'them'} from your next step.\n\n${body}`,
    };
  },
};
