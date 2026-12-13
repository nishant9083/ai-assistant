---
name: browser
description: Drives a headless browser (Playwright) — checks pages for console errors, takes screenshots, reads JavaScript-rendered text, tests flows like login, prints HTML to PDF, writes end-to-end tests. Use for verifying web UI changes, debugging front-end problems, testing a dev server, or reading pages web_fetch can't.
---

# Headless browser

## The toolkit: scripts/browse.mjs

Run it with Node from run_command, by the full path the skill tool showed. Run it **from the project folder** (the
default working directory) so it finds the project's Playwright.

```bash
node <skill folder>/scripts/browse.mjs <command> <url> [options]
```

| Command                                  | Use it to                                                                                 |
| ---------------------------------------- | ----------------------------------------------------------------------------------------- |
| `check <url>`                            | Verify a page works: status, title, console errors, exceptions, failed requests           |
| `screenshot <url> out.png [--full-page]` | See the page (then read_file the PNG). `--selector` for one element, `--mobile`, `--dark` |
| `text <url> [--selector main]`           | Read the rendered text of a JavaScript app                                                |
| `html <url> [--selector form]`           | See the rendered DOM                                                                      |
| `links <url>`                            | List the links (for crawling or checking navigation)                                      |
| `snapshot <url>`                         | The accessibility tree: roles and names — the best guide to selectors for a flow          |
| `pdf <url-or-file.html> out.pdf`         | Print HTML to PDF (`--format A4`, `--landscape`, `--margin 15mm`)                         |
| `flow steps.json`                        | Run a sequence of actions and checks (below)                                              |

Options: `--viewport 1440x900`, `--mobile`, `--dark`, `--wait networkidle`, `--wait-for <selector>`,
`--delay 1000`, `--timeout 60000`, `--browser firefox`. A URL can be `localhost:3000` or a local `.html` file.

If it reports that Playwright is missing, tell the user and ask before installing: `npm install --save-dev
playwright` in the project (or `-g`). It uses an installed Chrome or Edge, so downloading a browser
(`npx playwright install chromium`) is only needed when neither is installed.

## Verifying a web change

1. Start the dev server with run_command **in the background** (e.g. `npm run dev`, background: true), then read its
   output with command_output until it prints the URL.
2. `check` the page you changed: fix every exception and failed request your change caused.
3. `screenshot` it (and `--mobile` if layout matters) and look at the image. Compare with what was asked; check
   alignment, overflow, text, empty states.
4. Test the interaction with a `flow` (below).
5. Stop the dev server with stop_command when you are done.

Screenshots and flow files go in the scratch folder, unless the user wants them.

## Flows

Write the steps as JSON in the scratch folder, then `node browse.mjs flow steps.json`:

```json
{
  "url": "localhost:3000/login",
  "steps": [
    { "fill": ["#email", "test@example.com"] },
    { "fill": ["input[name=password]", "secret"] },
    { "click": "role=button[name=\"Sign in\"]" },
    { "waitForUrl": "**/dashboard" },
    { "expectText": "Welcome back" },
    { "screenshot": "dashboard.png" }
  ]
}
```

Actions: `goto`, `click`, `fill [sel, text]`, `press [sel, key]`, `select [sel, value]`, `check`, `uncheck`, `hover`,
`wait` (selector or milliseconds), `waitForUrl`, `expectText`, `expectVisible`, `text` (print an element's text),
`screenshot` (file, or `[file, selector]`), `eval` (a JavaScript expression in the page).

Selectors are Playwright selectors: CSS (`#id`, `.class`, `[data-testid=save]`), `text=Sign in`, or
`role=button[name="Save"]`. Use `snapshot` first to find robust ones. On failure the flow stops, prints the error and
saves a screenshot of the page — look at it.

Use test accounts only. Never type the user's real passwords or secrets into a flow; ask the user for test
credentials if a flow needs to log in.

## Beyond the toolkit

For anything the toolkit can't express (file uploads, several tabs, network mocking, downloads, loops over many
pages), write a Playwright script, and for lasting tests write Playwright Test specs — see
[reference/playwright.md](reference/playwright.md).

Scraping: respect robots.txt and the site's terms, go slowly, and prefer an official API when there is one.
