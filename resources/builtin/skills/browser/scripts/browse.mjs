#!/usr/bin/env node
/**
 * Headless browser toolkit for CodePilot's browser skill, built on Playwright.
 *
 *   node browse.mjs <command> <args> [options]
 *
 * Commands: check, screenshot, text, html, links, snapshot, pdf, flow — run with --help for details.
 * Playwright is loaded from the current project (node_modules), or the global npm folder. The browser is
 * Playwright's Chromium if it was downloaded, otherwise an installed Chrome or Edge.
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HELP = `Headless browser toolkit (Playwright)

Usage: node browse.mjs <command> <args> [options]

  check <url>                     Load a page: HTTP status, title, load time, console errors and warnings,
                                  uncaught exceptions, failed requests. Use it to verify a page works.
  screenshot <url> <out.png>      Screenshot (viewport; --full-page for the whole page; --selector for one element)
  text <url>                      The page's visible text (--selector for part of it)
  html <url>                      The rendered HTML after scripts ran (--selector for part of it)
  links <url>                     Links on the page: text and absolute URL
  snapshot <url>                  Accessibility tree (roles and names): what is on the page, and selectors to use
  pdf <url-or-file> <out.pdf>     Print to PDF (Chromium): --format A4|Letter, --landscape, --margin 15mm
  flow <steps.json>               Run steps: log in, click, fill, wait, assert, screenshot (see the skill)

<url> may be a URL, localhost:3000, or a local .html file.

Options:
  --viewport 1280x800    window size (default 1280x800)
  --mobile               emulate a phone (iPhone 13)
  --dark                 prefers-color-scheme: dark
  --wait load|domcontentloaded|networkidle|commit   when navigation counts as done (default load)
  --wait-for <selector>  also wait for this element
  --delay <ms>           wait this long after loading (animations, late requests)
  --timeout <ms>         per action (default 30000)
  --browser chromium|chrome|msedge|firefox|webkit
  --max <chars>          cap text/html output (default 20000)
`;

// ------------------------------------------------------------------ arguments

const BOOL = new Set(['full-page', 'mobile', 'dark', 'landscape', 'help']);

function parseArgs(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, inline] = a.slice(2).split(/=(.*)/s);
      if (BOOL.has(k)) {
        opt[k] = inline === undefined ? true : inline !== 'false';
      } else {
        opt[k] = inline ?? argv[++i];
        if (opt[k] === undefined) {
          fail(`--${k} needs a value`);
        }
      }
    } else {
      pos.push(a);
    }
  }
  return { pos, opt };
}

function fail(msg, code = 1) {
  console.error(`error: ${msg}`);
  process.exit(code);
}

function toUrl(target) {
  if (!target) {
    fail('a URL or file is required');
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target) || target.startsWith('about:') || target.startsWith('data:')) {
    return target;
  }
  if (fs.existsSync(target)) {
    return pathToFileURL(path.resolve(target)).href;
  }
  if (/^(localhost|127\.0\.0\.1|\[::1\]|[\w.-]+\.\w{2,})(:\d+)?(\/|$)/i.test(target) || /^:\d+/.test(target)) {
    return `http://${target.startsWith(':') ? 'localhost' + target : target}`;
  }
  fail(`"${target}" is neither a URL nor an existing file`);
}

function clip(text, max) {
  return text.length > max ? `${text.slice(0, max)}\n… [${text.length - max} more characters; use --selector or --max]` : text;
}

// ------------------------------------------------------------------ Playwright and the browser

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const paths = [process.cwd(), ...(process.env.NODE_PATH ?? '').split(path.delimiter).filter(Boolean)];
  try {
    paths.push(execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim());
  } catch {
    // npm not on PATH
  }
  for (const name of ['playwright', 'playwright-core', '@playwright/test']) {
    try {
      return req(req.resolve(name, { paths }));
    } catch {
      // try the next
    }
  }
  fail(
    'Playwright is not installed in this project or globally.\n' +
      'Install it (ask the user first), then run this again:\n' +
      '  npm install --save-dev playwright      # in the project, or: npm install -g playwright\n' +
      'An installed Chrome or Edge is used automatically; otherwise also run: npx playwright install chromium',
    3
  );
}

async function launch(pw, which) {
  const engines = { chromium: pw.chromium, firefox: pw.firefox, webkit: pw.webkit };
  const type = engines[which] ?? pw.chromium;
  // Playwright's own Chromium first, then the browsers people already have
  const attempts =
    which && !engines[which]
      ? [{ channel: which }]
      : which && which !== 'chromium'
        ? [{}]
        : [{}, { channel: 'chrome' }, { channel: 'msedge' }];
  let last;
  for (const extra of attempts) {
    try {
      return await type.launch({ headless: true, ...extra });
    } catch (err) {
      last = err;
    }
  }
  fail(
    `could not start a browser: ${String(last?.message ?? last).split('\n')[0]}\n` +
      'Install one (ask the user first): npx playwright install chromium   (or install Chrome / Edge)',
    3
  );
}

async function openPage(pw, opt) {
  const browser = await launch(pw, opt.browser);
  const [w, h] = String(opt.viewport ?? '1280x800')
    .split('x')
    .map(Number);
  const ctxOptions =
    opt.mobile && pw.devices?.['iPhone 13'] ? { ...pw.devices['iPhone 13'] } : { viewport: { width: w || 1280, height: h || 800 } };
  if (opt.dark) {
    ctxOptions.colorScheme = 'dark';
  }
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...ctxOptions });
  const page = await context.newPage();
  page.setDefaultTimeout(Number(opt.timeout ?? 30000));
  return { browser, context, page };
}

/** Record what goes wrong while the page loads. */
function watch(page) {
  const log = { console: [], errors: [], failed: [], bad: [] };
  page.on('console', m => {
    if (m.type() === 'error' || m.type() === 'warning') {
      const loc = m.location?.();
      log.console.push(`${m.type()}: ${m.text()}${loc?.url ? ` (${loc.url}:${loc.lineNumber ?? 0})` : ''}`);
    }
  });
  page.on('pageerror', e =>
    log.errors.push(
      String(e?.stack ?? e)
        .split('\n')
        .slice(0, 4)
        .join('\n  ')
    )
  );
  page.on('requestfailed', r => log.failed.push(`${r.method()} ${r.url()} — ${r.failure()?.errorText ?? 'failed'}`));
  page.on('response', r => {
    if (r.status() >= 400) {
      log.bad.push(`${r.status()} ${r.request().method()} ${r.url()}`);
    }
  });
  return log;
}

