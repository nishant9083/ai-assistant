---
title: Editor integration
---

# Editor integration

CodePilot works in its own chat view (the bot icon in the activity bar) and from the editor. It doesn't add a
participant to VS Code's built-in Chat view: VS Code has deprecated chat participants.

## Inline completions

CodePilot suggests code as you type (grey text; **Tab** accepts).

| Setting                          | Default    |                                                    |
| -------------------------------- | ---------- | -------------------------------------------------- |
| `ai-assistant.inline.enabled`    | `true`     | Toggle quickly with **Ctrl+Alt+I** (**Cmd+Alt+I**) |
| `ai-assistant.inline.debounceMs` | `350`      | Wait after typing before asking the model          |
| `ai-assistant.models.completion` | chat model | Use a small model with fill-in-the-middle support  |

A dedicated small model (for example `qwen2.5-coder:1.5b`) gives fast, good suggestions; a large chat model makes
completions slow. Completions reuse the chat model's context size so Ollama doesn't reload the model when switching.

## Code actions and the editor menu

Right-click in an editor → **CodePilot**:

| Command               | Shortcut (with a selection) |
| --------------------- | --------------------------- |
| Add Selection to Chat | **Ctrl+Alt+L**              |
| Explain Code          | **Ctrl+Alt+E**              |
| Refactor Code         | **Ctrl+Alt+R**              |
| Document Code         | **Ctrl+Alt+D**              |
| Write Tests           | —                           |
| Fix with CodePilot    | —                           |

On macOS use **Cmd** instead of **Ctrl**. On an error or warning, the light bulb also offers **Fix with CodePilot**,
which sends the code and the problem to the agent.

## Other shortcuts

| Shortcut                                      | Command       |
| --------------------------------------------- | ------------- |
| **Ctrl+Alt+A** / **Cmd+Alt+A**                | Open the chat |
| **Ctrl+Alt+S** / **Cmd+Alt+S** (in an editor) | Select model  |

## Status bar

The status bar shows the current model; hover it to see the model's abilities and whether it runs on GPU or CPU, and
click it to switch models. It shows a spinner while the agent works and a warning when the model server can't be
reached.
