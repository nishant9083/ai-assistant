import type { Host } from '../../host';
import { ToolRegistry } from '../registry';
import type { Tool } from '../types';
import { editFileTool, writeFileTool } from './editTools';
import { globTool, listDirTool, readFileTool } from './fileTools';
import { grepTool } from './grep';
import { diagnosticsTool, todoTool } from './misc';
import { runCommandTool } from './runCommand';

export function registerBuiltinTools(registry: ToolRegistry, host: Host): void {
  const tools: Tool<never>[] = [
    readFileTool as Tool<never>,
    listDirTool as Tool<never>,
    globTool as Tool<never>,
    grepTool as Tool<never>,
    todoTool as Tool<never>,
    editFileTool as Tool<never>,
    writeFileTool as Tool<never>,
    runCommandTool as Tool<never>,
  ];
  if (host.diagnostics) {
    tools.push(diagnosticsTool as Tool<never>);
  }
  for (const t of tools) {
    registry.register(t);
  }
}

export type { TodoItem } from './misc';
