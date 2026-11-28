---
title: Editor integration
---

# Editor integration

## `@codepilot` in VS Code's chat

If you use VS Code's built-in Chat view, mention **@codepilot** to use CodePilot there with the same agent, models,
tools and permissions:

```text
@codepilot /agent add a health-check endpoint and a test for it
```

| Command                                           | Mode / action                                     |
| ------------------------------------------------- | ------------------------------------------------- |
| `/ask`, `/plan`, `/agent`                         | Run the message in that mode                      |
| `/explain`, `/fix`, `/doc`, `/refactor`, `/tests` | The same prompt commands as in the CodePilot view |

Approvals appear as buttons in the response, questions from the agent as a picker at the top of the window, and file
changes as diffs with an **Undo these changes** button. The chat history comes from VS Code's chat.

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
