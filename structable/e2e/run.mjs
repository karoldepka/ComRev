// Runs the browser checks (e2e/*.e2e.mjs), each in its own process, all in one browser (each check with devices of its
// own, see harness.mjs), and times each:
//   pnpm test:e2e            every check
//   pnpm test:e2e rollup     those whose file name contains "rollup"
//   E2E_BACKEND=local pnpm test:e2e sharing     on a server on this computer (localServer.mjs), started for the run:
//                            the only way to run what needs people who are signed in
//   E2E_LANES=3 pnpm test:e2e      three at a time (each check prints when it is done)
// Exit code 1 when any fails. Site and table: see harness.mjs.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SKIPPED, startSharedBrowser } from './harness.mjs';
import { startLocalServer } from './localServer.mjs';

const LANES = Number(process.env.E2E_LANES ?? 1);
/** It takes over all that nobody owns, other checks' tables too: by itself, after them. */
const LAST = 'ownership.e2e.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const filters = process.argv.slice(2);
const files = readdirSync(here)
  .filter((file) => file.endsWith('.e2e.mjs') && (filters.length === 0 || filters.some((filter) => file.includes(filter))))
  .sort();
if (files.length === 0) {
  console.error(`No browser check matches ${filters.join(', ')}`);
  process.exit(1);
}

let browser = null;
/** The address of the run's browser; a new one when a check crashed the last. */
const browserAddress = async () => {
  if (browser === null) {
    browser = await startSharedBrowser();
    browser.on('close', () => { browser = null; });
  }
  return browser.wsEndpoint();
};

const localServer = process.env.E2E_BACKEND === 'local' ? await startLocalServer() : null;
const onLocalServer = localServer ? { E2E_BACKEND: localServer.address, E2E_SIGNING_KEY: localServer.signingKey, E2E_SETUP_PATH: localServer.setupPath, E2E_GOOGLE: localServer.googleAddress } : {};

const runOne = async (file) => {
  const startedAt = performance.now();
  const env = { ...process.env, ...onLocalServer, E2E_BROWSER: await browserAddress() };
  const code = await new Promise((resolve) => {
    if (LANES === 1) {
      spawn(process.execPath, [join(here, file)], { stdio: 'inherit', env }).on('exit', resolve);
      return;
    }
    const check = spawn(process.execPath, [join(here, file)], { stdio: ['ignore', 'pipe', 'pipe'], env });
    let said = '';
    for (const stream of [check.stdout, check.stderr]) stream.on('data', (part) => { said += part; });
    check.on('close', (exitCode) => { process.stdout.write(said); resolve(exitCode); });
  });
  return { file, passed: code === 0, skipped: code === SKIPPED, ms: Math.round(performance.now() - startedAt) };
};

const results = [];
const waiting = files.filter((file) => file !== LAST);
const runLane = async () => {
  for (let file = waiting.shift(); file; file = waiting.shift()) results.push(await runOne(file));
};
await browserAddress(); // one for all lanes
await Promise.all(Array.from({ length: LANES }, runLane));
if (files.includes(LAST)) results.push(await runOne(LAST));
results.sort((a, b) => a.file.localeCompare(b.file));
console.log('\n── browser checks');
const wordFor = ({ passed, skipped }) => (skipped ? 'SKIP' : passed ? 'PASS' : 'FAIL');
for (const result of results) console.log(`${wordFor(result)} ${result.file} [${result.ms} ms]`);
const skippedCount = results.filter((result) => result.skipped).length;
const failedCount = results.filter((result) => !result.passed && !result.skipped).length;
const ranCount = results.length - skippedCount;
console.log(failedCount === 0 ? `all ${ranCount} passed` : `${failedCount} of ${ranCount} failed`);
if (skippedCount > 0) console.log(`${skippedCount} skipped: they sign people in (E2E_BACKEND=local)`);
localServer?.stop();
// Chrome is gone at once, but Windows may tell so only minutes later: not waited for.
await Promise.race([browser?.kill(), new Promise((resolve) => setTimeout(resolve, 3_000))]);
process.exit(failedCount === 0 ? 0 : 1);
