import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { McpInput, McpRawSource, mcpConfigFiles, parseJsonc } from '../../core/mcp/config';
import type { McpManager } from '../../core/mcp/manager';

/** VS Code user-level MCP definitions: the user `mcp.json` file and the `mcp` setting. */
export function vscodeUserSources(context: vscode.ExtensionContext): () => Promise<McpRawSource[]> {
  return async () => {
    const out: McpRawSource[] = [];
    // <user data>/User/globalStorage/<ext> → <user data>/User/mcp.json
    const userDir = path.dirname(path.dirname(context.globalStorageUri.fsPath));
    const file = path.join(userDir, 'mcp.json');
    try {
      if (fs.existsSync(file)) {
        out.push({ label: 'VS Code user mcp.json', path: file, scope: 'user', json: parseJsonc(fs.readFileSync(file, 'utf8')) });
      }
    } catch (err) {
      out.push({ label: `VS Code user mcp.json (invalid: ${(err as Error).message})`, path: file, scope: 'user', json: {} });
    }
    const setting = vscode.workspace.getConfiguration('mcp').inspect<Record<string, unknown>>('servers')?.globalValue;
    if (setting && Object.keys(setting).length) {
      out.push({ label: 'VS Code user settings (mcp)', scope: 'user', json: { servers: setting } });
    }
    return out;
  };
}

/** Ask for `${input:…}` values; remembered in SecretStorage per server + input id. */
export function inputResolver(context: vscode.ExtensionContext) {
  return async (input: McpInput, server: string): Promise<string | undefined> => {
    const key = `mcp.input.${server}.${input.id}`;
    const stored = await context.secrets.get(key);
    if (stored !== undefined) {
      return stored;
    }
    let value: string | undefined;
    if (input.type === 'pickString' && input.options?.length) {
      value = await vscode.window.showQuickPick(input.options, {
        title: `MCP server "${server}"`,
        placeHolder: input.description ?? input.id,
        ignoreFocusOut: true,
      });
    } else {
      value = await vscode.window.showInputBox({
        title: `MCP server "${server}"`,
        prompt: input.description ?? `Value for ${input.id}`,
        password: input.password,
        value: input.default,
        ignoreFocusOut: true,
      });
    }
    if (value !== undefined) {
      await context.secrets.store(key, value);
    }
    return value;
  };
}

export async function clearStoredInputs(context: vscode.ExtensionContext, manager: McpManager): Promise<void> {
  for (const s of manager.list()) {
    const cfg = manager.configOf(s.name);
    for (const i of cfg?.inputs ?? []) {
      await context.secrets.delete(`mcp.input.${s.name}.${i.id}`);
    }
  }
}

const TEMPLATE = `{
  // MCP servers for this workspace. Docs: https://modelcontextprotocol.io
  // CodePilot also reads .mcp.json, .cursor/mcp.json, .codepilot/mcp.json and ~/.codepilot/mcp.json.
  "servers": {
    // "filesystem": {
    //   "type": "stdio",
    //   "command": "npx",
    //   "args": ["-y", "@modelcontextprotocol/server-filesystem", "\${workspaceFolder}"]
    // },
    // "remote-example": {
    //   "type": "http",
    //   "url": "https://example.com/mcp",
    //   "headers": { "Authorization": "Bearer \${input:token}" }
    // }
  },
  "inputs": [
    // { "id": "token", "type": "promptString", "description": "API token", "password": true }
  ]
}
`;

/** Let the user open an existing MCP config or create .vscode/mcp.json. */
export async function openMcpConfig(root: string | undefined): Promise<void> {
  const files = mcpConfigFiles(root).filter(f => fs.existsSync(f.path));
  const items: (vscode.QuickPickItem & { file?: string; create?: string })[] = files.map(f => ({
    label: f.label,
    description: f.path,
    file: f.path,
  }));
  if (root && !files.some(f => f.label === '.vscode/mcp.json')) {
    items.push({ label: '$(add) Create .vscode/mcp.json', create: path.join(root, '.vscode', 'mcp.json') });
  }
  if (!files.some(f => f.label === '~/.codepilot/mcp.json')) {
    items.push({ label: '$(add) Create ~/.codepilot/mcp.json (all workspaces)', create: mcpConfigFiles(undefined)[0].path });
  }
  const pick = items.length === 1 ? items[0] : await vscode.window.showQuickPick(items, { placeHolder: 'Open MCP configuration' });
  if (!pick) {
    return;
  }
  const target = pick.file ?? pick.create!;
  if (pick.create) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, TEMPLATE);
  }
  await vscode.window.showTextDocument(vscode.Uri.file(target));
}
