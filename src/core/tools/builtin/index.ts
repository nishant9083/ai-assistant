import type { Host } from '../../host';
import { ToolRegistry } from '../registry';
import type { Tool } from '../types';
import { askUserTool } from './askUser';
import { codeTools } from './codeTools';
import { runAgentTool, skillTool } from './customTools';
import { editFileTool, writeFileTool } from './editTools';
import { globTool, listDirTool, readFileTool } from './fileTools';
import { grepTool } from './grep';
import { commandOutputTool, stopCommandTool } from './jobTools';
import { diagnosticsTool, todoTool } from './misc';
import { runCommandTool } from './runCommand';
import { semanticSearchTool } from './semanticSearch';
import { createWebSearchTool, webFetchTool, WebSearchConfig } from './webTools';

export interface BuiltinToolOptions {
  /** enables web_search / web_fetch */
  web?: { enabled: () => boolean; config: () => WebSearchConfig };
}

export function registerBuiltinTools(registry: ToolRegistry, host: Host, opts: BuiltinToolOptions = {}): void {
  const tools: Tool<never>[] = [
    readFileTool as Tool<never>,
    listDirTool as Tool<never>,
    globTool as Tool<never>,
    grepTool as Tool<never>,
    todoTool as Tool<never>,
    askUserTool as Tool<never>,
    editFileTool as Tool<never>,
    writeFileTool as Tool<never>,
    runCommandTool as Tool<never>,
    commandOutputTool as Tool<never>,
    stopCommandTool as Tool<never>,
    // offered only when the user has skills / custom agents (see their available())
    skillTool as Tool<never>,
    runAgentTool as Tool<never>,
  ];
  if (host.diagnostics) {
    tools.push(diagnosticsTool as Tool<never>);
  }
  if (host.codeIntel) {
    tools.push(...(codeTools as Tool<never>[]));
  }
  // offered only while the workspace index is on and has content (see its available())
  tools.push(semanticSearchTool as Tool<never>);
  if (opts.web) {
    const web = opts.web;
    const gate = <T>(t: Tool<T>): Tool<T> => ({
      ...t,
      // hidden from the model when web access is switched off
      get modes() {
        return web.enabled() ? t.modes : [];
      },
    });
    tools.push(gate(createWebSearchTool(web.config)) as Tool<never>, gate(webFetchTool) as Tool<never>);
  }
  for (const t of tools) {
    registry.register(t);
  }
}

export type { TodoItem } from './misc';
export type { WebSearchConfig } from './webTools';
