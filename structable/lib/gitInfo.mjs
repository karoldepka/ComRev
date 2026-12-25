import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STRUCTABLE_DIR = path.resolve(HERE, '..');
const COMMIT_LIMIT = 10;

/**
 * The commits given to a build uploaded without `.git` (scripts/deploy-develop.mjs), as base64 of their JSON: no
 * quotes or spaces, which a command line (Windows' especially) would mangle.
 */
export const COMMITS_BASE64_ENV = 'GIT_COMMITS_BASE64';

/** `commits` for COMMITS_BASE64_ENV. */
export const commitsAsBase64 = (commits) => Buffer.from(JSON.stringify(commits), 'utf8').toString('base64');

function commitsFromBase64(encoded) {
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Reads the last N git commits (`sha`, `shortSha`, `title`, `date`, `author`) for the About dialog.
 * Prefers an explicit `NEXT_PUBLIC_GIT_COMMITS` env var (used in Docker builds without `.git`), or the commits sent
 * with an upload (COMMITS_BASE64_ENV), then `git log`, and finally Vercel's single-commit env vars.
 */
export function readRecentCommits(limit = COMMIT_LIMIT) {
  const fromEnv = process.env.NEXT_PUBLIC_GIT_COMMITS;
  if (fromEnv) {
    try {
      const parsed = JSON.parse(fromEnv);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // Fall through to git / Vercel env if the provided value isn't valid JSON.
    }
  }
  const uploaded = process.env[COMMITS_BASE64_ENV] && commitsFromBase64(process.env[COMMITS_BASE64_ENV]);
  if (uploaded) return uploaded;

  try {
    const raw = execFileSync(
      'git',
      ['log', '-n', String(limit), '--format=%H%x1f%h%x1f%s%x1f%cI%x1f%an'],
      { cwd: STRUCTABLE_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const commits = raw
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [sha = '', shortSha = '', title = '', date = '', author = ''] = line.split('\x1f');
        return { sha, shortSha, title, date, author };
      })
      .filter((c) => c.sha && c.title);
    if (commits.length > 0) return commits;
  } catch {
    // `.git` may be absent in containerized or CLI-uploaded builds.
  }

  const vercelSha = process.env.VERCEL_GIT_COMMIT_SHA;
  if (vercelSha) {
    const title = (process.env.VERCEL_GIT_COMMIT_MESSAGE ?? '').split(/\r?\n/)[0] || '(commit title unavailable)';
    return [{
      sha: vercelSha,
      shortSha: vercelSha.slice(0, 7),
      title,
      date: '',
      author: process.env.VERCEL_GIT_COMMIT_AUTHOR_NAME ?? process.env.VERCEL_GIT_COMMIT_AUTHOR_LOGIN ?? '',
    }];
  }

  return [];
}

/**
 * The branch being built: given explicitly (`NEXT_PUBLIC_GIT_BRANCH`: builds without `.git`), else as Vercel knows
 * it, else from git ('' when a commit and no branch is checked out, or nothing tells).
 */
export function readBranchName() {
  const given = process.env.NEXT_PUBLIC_GIT_BRANCH || process.env.VERCEL_GIT_COMMIT_REF;
  if (given) return given;
  try {
    return execFileSync('git', ['branch', '--show-current'], {
      cwd: STRUCTABLE_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    // No git or no `.git`: the About dialog then shows no branch.
    return '';
  }
}

/** Reads the package version from `structable/package.json`. */
export function readAppVersion() {
  try {
    const pkg = JSON.parse(readFileSync(path.join(STRUCTABLE_DIR, 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}
