// Runs the browser checks (e2e/*.e2e.mjs) one after another, each in its own process, and times each:
//   pnpm test:e2e            every check
//   pnpm test:e2e rollup     those whose file name contains "rollup"
// Exit code 1 when any fails. Site and table: see harness.mjs.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const filters = process.argv.slice(2);
const files = readdirSync(here)
  .filter((file) => file.endsWith('.e2e.mjs') && (filters.length === 0 || filters.some((filter) => file.includes(filter))))
  .sort();
if (files.length === 0) {
  console.error(`No browser check matches ${filters.join(', ')}`);
  process.exit(1);
}

const runOne = (file) => new Promise((resolve) => {
  const startedAt = performance.now();
  const child = spawn(process.execPath, [join(here, file)], { stdio: 'inherit' });
  child.on('exit', (code) => resolve({ file, passed: code === 0, ms: Math.round(performance.now() - startedAt) }));
});

const results = [];
for (const file of files) results.push(await runOne(file));
console.log('\n── browser checks');
for (const { file, passed, ms } of results) console.log(`${passed ? 'PASS' : 'FAIL'} ${file} [${ms} ms]`);
const failedCount = results.filter((result) => !result.passed).length;
console.log(failedCount === 0 ? `all ${results.length} passed` : `${failedCount} of ${results.length} failed`);
process.exitCode = failedCount === 0 ? 0 : 1;
