---
title: CodePilot documentation
---

# CodePilot

CodePilot is a local-first AI coding agent for Visual Studio Code. It runs on models served from your own machine
(Ollama, LM Studio or any OpenAI-compatible server) and works the way hosted assistants do: it answers questions about
your code, plans changes, edits files, runs commands and checks its work, with you deciding how much it may do on its own.

## Start here

|                                                  |                                                                          |
| ------------------------------------------------ | ------------------------------------------------------------------------ |
| [Getting started](getting-started.md)            | Install, connect a model server, download a model, first chat            |
| [Chat and modes](chat.md)                        | Ask, Plan and Agent; attachments; slash commands; history; undo          |
| [Models](models.md)                              | Providers, model abilities, hardware, recommended models                 |
| [Tools](tools.md)                                | What the agent can do: files, commands, web, questions                   |
| [Permissions](permissions.md)                    | Manual / Auto / Custom, rules, protected files, checkpoints              |
| [Customizing for your project](customization.md) | `AGENTS.md`, prompt commands, project settings, command shell            |
| [MCP servers](mcp.md)                            | Connect external tools (issue trackers, databases, browsers, …)          |
| [Editor integration](editor.md)                  | `@codepilot` in VS Code chat, inline completions, quick fixes, shortcuts |
| [Settings reference](settings.md)                | Every setting and command                                                |
| [Troubleshooting & FAQ](troubleshooting.md)      | Connection problems, slow models, privacy                                |

## Highlights

- **Three modes** — Ask (read-only answers), Plan (investigate and write a plan), Agent (implement and verify).
- **Knows your model** — detects tool calling, vision, thinking and context size, and whether the model runs on GPU or
  CPU; only offers the modes a model can handle and sizes the context for your hardware.
- **Real tools** — read, search, edit and create files, run commands in a hidden terminal with live output, search the
  web, ask you questions, plus any tools from MCP servers.
- **You stay in control** — approve each action, or let it run safe actions automatically; every change can be undone.
- **Fits your project** — reads `AGENTS.md` and similar instruction files, your own prompt commands, and MCP configs
  from VS Code, Claude and Cursor.
- **Private** — no telemetry; your code only goes to the model server you configure.

CodePilot is open source under the MIT license. Contributions are welcome — see
[CONTRIBUTING.md](https://github.com/nishant9083/ai-assistant/blob/main/CONTRIBUTING.md).
