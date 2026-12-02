/**
 * semantic_search: find code by meaning in the workspace index ("where are tokens validated?"),
 * combined with keyword and symbol matches. Offered only while the index is on and has content.
 */
import { formatHits } from '../../index/search';
import { Tool, ToolError, truncate } from '../types';

interface SearchArgs {
  query: string;
  path?: string;
  limit?: number;
}

export const semanticSearchTool: Tool<SearchArgs> = {
  name: 'semantic_search',
  description:
    'Search the workspace by meaning: describe what the code does ("where are login tokens validated", "retry logic for HTTP requests") and get the best-matching functions, classes and doc sections with their location and a snippet. Finds code even when you don\'t know its names. Combine with read_file for the full context; use grep for exact text and find_symbol for known names.',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'What you are looking for, in words (a question or description), optionally with names you know',
      },
      path: { type: 'string', description: 'Only files matching this glob, e.g. "src/**" or "**/*.py"' },
      limit: { type: 'integer', description: 'Results to return (default 8, max 30)' },
    },
    required: ['query'],
  },
  risk: 'read',
  modes: ['ask', 'plan', 'agent'],
  available: host => !!host.codebase?.state().available,
  summarize: a => `Search code: ${a.query}`,
  async execute(a, ctx) {
    const index = ctx.host.codebase;
    const state = index?.state();
    if (!index || !state?.available) {
      throw new ToolError(
        `The workspace index is not available${state?.note ? ` (${state.note})` : ''}. Use grep and find_symbol instead.`
      );
    }
    const query = a.query?.trim();
    if (!query) {
      throw new ToolError('query is empty.');
    }
    const hits = await index.search(query, { limit: a.limit, path: a.path }, ctx.signal);
    const note = state.note ? `\n(${state.note})` : '';
    if (!hits.length) {
      return {
        content: `No matches for "${query}"${a.path ? ` in ${a.path}` : ''}.${note} Try other words, or grep for a name you expect.`,
      };
    }
    return {
      content: truncate(
        `${hits.length} result${hits.length === 1 ? '' : 's'} for "${query}":${note}\n\n${formatHits(hits)}`,
        ctx.maxResultChars
      ),
    };
  },
};
