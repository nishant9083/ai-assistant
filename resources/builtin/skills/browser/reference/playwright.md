# Playwright scripts and tests

## A one-off script

Save as `$CODEPILOT_SCRATCH/task.mjs` and run it **from the project folder** so `playwright` resolves from the
project's node_modules: `node $CODEPILOT_SCRATCH/task.mjs` (Bash) or `node $env:CODEPILOT_SCRATCH/task.mjs`
(PowerShell). If the project doesn't have Playwright, put the script in a folder where it is installed.

```js
import { chromium } from 'playwright';

// headless; channel 'chrome' or 'msedge' uses an installed browser instead of Playwright's Chromium
const browser = await chromium.launch({ headless: true }).catch(() => chromium.launch({ channel: 'msedge' }));
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('console', m => m.type() === 'error' && console.log('console error:', m.text()));
page.on('pageerror', e => console.log('exception:', e.message));

await page.goto('http://localhost:3000', { waitUntil: 'networkidle' });
await page.getByRole('link', { name: 'Products' }).click();
const names = await page.locator('.product-card h2').allInnerTexts();
console.log(names);
await page.screenshot({ path: process.env.CODEPILOT_SCRATCH + '/products.png', fullPage: true });
await browser.close();
```

Python has the same API (`pip install playwright`, then `from playwright.sync_api import sync_playwright`).

### Useful pieces

| Need                   | Code                                                                                                                             |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Find elements robustly | `page.getByRole('button', { name: 'Save' })`, `getByLabel('Email')`, `getByTestId('cart')`, `getByText('…')`                     |
| Wait for something     | `await expect`-style: `locator.waitFor()`, `page.waitForURL('**/done')`, `page.waitForResponse(u => u.url().includes('/api/'))`  |
| Upload a file          | `await page.getByLabel('Upload').setInputFiles('file.pdf')`                                                                      |
| Download               | `const [d] = await Promise.all([page.waitForEvent('download'), page.click('text=Export')]); await d.saveAs('out.csv')`           |
| Mock an API            | `await page.route('**/api/users', r => r.fulfill({ json: [{ id: 1, name: 'Test' }] }))`                                          |
| Block heavy resources  | `await page.route('**/*.{png,jpg,woff2}', r => r.abort())`                                                                       |
| Stay logged in         | after logging in: `await context.storageState({ path: 'auth.json' })`; later `browser.newContext({ storageState: 'auth.json' })` |
| Extract a table        | `await page.$$eval('table tr', rows => rows.map(r => [...r.cells].map(c => c.innerText)))`                                       |
| Visit many pages       | a loop with `await page.goto(url)` and a short pause between requests                                                            |
| Emulate a device       | `import { devices } from 'playwright'; browser.newContext({ ...devices['Pixel 7'] })`                                            |
| Measure performance    | `await page.evaluate(() => JSON.stringify(performance.getEntriesByType('navigation')[0]))`                                       |
| Check accessibility    | `@axe-core/playwright`: `new AxeBuilder({ page }).analyze()` (if the project has it)                                             |

## End-to-end tests (Playwright Test)

If the project already has e2e tests (look for `playwright.config.*`, `e2e/`, `tests/`), follow them. Otherwise,
setting up Playwright Test (`npm init playwright@latest`) is a project change: ask first.

```ts
import { test, expect } from '@playwright/test';

test('user can log in and see the dashboard', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill('test@example.com');
  await page.getByLabel('Password').fill('test-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/dashboard/);
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
});
```

- Use web-first assertions (`await expect(locator).toBeVisible()`), which wait; never fixed `waitForTimeout` sleeps.
- Prefer role, label and test-id locators over CSS tied to styling.
- Each test sets up its own state; don't depend on test order.
- Run one test: `npx playwright test path/to/file.spec.ts -g "logs in"`; see failures with `--reporter=line`; traces
  with `--trace on` (open with `npx playwright show-trace`).
- `webServer` in `playwright.config` starts the dev server for the tests.
