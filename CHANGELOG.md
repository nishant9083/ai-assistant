# Changelog

All notable changes to CodePilot are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/).

## [2.0.0] - [Unreleased]

CodePilot 2 is a rewrite: from a chat window for Ollama into a local-first coding agent.

### Highlights

- **Ask, Plan and Agent modes**, enabled per model from its detected abilities.
- **An agent that does the work**: reads and searches the code, edits files, runs commands, searches the web, asks you
  questions, and verifies its changes.
- **Permissions**: Manual / Auto / Custom modes, allow / ask / deny rules, protected secrets, checkpoints with undo.
- **MCP client** reading VS Code, Claude and Cursor configurations.
- **Two UIs**: a new chat view in the activity bar and `@codepilot` in VS Code's chat.
- **Ollama and any OpenAI-compatible server** (LM Studio, llama.cpp, vLLM, …), adapted to GPU / CPU hardware.
- **Onboarding**: models recommended for your machine and downloaded in one click; a Get Started walkthrough.
- **Documentation** for users and contributors in `docs/`.

### Upgrading from 1.x

- Settings are migrated automatically on first start: `ai-assistant.ollamaServerUrl` →
  `ai-assistant.providers.ollama.baseUrl`, `ai-assistant.defaultModel` → `ai-assistant.models.chat`,
  `ai-assistant.maxChatsToKeep` → `ai-assistant.history.maxSessions`. `chatHistoryEnabled` and
  `autoAssociateWorkspaces` were removed (history is always kept, per workspace).
- Chats saved by 1.x are not shown; their files are left untouched in the extension's storage folder.
- The chat moved from an editor panel to the activity bar (bot icon). `CodePilot: Open Chat` (**Ctrl+Alt+A**) opens it;
  the 1.x command ids still work.
- Prompt templates are replaced by slash commands (`/explain`, `/fix`, `/doc`, `/refactor`, `/tests`) and your own
  prompt files in `.codepilot/prompts/`.
- The file context selector is replaced by `@` mentions (files, folders, selection, problems, images).

### Onboarding, docs and project

- Recommended models sized to the machine's memory with one-click download and progress (chat view and
  *CodePilot: Download Model…*); *Install Ollama* link when the server can't be reached.
- *Get started with CodePilot* walkthrough.
- The bot mark is used throughout: activity bar, chat view, `@codepilot`, status bar and command icons (an icon font,
  `resources/codepilot.ttf`).
- User documentation in `docs/` and a generated settings reference; CONTRIBUTING, Code of Conduct, security policy,
  issue / PR templates and CI on Windows, macOS and Linux.
- Fixed: deleting (or pruning) a chat now also deletes its saved checkpoints.

### Skills, custom agents and your home folder

- **Skills**: folders with a `SKILL.md` in `.codepilot/skills/` (project) or `~/.codepilot/skills/` (you). The agent sees
  their names and descriptions, loads a skill with the new `skill` tool when a task matches, and reads its other files
  as needed; you can run one as `/<skill>`.
- **Custom agents**: Markdown files in `.codepilot/agents/` or `~/.codepilot/agents/` with their own instructions, tools,
  mode and model. The agent hands them tasks with the new `run_agent` tool (each works in a fresh context and reports
  back; its approvals appear on the `run_agent` card, and its changes are undone with the turn), and `/<agent>` runs
  your message as that agent.
- Skills, agents and prompt commands written for Claude Code (`.claude/`), GitHub Copilot (`.github/agents`,
  `.github/prompts`, `.github/skills`) and Codex (`.agents/skills`) are read too, with their tool names mapped.
