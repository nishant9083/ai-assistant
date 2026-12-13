/**
 * CodeIntel through VS Code's language features: the language extensions the user has installed
 * (TypeScript, Pylance, Go, rust-analyzer, C#, Java, …) answer via the vscode.execute* commands.
 */
import * as vscode from 'vscode';
import type { CallInfo, CodeIntel, CodeLocation, SymbolInfo } from '../../core/host';

/** vscode.SymbolKind → lower-case name */
const KIND: Record<number, string> = Object.fromEntries(
  Object.entries(vscode.SymbolKind)
    .filter(([, v]) => typeof v === 'number')
    .map(([k, v]) => [v as number, k.toLowerCase()])
);

const SOURCE_GLOB = '**/*.{ts,tsx,js,jsx,mjs,cjs,py,go,rs,java,kt,cs,cpp,cc,cxx,c,h,hpp,rb,php,swift,scala,dart,lua,vue,svelte}';

const kindName = (k: vscode.SymbolKind) => KIND[k] ?? 'symbol';
/** some servers decorate names, e.g. TypeScript's "persist()" */
const cleanName = (name: string) => name.replace(/\(\)$/, '');

function fromRange(path: string, r: vscode.Range): Pick<SymbolInfo, 'path' | 'line' | 'endLine'> {
  return { path, line: r.start.line + 1, endLine: r.end.line + 1 };
}

function fromDocumentSymbol(s: vscode.DocumentSymbol, path: string, container?: string): SymbolInfo {
  return {
    name: cleanName(s.name),
    kind: kindName(s.kind),
    ...fromRange(path, s.range),
    container,
    detail: s.detail || undefined,
    children: s.children?.map(c => fromDocumentSymbol(c, path, s.name)),
  };
}

function toLocation(l: vscode.Location | vscode.LocationLink): CodeLocation {
  const uri = 'targetUri' in l ? l.targetUri : l.uri;
  const range = 'targetUri' in l ? (l.targetSelectionRange ?? l.targetRange) : l.range;
  return { path: uri.fsPath, line: range.start.line + 1, column: range.start.character + 1, endLine: range.end.line + 1 };
}

function fromCallItem(item: vscode.CallHierarchyItem): SymbolInfo {
  return {
    name: cleanName(item.name),
    kind: kindName(item.kind),
    ...fromRange(item.uri.fsPath, item.range),
    detail: item.detail || undefined,
  };
}

const pos = (line: number, column: number) => new vscode.Position(Math.max(0, line - 1), Math.max(0, column - 1));

export class VsCodeCodeIntel implements CodeIntel {
  private warmed = false;

  constructor(private readonly exclude: () => string[]) {}

  /**
   * Language servers start when a file of their language is opened. Before the first workspace
   * query, open (without showing) one source file per language so the servers are running.
   */
  private async warmUp(): Promise<void> {
    if (this.warmed) {
      return;
    }
    this.warmed = true;
    const exclude = `{${['**/node_modules/**', '**/.git/**', ...this.exclude().map(g => `**/${g}`)].join(',')}}`;
    const files = await vscode.workspace.findFiles(SOURCE_GLOB, exclude, 200);
    const perExt = new Map<string, vscode.Uri>();
    for (const f of files) {
      const ext = f.path.slice(f.path.lastIndexOf('.'));
      if (!perExt.has(ext)) {
        perExt.set(ext, f);
      }
    }
    await Promise.all([...perExt.values()].slice(0, 6).map(u => vscode.workspace.openTextDocument(u).then(undefined, () => undefined)));
  }

  async workspaceSymbols(query: string, signal?: AbortSignal): Promise<SymbolInfo[]> {
    const run = async () =>
      (await vscode.commands.executeCommand<vscode.SymbolInformation[]>('vscode.executeWorkspaceSymbolProvider', query)) ?? [];
    let found = await run();
    if (!found.length && !this.warmed && !signal?.aborted) {
      await this.warmUp();
      // give the servers a moment to index
      for (let i = 0; i < 4 && !found.length && !signal?.aborted; i++) {
        await new Promise(r => setTimeout(r, 750));
        found = await run();
      }
    }
    return found.map(s => ({
      name: cleanName(s.name),
      kind: kindName(s.kind),
      ...fromRange(s.location.uri.fsPath, s.location.range),
      container: s.containerName || undefined,
    }));
  }

  async documentSymbols(path: string): Promise<SymbolInfo[]> {
    const uri = vscode.Uri.file(path);
    const res = await vscode.commands.executeCommand<(vscode.DocumentSymbol | vscode.SymbolInformation)[]>(
      'vscode.executeDocumentSymbolProvider',
      uri
    );
    // VS Code's results may carry both shapes (location and children): prefer the nested one
    return (res ?? []).map(s =>
      'children' in s && 'range' in s
        ? fromDocumentSymbol(s, path)
        : { name: cleanName(s.name), kind: kindName(s.kind), ...fromRange(path, s.location.range), container: s.containerName || undefined }
    );
  }

  async definitions(path: string, line: number, column: number): Promise<CodeLocation[]> {
    const res = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
      'vscode.executeDefinitionProvider',
      vscode.Uri.file(path),
      pos(line, column)
    );
    return (res ?? []).map(toLocation);
  }

  async references(path: string, line: number, column: number, includeDeclaration: boolean): Promise<CodeLocation[]> {
    const res = await vscode.commands.executeCommand<vscode.Location[]>(
      'vscode.executeReferenceProvider',
      vscode.Uri.file(path),
      pos(line, column)
    );
    let locs = (res ?? []).map(toLocation);
    if (!includeDeclaration) {
      const defs = await this.definitions(path, line, column);
      locs = locs.filter(l => !defs.some(d => d.path === l.path && d.line === l.line));
    }
    return locs;
  }

  async calls(
    path: string,
    line: number,
    column: number,
    direction: 'incoming' | 'outgoing'
  ): Promise<{ item: SymbolInfo; calls: CallInfo[] } | undefined> {
    const items = await vscode.commands.executeCommand<vscode.CallHierarchyItem[]>(
      'vscode.prepareCallHierarchy',
      vscode.Uri.file(path),
      pos(line, column)
    );
    const item = items?.[0];
    if (!item) {
      return undefined;
    }
    if (direction === 'incoming') {
      const res = (await vscode.commands.executeCommand<vscode.CallHierarchyIncomingCall[]>('vscode.provideIncomingCalls', item)) ?? [];
      return {
        item: fromCallItem(item),
        calls: res.map(c => ({ symbol: fromCallItem(c.from), lines: c.fromRanges.map(r => r.start.line + 1) })),
      };
    }
    const res = (await vscode.commands.executeCommand<vscode.CallHierarchyOutgoingCall[]>('vscode.provideOutgoingCalls', item)) ?? [];
    return {
      item: fromCallItem(item),
      calls: res.map(c => ({ symbol: fromCallItem(c.to), lines: c.fromRanges.map(r => r.start.line + 1) })),
    };
  }
}
