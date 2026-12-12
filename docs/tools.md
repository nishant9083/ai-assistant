---
title: Tools
---

# Tools

Tools are what the agent uses to act. Which tools a model gets depends on the [mode](chat.md#modes); whether a call runs
without asking depends on your [permissions](permissions.md).

## Built-in tools

| Tool               | What it does                                                    | Modes            | Needs approval                                      |
| ------------------ | --------------------------------------------------------------- | ---------------- | --------------------------------------------------- |
| `read_file`        | Read a file, an image, or pages of a PDF                        | all              | No (unless the file is sensitive)                   |
| `list_dir`         | List a folder                                                   | all              | No                                                  |
| `glob`             | Find files by name pattern                                      | all              | No                                                  |
| `grep`             | Search file contents (ripgrep)                                  | all              | No                                                  |
| `get_diagnostics`  | Errors and warnings from the Problems panel                     | all              | No                                                  |
| `find_symbol`      | Find classes, functions, … by name                              | all              | No                                                  |
| `file_outline`     | A file's structure with line ranges                             | all              | No                                                  |
| `go_to_definition` | Where a symbol is defined                                       | all              | No                                                  |
| `find_references`  | Every place a symbol is used                                    | all              | No                                                  |
| `call_hierarchy`   | Who calls a function, or what it calls                          | all              | No                                                  |
| `tool_search`      | Load tools that aren't loaded yet                               | all              | No                                                  |
| `semantic_search`  | Find code by meaning in the workspace index                     | all (index on)   | No                                                  |
| `todo_write`       | Keep a task list for the current job                            | Plan, Agent      | No                                                  |
| `ask_user`         | Ask you up to 4 questions with suggested answers                | all              | No                                                  |
| `skill`            | Load one of your [skills](customization.md#skills)              | all (if any)     | No                                                  |
| `run_agent`        | Hand a task to a [custom agent](customization.md#custom-agents) | all (if any)     | No (the agent's own actions follow the usual rules) |
| `web_search`       | Search the web                                                  | all (if enabled) | In Auto mode: no                                    |
| `web_fetch`        | Read a public web page as Markdown                              | all (if enabled) | Yes, unless allowed by a rule                       |
| `edit_file`        | Replace an exact piece of text in a file                        | Agent            | Manual / Custom: yes; Auto: no                      |
| `write_file`       | Create a file or replace its content                            | Agent            | Manual / Custom: yes; Auto: no                      |
| `run_command`      | Run a shell command                                             | Agent            | Manual / Custom: yes; Auto: only if judged risky    |

File tools only work inside the open workspace folder and respect `.gitignore` and `files.exclude`.

## Code navigation

`find_symbol`, `file_outline`, `go_to_definition`, `find_references` and `call_hierarchy` ask the **language
extensions you have installed** (TypeScript and JavaScript are built into VS Code; Python, Go, Rust, C#, Java and others
need their extension). Unlike `grep` they are exact: `find_references` lists real uses of a function, not every line
that contains its name. The agent gives a line and the symbol's name, and CodePilot finds the position.

For a language without a language extension, the tools say so and the agent falls back to `grep`. Right after VS Code
starts, a language server may need a moment before it answers.

## Workspace index

The workspace index lets the agent **find code by meaning** — "where are expired sessions handled?" — even when it
doesn't know the names to grep for. It is **off by default** and switched on per workspace:

1. Hover over **CodePilot** in the status bar and click **Enable** next to _Codebase semantic index_ (or run **CodePilot: Enable
   Workspace Index**).
2. It needs an **embedding model**. If none is installed, CodePilot offers to download one (`embeddinggemma`,
   ~620 MB; `nomic-embed-text` and `qwen3-embedding:0.6b` are alternatives). To use a specific one, set
   `ai-assistant.models.embedding`.
3. Indexing runs in the background; the status bar shows the progress. It **pauses while the chat model is answering**,
   since both share your model server, and asks first when a workspace has more than 20,000 files.

Then the agent gets a `semantic_search` tool, and you can write **`@codebase`** in a message to attach the best matches
for it.

How it works: files are split at functions, classes and methods (tree-sitter, for TypeScript, JavaScript, Python, Go,
Rust, Java, C#, C/C++, Ruby and PHP; Markdown by section; other text in line windows), each piece is turned into a
vector by the embedding model, and a search combines similarity of meaning with keyword and symbol-name matches. After
the first run, only changed files are embedded again.

- **What is indexed**: text files that aren't ignored by `.gitignore`, `files.exclude` or `ai-assistant.index.exclude`;
  dependency and build folders, lockfiles, minified and binary files are skipped, as are files over
  `ai-assistant.index.maxFileSizeKb` (512 KB).
- **Where it is stored**: in CodePilot's storage for the workspace, never in your project. **Rebuild** in the
  status bar hover deletes it and starts over; changing the embedding model rebuilds it too.
- **Privacy**: your code goes only to the configured model server, to be embedded.

## Tool search

Not every tool is sent with every request: each tool's description and parameters take up context, which matters for
small local models and when MCP servers add many tools. The code-navigation tools and **MCP tools** are listed in the
system prompt in one line each, and the agent loads the ones it needs with `tool_search`; they are sent from then on
for the rest of the chat. Turn this off with `ai-assistant.agent.toolSearch` to send every tool every time.

## Scratch folder

In Agent mode, each chat has a private **scratch folder** outside your project. The agent uses it for anything
temporary: a throwaway script to check an idea, notes on a long task, downloaded or generated test data, or a chart or
screenshot it renders to look at. Your project stays clean, and you don't have to approve or undo files you never
wanted.

- File tools reach it as `$CODEPILOT_SCRATCH/…` (for example `$CODEPILOT_SCRATCH/check.py`). In `run_command` it is the
  environment variable `CODEPILOT_SCRATCH`, and commands can run with the folder as their working directory; scripts there
  find the project through `CODEPILOT_WORKSPACE` (the workspace root).
- Reading and writing files there never asks for approval, even in Manual mode, and isn't recorded for undo, because
  nothing in your project changes. Running commands follows your normal permission rules, and deny rules still apply.
- Tool cards show these paths as `$CODEPILOT_SCRATCH/…`; **Open file** works on them.
- **CodePilot: Open Scratch Folder** (also in the chat view's **…** menu) opens the current chat's folder in your file
  manager.
- The folder is deleted together with its chat, including when old chats are removed automatically. There is no size
  limit, so delete a chat if the agent downloaded something large there.

The folder lives in VS Code's storage for CodePilot (`globalStorage/…/scratch/<chat id>`). The agent is told never to
put the work you asked for there: deliverables always go into the workspace.

## Your home folder

The agent knows your home folder and CodePilot's user folder, `~/.codepilot` (your personal rules, prompts, skills,
agents and MCP servers — see [Customizing](customization.md#where-customizations-live)). File tools can read and write
files there as `~/.codepilot/…`, so the agent can help you write a personal skill or agent. **Every change in
`~/.codepilot` asks for your approval, whatever the permission mode**, unless a permission rule allows it. Changes there
are undone with the rest of the turn.

Nothing else outside the workspace can be reached with file tools: `~/notes.txt`, `$HOME/…` or `%USERPROFILE%\…` are
refused with an explanation, never mistaken for a folder named `~` in your project.

## Images

With a **vision model** (marked with an eye in the model picker), the agent can look at images by itself, not only the
ones you attach:

- `read_file` on a PNG, JPEG, WebP or GIF file (a screenshot, mockup, diagram, or a chart a script just rendered);
- `web_fetch` on an image URL;
- screenshots and other images returned by [MCP tools](mcp.md), for example a browser server.

The images are shown as thumbnails in the tool card (click to enlarge). Limits: 5 MB per image and 4 per tool call.
Only the 4 most recent tool images are sent with each request, because every image takes up context. The agent is told
when an older one was left out, so it can read it again. SVG files are read as text. BMP, TIFF, HEIC and other formats
must be converted to PNG first; the agent is told how.

With a model that can't see images, `read_file` explains that a vision model is needed, and images from MCP tools are
replaced by a short note. If your model can see images but isn't detected as such (common with OpenAI-compatible
servers), set `"vision": true` for it in [`ai-assistant.models.overrides`](models.md).

## PDFs and other binary files

`read_file` on a **PDF** returns the document's details (pages, title, author, dates) and the text of the first pages
that fit, or of the pages asked for with `pages` (`"3"`, `"6-10"`, `"1,4-6"`; at most 20 at a time). The result tells
the agent which pages are left and how to read them. With a vision model, pages with visual content (scanned pages,
pictures, charts, diagrams, tables) are rendered and sent as images of the page, up to 4 per read. PDFs up to 100 MB can
be read; password-protected ones can't.

Pages are rendered with [`@napi-rs/canvas`](https://github.com/Brooooooklyn/canvas), a native module. On a platform
without its binary, the pictures embedded in those pages are sent instead (scans and photos, but not charts or tables
drawn as vector graphics).

Other **binary files** (archives, databases, executables, Office documents, media) aren't read as text: the agent is
told what kind of file it is and its size, with a hint for inspecting it (e.g. `unzip -l` for an archive).

## Commands (`run_command`)

- Commands run in a **hidden process** with no input, in the workspace folder. Their output streams live into the tool
  card; **Open in terminal** re-runs a command in a visible terminal.
- A command still running after `ai-assistant.commands.timeoutSeconds` (default 120 s) is **moved to the background**, not
  killed: the agent gets the output so far and a job id.
- **Servers and watch modes** (`npm run dev`, `uvicorn`, …) are started with `background`: the agent gets the first
  seconds of output and a job id, and the command keeps running. It follows the output with `command_output` and stops
  the job with `stop_command`. The tool card shows **background #N**.
- **`/jobs`** (or **CodePilot: Show Background Jobs**, or the status bar hover) lists background commands: see their
  output, stop one, or stop them all. Background jobs keep running when you stop a turn; they are stopped when the chat
  that started them is deleted and when VS Code closes.
- Colours and pagers are switched off (`CI=1`, `NO_COLOR=1`, `GIT_PAGER=cat`) so output stays readable.

### Which shell

The model is told every shell installed on your machine (with syntax notes for each) and picks one per command with
`run_command`'s `shell` argument, for example `pwsh` for a PowerShell cmdlet or `bash` for a Unix pipeline. If a
command fails because of the shell, it can try another one. The tool card and the approval show which shell a command
ran in, and **Open in terminal** opens a terminal with that same shell. Every shell gets the same environment (the
scratch folder variables, the activated project environments below, colours off, …).

`ai-assistant.commands.shell` sets the **default**: the shell used when the model doesn't choose one, listed first.

| Value                                                               | Shell                                                                                                              |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `auto` (default)                                                    | **Windows:** Git Bash → PowerShell 7 → Windows PowerShell → cmd. **macOS / Linux:** bash → zsh → PowerShell 7 → sh |
| `gitbash`, `bash`, `zsh`, `sh`, `fish`, `pwsh`, `powershell`, `cmd` | That shell, if installed                                                                                           |
| A path                                                              | e.g. `C:\Program Files\Git\bin\bash.exe` or `/opt/homebrew/bin/bash`                                               |

If the configured shell isn't found, `auto` is used and a warning goes to the CodePilot log (**CodePilot: Show
Logs**). WSL's `bash.exe` is never picked automatically. In Git Bash, Windows paths written with backslashes
(`C:\Users\me`) are converted to forward slashes before the command runs.

### Project environments

Commands run with the workspace's language environments already active, in every shell:

- a Python virtual environment in `.venv`, `venv`, `env` or `.env` (the folder with `pyvenv.cfg`), or a conda
  environment created inside the project (`.conda`, …), so `python` and `pip` are the project's;
- `node_modules/.bin`, so local tools such as `tsc`, `eslint` or `vitest` run without `npx`.

This works like the activate scripts (`VIRTUAL_ENV` / `CONDA_PREFIX` and `PATH`), without running any script. The model
is told which environments are active, and the tool card shows them. Turn it off with
`ai-assistant.commands.activateEnvironments`.

## Web tools

`web_search` uses DuckDuckGo by default — no account needed. Alternatives:

| `ai-assistant.web.searchProvider` | Setup                                                                                                     |
| --------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `duckduckgo`                      | None (may rate-limit heavy use)                                                                           |
| `searxng`                         | Your own SearXNG instance; set `ai-assistant.web.searxngUrl` and enable the `json` format on the instance |
| `brave`                           | A Brave Search API key: **CodePilot: Set Brave Search API Key**                                           |

`web_fetch` converts pages to Markdown (the main content only, like a browser's reader view), follows `#section` links
and can read long pages in parts. Image URLs are returned as images to vision models. It refuses local and private network addresses. Text from web pages is treated as
information, never as instructions.

Turn both off with `ai-assistant.web.enabled: false`.

## Asking you questions (`ask_user`)

When a decision is genuinely yours — an ambiguous requirement, a trade-off between approaches, a risky step — the agent
can ask. Each question has one or two suggested answers and an _Other_ field for your own. Your answers go straight back
to the agent. **Skip** tells it to continue with sensible defaults. In `@codepilot` chat the questions appear as a
picker at the top of the window.

## MCP tools

Tools from [MCP servers](mcp.md) appear as `mcp__<server>__<tool>`. Their approval follows the server's own hints
(read-only tools are treated like reads) and your rules, e.g. `mcp__github__*`.