- **Built-in skills** — `debugging`, `writing-tests`, `refactoring`, `code-review`, `security`, `performance`, `git`,
  `dependency-upgrade`, `documentation`, `data-analysis`, `pdf`, `browser` (headless browser), `office-documents`,
  `database`, `api-testing`, `docker` — the first four with ready-made scripts — and **built-in agents** — `explore`, `reviewer`, `debugger`,
  `test-writer`, `researcher`. Your own files of the same name replace them; switch them off with
  `ai-assistant.agent.builtins` or individually with `ai-assistant.agent.disabledBuiltins`. With a small context window
  they are listed briefly.
- **`/init`** writes or improves `AGENTS.md`; **`/create-skill`**, **`/create-agent`** and **`/create-prompt`** have
  the agent write one with you, for the project or for you.
- The agent knows your home folder and `~/.codepilot`. File tools reach `~/.codepilot/…`, and every change there asks
  for approval in any permission mode. Paths starting with `~`, `$HOME` or `%USERPROFILE%` no longer resolve to a
  folder named `~` inside the workspace; other home-folder paths are refused with an explanation.

### Agent, tools and prompts
- **`web_search`** (DuckDuckGo with no setup, or SearXNG / Brave Search via `ai-assistant.web.*`) and **`web_fetch`** (public pages → Markdown via Mozilla Readability + linkedom + node-html-markdown; follows `#section` anchors; `start_index` paging; local / private addresses are blocked). In Auto mode searches run freely while page fetches ask, with "allow this site" rules.
- **Separate system prompts for Ask, Plan and Agent**: each mode now has a complete prompt of its own (role, process, output format, tool guidance limited to the tools actually offered). Plan mode produces Goal / Findings / Approach / Steps / Risks; Agent mode follows understand → explore → implement → verify → report.
- **Runaway output guard**: replies are capped per model call, and a model that starts repeating itself is stopped (with a notice) instead of generating until the context is full.
- **`ask_user` tool**: the agent can ask you up to 4 questions at once, each with 1–2 suggested answers plus "Other" for your own text. In the chat panel they appear as a card (pick or type, then Submit, or Skip); in `@codepilot` chat as a picker. Your answers go straight back to the agent and stay visible in the conversation. Available in Ask, Plan and Agent mode, never needs approval; each mode's prompt says when asking is appropriate.
- **Command shell detection**: `run_command` now picks its shell itself instead of following VS Code's terminal setting. `ai-assistant.commands.shell` = `auto` (default) uses Git Bash → PowerShell 7 → Windows PowerShell → cmd on Windows and bash → zsh → pwsh → sh on macOS / Linux; a shell name (`gitbash`, `bash`, `zsh`, `sh`, `fish`, `pwsh`, `powershell`, `cmd`) or an executable path can be set. The system prompt and the command classifier always name the shell that actually runs, with syntax notes for it (e.g. "no `&&` in Windows PowerShell 5.1"). PowerShell commands are passed encoded (no quoting issues) with progress bars off and UTF-8 output; WSL's `bash.exe` is never picked automatically. On Windows, file tools and the `run_command` cwd also accept Git Bash / Cygwin / WSL style drive paths (`/c/Users/…`, `/cygdrive/c/…`, `/mnt/c/…`), and unquoted Windows paths in Git Bash commands (`dir C:\Users\me`, which bash would turn into `C:Usersme`) are rewritten with forward slashes before running.
- **Background commands**: servers and watch modes run with `run_command`'s `background` option, and a command still running at its timeout is moved to the background instead of being killed — the agent gets the output so far and a job id, follows it with `command_output` and stops it with `stop_command`. `/jobs` (and the status bar hover) lists background commands to see their output or stop them; they are stopped when their chat is deleted and when VS Code closes.
- **Duplicate tool calls**: an identical read-only or web call repeated within a turn is answered with a pointer to the earlier result instead of running (and asking for approval) again.
- **Scratch folder**: a private folder per chat for the agent's temporary files (throwaway scripts, notes, test data, rendered images), outside your project: `$CODEPILOT_SCRATCH/…` in file tools and the `CODEPILOT_SCRATCH` variable in commands. No approval needed for files there; deleted with the chat. **CodePilot: Open Scratch Folder** shows it.
- **The agent sees images** by itself with a vision model: `read_file` opens PNG, JPEG, WebP and GIF files, `web_fetch` opens image URLs, and screenshots from MCP tools (for example a browser) reach the model instead of a placeholder. Images show as thumbnails in the tool card.
- **The agent picks the shell per command**: it is told every shell installed on the machine (Git Bash, PowerShell 7, Windows PowerShell, cmd, bash, zsh, fish, sh) and chooses one with `run_command`'s `shell` argument, switching shells when a command fails because of shell syntax. `ai-assistant.commands.shell` is now the default. The tool card, approvals and `@codepilot` show which shell a command ran in, and **Open in terminal** uses that shell.
- **Workspace index for semantic search** (off by default, on per workspace from the CodePilot status bar): code is split at functions, classes and methods with tree-sitter, embedded with a local embedding model (offered for download when none is installed; `ai-assistant.models.embedding`), and searched by meaning combined with keyword and symbol matches. The agent gets `semantic_search`, and `@codebase` in a message attaches the best matches. Indexing runs in the background, re-embeds only changed files, pauses while the chat model answers, and asks first for workspaces over 20,000 files (`ai-assistant.index.*`).
- **CodePilot status bar dashboard**: hovering the status bar item shows the chat model, inline suggestions, the workspace index with its progress, and the permission mode, with actions as links (enable, download an embedding model, rebuild, …), like Copilot's. Clicking it still picks the model.
- **Code navigation tools**: `find_symbol`, `file_outline`, `go_to_definition`, `find_references` and `call_hierarchy` use the installed language extensions, so the agent finds definitions, real usages and callers exactly instead of grepping for names.
- **Tool search**: code-navigation and MCP tools are listed in one line each and loaded on demand with `tool_search`, instead of sending every tool's full description with every request (`ai-assistant.agent.toolSearch`).
- **PDFs and other binary files**: attaching a PDF (or `read_file` on one) gives the model its details and the text of the first pages that fit; the agent reads further pages with `read_file`'s new `pages` argument. Vision models also get pages with visual content (scans, pictures, charts, diagrams, tables) rendered as images, using the native `@napi-rs/canvas` module (with the embedded pictures as a fallback where it is unavailable). Other binary files are described (type and size) instead of being refused.
- **Cut-off replies are reported**: when the connection to the model server closes before the reply is finished (the server stopped, or a proxy or tunnel dropped it), the chat says so and keeps the partial reply, instead of ending as if the model had finished.
- **Project environments are active in commands**: a Python venv or conda environment in the workspace (`.venv`, `venv`, `env`, `.env`, `.conda`) and `node_modules/.bin` are activated for every command, in every shell (`ai-assistant.commands.activateEnvironments`).

