---
title: Settings reference
---

# Settings reference

<!-- Generated from package.json by `npm run docs:settings`. Do not edit by hand. -->

Open them with **CodePilot: Open Settings** or search `@ext:nishant-vscode-ext.code-pilot` in the Settings editor.
Every setting can be set for the user or per workspace.

## Provider

| Setting                                           | Default                      | Description                                                                                                                                                                                           |
| ------------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai-assistant.providers.active`                   | `"ollama"`                   | Which model server CodePilot talks to. `ollama`: Ollama (recommended for local models); `openai-compatible`: Any OpenAI-compatible server: LM Studio, llama.cpp, vLLM, Jan, LocalAI, or a hosted API. |
| `ai-assistant.providers.ollama.baseUrl`           | `"http://localhost:11434"`   | URL of the Ollama server.                                                                                                                                                                             |
| `ai-assistant.providers.openaiCompatible.baseUrl` | `"http://localhost:1234/v1"` | Base URL of the OpenAI-compatible API (ending in `/v1`). LM Studio: `http://localhost:1234/v1`, llama.cpp: `http://localhost:8080/v1`. Set an API key with **CodePilot: Set API Key**.                |
| `ai-assistant.providers.openaiCompatible.name`    | `"LM Studio"`                | Display name for the OpenAI-compatible server.                                                                                                                                                        |

## Models

| Setting                          | Default | Description                                                                                                                                                 |
| -------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai-assistant.models.chat`       | `""`    | Model used for chat and the agent. Empty = pick automatically (prefers local models with tool support). Change it quickly with **CodePilot: Select Model**. |
| `ai-assistant.models.completion` | `""`    | Model for inline completions. Empty = use the chat model. Models with fill-in-the-middle support (e.g. `qwen2.5-coder`) work best.                          |
| `ai-assistant.models.utility`    | `""`    | Small, fast model for chat titles, summaries and risk checks. Empty = use the chat model.                                                                   |
| `ai-assistant.models.embedding`  | `""`    | Embedding model for the workspace index (semantic code search). Empty = the first embedding model installed on the server. Changing it rebuilds the index.  |
| `ai-assistant.models.overrides`  | `{}`    | Override detected capabilities per model, e.g. `{"my-model:latest": {"tools": true, "contextLength": 32768}}`.                                              |

## Chat

| Setting                                 | Default | Description                                                                                                                                                                                                                                   |
| --------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai-assistant.chat.temperature`         | `0.4`   | Sampling temperature for chat.                                                                                                                                                                                                                |
| `ai-assistant.chat.showThinking`        | `true`  | Show the reasoning of thinking models (collapsed).                                                                                                                                                                                            |
| `ai-assistant.context.maxContextTokens` | `0`     | Context window to request from the model. `0` = automatic, based on the model limit and whether it runs on GPU, partially offloaded, or CPU. A size set for one model in the model picker (`ai-assistant.context.perModel`) takes precedence. |
| `ai-assistant.context.perModel`         | `{}`    | Context window per model, overriding `ai-assistant.context.maxContextTokens`, e.g. `{"qwen3:8b": 32768}`. Easiest to set from the model picker in the chat view. Capped at the model's own limit.                                             |
| `ai-assistant.history.maxSessions`      | `100`   | Maximum number of chat sessions to keep.                                                                                                                                                                                                      |
| `ai-assistant.context.autoCompact`      | `true`  | When a conversation gets close to the model's context window, summarize older messages automatically instead of dropping them.                                                                                                                |
| `ai-assistant.context.projectRules`     | `true`  | Include project instruction files in every request: `AGENTS.md`, `CODEPILOT.md`, `.codepilot/rules.md`, `CLAUDE.md`, `.github/copilot-instructions.md`, `.cursorrules`, plus your personal `~/.codepilot/rules.md`.                           |

## Agent