async function navigate(page, url, opt) {
  const started = Date.now();
  let response;
  try {
    response = await page.goto(url, { waitUntil: opt.wait ?? 'load' });
  } catch (err) {
    const msg = String(err?.message ?? err).split('\n')[0];
    const hint = /ERR_CONNECTION_REFUSED|ECONNREFUSED|NS_ERROR_CONNECTION_REFUSED/.test(msg)
      ? ' — nothing is listening there: is the dev server running (and on this port)?'
      : '';
    fail(`could not load ${url}: ${msg}${hint}`);
  }
  if (opt['wait-for']) {
    await page.locator(opt['wait-for']).first().waitFor();
  }
  if (opt.delay) {
    await page.waitForTimeout(Number(opt.delay));
  }
  return { response, ms: Date.now() - started };
}

function scope(page, selector) {
  return selector ? page.locator(selector).first() : page.locator('body');
}

// ------------------------------------------------------------------ commands

async function check(pw, [target], opt) {
  const url = toUrl(target);
  const { browser, page } = await openPage(pw, opt);
  const log = watch(page);
  const { response, ms } = await navigate(page, url, opt);
  await page.waitForTimeout(Number(opt.delay ?? 500)); // late errors from scripts that run after load
  const out = [
    `url: ${page.url()}${page.url() !== url ? ` (requested ${url})` : ''}`,
    `status: ${response ? response.status() : 'n/a (not HTTP)'}`,
    `title: ${await page.title()}`,
    `loaded in: ${ms} ms`,
  ];
  const section = (name, items) =>
    out.push(
      `${name}: ${items.length ? '' : 'none'}`,
      ...items.slice(0, 30).map(i => `  - ${i}`),
      ...(items.length > 30 ? [`  … ${items.length - 30} more`] : [])
    );
  section('uncaught exceptions', log.errors);
  section('console errors/warnings', log.console);
  section('failed requests', log.failed);
  section('HTTP errors', log.bad);
  const problems = log.errors.length + log.console.filter(c => c.startsWith('error')).length + log.failed.length + log.bad.length;
  out.push(problems ? `RESULT: ${problems} problem(s) found` : 'RESULT: no errors');
  console.log(out.join('\n'));
  await browser.close();
}

