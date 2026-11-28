---
title: Chat and modes
---

# Chat and modes

## Modes

Choose the mode with the mode picker under the input. The default for new chats is set by
`ai-assistant.agent.defaultMode`.

| Mode      | Purpose                                                                                                        | Tools                                                |
| --------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| **Ask**   | Explain code, concepts, errors and options. Never changes anything.                                            | Read-only: read, search, diagnostics, web, questions |
| **Plan**  | Investigate the code and produce a reviewable plan: _Goal, Findings, Approach, Steps, Risks & open questions_. | Read-only, plus a task list                          |
| **Agent** | Do the work: edit and create files, run commands, verify the result, report what changed.                      | All tools, subject to [permissions](permissions.md)  |

Each mode has its own system prompt tuned for that job.

**Mode availability depends on the model.** Plan and Agent need a model that supports tool calling. If the selected
model can't use tools, CodePilot runs the chat in Ask mode and tells you why; models with tool support carry a tools
badge in the model picker. You can also enable experimental prompt-based tool calling for other models — see
[Models](models.md#models-without-tool-support).

## Writing messages

| Action                   | How                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------- |
| Send                     | **Enter**                                                                                               |
| New line                 | **Shift+Enter**                                                                                         |
| Stop the answer          | Stop button, or **CodePilot: Stop Generation**                                                          |
| Attach context           | Type **@**                                                                                              |
| Run a command            | Type **/**                                                                                              |
| Add an image             | Paste or drop it into the input (vision models only)                                                    |
| Add the editor selection | Select code, then **Ctrl+Alt+L** (**Cmd+Alt+L**) or right-click → **CodePilot → Add Selection to Chat** |

### Attachments (@)

| Item      | What is attached                                                     |
| --------- | -------------------------------------------------------------------- |
| A file    | Its content (large files are truncated; the agent can read the rest) |
| A folder  | Its file listing                                                     |
| Selection | The selected code in the active editor                               |
| Problems  | Errors and warnings from the Problems panel                          |

The active editor's file and selection are included automatically as context, within a budget based on the model's
context size.

### Slash commands (/)

| Command                  | What it does                                                                     |
| ------------------------ | -------------------------------------------------------------------------------- |
| `/explain`               | Explain the selected code (Ask)                                                  |
| `/fix`                   | Fix problems in the selection or current file, with diagnostics attached (Agent) |
| `/doc`                   | Add documentation comments (Agent)                                               |
| `/refactor`              | Refactor without changing behaviour (Agent)                                      |
| `/tests`                 | Write and run unit tests (Agent)                                                 |
| `/compact`               | Summarize older messages to free up context                                      |
| `/new`                   | Start a new chat                                                                 |
| `/retry`                 | Run the last message again                                                       |
| `/export`                | Export the chat as Markdown                                                      |
| `/mcp.<server>.<prompt>` | Run a prompt provided by an MCP server                                           |
| `/<name>`                | Your own prompt files — see [Customizing](customization.md#prompt-commands)      |

Text after a command is passed along: `/tests focus on edge cases`.

## While the agent works

- **Tool cards** show each step: files read, searches, edits (with a diff), commands (with live output). Click a card
  to expand it.
- **Approvals** appear inside the card when an action needs your OK — see [Permissions](permissions.md).
- **Questions**: the agent can ask you up to four questions at once, each with suggested answers and an _Other_ field
  for your own. Pick or type, then **Submit**, or **Skip** to let it continue with sensible defaults.
- **Task list**: for larger tasks the agent keeps a checklist that updates as it works.
- **Step limit**: after `ai-assistant.agent.maxSteps` steps (automatic: 12 on CPU, 25 otherwise) the agent pauses.
  Click **Continue** to let it go on.

## Undo

Every turn that changes files creates a checkpoint. The bar under the turn lists the changed files; **Undo** restores
them to how they were before that turn (new files are deleted). In `@codepilot` chat, use the **Undo these changes**
button.

## History and context

- Chats are saved per workspace. Open them with the history button or **CodePilot: Chat History**; rename or delete
  them there. The number kept is set by `ai-assistant.history.maxSessions`.
- New chats get a title automatically.
- **Edit** a previous message to rewrite it and run the conversation again from that point. **Retry** re-runs the last
  message.
- **Long conversations**: when the conversation approaches the model's context window, older messages are summarized
  automatically (`ai-assistant.context.autoCompact`). You can also run `/compact`. The summary is shown in the chat and
  replaces the old messages for the model.
- **Export** a chat as Markdown with `/export` or **CodePilot: Export Chat as Markdown**.