### Native chat, providers, inline completions, commands
- **`@codepilot` in VS Code's Chat view**: same agent, modes and tools. Edits show as diffs, commands with their output, approvals as buttons, and an *Undo these changes* button after file edits. Commands: `/ask /plan /agent /explain /fix /doc /refactor /tests`; `#file` / selection references become attachments.
- **OpenAI-compatible provider** (`ai-assistant.providers.active`): LM Studio, llama.cpp server, vLLM, Jan, LocalAI or hosted APIs. Streaming, tool calls, vision, reasoning output; LM Studio's model capabilities are read from its REST API, otherwise tool support is probed once. API key via *CodePilot: Set API Key* (secret storage).
- **Prompt commands** in the sidebar: `/explain /fix /doc /refactor /tests` attach the selection (and problems for `/fix`) and pick a suitable mode; custom commands from `.codepilot/prompts/*.md` and `~/.codepilot/prompts/*.md` (front matter: `description`, `mode`, `selection`; `$ARGUMENTS` placeholder).
- **Code actions**: *Fix with CodePilot* quick fix on errors/warnings; Explain / Refactor / Document / Write Tests on selections — all routed through the chat.
- **Inline completions rewrite**: fill-in-the-middle for models that support it, single- vs multi-line by context, type-through cache, no mid-word suggestions, overlap trimming with the text after the cursor, speed-adaptive debounce, respects `editor.inlineSuggest.enabled`.
- Integration tests run in a real VS Code (`npm test`).