async function screenshot(pw, [target, out], opt) {
  if (!out) {
    fail('usage: screenshot <url> <out.png>');
  }
  const { browser, page } = await openPage(pw, opt);
  const log = watch(page);
  await navigate(page, toUrl(target), opt);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  if (opt.selector) {
    await page.locator(opt.selector).first().screenshot({ path: out });
  } else {
    await page.screenshot({ path: out, fullPage: !!opt['full-page'] });
  }
  console.log(`saved ${path.resolve(out)} (${page.url()}). Look at it with read_file.`);
  if (log.errors.length || log.console.length) {
    console.log(
      `note: the page logged ${log.errors.length} exception(s) and ${log.console.length} console error/warning(s); run check for details`
    );
  }
  await browser.close();
}

async function text(pw, [target], opt) {
  const { browser, page } = await openPage(pw, opt);
  await navigate(page, toUrl(target), opt);
  const t = (await scope(page, opt.selector).innerText()).replace(/\n{3,}/g, '\n\n').trim();
  console.log(`# ${await page.title()}\n${page.url()}\n\n${clip(t, Number(opt.max ?? 20000))}`);
  await browser.close();
}

async function html(pw, [target], opt) {
  const { browser, page } = await openPage(pw, opt);
  await navigate(page, toUrl(target), opt);
  const h = opt.selector
    ? await page
        .locator(opt.selector)
        .first()
        .evaluate(e => e.outerHTML)
    : await page.content();
  console.log(clip(h, Number(opt.max ?? 20000)));
  await browser.close();
}

async function links(pw, [target], opt) {
  const { browser, page } = await openPage(pw, opt);
  await navigate(page, toUrl(target), opt);
  const list = await scope(page, opt.selector).evaluate(root =>
    [...root.querySelectorAll('a[href]')].map(a => [
      (a.innerText || a.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' '),
      a.href,
    ])
  );
  const seen = new Set();
  const lines = list.filter(([, href]) => !seen.has(href) && seen.add(href)).map(([t, href]) => `${t || '(no text)'} -> ${href}`);
  console.log(`${lines.length} link(s) on ${page.url()}\n${clip(lines.join('\n'), Number(opt.max ?? 20000))}`);
  await browser.close();
}

async function snapshot(pw, [target], opt) {
  const { browser, page } = await openPage(pw, opt);
  await navigate(page, toUrl(target), opt);
  const loc = scope(page, opt.selector);
  if (typeof loc.ariaSnapshot !== 'function') {
    fail('snapshot needs Playwright 1.49 or newer; use text or html instead');
  }
  console.log(clip(await loc.ariaSnapshot(), Number(opt.max ?? 20000)));
  await browser.close();
}

async function pdf(pw, [target, out], opt) {
  if (!out) {
    fail('usage: pdf <url-or-file> <out.pdf>');
  }
  if (opt.browser && !/chrom|edge/.test(opt.browser)) {
    fail('pdf works with Chromium, Chrome or Edge only');
  }
  const { browser, page } = await openPage(pw, opt);
  await navigate(page, toUrl(target), { ...opt, wait: opt.wait ?? 'networkidle' });
  const m = opt.margin ?? '15mm';
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  await page.pdf({
    path: out,
    format: opt.format ?? 'A4',
    landscape: !!opt.landscape,
    printBackground: true,
    margin: { top: m, right: m, bottom: m, left: m },
  });
  console.log(`saved ${path.resolve(out)}`);
  await browser.close();
}

/**
 * Steps, run in order; each is an object with one action:
 *   {"goto": url} {"click": sel} {"fill": [sel, text]} {"press": [sel, key]} {"select": [sel, value]}
 *   {"check": sel} {"uncheck": sel} {"hover": sel} {"wait": sel | ms} {"waitForUrl": pattern}
 *   {"expectText": text} {"expectVisible": sel} {"text": sel} {"screenshot": file | [file, sel]} {"eval": js}
 * Selectors are Playwright selectors: CSS, text=Sign in, role=button[name="Save"], [data-testid=x], …
 */
