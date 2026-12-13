# Contributing to CodePilot

Thanks for helping! Bug reports, docs fixes, new tools, provider support and UI improvements are all welcome.

- **Questions and ideas:** [Discussions](https://github.com/nishant9083/ai-assistant/discussions)
- **Bugs and feature requests:** [Issues](https://github.com/nishant9083/ai-assistant/issues) (please use the templates)
- **Security problems:** see [SECURITY.md](SECURITY.md) — don't open a public issue.

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Development setup

You need Node.js 20+, Git and VS Code. For trying the extension you also want [Ollama](https://ollama.com) with a small
model (`ollama pull qwen3:1.7b` is enough for most UI work).

```sh
git clone https://github.com/nishant9083/ai-assistant.git
cd ai-assistant
npm install
```

Open the folder in VS Code and accept the recommended extensions (ESLint, Prettier, EditorConfig, Extension Test Runner).

### Run and debug

Press **F5** (**Run Extension**). This starts the `watch` task — webpack for the extension and Vite for the chat UI — and
opens an Extension Development Host window with CodePilot loaded.

- Extension code changes: rebuilt automatically; reload the dev window (**Developer: Reload Window**).
- Chat UI changes: rebuilt automatically; close and reopen the CodePilot view, or reload the window.
- Logs: **CodePilot: Show Logs** in the dev window; webview console: **Developer: Open Webview Developer Tools**.

### Scripts

| Script                                      | What it does                                                   |
| ------------------------------------------- | -------------------------------------------------------------- |
| `npm run watch`                             | Build the webview once, then watch the extension               |
| `npm run watch:extension` / `watch:webview` | Watch one part (the F5 task runs both)                         |
| `npm run compile`                           | Development build of both                                      |
| `npm run package`                           | Production build (what gets published)                         |
| `npm run typecheck`                         | TypeScript checks for the extension and the webview            |
| `npm run lint` / `lint:fix`                 | ESLint                                                         |
| `npm run format` / `format:check`           | Prettier                                                       |
| `npm run test:unit`                         | Fast core tests in Node (no VS Code needed)                    |
| `npm test`                                  | Full suite inside a downloaded VS Code (integration + core)    |
| `npm run check`                             | typecheck + lint + format check + unit tests — run before a PR |
| `npm run docs:settings`                     | Regenerate `docs/settings.md` from `package.json`              |
| `npm run vsix`                              | Build a `.vsix` you can install locally                        |

## Architecture

```
src/
  core/            host-agnostic engine — no `vscode` imports (enforced by ESLint)
    agent/         agent loop, events, system prompts, compat tool calling, question broker
    providers/     Ollama and OpenAI-compatible clients (streaming, tool calls)
    capabilities/  model abilities, GPU/CPU detection, context sizing, model recommendations
    tools/         tool registry and built-in tools (files, search, edits, commands, web, ask_user)
    permissions/   permission modes, rules, command risk classifier, approvals
    context/       compaction, project rules, prompt commands, session utilities
    mcp/           MCP client: config discovery, trust, tool/prompt bridging
    sessions/ checkpoints/ config/ protocol/ util/
  host/vscode/     VS Code integration: controller, webview provider,
                   inline completions, code actions, status bar, settings
  extension.ts     activation and commands
  test/            unit tests (test/core) and integration tests
webview-ui/        React chat UI (Vite), talks to the host through typed messages (core/protocol/webview.ts)
docs/              user documentation (published to the website); docs/development for design notes
```

Key ideas:

- **`src/core` knows nothing about VS Code.** Everything it needs from the editor goes through the `Host` interface
  (`core/host.ts`). This keeps the door open for a command-line version that reuses the same engine.
- **The agent emits events** (`core/agent/events.ts`): text, tool calls, approvals, questions, file changes. The webview
  is just a renderer of that stream.
- **Tools declare their risk** (`none`, `read`, `write`, `execute`, `network`); the `PermissionService` decides whether a
  call runs, asks or is blocked. Tools never ask for permission themselves.

### Adding a built-in tool

1. Create it in `src/core/tools/builtin/` (see `misc.ts` or `askUser.ts` for small examples): name, description written
   for the model, JSON-schema parameters, `risk`, the `modes` it's offered in, `summarize` and `execute`. Throw
   `ToolError` with a message that tells the model how to recover.
2. Register it in `src/core/tools/builtin/index.ts`.
3. If the model needs guidance on when to use it, add it to the relevant mode prompt in `core/agent/systemPrompt.ts`
   (guarded by `c.has('your_tool')`).
4. Optionally give it an icon in `webview-ui/src/components/ToolCard.tsx`.
5. Add unit tests in `src/test/core/` and document it in `docs/tools.md`.

### Adding a provider

Implement `LLMProvider` (`core/providers/types.ts`): `listModels`, `getCapabilities`, streaming `chat` (text, thinking,
tool calls, usage) and optionally `generate` for completions. Wire it up in `ChatController` and the
`ai-assistant.providers.active` setting.

## Tests

- **Unit tests** (`src/test/core/*.test.ts`, Mocha TDD style) cover the core with fake providers and temp workspaces.
  Run them with `npm run test:unit` or the **Unit Tests (core)** launch configuration.
- **Integration tests** (`npm test`) run all suites inside VS Code. The first run downloads VS Code into `.vscode-test/`.
  On Linux without a display use `xvfb-run -a npm test`.
- Changes to the agent loop, permissions, tools or providers should come with tests. For behaviour that depends on a
  real model, describe in the PR which model you tried and what happened.

## Code style

- Prettier formats everything (`npm run format`); ESLint catches the rest. Format on save is configured for VS Code.
- TypeScript strict mode. Prefer small, typed functions; no `any` in new code.
- User-facing text (UI, settings, errors): short, plain, specific. Error messages say what to do next.
- Text written for the model (tool descriptions, prompts, tool errors) is part of the product — keep it precise.

## Pull requests

1. Fork, create a branch from `main` (`feat/…`, `fix/…`, `docs/…`).
2. Make the change with tests and docs. If you change settings or commands in `package.json`, run
   `npm run docs:settings`.
3. Run `npm run check`.
4. Use [Conventional Commits](https://www.conventionalcommits.org/) style messages: `feat: …`, `fix: …`, `docs: …`,
   `refactor: …`, `test: …`, `chore: …`.
5. Add a line to the _Unreleased_ section of `CHANGELOG.md` for user-visible changes.
6. Open the PR and fill in the template. CI runs the checks on Windows, macOS and Linux.

Small PRs are reviewed fastest. For larger changes, open an issue or discussion first so we can agree on the approach.

## Releasing (maintainers)

1. Pick the version: an **odd minor** version (`2.1.x`, `2.3.x`) is a **pre-release**, an **even** one (`2.2.x`) a
   stable release. The Marketplace doesn't accept versions like `2.2.0-beta`; users opt in to pre-releases per
   extension. Raise the patch number for each new pre-release, and keep stable versions above the pre-releases they
   replace so pre-release users move to them.
2. `npm version X.Y.Z --no-git-tag-version` and move _Unreleased_ in `CHANGELOG.md` to the new version.
3. `npm run check && npm test`, then `npm run vsix` and try the `.vsix` in a clean VS Code profile.
4. Tag `vX.Y.Z` and push the tag (`git tag v2.1.0 && git push origin v2.1.0`). CI builds one `.vsix` per platform and,
   when all checks pass, publishes them to the Marketplace (the `publish` job in `.github/workflows/ci.yml`), as a
   pre-release for an odd minor version.

The extension is published as **platform-specific packages** (`win32-x64`, `darwin-arm64`, `linux-x64`, …) because PDF
page rendering uses a native module, `@napi-rs/canvas`. Each package carries only its platform's binary, and VS Code
installs the one for the user's machine. A `.vsix` from `npm run vsix` only works fully on the platform it was built on
(elsewhere, PDF pages fall back to their embedded pictures).

CI publishes with **trusted publishing** (OIDC), so no token is stored anywhere. One-time setup:

- On the `nishant-vscode-ext` publisher's Marketplace management page, add a trusted publisher: GitHub Actions,
  repository `nishant9083/ai-assistant`, workflow `ci.yml`, environment `marketplace`.
- Create the `marketplace` environment in the repository (**Settings > Environments**). There you can also require an
  approval before each release.

The policy names the workflow file and the environment: renaming either stops publishing until the policy is updated.
