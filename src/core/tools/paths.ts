import { displayPath, resolveToolPath, ToolPath } from './fsutil';
import type { ToolContext } from './types';

/** Resolve a tool's path argument: the workspace, the scratch folder ($CODEPILOT_SCRATCH/…) or the user folder (~/.codepilot/…). */
export function toolPath(ctx: ToolContext, p: string | undefined): ToolPath {
  return resolveToolPath(ctx.workspaceRoot, ctx.scratchDir, p, ctx.userDir);
}

/** A path as shown to the model. */
export function shownPath(ctx: ToolContext, abs: string): string {
  return displayPath(ctx.workspaceRoot, ctx.scratchDir, abs, ctx.userDir);
}

/** Root that relative listings and searches are based on: the workspace, the scratch folder or the user folder. */
export function baseDir(ctx: ToolContext, p: ToolPath): string {
  return p.scratch ? ctx.scratchDir! : p.user ? ctx.userDir! : ctx.workspaceRoot!;
}
