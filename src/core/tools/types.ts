import type { Host } from '../host';
import type { ImagePart, ToolResultMeta } from '../protocol/messages';
import type { ChatMode } from '../protocol/models';
import type { ApprovalPreview, ToolRisk } from '../protocol/permissions';
import type { QuestionResponse, UserQuestion } from '../protocol/questions';
import type { RuleTargetKind } from '../permissions/rules';
import type { JsonSchema, ToolSpec } from '../providers/types';
import type { ResolvedShell } from '../util/shell';
import type { BackgroundJobs } from './jobs';
import type { WorkspaceFs } from './workspaceFs';

export type { ToolRisk } from '../protocol/permissions';

export interface ToolContext {
  workspaceRoot: string | undefined;
  signal: AbortSignal;
  host: Host;
  /** max characters a result may contain before it is truncated */
  maxResultChars: number;
  /** file access that respects unsaved editor buffers when the host supports it */
  fs: WorkspaceFs;
  /** must be called before a file is modified (records a checkpoint) */
  beforeWrite(abs: string): Promise<void>;
  /** stream live output (e.g. command output) to the UI */
  emit(chunk: string): void;
  /** shells run_command may use, the default first (undefined = auto-detected) */
  shells?: ResolvedShell[];
  /** activate the workspace's language environments (Python venv, conda, node_modules/.bin) in commands */
  activateEnvs?: boolean;
  commandTimeoutMs: number;
  /** background jobs (run_command background, command_output, stop_command); undefined = commands are killed at their timeout */
  jobs?: BackgroundJobs;
  /** the chat this call belongs to */
  sessionId?: string;
  /** the agent's private scratch folder for this chat (absolute), if any */
  scratchDir?: string;
  /** CodePilot's user folder (~/.codepilot, absolute): file tools may reach it; writes there are always approved by the user */
  userDir?: string;
  /** run a custom agent on a task and return its final report (run_agent); undefined inside a subagent */
  runAgent?(name: string, task: string): Promise<ToolResult>;
  /** the current model can see images, so tools may return them */
  vision: boolean;
  /** ask the user questions and wait for the answers; undefined when no UI can answer */
  askUser?(questions: UserQuestion[]): Promise<QuestionResponse>;
  /** tools that are not sent until loaded (tool_search) */
  deferredTools?(): Tool<never>[];
  /** load deferred tools: they are offered from the next model call on */
  loadTools?(names: string[]): void;
}

export interface ToolResult {
  content: string;
  isError?: boolean;
  meta?: ToolResultMeta;
  /** images for the model to look at (only sent when it can see images; see util/images.ts) */
  images?: ImagePart[];
}

export interface Tool<A = Record<string, unknown>> {
  name: string;
  description: string;
  parameters: JsonSchema;
  risk: ToolRisk;
  /** chat modes in which the tool is offered */
  modes: ChatMode[];
  /** low-risk network tool that Auto mode may run without asking (e.g. web_search) */
  autoApprove?: boolean;
  /** waits for the user (never run in parallel with other tools) */
  interactive?: boolean;
  /** runs on its own with live output even when its risk is read/none (it may ask for approvals) */
  sequential?: boolean;
  /**
   * Not sent with every request: only its one-line signature is in the system prompt, and the model
   * loads it with tool_search when needed (saves context; see tools/builtin/toolSearch.ts).
   */
  deferrable?: boolean;
  /** offered only when this returns true (e.g. semantic_search needs the workspace index) */
  available?(host: Host): boolean;
  /** what permission rule patterns are matched against */
  ruleKind?: RuleTargetKind;
  ruleTarget?(args: A): string | undefined;
  /** rules offered by "allow for this session / always" */
  suggestRules?(args: A): { rules: string[]; label: string };
  /** what the user sees when asked for approval; throw ToolError if the call cannot succeed */
  preview?(args: A, ctx: ToolContext): Promise<ApprovalPreview | undefined>;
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
