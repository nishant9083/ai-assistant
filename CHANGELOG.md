# Change Log

All notable changes to the "CodePilot AI Assistant" extension will be documented in this file.

## [2.0.0] - Unreleased

Work in progress on branch `feat/agentic-v2`. See [docs/UPGRADE_PLAN.md](docs/UPGRADE_PLAN.md).

### Phase 0 — Foundation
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