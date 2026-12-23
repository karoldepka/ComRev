// What every browser check shares: a signed-out Chrome on the site, named PASS/FAIL checks with timings, the
// page's sync client, and cleanup that runs (and waits until synced) even when a check throws.
// Site: E2E_SITE (default the develop deployment). Backend: E2E_BACKEND, by default the tests' own one with its own
// databases (deploy/vps: backend_test), so the checks never touch the real data; E2E_BACKEND=site: the site's own.
// Table: one per check, named after it and made on that backend by its first run, so that checks running at the same
// time never change what another one looks at; E2E_TABLE: that one for all. Everything a check makes in it is named
// __Test_Claude_… and removed at the end.
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { chromium } from 'playwright';

export const SITE = process.env.E2E_SITE ?? 'https://structable-develop.vercel.app';
const backendSetting = process.env.E2E_BACKEND ?? 'https://test.158-101-20-214.sslip.io';
/** The backend the pages use (services/apiBase.ts BACKEND_OVERRIDE_KEY); null: the site's own. */
export const BACKEND = backendSetting === 'site' ? null : backendSetting;
/** `sort-levels.e2e.mjs` → `__Test_Claude_sort_levels`. Among the real data all share one: tables there are few. */
const ownTable = () => `__Test_Claude_${basename(process.argv[1] ?? 'e2e').split('.')[0].replace(/\W+/g, '_')}`;
export const TABLE = process.env.E2E_TABLE ?? (BACKEND ? ownTable() : '__Test_Claude_mxrinib6');
const CLEANUP_SYNC_MS = 120_000;
/** Set by run.mjs: the address of the browser that all checks of a run use. */
const SHARED_BROWSER = process.env.E2E_BROWSER;
const CHROME = { channel: 'chrome' };

/** A browser for the checks of a run to connect to, one after another: starting and ending one takes seconds. */
export const startSharedBrowser = () => chromium.launchServer(CHROME);

/** This check's browser: the run's (closing it ends only what the check opened), or one of its own. */
const openBrowser = () => (SHARED_BROWSER ? chromium.connect(SHARED_BROWSER) : chromium.launch(CHROME));

/** Where a check that throws leaves a screenshot of its page. */
const SCREENSHOTS = join(tmpdir(), 'structable-e2e');

/**
 * A browser context like a new device: signed out, its pages on the tests' backend (BACKEND), no service worker (what
 * a page sends can be held or cut per page, page.route, as on a bad connection). Every page of a check comes from one.
 */
export async function newDevice(browser, options = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block', ...options });
  await context.addInitScript((backend) => {
    try {
      localStorage.setItem('structable.skipSignIn', '1');
      if (backend) localStorage.setItem('structable.backend', backend);
    } catch { /* storage off: signs in anyway, on the site's backend */ }
  }, BACKEND);
  return context;
}

/** What an element says, as a screen reader reads it: without its aria-hidden parts (a class badge's initial, icons). */
export const spokenText = (locator) => locator.evaluate((element) => {
  const copy = element.cloneNode(true);
  copy.querySelectorAll('[aria-hidden="true"]').forEach((hidden) => hidden.remove());
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
});

/**
 * Waits until the page is at rest: everything that moves once (a dialog fading out, a slide coming in) has ended.
 * Before measuring or taking pictures.
 */
