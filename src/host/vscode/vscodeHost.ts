import * as crypto from 'crypto';
import * as os from 'os';
import * as vscode from 'vscode';
import type { EnvironmentInfo, Host, Logger } from '../../core/host';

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