async function flow(pw, [file], opt) {
  if (!file || !fs.existsSync(file)) {
    fail('usage: flow <steps.json> — a JSON file {"url": …, "steps": [ … ]} or just the list of steps');
  }
  let spec;
  try {
    spec = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    fail(`${file} is not valid JSON: ${err.message}`);
  }
  const steps = Array.isArray(spec) ? spec : (spec.steps ?? []);
  const settings = Array.isArray(spec) ? opt : { ...spec, ...opt };
  const { browser, page } = await openPage(pw, settings);
  const log = watch(page);
  const dir = path.dirname(path.resolve(file));
  const at = p => (path.isAbsolute(p) ? p : path.join(dir, p));
  if (!Array.isArray(spec) && spec.url) {
    await navigate(page, toUrl(spec.url), settings);
    console.log(`ok   goto ${page.url()}`);
  }
  for (const [n, step] of steps.entries()) {
    // {"fill": ["#email", "a@b.c"]}, or the same written as {"fill": "#email", "value": "a@b.c"}
    const { value, key, ...rest } = step ?? {};
    const [action, arg] = Object.entries(rest)[0] ?? [];
    const args = Array.isArray(arg) ? [...arg] : [arg];
    if (args.length < 2 && (value ?? key) !== undefined) {
      args.push(value ?? key);
    }
    const label = `${n + 1}. ${action} ${JSON.stringify(args.length > 1 ? args : arg)}`;
    try {
      let note = '';
      if (['fill', 'press', 'select'].includes(action) && args[1] === undefined) {
        throw new Error(`${action} needs a value: {"${action}": ["selector", "value"]}`);
      }
      switch (action) {
        case 'goto':
          await navigate(page, toUrl(args[0]), settings);
          note = page.url();
          break;
        case 'click':
          await page.locator(args[0]).first().click();
          break;
        case 'fill':
          await page.locator(args[0]).first().fill(String(args[1]));
          break;
        case 'press':
          await page.locator(args[0]).first().press(args[1]);
          break;
        case 'select':
          await page.locator(args[0]).first().selectOption(String(args[1]));
          break;
        case 'check':
          await page.locator(args[0]).first().check();
          break;
        case 'uncheck':
          await page.locator(args[0]).first().uncheck();
          break;
        case 'hover':
          await page.locator(args[0]).first().hover();
          break;
        case 'wait':
          if (typeof args[0] === 'number') {
            await page.waitForTimeout(args[0]);
          } else {
            await page.locator(args[0]).first().waitFor();
          }
          break;
        case 'waitForUrl':
          await page.waitForURL(args[0]);
          note = page.url();
          break;
        case 'expectText':
          await page.getByText(String(args[0])).first().waitFor();
          break;
        case 'expectVisible':
          await page.locator(args[0]).first().waitFor({ state: 'visible' });
          break;
        case 'text':
          note = '\n' + clip((await scope(page, args[0]).innerText()).trim(), Number(settings.max ?? 4000));
          break;
        case 'screenshot': {
          const out = at(args[0]);
          fs.mkdirSync(path.dirname(out), { recursive: true });
          await (args[1]
            ? page.locator(args[1]).first().screenshot({ path: out })
            : page.screenshot({ path: out, fullPage: !!settings['full-page'] }));
          note = out;
          break;
        }
        case 'eval':
          note = JSON.stringify(await page.evaluate(String(args[0])));
          break;
        default:
          throw new Error(`unknown action "${action}"`);
      }
      console.log(`ok   ${label}${note ? ` -> ${note}` : ''}`);
    } catch (err) {
      const shot = at(`flow-failure-step${n + 1}.png`);
      await page.screenshot({ path: shot, fullPage: true }).catch(() => undefined);
      console.log(`FAIL ${label}\n     ${String(err?.message ?? err).split('\n')[0]}\n     page: ${page.url()}\n     screenshot: ${shot}`);
      if (log.errors.length || log.console.length) {
        console.log(`     page errors: ${[...log.errors, ...log.console].slice(0, 5).join(' | ')}`);
      }
      await browser.close();
      process.exit(2);
    }
  }
  if (log.errors.length || log.bad.length) {
    console.log(
      `note: ${log.errors.length} uncaught exception(s), ${log.bad.length} HTTP error(s) during the flow; run check on the pages for details`
    );
  }
  console.log('RESULT: all steps passed');
  await browser.close();
}

// ------------------------------------------------------------------ main

const COMMANDS = { check, screenshot, text, html, links, snapshot, pdf, flow };

const { pos, opt } = parseArgs(process.argv.slice(2));
const [cmd, ...args] = pos;
if (!cmd || opt.help || !COMMANDS[cmd]) {
  console.log(HELP);
  process.exit(cmd && !COMMANDS[cmd] && !opt.help ? 1 : 0);
}
const pw = loadPlaywright();
COMMANDS[cmd](pw, args, opt).catch(err =>
  fail(
    String(err?.message ?? err)
      .split('\n')
      .slice(0, 3)
      .join('\n')
  )
);
