import { displayPath, resolveToolPath, ToolPath } from './fsutil';
import type { ToolContext } from './types';

/** Resolve a tool's path argument: the workspace, or the scratch folder ($CODEPILOT_SCRATCH/…). */
export function toolPath(ctx: ToolContext, p: string | undefined): ToolPath {
  return resolveToolPath(ctx.workspaceRoot, ctx.scratchDir, p);
}

/** A path as shown to the model. */
export function shownPath(ctx: ToolContext, abs: string): string {
  return displayPath(ctx.workspaceRoot, ctx.scratchDir, abs);
}

/** Root that relative listings and searches are based on: the workspace or the scratch folder. */
export function baseDir(ctx: ToolContext, p: ToolPath): string {
  return p.scratch ? ctx.scratchDir! : ctx.workspaceRoot!;
}
