---
title: MCP servers
---

# MCP servers

The [Model Context Protocol](https://modelcontextprotocol.io) lets the agent use tools from other programs: issue
trackers, databases, browsers, documentation search and more. CodePilot is an MCP client and supports local servers
(stdio) and remote ones (Streamable HTTP and SSE).

## Where servers are configured

CodePilot reads the configuration formats of VS Code, Claude and Cursor, so existing configs work as they are. Sources,
from lowest to highest priority (a server defined twice uses the later definition):

| Source                                                                                  | Scope               |
| --------------------------------------------------------------------------------------- | ------------------- |
| `~/.codepilot/mcp.json`                                                                 | You, all workspaces |
| VS Code's user MCP configuration (`mcp.json` in your user folder, or the `mcp` setting) | You                 |
| `.mcp.json`                                                                             | Workspace           |
| `.cursor/mcp.json`                                                                      | Workspace           |
| `.vscode/mcp.json`                                                                      | Workspace           |
| `.codepilot/mcp.json`                                                                   | Workspace           |
| `ai-assistant.mcp.servers` setting                                                      | Settings            |

**CodePilot: Add / Edit MCP Servers** opens or creates one of these files. Changes are picked up automatically; use
**CodePilot: Reload MCP Servers** to force it.

## Format

Both shapes are accepted, with comments and trailing commas:

```json
// .vscode/mcp.json — VS Code format
{
  "servers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "${workspaceFolder}"]
    },
    "github": {
      "type": "http",
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer ${input:github-token}" }
    }
  },
  "inputs": [{ "id": "github-token", "type": "promptString", "description": "GitHub token", "password": true }]
}
```

```json
// .mcp.json / Claude / Cursor format
{
  "mcpServers": {
    "sqlite": { "command": "uvx", "args": ["mcp-server-sqlite", "--db-path", "data.db"] }
  }
}
```

| Field                    | Meaning                                                                                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `command`, `args`, `cwd` | Start a local server (stdio)                                                                                                 |
| `env`, `envFile`         | Environment variables, or a `.env`-style file to load them from                                                              |
| `url`, `headers`         | Connect to a remote server                                                                                                   |
| `type`                   | `stdio`, `http` or `sse`. Without it: `stdio` when there is a `command`; for a `url`, HTTP with an automatic fallback to SSE |
| `disabled: true`         | Skip this server                                                                                                             |

### Variables

| Variable                                           | Value                                                                                                           |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `${workspaceFolder}`, `${workspaceFolderBasename}` | The open folder                                                                                                 |
| `${userHome}`                                      | Your home folder                                                                                                |
| `${env:NAME}`                                      | An environment variable                                                                                         |
| `${input:id}`                                      | Asked once, then stored in VS Code's secret storage. **CodePilot: Clear Stored MCP Input Values** forgets them. |

## Trust

Servers defined in workspace files run programs or connect to URLs chosen by whoever wrote the repository. CodePilot
therefore starts them only after you **trust** them; the MCP panel shows the exact command or URL first. Trust is
remembered per server definition — if the definition changes, you are asked again. Servers from your own user
configuration start without asking.

## The MCP panel

Open it with the plug button in the chat view or **CodePilot: MCP Servers**. For each server it shows the status,
source and tools, and lets you:

- start, stop, restart, enable or disable it;
- turn individual tools on or off (`ai-assistant.mcp.disabledTools`);
- view its log.

## Using MCP tools and prompts

- Tools appear to the model as `mcp__<server>__<tool>`. Tools marked read-only by the server are treated like reads;
  others need approval unless a [rule](permissions.md#rules) allows them, e.g. `mcp__github__get_*`.
- Images in tool results (browser screenshots, rendered charts, …) are passed to the model if it can see images; see
  [Images](tools.md#images).
- Prompts offered by a server become slash commands: `/mcp.<server>.<prompt>`.
- `ai-assistant.mcp.toolTimeoutSeconds` limits a single call (default 120 s). `ai-assistant.mcp.enabled: false`
  disables MCP entirely.