### MCP
- **MCP client** (official SDK) with stdio, Streamable HTTP and SSE transports (URL-only configs try HTTP, then SSE).
- **Reads every common config format** and merges them (later wins): `~/.codepilot/mcp.json`, VS Code user `mcp.json` / `mcp` setting, `.mcp.json` (Claude), `.cursor/mcp.json`, `.vscode/mcp.json`, `.codepilot/mcp.json`, and `ai-assistant.mcp.servers`. JSON with comments, `${workspaceFolder}`, `${env:…}`, `${input:…}` (asked once, stored in SecretStorage) and `envFile` are supported. Config files are watched and servers restart when they change.
- **Workspace trust**: servers defined in a workspace don't start until you trust them; trust is tied to the exact command / URL.
- **MCP tools in the agent**: exposed as `mcp__<server>__<tool>`; read-only tools (per server annotations) run freely and are available in Ask/Plan, others follow the permission mode. Rules support wildcards, e.g. `mcp__github__*`.
- **MCP prompts** appear as `/mcp.<server>.<prompt>` slash commands (arguments are asked for, the result goes into the composer).
- **MCP panel** (plug icon in the chat title bar): status, errors, logs, start/stop/restart, enable/disable servers, per-tool toggles, add/edit config.

### Context and history
- **Automatic compaction**: when a chat approaches the model's context window, older messages are summarized (goal, decisions, work done, current state, next steps) and the model continues from the summary. `/compact`, the context meter or *CodePilot: Compact Chat* do it on demand. A divider in the chat shows where the summary starts.
- Older tool output is shortened before being re-sent, so long agent sessions use far less context.
- **Inline @references**: type `@` and pick a file, folder, `@selection` or `@problems`; a highlighted token is put in your sentence ("compare `@src/a.ts` with `@src/b.ts`") and the model gets the content labelled with the same token. Typed paths work too, Backspace removes a token as a whole, and sent messages show references as clickable pills.
- **The + button** attaches workspace files, folders, the selection or the problems as chips, or **Upload from computer…** any file (copied into the chat's scratch folder when it is outside the workspace). Drag files from the Explorer, or paste or drop images for vision models (with a warning for models that can't see images).
- **Project instructions**: `AGENTS.md`, `CODEPILOT.md`, `.codepilot/rules.md`, `CLAUDE.md`, `.github/copilot-instructions.md`, `.cursorrules` and `~/.codepilot/rules.md` are included in every request (`ai-assistant.context.projectRules`).
- **Agent mode applies changes**: firmer instructions to use `write_file` / `edit_file` instead of printing code, plus a one-time nudge when a model prints code for a change request without touching any file.
- **Chat history**: automatic titles (utility model), edit-and-resend for earlier messages (offers to revert later file changes), retry, export to Markdown, workspace filter in the history panel.
- Slash commands: `/compact`, `/new`, `/retry`, `/export`.
- **Context window per model** from the model picker (Auto, a preset or a custom size). Saved as `ai-assistant.context.perModel`.

