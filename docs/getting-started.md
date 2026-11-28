---
title: Getting started
---

# Getting started

## 1. Install the extension

Install **CodePilot AI Assistant** from the Visual Studio Code Marketplace (search for `CodePilot` in the Extensions
view), or from a `.vsix` file with **Extensions: Install from VSIX…**. VS Code 1.98 or newer is required.

The bot icon appears in the activity bar. VS Code also opens the **Get started with CodePilot** walkthrough
(**Help → Welcome**, or **Welcome: Open Walkthrough…**), which covers the same steps as this page.

## 2. Start a model server

CodePilot runs models through a server on your machine.

### Ollama (recommended)

1. Download and install Ollama from [ollama.com/download](https://ollama.com/download).
2. Start it (the desktop app starts it automatically; on Linux `ollama serve`).

CodePilot connects to `http://localhost:11434`. If Ollama runs elsewhere, set
`ai-assistant.providers.ollama.baseUrl`.

### LM Studio and other OpenAI-compatible servers

LM Studio, llama.cpp (`llama-server`), vLLM, Jan, LocalAI and hosted OpenAI-compatible APIs all work:

1. Start the server (in LM Studio: **Developer → Start server**) and load a model.
2. Set `ai-assistant.providers.active` to `openai-compatible`.
3. Set `ai-assistant.providers.openaiCompatible.baseUrl` — for example `http://localhost:1234/v1` (LM Studio) or
   `http://localhost:8080/v1` (llama.cpp).
4. If the server needs a key, run **CodePilot: Set API Key**. Keys are stored in VS Code's secret storage.

## 3. Get a model

Open the CodePilot view. If Ollama has no models yet, the chat shows models that fit your machine's memory — click
**Download**. You can also run **CodePilot: Download Model…** at any time, or use a terminal:

```sh
ollama pull qwen3:8b
```

| Your machine                   | Good first model      |
| ------------------------------ | --------------------- |
| Under 8 GB memory              | `qwen3:1.7b`          |
| 8–16 GB                        | `qwen3:4b`            |
| 16–32 GB                       | `qwen3:8b`            |
| 32 GB or more, or a strong GPU | `qwen3:14b` or larger |

For Plan and Agent mode the model must support **tool calling**. See [Models](models.md) for details.

## 4. Chat

Click the bot icon in the activity bar or press **Ctrl+Alt+A** (**Cmd+Alt+A** on macOS).

1. Pick a model in the model picker below the input (the status bar shows it as well).
2. Pick a mode: **Ask**, **Plan** or **Agent**.
3. Type a request and press **Enter** (**Shift+Enter** for a new line).

Try:

- _Ask:_ "How does authentication work in this project?"
- _Plan:_ "Plan adding a dark mode toggle to the settings page."
- _Agent:_ "Add input validation to the signup form and run the tests."

In Agent mode CodePilot asks before changing files or running commands. Read [Permissions](permissions.md) to let it
do more on its own.

## 5. Next steps

- Add an `AGENTS.md` with your project's conventions — see [Customizing](customization.md).
- Connect tools with [MCP servers](mcp.md).
- Turn on inline completions with a small, fast model — see [Editor integration](editor.md).
