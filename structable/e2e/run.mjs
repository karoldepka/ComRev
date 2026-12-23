// Runs the browser checks (e2e/*.e2e.mjs) one after another, each in its own process, all in one browser (each check
// with devices of its own, see harness.mjs), and times each:
//   pnpm test:e2e            every check
//   pnpm test:e2e rollup     those whose file name contains "rollup"
// Exit code 1 when any fails. Site and table: see harness.mjs.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSharedBrowser } from './harness.mjs';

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

const runOne = async (file) => {
  const startedAt = performance.now();
  const env = { ...process.env, E2E_BROWSER: await browserAddress() };
  const code = await new Promise((resolve) => {
    spawn(process.execPath, [join(here, file)], { stdio: 'inherit', env }).on('exit', resolve);
  });
  return { file, passed: code === 0, ms: Math.round(performance.now() - startedAt) };
};

const results = [];
for (const file of files) results.push(await runOne(file));
console.log('\n── browser checks');
for (const { file, passed, ms } of results) console.log(`${passed ? 'PASS' : 'FAIL'} ${file} [${ms} ms]`);
const failedCount = results.filter((result) => !result.passed).length;
console.log(failedCount === 0 ? `all ${results.length} passed` : `${failedCount} of ${results.length} failed`);
// Chrome is gone at once, but Windows may tell so only minutes later: not waited for.
await Promise.race([browser?.kill(), new Promise((resolve) => setTimeout(resolve, 3_000))]);
process.exit(failedCount === 0 ? 0 : 1);