### Edits, commands, permissions
- **Agent can change code**: `edit_file` (exact search/replace, CRLF-safe, clear errors for missing/ambiguous snippets) and `write_file`. Edits go through the editor, so open files update and stay in sync.
- **`run_command`**: runs in a hidden, non-interactive process with live output in the chat, exit code, timeout (`ai-assistant.commands.timeoutSeconds`), Stop support and *Open in terminal*.
- **Permission modes**: *Manual* (ask before every change/command), *Auto* (workspace edits and safe commands run automatically, risky ones ask; unknown commands can be checked by a model), *Custom* (only allow rules run automatically).
- **Rules**: `ai-assistant.permissions.allow / ask / deny` and `.codepilot/settings.json`, e.g. `run_command(npm test*)`, `edit_file(src/**)`. Deny always wins; sensitive files (.env, keys, CI workflows, settings) always ask.
- **Approval cards** with inline diff / command preview, *Open diff* in VS Code's diff editor, and *Allow once / for this chat / Always / Deny with feedback*. "Always" saves a rule to workspace settings.
- **Checkpoints & undo**: files are snapshotted before a turn changes them; a "Changed N files · Undo" bar restores them.
- Tool cards show diffs for edits, live command output, and how each action was approved.

### Agent core
- **Ask / Plan / Agent modes** with a mode picker in the composer. Modes are enabled per model from its detected capabilities; unavailable modes explain why and suggest tool-capable models. Plan/Agent fall back to Ask (with a notice) on models without tool support.
- **Agent loop**: the model can call tools over multiple steps; read-only tools run in parallel; unknown tools / invalid arguments are reported back to the model so it can correct itself; configurable step limit with an automatic final summary and a *Continue* button.
- **Read-only tools**: `read_file` (line ranges), `list_dir`, `glob`, `grep` (VS Code's bundled ripgrep, with a built-in fallback), `get_diagnostics`, `todo_write`. All confined to the workspace and honouring `.gitignore` / `files.exclude`.
- **Tool cards** in the chat (status, duration, expandable arguments and output) and a live **task list** panel.
- **Experimental compat tool calling** (`ai-assistant.agent.compatToolCalling`) for models without native tool support.
- New settings: `ai-assistant.agent.defaultMode`, `agent.maxSteps`, `agent.compatToolCalling`.
- Core unit tests (`npm run test:unit`) running without VS Code.

### Foundation
- **Chat moved to the activity bar sidebar** with a new React UI (bundled locally, strict CSP, sanitized markdown, theme-aware syntax highlighting, copy / insert / new-file actions on code blocks).
- **Conversations now have memory**: the full history is sent to the model via Ollama `/api/chat` (v1 sent only the latest prompt).
- Fixed streaming that could drop tokens when network chunks split JSON lines.
- **Model capability detection**: tools, vision, thinking, fill-in-the-middle, context length, GPU / CPU / cloud placement and measured speed, shown as badges in the model picker and status bar.
- **Adaptive context size**: `num_ctx` is set explicitly from the model limit and hardware (previously Ollama silently truncated to its 2–4K default).
- Thinking models: reasoning is shown in a collapsible section.
- New session storage (chat history from 1.x is not migrated), searchable history panel with rename / delete.
- Settings reorganised under `ai-assistant.providers.*`, `models.*`, `chat.*`, `context.*`, `history.*`, `inline.*`; v1 settings are migrated automatically.
- New commands: New Chat, Chat History, Refresh Models, Show Logs, Add Selection to Chat (`Ctrl+Alt+L`). v1 command ids still work.
- Inline suggestions: debounced, cancellable, use native fill-in-the-middle when the model supports it.
- Removed `axios` and `node-fetch` dependencies; core is now host-independent (prepares for a CLI).

### Contributors

- Nishant Verma
- Claude (Anthropic), AI pair programmer: design and implementation of the 2.0 rewrite with Nishant

## [1.0.0] - 2023-11-29

### Added
- Initial release of CodePilot AI Assistant
- Chat interface that connects to local Ollama models
- Support for prompt templates with slash command selection
- File context selector for including specific files in prompts
- Code actions for explain, refactor, and document functionality
- Chat history management system
- Workspace association for chat organization
- VSCode theme integration for consistent UI appearance
- Markdown rendering with syntax highlighting for code blocks
- Copy functionality for chat messages and code blocks