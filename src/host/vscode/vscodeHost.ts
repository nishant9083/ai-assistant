import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import type { BuiltinSource, CodebaseSearch, DiagnosticInfo, EnvironmentInfo, Host, Logger } from '../../core/host';
import { VsCodeCodeIntel } from './codeIntel';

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
  /** language-server navigation (find_symbol, file_outline, go_to_definition, …) */
  readonly codeIntel = new VsCodeCodeIntel(() => this.extraIgnores());
  /** the workspace index (set by the IndexController) */
  codebase?: CodebaseSearch;

  constructor(
    private readonly context: vscode.ExtensionContext,
    readonly log: Logger
  ) {}

  /** The built-in skills and agents shipped in resources/builtin, unless switched off (ai-assistant.agent.builtins). */
  builtins(): BuiltinSource | undefined {
    const cfg = vscode.workspace.getConfiguration('ai-assistant.agent');
    if (!cfg.get<boolean>('builtins', true)) {
      return undefined;
    }
    return { dir: path.join(this.context.extensionPath, 'resources', 'builtin'), disabled: cfg.get<string[]>('disabledBuiltins', []) };
  }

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

  private openDocument(abs: string): vscode.TextDocument | undefined {
    const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
    const target = norm(abs);
    return vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && norm(d.uri.fsPath) === target);
  }

  async readText(abs: string): Promise<string | undefined> {
    const doc = this.openDocument(abs);
    if (doc) {
      return doc.getText();
    }
    try {
      const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(abs));
      return new TextDecoder().decode(bytes);
    } catch (err) {
      if (err instanceof vscode.FileSystemError && err.code === 'FileNotFound') {
        return undefined;
      }
      if (!fs.existsSync(abs)) {
        return undefined;
      }
      throw err;
    }
  }

  async writeText(abs: string, content: string): Promise<void> {
    const uri = vscode.Uri.file(abs);
    const doc = this.openDocument(abs);
    if (doc) {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), content);
      if (!(await vscode.workspace.applyEdit(edit))) {
        throw new Error(`Could not apply edit to ${vscode.workspace.asRelativePath(uri)}`);
      }
      await doc.save();
      return;
    }
    await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(abs)));
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
  }

  async deleteFile(abs: string): Promise<void> {
    try {
      await vscode.workspace.fs.delete(vscode.Uri.file(abs), { useTrash: false });
    } catch (err) {
      if (!(err instanceof vscode.FileSystemError && err.code === 'FileNotFound')) {
        throw err;
      }
    }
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
      workspaceName: folder?.name,
      workspaceRoot: folder?.uri.fsPath,
      home: os.homedir(),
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
        selection: sel.isEmpty ? undefined : { startLine: sel.start.line + 1, endLine: sel.end.line + 1, text: doc.getText(sel) },
      };
    }
    return info;
  }
}