export async function atRest(page) {
  for (let quietChecks = 0; quietChecks < 3;) {
    await page.waitForTimeout(100);
    const moving = await page.evaluate(() => document.getAnimations().some((animation) =>
      animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
    quietChecks = moving ? 0 : quietChecks + 1;
  }
}

/** A short id unique to this run, for test ids and names. */
export const runStamp = () => Date.now().toString(36);

/**
 * Runs `body` with a fresh signed-out browser page on `TABLE`; sets the process's exit code when a check fails.
 * `body` gets { page, check, client, cleanup, waitFor, openPage, openTab, synced }:
 * - check(name, ok, detail): one named result;
 * - client(code, arg, onPage = page): runs `code` in the page with `c` = the sync client and `a` = arg (JSON);
 * - openPage(options): another browser (its own storage, like another device; Playwright's context options), signed
 *   out, on TABLE;
 * - openTab(onPage = page): another tab of that page's browser (the same storage: one device), on TABLE;
 * - synced(onPage = page): waits until that page's changes are all on the server;
 * - cleanup(fn): runs at the end, last registered first;
 * - waitFor(read, expected): polls `read()` until it gives `expected` (or times out); true when it did.
 */
export async function e2e(title, body) {
  const startedAt = performance.now();
  const ms = () => Math.round(performance.now() - startedAt);
  let failed = 0;
  const check = (name, ok, detail = '') => {
    if (!ok) failed += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail} [${ms()} ms]`);
  };
  const browser = await openBrowser();
  const newPage = async (options = {}) => {
    const context = await newDevice(browser, { viewport: { width: 1600, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'], ...options });
    return watched(await context.newPage());
  };
  const watched = (opened) => {
    opened.setDefaultTimeout(60_000);
    opened.on('pageerror', (error) => { failed += 1; console.log('PAGE ERROR', error.message); });
    return opened;
  };
  const openTable = async (onPage) => {
    await onPage.goto(`${SITE}/t/${TABLE}`, { waitUntil: 'domcontentloaded' });
    await onPage.waitForFunction(() => globalThis.__structableSyncClient?.client);
    if (await madeTable(onPage)) return openTable(onPage);
    return onPage;
  };
  /** Makes TABLE on a backend without it (a new tests' database), once per run; true when it did. */
  let tableChecked = false;
  const madeTable = async (onPage) => {
    if (tableChecked) return false;
    tableChecked = true;
    const made = await onPage.evaluate(async (table) => {
      const c = globalThis.__structableSyncClient.client;
      if ((await c.fetchTables()).some((each) => each.id === table)) return false;
      await c.createTable({ id: table, title: table });
      return true;
    }, TABLE);
    if (made) console.log(`(made the test table ${TABLE} on ${BACKEND ?? 'the site’s backend'})`);
    return made;
  };
  const page = await newPage();
  const openPage = async (options) => openTable(await newPage(options));
  const openTab = async (onPage = page) => openTable(watched(await onPage.context().newPage()));
  const client = (code, arg, onPage = page) =>
    onPage.evaluate(`(async (a) => { const c = globalThis.__structableSyncClient.client; ${code} })(${JSON.stringify(arg)})`);
  const synced = (onPage = page) =>
    onPage.waitForFunction(() => globalThis.__structableSyncClient.client.queueLength === 0, null, { timeout: CLEANUP_SYNC_MS });
  const cleanups = [];
  const cleanup = (fn) => { cleanups.push(fn); };
  const waitFor = async (read, expected, { tries = 40, stepMs = 250 } = {}) => {
    for (let attempt = 0; attempt < tries; attempt += 1) {
      if ((await read()) === expected) return true;
      await page.waitForTimeout(stepMs);
    }
    return false;
  };
  console.log(`── ${title} (${SITE}/t/${TABLE}, backend ${BACKEND ?? 'the site’s'})`);
  try {
    await openTable(page);
    await body({ page, check, client, cleanup, waitFor, openPage, openTab, synced });
  } catch (error) {
    failed += 1;
    console.log('ERROR', error.message);
    mkdirSync(SCREENSHOTS, { recursive: true });
    const screenshot = join(SCREENSHOTS, `${title.replace(/\W+/g, '_')}_${Date.now()}.png`);
    await page.screenshot({ path: screenshot }).then(() => console.log('screenshot:', screenshot), () => {});
  } finally {
    for (const fn of cleanups.reverse()) await fn().catch((error) => console.log('cleanup:', error.message));
    await synced().catch(() => console.log('cleanup: not synced yet'));
    await browser.close();
    console.log(`${failed === 0 ? 'ALL PASSED' : `${failed} FAILED`} in ${ms()} ms`);
    if (failed > 0) process.exitCode = 1;
  }
}
