# Notes for coding agents

CodePilot is a VS Code extension (TypeScript, webpack) with a React webview (Vite). See CONTRIBUTING.md for details.

- `src/core` must not import `vscode` or anything from `src/host` (ESLint enforces it). Editor access goes through the
  `Host` interface in `src/core/host.ts`.
- The webview (`webview-ui/src`) talks to the extension only through the message types in
  `src/core/protocol/webview.ts`.
- Before finishing, run `npm run check` (typecheck, lint, Prettier check, unit tests). Run `npm run format` to fix
  formatting.
- Unit tests live in `src/test/core/*.test.ts` (Mocha, `suite`/`test`); add tests with every behaviour change.
- When settings or commands in `package.json` change, run `npm run docs:settings` and update `docs/`.
- Add user-visible changes to the _Unreleased_ section of `CHANGELOG.md`.
- Don't edit `dist/`, `out/` or `docs/settings.md` by hand.
