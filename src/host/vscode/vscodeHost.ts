import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import type { DiagnosticInfo, EnvironmentInfo, Host, Logger } from '../../core/host';

const MAX_EDITOR_CHARS = 200_000;

export class OutputLogger implements Logger, vscode.Disposable {
  readonly channel = vscode.window.createOutputChannel('CodePilot', { log: true });
  info(msg: string, ...args: unknown[]): void {
    this.channel.info(msg, ...args);
  }
  warn(msg: string, ...args: unknown[]): void {
    this.channel.warn(msg, ...args);
  }
  error(msg: string, ...args: unknown[]): void {
    this.channel.error(msg, ...args);
  }
  dispose(): void {
    this.channel.dispose();
  }
}

export class VsCodeHost implements Host {
  readonly name = 'vscode' as const;

  constructor(
    private readonly context: vscode.ExtensionContext,
    readonly log: Logger
  ) {}

  private rgPath: string | null | undefined;

  ripgrepPath(): string | undefined {
    if (this.rgPath === undefined) {
      const exe = process.platform === 'win32' ? 'rg.exe' : 'rg';
      const plat = `${process.platform}-${process.arch}`;
      const roots = [path.join(vscode.env.appRoot, 'node_modules.asar.unpacked'), path.join(vscode.env.appRoot, 'node_modules')];
      const candidates = roots.flatMap(r => [
        path.join(r, '@vscode', 'ripgrep', 'bin', exe),
        path.join(r, '@vscode', 'ripgrep-universal', 'bin', plat, exe),
        path.join(r, 'vscode-ripgrep', 'bin', exe),
      ]);
      this.rgPath = candidates.find(p => fs.existsSync(p)) ?? null;
      this.log.info(this.rgPath ? `Using ripgrep at ${this.rgPath}` : 'ripgrep not found; using built-in search');
    }
    return this.rgPath ?? undefined;
  }

  extraIgnores(): string[] {
    const ex = vscode.workspace.getConfiguration('files').get<Record<string, boolean>>('exclude') ?? {};
    return Object.entries(ex)
      .filter(([, on]) => on === true)
      .map(([g]) => g.replace(/^\*\*\//, ''));
  }

  async diagnostics(relPath?: string): Promise<DiagnosticInfo[]> {
    const sev = ['error', 'warning', 'info', 'hint'] as const;
    let entries = vscode.languages.getDiagnostics();
    if (relPath) {
      const root = this.workspaceRoot();
      const abs = root ? path.resolve(root, relPath) : relPath;
      entries = entries.filter(([uri]) => path.resolve(uri.fsPath).toLowerCase() === abs.toLowerCase());
    }
    const out: DiagnosticInfo[] = [];
    for (const [uri, diags] of entries) {
      if (uri.scheme !== 'file') {
        continue;
      }
      for (const d of diags) {
        out.push({
          path: vscode.workspace.asRelativePath(uri),
          line: d.range.start.line + 1,
          column: d.range.start.character + 1,
          severity: sev[d.severity] ?? 'info',
          message: d.message,
          source: d.source,
        });
      }
    }
    return out;
  }

  storageDir(): string {
    return this.context.globalStorageUri.fsPath;
  }

  workspaceRoot(): string | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  }

  workspaceId(): string | undefined {
    const root = this.workspaceRoot();
    return root ? crypto.createHash('md5').update(root).digest('hex') : undefined;
  }

  async environment(): Promise<EnvironmentInfo> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    const info: EnvironmentInfo = {
      os: `${os.type()} ${os.release()} (${process.platform})`,
      shell: vscode.env.shell || undefined,
      workspaceName: folder?.name,
      workspaceRoot: folder?.uri.fsPath,
    };
    const editor = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0];
    if (editor && editor.document.uri.scheme !== 'output') {
      const doc = editor.document;
      const sel = editor.selection;
      const text = doc.getText();
      info.activeEditor = {
        path: vscode.workspace.asRelativePath(doc.uri),
        languageId: doc.languageId,
        content: text.length <= MAX_EDITOR_CHARS ? text : undefined,
        selection: sel.isEmpty
          ? undefined
          : { startLine: sel.start.line + 1, endLine: sel.end.line + 1, text: doc.getText(sel) },
      };
    }
    return info;
  }
}
