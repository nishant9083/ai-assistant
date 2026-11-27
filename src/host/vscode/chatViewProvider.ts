import * as crypto from 'crypto';
import * as vscode from 'vscode';
import type { FromWebview, ToWebview } from '../../core/protocol/webview';
import type { ChatController } from './chatController';

export const CHAT_VIEW_ID = 'codepilot.chatView';

export class ChatViewProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly controller: ChatController
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const webviewRoot = vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview');
    view.webview.options = { enableScripts: true, localResourceRoots: [webviewRoot] };
    view.webview.html = renderHtml(view.webview, webviewRoot);

    const sink = { post: (msg: ToWebview) => void view.webview.postMessage(msg) };
    const attachment = this.controller.attach(sink);
    const sub = view.webview.onDidReceiveMessage((msg: FromWebview) => {
      this.controller.handle(msg, sink).catch(err => {
        void vscode.window.showErrorMessage(`CodePilot: ${err instanceof Error ? err.message : String(err)}`);
      });
    });
    view.onDidDispose(() => {
      attachment.dispose();
      sub.dispose();
      this.view = undefined;
    });
  }

  async reveal(): Promise<void> {
    if (this.view) {
      this.view.show(false);
    } else {
      await vscode.commands.executeCommand(`${CHAT_VIEW_ID}.focus`);
    }
  }
}

export function renderHtml(webview: vscode.Webview, root: vscode.Uri): string {
  const nonce = crypto.randomBytes(16).toString('base64');
  const script = webview.asWebviewUri(vscode.Uri.joinPath(root, 'main.js'));
  const style = webview.asWebviewUri(vscode.Uri.joinPath(root, 'main.css'));
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} data: https:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `font-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="stylesheet" href="${style}" />
  <title>CodePilot</title>
</head>
<body>
  <div id="root"></div>
  <script type="module" nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}
