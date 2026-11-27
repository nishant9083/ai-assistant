import { Tool, ToolError, truncate } from '../types';

// ------------------------------------------------------------------ get_diagnostics

interface DiagArgs {
  path?: string;
}

export const diagnosticsTool: Tool<DiagArgs> = {
  name: 'get_diagnostics',
  description:
    'Get current compiler/linter problems (errors and warnings) reported by the editor, for one file or the whole workspace.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', description: 'File path relative to the workspace. Omit for all files.' } },
  },
  risk: 'read',
  modes: ['ask', 'plan', 'agent'],
  summarize: a => `Check problems${a.path ? ` in ${a.path}` : ''}`,
  async execute(a, ctx) {
    if (!ctx.host.diagnostics) {
      throw new ToolError('Diagnostics are not available in this environment.');
    }
    const items = await ctx.host.diagnostics(a.path);
    if (items.length === 0) {
      return { content: a.path ? `No problems in ${a.path}.` : 'No problems in the workspace.' };
    }
    const order = { error: 0, warning: 1, info: 2, hint: 3 };
    items.sort((x, y) => order[x.severity] - order[y.severity]);
    const lines = items
      .slice(0, 150)
      .map(d => `${d.path}:${d.line}:${d.column} ${d.severity}: ${d.message}${d.source ? ` (${d.source})` : ''}`);
    if (items.length > 150) {
      lines.push(`… ${items.length - 150} more`);
    }
    return { content: truncate(lines.join('\n'), ctx.maxResultChars) };
  },
};

// ------------------------------------------------------------------ todo_write

export interface TodoItem {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

interface TodoArgs {
  todos: TodoItem[];
}

const MARK: Record<TodoItem['status'], string> = { pending: '[ ]', in_progress: '[~]', completed: '[x]' };

export const todoTool: Tool<TodoArgs> = {
  name: 'todo_write',
  description:
    'Create or update your task list for multi-step work. Send the FULL list every time. Keep exactly one item "in_progress" while working; mark items "completed" as soon as they are done.',
  parameters: {
    type: 'object',
    properties: {
      todos: {
        type: 'array',
        description: 'The complete task list',
        items: {
          type: 'object',
          properties: {
            content: { type: 'string', description: 'Short imperative description' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
          },
          required: ['content', 'status'],
        },
      },
    },
    required: ['todos'],
  },
  risk: 'none',
  modes: ['plan', 'agent'],
  summarize: a => {
    const list = Array.isArray(a.todos) ? a.todos : [];
    const done = list.filter(t => t.status === 'completed').length;
    return `Update tasks (${done}/${list.length} done)`;
  },
  async execute(a) {
    if (!Array.isArray(a.todos)) {
      throw new ToolError('"todos" must be an array of {content, status}.');
    }
    for (const t of a.todos) {
      if (!t || typeof t.content !== 'string' || !(t.status in MARK)) {
        throw new ToolError('Each todo needs "content" (string) and "status" (pending | in_progress | completed).');
      }
    }
    return { content: 'Task list updated:\n' + a.todos.map(t => `${MARK[t.status]} ${t.content}`).join('\n') };
  },
};
