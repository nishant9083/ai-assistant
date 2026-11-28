---
title: Troubleshooting & FAQ
---

# Troubleshooting & FAQ

Most problems leave a trace in the log: **CodePilot: Show Logs** (Output panel → *CodePilot*).

## "Cannot reach Ollama" / status bar says *offline*

- Is Ollama running? Start the app, or run `ollama serve`. Check `http://localhost:11434` in a browser — it should
  say *Ollama is running*.
- Ollama on another machine or port: set `ai-assistant.providers.ollama.baseUrl`, and start Ollama with
  `OLLAMA_HOST=0.0.0.0` so it accepts remote connections.
- Then click **Retry** in the chat, or run **CodePilot: Refresh Models**.

For LM Studio and other servers: make sure the server is started (LM Studio: **Developer → Start server**) and that
`ai-assistant.providers.openaiCompatible.baseUrl` ends in `/v1`.

## No models / the model I want isn't listed

- Ollama: download one — **CodePilot: Download Model…** or `ollama pull <name>` — then **Refresh Models**.
- LM Studio: models must be downloaded in LM Studio; just-in-time loading must be on, or the model loaded.
- Embedding-only models are hidden because they can't chat.

## "Plan and Agent are not available for this model"

The model doesn't support tool calling, so the chat runs in Ask mode. Pick a model with the tools badge (for example
`qwen3`), correct wrong detection with `ai-assistant.models.overrides`, or try the experimental
`ai-assistant.agent.compatToolCalling`. See [Models](models.md).

## The agent prints code instead of changing files, or stops early

- Make sure you're in **Agent** mode — Ask and Plan never change files.
- Small models (≈ 4B parameters and below) often skip tool calls. A larger model works much better.
- If it stopped at the step limit, click **Continue**, or raise `ai-assistant.agent.maxSteps`.

## Responses are very slow

- Check the model picker: a model running on **CPU** or **partly on GPU** is much slower. Use a smaller model, or a
  quantized one that fits your GPU memory.
- Lower `ai-assistant.context.maxContextTokens` (e.g. `8192`) — big context windows cost memory and time.
- Set `ai-assistant.models.utility` to a small model so titles, summaries and risk checks don't use the big one.
- Inline completions on a large model are slow: set `ai-assistant.models.completion` to a small coder model or turn
  them off (**Ctrl+Alt+I**).

## A command fails with strange syntax errors

The model wrote commands for a different shell. See which shell is used in the log, or set it with
`ai-assistant.commands.shell` (e.g. `pwsh` or `gitbash`). See [Tools](tools.md#which-shell).

## Commands time out

Commands are killed after `ai-assistant.commands.timeoutSeconds` (120 s). Raise it for long builds. Dev servers and
watch modes never finish — run those yourself in a terminal.

## An MCP server doesn't start

Open the MCP panel (plug icon). Workspace servers need to be **trusted** first. If it fails, **Log** shows the server's
output — often a missing runtime (`npx`, `uvx`, `docker`) or a missing environment variable. See [MCP](mcp.md).

## Privacy

- CodePilot has **no telemetry**. It sends your prompts, code and tool results only to the model server you configure,
  and web searches to the search provider you choose (DuckDuckGo by default; turn web tools off with
  `ai-assistant.web.enabled: false`).
- With a local server such as Ollama, nothing leaves your machine except web searches and pages the agent fetches.
- API keys and MCP inputs are stored in VS Code's secret storage. Chats are stored in VS Code's extension storage on
  your machine.

## Where is my data?

Chats, checkpoints and model speed measurements live in the extension's global storage folder (VS Code's
`globalStorage/nishant-vscode-ext.code-pilot`). Deleting a chat in the history panel removes its checkpoints too.

## Upgrading from 1.x

Settings from 1.x are migrated automatically on first start (`ai-assistant.ollamaServerUrl` →
`ai-assistant.providers.ollama.baseUrl`, `ai-assistant.defaultModel` → `ai-assistant.models.chat`,
`ai-assistant.maxChatsToKeep` → `ai-assistant.history.maxSessions`). Chats from 1.x are not shown in 2.0; their files are
left untouched in the extension's storage folder. The prompt template picker from 1.x is replaced by slash commands and
prompt files — see [Customizing](customization.md#prompt-commands).

## Reporting a bug

Open an issue at [github.com/nishant9083/ai-assistant/issues](https://github.com/nishant9083/ai-assistant/issues) with
your OS, VS Code version, provider and model, what you did, and the relevant part of the CodePilot log.
