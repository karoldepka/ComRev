#!/usr/bin/env node
/**
 * Preview-deploys this folder to Vercel and points structable-develop.vercel.app
 * at it (production, structable.vercel.app, is untouched: use `vercel --prod`).
 *
 *   npm run deploy:develop
 */

import { execSync } from 'child_process';

const DEVELOP_ALIAS = 'structable-develop.vercel.app';

function run(command) {
  console.log(`$ ${command}`);
  // shell: `vercel` is a .cmd shim on Windows.
  return execSync(command, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

const deployOutput = run('vercel deploy --yes');
const deploymentUrl = deployOutput.match(/"url":\s*"(https:\/\/[\w-]+\.vercel\.app)"/)?.[1];
if (!deploymentUrl) {
  console.error(`✗ Could not find the deployment URL in vercel output:\n${deployOutput}`);
  process.exit(1);
}
run(`vercel alias set ${deploymentUrl} ${DEVELOP_ALIAS}`);
console.log(`✓ https://${DEVELOP_ALIAS} → ${deploymentUrl}`);