| Setting                                | Default   | Description                                                                                                                                                                                                                                                                                        |
| -------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai-assistant.agent.defaultMode`       | `"agent"` | Mode used for new chats. Plan and Agent need a model with tool support (or compat tool calling). `ask`: Questions about code; read-only tools when the model supports them; `plan`: Investigate the codebase and produce a step-by-step plan; `agent`: Work through tasks autonomously with tools. |
| `ai-assistant.agent.maxSteps`          | `0`       | Maximum model calls (tool steps) per turn before the agent pauses. `0` = automatic (12 on CPU, 25 otherwise).                                                                                                                                                                                      |
| `ai-assistant.agent.compatToolCalling` | `false`   | **Experimental.** Allow Plan and Agent modes on models without native tool support by describing tools in the prompt and parsing `<tool_call>` blocks from the reply. Reliability depends heavily on the model.                                                                                    |
| `ai-assistant.agent.toolSearch`        | `true`    | Send code-navigation and MCP tools to the model only when it loads them with `tool_search` (each is listed in one line instead). Saves context with every request, which matters most for small local models and many MCP tools. When off, all tools are sent every time.                          |
| `ai-assistant.agent.builtins`          | `true`    | Offer CodePilot's built-in [skills and agents](https://github.com/nishant9083/ai-assistant/blob/main/docs/customization.md#built-in-skills-and-agents) (debugging, code review, tests, refactoring, research, …). Your own skills and agents with the same name replace them.                      |
| `ai-assistant.agent.disabledBuiltins`  | `[]`      | Names of built-in skills and agents to switch off, e.g. `["researcher", "performance"]`.                                                                                                                                                                                                           |

## Permissions

| Setting                                      | Default    | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai-assistant.permissions.mode`              | `"manual"` | How the agent's actions are approved. `manual`: Ask before every file change and command; `auto`: Apply edits inside the workspace and run commands judged safe automatically; ask for risky ones; `custom`: Only actions matching allow rules run automatically; everything else asks.                                                                                                                                                                                                                                                                                                                                                                                    |
| `ai-assistant.permissions.allow`             | `[]`       | Rules for actions that run without asking, e.g. `run_command(npm test*)`, `edit_file(src/**)`, `read_file`. Applies in every mode. Rules can also be placed in `.codepilot/settings.json` under `permissions`.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `ai-assistant.permissions.ask`               | `[]`       | Rules for actions that always ask, even in Auto mode, e.g. `run_command(git commit*)`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `ai-assistant.permissions.deny`              | `[]`       | Rules for actions that are always blocked, e.g. `run_command(git push*)`, `read_file(**/.env*)`. Deny rules win over everything.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `ai-assistant.permissions.autoAllowReads`    | `true`     | In Manual mode, let the agent read and search workspace files without asking.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ai-assistant.permissions.modelClassifier`   | `true`     | In Auto mode, ask a model (`ai-assistant.models.utility` or the chat model) whether commands the built-in rules can't classify are safe. When off, such commands always ask.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `ai-assistant.commands.timeoutSeconds`       | `120`      | Agent commands still running after this many seconds are moved to the background (see /jobs), not killed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `ai-assistant.commands.activateEnvironments` | `true`     | Activate the workspace's language environments in every agent command, whichever shell it uses: a Python virtual environment or conda environment in `.venv`, `venv`, `env`, `.env` or `.conda`, and `node_modules/.bin`. Done with environment variables and `PATH`, like the activate scripts.                                                                                                                                                                                                                                                                                                                                                                           |
| `ai-assistant.commands.shell`                | `"auto"`   | Default shell for the agent's `run_command` tool. The model is told every shell installed on this machine and may pick another one per command; this one is used when it doesn't choose. - `auto` (default): **Windows** — Git Bash → PowerShell 7 (`pwsh`) → Windows PowerShell → `cmd`; **macOS / Linux** — `bash` → `zsh` → `pwsh` → `sh`. - A name: `gitbash`, `bash`, `zsh`, `sh`, `fish`, `pwsh`, `powershell`, `cmd`. - A full path to one of those executables, e.g. `C:\Program Files\Git\bin\bash.exe` or `/opt/homebrew/bin/bash`. If the configured shell isn't found, `auto` is used and a warning is logged. WSL's `bash.exe` is never picked automatically. |

## Workspace index

| Setting                            | Default | Description                                                                                                                                                                                                                                                 |
| ---------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai-assistant.index.exclude`       | `[]`    | Files and folders the workspace index skips, as `.gitignore` patterns, in addition to `.gitignore`, `#files.exclude#`, dependency and build folders, lockfiles and minified files. The index is turned on per workspace from the CodePilot status bar menu. |
| `ai-assistant.index.maxFileSizeKb` | `512`   | Files larger than this (in KB) are not indexed.                                                                                                                                                                                                             |

## Web

| Setting                           | Default        | Description                                                                                                                                                                                                                                             |
| --------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai-assistant.web.enabled`        | `true`         | Let the model search the web (`web_search`) and read public pages (`web_fetch`). Queries are sent to the selected search provider.                                                                                                                      |
| `ai-assistant.web.searchProvider` | `"duckduckgo"` | Search engine used by web_search. `duckduckgo`: DuckDuckGo — no setup (may rate-limit heavy use); `searxng`: Your own SearXNG instance (private; set the URL below); `brave`: Brave Search API (needs an API key: CodePilot: Set Brave Search API Key). |
| `ai-assistant.web.searxngUrl`     | `""`           | Base URL of a SearXNG instance, e.g. `http://localhost:8888`. The instance must allow the `json` output format.                                                                                                                                         |

