import type { ChatMode } from '../protocol/models';
import type { ToolSpec } from '../providers/types';
import { Tool, toSpec } from './types';

export class ToolRegistry {
  private tools = new Map<string, Tool<never>>();

  register(tool: Tool<never>): () => void {
    this.tools.set(tool.name, tool);
    return () => this.tools.delete(tool.name);
  }

  get(name: string): Tool<never> | undefined {
    return this.tools.get(name);
  }

  forMode(mode: ChatMode): Tool<never>[] {
    return [...this.tools.values()].filter(t => t.modes.includes(mode));
  }

  specs(mode: ChatMode): ToolSpec[] {
    return this.forMode(mode).map(toSpec);
  }

  names(): string[] {
    return [...this.tools.keys()];
  }
}
