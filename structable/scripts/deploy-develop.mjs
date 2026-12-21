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
import { COMMITS_BASE64_ENV, commitsAsBase64, readBranchName, readRecentCommits } from '../lib/gitInfo.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

const DEVELOP_ALIAS = 'structable-develop.vercel.app';

function run(command) {
  console.log(`$ ${command}`);
  // shell: `vercel` is a .cmd shim on Windows. IPv4 first: where IPv6 to Vercel is broken, the CLI's uploads fail
  // with "fetch failed" (seen on 2026-12-21) instead of falling back.
  const NODE_OPTIONS = [process.env.NODE_OPTIONS, '--dns-result-order=ipv4first'].filter(Boolean).join(' ');
  return execSync(command, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, NODE_OPTIONS } });
}

// The upload has no `.git`: the About dialog's branch name goes along (quoted: it may hold characters of the shell).
const branch = readBranchName().replace(/[^\w./-]/g, '');
// Its build id too (open pages compare theirs with it to know a newer version is out).
// And the last commits, for the About dialog (else: "Commit metadata is unavailable"). Titles cut short, and fewer
// commits when needed, to keep the command within Windows' 8191 characters.
const COMMAND_ROOM = 6000;
const commits = readRecentCommits().map((commit) => ({ ...commit, title: commit.title.slice(0, 160) }));
while (commits.length > 1 && commitsAsBase64(commits).length > COMMAND_ROOM) commits.pop();
const buildEnv = [
  branch && `--build-env "NEXT_PUBLIC_GIT_BRANCH=${branch}"`,
  `--build-env NEXT_PUBLIC_BUILD_ID=${Date.now()}`,
  commits.length > 0 && `--build-env ${COMMITS_BASE64_ENV}=${commitsAsBase64(commits)}`,
].filter(Boolean).join(' ');
const deployOutput = run(`vercel deploy --yes ${buildEnv}`);
// JSON, or only the address, depending on where the CLI runs (an agent's shell, GitHub Actions…).
const deploymentUrl = deployOutput.match(/"url":\s*"(https:\/\/[\w-]+\.vercel\.app)"/)?.[1]
  ?? deployOutput.match(/^\s*(https:\/\/[\w-]+\.vercel\.app)\s*$/m)?.[1];
if (!deploymentUrl) {
  console.error(`✗ Could not find the deployment URL in vercel output:\n${deployOutput}`);
  process.exit(1);
}
run(`vercel alias set ${deploymentUrl} ${DEVELOP_ALIAS}`);
console.log(`✓ https://${DEVELOP_ALIAS} → ${deploymentUrl}`);