## MCP

| Setting                               | Default | Description                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ai-assistant.mcp.enabled`            | `true`  | Connect to MCP servers and offer their tools to the agent.                                                                                                                                                                                                                                                                                                   |
| `ai-assistant.mcp.servers`            | `{}`    | MCP servers defined in settings, in VS Code (`servers`) or Claude (`mcpServers`) format, e.g. `{"fs": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]}}`. Servers are also read from `.vscode/mcp.json`, `.mcp.json`, `.cursor/mcp.json`, `.codepilot/mcp.json`, `~/.codepilot/mcp.json` and your VS Code user MCP config. |
| `ai-assistant.mcp.disabledServers`    | `[]`    | MCP servers that should not be started.                                                                                                                                                                                                                                                                                                                      |
| `ai-assistant.mcp.disabledTools`      | `[]`    | MCP tools hidden from the agent, as `server/tool`.                                                                                                                                                                                                                                                                                                           |
| `ai-assistant.mcp.toolTimeoutSeconds` | `120`   | Timeout for a single MCP tool call.                                                                                                                                                                                                                                                                                                                          |

## Inline Suggestions

| Setting                          | Default | Description                                        |
| -------------------------------- | ------- | -------------------------------------------------- |
| `ai-assistant.inline.enabled`    | `true`  | Show AI inline code suggestions while typing.      |
| `ai-assistant.inline.debounceMs` | `350`   | Delay after typing before requesting a suggestion. |

## Commands

Run them from the Command Palette (**Ctrl+Shift+P** / **Cmd+Shift+P**).

| Command                                                         | Shortcut                      |
| --------------------------------------------------------------- | ----------------------------- |
| CodePilot: Open Chat                                            | ctrl+alt+a (macOS: cmd+alt+a) |
| CodePilot: New Chat                                             |                               |
| CodePilot: Chat History                                         |                               |
| CodePilot: Compact Chat (summarize older messages)              |                               |
| CodePilot: Export Chat as Markdown                              |                               |
| CodePilot: Open Scratch Folder                                  |                               |
| CodePilot: Show Background Jobs                                 |                               |
| CodePilot: Download an Embedding Model for the Workspace Index… |                               |
| CodePilot: Index This Large Workspace                           |                               |
| CodePilot: Retry Workspace Indexing                             |                               |
| CodePilot: Enable Workspace Index (semantic search)             |                               |
| CodePilot: Disable Workspace Index                              |                               |
| CodePilot: Rebuild Workspace Index                              |                               |
| CodePilot: Select Model                                         | ctrl+alt+s (macOS: cmd+alt+s) |
| CodePilot: Refresh Models                                       |                               |
| CodePilot: Download Model…                                      |                               |
| CodePilot: Stop Generation                                      |                               |
| CodePilot: Open Settings                                        |                               |
| CodePilot: Show Logs                                            |                               |
| CodePilot: Toggle Inline Suggestions                            | ctrl+alt+i (macOS: cmd+alt+i) |
| CodePilot: Explain Code                                         | ctrl+alt+e (macOS: cmd+alt+e) |
| CodePilot: Refactor Code                                        | ctrl+alt+r (macOS: cmd+alt+r) |
| CodePilot: Document Code                                        | ctrl+alt+d (macOS: cmd+alt+d) |
| CodePilot: Add Selection to Chat                                | ctrl+alt+l (macOS: cmd+alt+l) |
| CodePilot: MCP Servers                                          |                               |
| CodePilot: Add / Edit MCP Servers                               |                               |
| CodePilot: Reload MCP Servers                                   |                               |
| CodePilot: Clear Stored MCP Input Values                        |                               |
| CodePilot: Write Tests                                          |                               |
| CodePilot: Fix with CodePilot                                   |                               |
| CodePilot: Set API Key (OpenAI-compatible provider)             |                               |
| CodePilot: Set Brave Search API Key                             |                               |

## Renamed settings (1.x)

These are migrated automatically on first start.

| Old setting                    | Note                                                                          |
| ------------------------------ | ----------------------------------------------------------------------------- |
| `ai-assistant.ollamaServerUrl` | Replaced by `ai-assistant.providers.ollama.baseUrl` (migrated automatically). |
| `ai-assistant.defaultModel`    | Replaced by `ai-assistant.models.chat` (migrated automatically).              |
| `ai-assistant.maxChatsToKeep`  | Replaced by `ai-assistant.history.maxSessions` (migrated automatically).      |
