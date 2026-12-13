<p align="center">
  <img src="resources/bot_color.png" alt="CodePilot" width="96" height="96">
</p>

<h1 align="center">CodePilot</h1>

<p align="center">
  <strong>A local-first AI coding agent for VS Code.</strong><br>
  Ask, plan and build with models running on your own machine — Ollama, LM Studio or any OpenAI-compatible server.
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=nishant-vscode-ext.code-pilot">Marketplace</a> ·
  <a href="docs/getting-started.md">Getting started</a> ·
  <a href="docs/index.md">Documentation</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

---

CodePilot works like the hosted coding assistants — it answers questions about your code, plans changes, edits files,
runs commands and checks its own work — but the model runs where you choose, and **you decide how much it may do on its
own**. No account, no telemetry.

## Features

- **Ask, Plan and Agent modes.** Get answers grounded in your code, a reviewable step-by-step plan, or let the agent
  implement the task and verify it with your build and tests.
- **Knows your model and hardware.** Detects tool calling, vision, thinking and context size, and whether a model runs on
  GPU or CPU. Offers only the modes a model can handle and sizes the context to fit your machine.
- **Real tools.** Reads and searches the workspace, edits and creates files (with diffs), runs commands in a hidden
  terminal with live output, searches the web, and asks you questions when a decision is yours.
- **Permissions you control.** _Manual_ asks before every change, _Auto_ runs safe actions and asks for risky ones,
  _Custom_ follows your rules (`run_command(npm test*)`, `edit_file(src/**)`). Secrets are always protected, and every
  change can be undone.
- **MCP support.** Connect issue trackers, databases, browsers and more. Reads MCP configs from VS Code, Claude and
  Cursor as they are.
- **Skills and agents built in.** Methods for debugging, tests, reviews, security, performance and git, plus toolkits
  for PDFs, a headless browser, Office files, databases, APIs and Docker. Helper agents explore code, review changes,
  debug, write tests and research the web.
- **Fits your project.** Follows `AGENTS.md` (and `CLAUDE.md`, `.cursorrules`, Copilot instructions). Add your own
  skills, agents and slash commands, for one project or all of them in `~/.codepilot`, or reuse the ones written for
  Claude Code, Copilot and Codex. `/init`, `/create-skill` and `/create-agent` have the agent write them for you.
- **Everywhere in the editor.** A chat view with history, inline completions, and
  _Explain / Fix / Document / Refactor / Write tests_ from the editor menu.

## Quick start

1. **Install a model server** — [Ollama](https://ollama.com/download) is the easiest. LM Studio and other
   OpenAI-compatible servers work too.
2. **Install CodePilot** from the Marketplace and click the bot icon in the activity bar.
3. **Get a model** — the chat suggests models that fit your machine and downloads them in one click (or run
   `ollama pull qwen3:8b`).
4. **Pick a mode and go.** Try _"Explain how routing works in this project"_ in Ask mode or _"Add input validation to
   the signup form and run the tests"_ in Agent mode.

Open the chat any time with **Ctrl+Alt+A** (**Cmd+Alt+A** on macOS). VS Code's _Get started with CodePilot_ walkthrough
covers the same steps.

### Which model?

| Your machine        | Start with   |
| ------------------- | ------------ |
| Under 8 GB memory   | `qwen3:1.7b` |
| 8–16 GB             | `qwen3:4b`   |
| 16–32 GB            | `qwen3:8b`   |
| 32 GB+ / strong GPU | `qwen3:14b`  |

Plan and Agent mode need a model with **tool calling**; the model picker marks them. Larger models make much better
agents. For inline completions, a small coder model such as `qwen2.5-coder:1.5b` is fast. See [Models](docs/models.md).

## Documentation

| Topic                                            |                                                         |
| ------------------------------------------------ | ------------------------------------------------------- |
| [Getting started](docs/getting-started.md)       | Install, connect a server, download a model, first chat |
| [Chat and modes](docs/chat.md)                   | Modes, @-attachments, slash commands, history, undo     |
| [Models](docs/models.md)                         | Providers, abilities, hardware and context size         |
| [Tools](docs/tools.md)                           | Files, commands and shells, web search, questions       |
| [Permissions](docs/permissions.md)               | Manual / Auto / Custom, rules, protected files          |
| [Customizing](docs/customization.md)             | `AGENTS.md`, skills, agents, prompt commands            |
| [MCP servers](docs/mcp.md)                       | Configuration formats, variables, trust                 |
| [Editor integration](docs/editor.md)             | Inline completions, code actions                        |
| [Settings reference](docs/settings.md)           | Every setting and command                               |
| [Troubleshooting & FAQ](docs/troubleshooting.md) | Connection problems, performance, privacy               |

## Privacy

CodePilot has no telemetry and no backend of its own. Prompts, code and tool results go only to the model server you
configure; with a local server they never leave your machine. Web search (DuckDuckGo by default, or your own SearXNG /
Brave) can be turned off with `ai-assistant.web.enabled`. Keys are kept in VS Code's secret storage.

## Upgrading from 1.x

Version 2 is a rewrite, available as a **pre-release** for now: on CodePilot's page in the Extensions view, choose
**Switch to Pre-Release Version**. (Switch back the same way.) Your settings are migrated automatically; chats saved by 1.x are not shown (their files are
left untouched). See the [changelog](CHANGELOG.md) for everything that changed.

## Contributing

CodePilot is open source and contributions are welcome — bug reports, docs, tools, providers and UI. Read
[CONTRIBUTING.md](CONTRIBUTING.md) to get set up; the codebase separates a host-agnostic core from the VS Code
integration, so most features can be built and tested without the editor.

## License

[MIT](LICENSE)
