import type { Host } from '../../host';
import { ToolRegistry } from '../registry';
import type { Tool } from '../types';
import { globTool, listDirTool, readFileTool } from './fileTools';
import { grepTool } from './grep';
import { diagnosticsTool, todoTool } from './misc';

export function registerBuiltinTools(registry: ToolRegistry, host: Host): void {
  const tools: Tool<never>[] = [
    readFileTool as Tool<never>,
    listDirTool as Tool<never>,
    globTool as Tool<never>,
    grepTool as Tool<never>,
    todoTool as Tool<never>,
  ];
  if (host.diagnostics) {
    tools.push(diagnosticsTool as Tool<never>);
  }
  for (const t of tools) {
    registry.register(t);
  }
}

export type { TodoItem } from './misc';
