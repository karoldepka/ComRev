#!/usr/bin/env node
/**
 * Preview-deploys the frontend to Vercel and points structable-develop.vercel.app
 * at it (production, structable.vercel.app, is untouched: use `vercel --prod`).
 *
 *   npm run deploy:develop
 *
 * Runs from the repo root: the Vercel project's Root Directory is `structable`, and the pnpm workspace's lockfile
 * is at the root. `.vercelignore` there keeps the upload to what the build needs.
 */

import { execSync } from 'child_process';
import { fileURLToPath } from 'url';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

const DEVELOP_ALIAS = 'structable-develop.vercel.app';

function run(command) {
  console.log(`$ ${command}`);
  // shell: `vercel` is a .cmd shim on Windows.
  return execSync(command, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

const deployOutput = run('vercel deploy --yes');
const deploymentUrl = deployOutput.match(/"url":\s*"(https:\/\/[\w-]+\.vercel\.app)"/)?.[1];
if (!deploymentUrl) {
  console.error(`✗ Could not find the deployment URL in vercel output:\n${deployOutput}`);
  process.exit(1);
}
run(`vercel alias set ${deploymentUrl} ${DEVELOP_ALIAS}`);
console.log(`✓ https://${DEVELOP_ALIAS} → ${deploymentUrl}`);
