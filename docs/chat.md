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
| Refer to a file inline   | Type **@** and pick it: `@src/app.ts` stays in your sentence                                            |
| Attach files             | The **+** button: search the workspace, or **Upload from computer…** (any file, e.g. a PDF)             |
| Run a command            | Type **/**                                                                                              |
| Add an image             | Paste or drop it into the input, or upload it with **+** (vision models only)                           |
| Add the editor selection | Select code, then **Ctrl+Alt+L** (**Cmd+Alt+L**) or right-click → **CodePilot → Add Selection to Chat** |

### References (@) and attachments (+)

There are two ways to give the model context:

- **Inline references.** Type **@**, pick a file, folder, the selection or the problems, and a highlighted token is put
  where you are typing: "compare `@src/a.ts` with `@src/b.ts`". The token stays in your message, so the model knows
  which file you mean where; **Backspace** removes a token as a whole. You can also type a path yourself
  (`@docs/spec.pdf`, or `@"my notes.md"` for names with spaces): if the file or folder exists, it is attached.
  `@selection` and `@problems` work too, and `@codebase` attaches what the [workspace index](tools.md#workspace-index)
  finds for your message. In the sent message, references show as pills — click one to open the file.
- **Attachments.** The **+** button attaches files and folders from the workspace, the selection or the problems, or
  **Upload from computer…** any file. They show as chips above the input. Dropped and pasted files and images are
  attachments too.

| Item                | What the model gets                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------ |
| A text file         | Its content (large files are truncated; the agent can read the rest)                       |
| A PDF               | Its details (pages, title, author, …) and the text of the first pages that fit — see below |
| An image            | The image (vision models only)                                                             |
| Another binary file | What kind of file it is and its size (e.g. "SQLite database, 2.1 MB"), not its content     |
| A folder            | Its file listing                                                                           |
| Selection           | The selected code in the active editor                                                     |
| Problems            | Errors and warnings from the Problems panel                                                |

Files from outside the workspace are copied into the chat's [scratch folder](tools.md#scratch-folder), so the agent can
read more of them later, and are deleted with the chat.

### PDFs

A PDF is not sent whole. The model gets the document's details and the text of the first pages that fit its context,
with a note on how to read more; the agent then reads further pages itself with `read_file` (for example pages
`6-10`). The chip shows what was included, e.g. _PDF, pages 1-5 of 40_.

With a model that can see images, the included pages that have something to see — **scanned pages**, pages with
pictures, and pages with drawn **charts, diagrams or tables** — are also sent as an image of the page as it looks, up
to 4 per read. Pages with only text are sent as text. Without a vision model, the model is told which pages are scanned
so it can ask you to switch models. Password-protected PDFs can't be read.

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
| `/jobs`                  | See and stop commands running in the background (servers, watchers)              |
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
