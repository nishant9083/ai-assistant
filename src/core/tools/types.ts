import type { Host } from '../host';
import type { ChatMode } from '../protocol/models';
import type { JsonSchema, ToolSpec } from '../providers/types';

/** How dangerous a tool is; drives permissions (Phase 2). */
export type ToolRisk = 'none' | 'read' | 'write' | 'execute' | 'network';

export interface ToolContext {
  workspaceRoot: string | undefined;
  signal: AbortSignal;
  host: Host;
  /** max characters a result may contain before it is truncated */
  maxResultChars: number;
}

export interface ToolResult {
  content: string;
  isError?: boolean;
}

export interface Tool<A = Record<string, unknown>> {
  name: string;
  description: string;
  parameters: JsonSchema;
  risk: ToolRisk;
  /** chat modes in which the tool is offered */
  modes: ChatMode[];
  /** one-line human description of a call, e.g. "Read src/app.ts" */
  summarize(args: A): string;
  execute(args: A, ctx: ToolContext): Promise<ToolResult>;
}

export class ToolError extends Error {}

export function toSpec(t: Tool<never>): ToolSpec {
  return { name: t.name, description: t.description, parameters: t.parameters };
}

/** Light JSON-schema check: required keys and primitive types. Returns an error string or undefined. */
export function validateArgs(schema: JsonSchema, args: Record<string, unknown>): string | undefined {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return 'Arguments must be a JSON object.';
  }
  for (const key of schema.required ?? []) {
    if (args[key] === undefined || args[key] === null || args[key] === '') {
      return `Missing required argument "${key}".`;
    }
  }
  const props = (schema.properties ?? {}) as Record<string, { type?: string; enum?: unknown[] }>;
  for (const [key, value] of Object.entries(args)) {
    const p = props[key];
    if (!p || value === undefined || value === null) {
      continue;
    }
    const t = p.type;
    const actual = Array.isArray(value) ? 'array' : typeof value;
    const ok =
      !t ||
      (t === 'integer' ? typeof value === 'number' && Number.isInteger(value) : t === actual) ||
      (t === 'number' && actual === 'number');
    if (!ok) {
      // tolerate numbers/booleans sent as strings by small models
      if ((t === 'integer' || t === 'number') && typeof value === 'string' && value.trim() !== '' && !isNaN(Number(value))) {
        args[key] = Number(value);
        continue;
      }
      if (t === 'boolean' && (value === 'true' || value === 'false')) {
        args[key] = value === 'true';
        continue;
      }
      return `Argument "${key}" must be of type ${t}, got ${actual}.`;
    }
    if (p.enum && !p.enum.includes(value)) {
      return `Argument "${key}" must be one of: ${p.enum.join(', ')}.`;
    }
  }
  return undefined;
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  const head = Math.floor(max * 0.8);
  const tail = max - head;
  return `${text.slice(0, head)}\n\n… [truncated ${text.length - max} characters] …\n\n${text.slice(-tail)}`;
}
