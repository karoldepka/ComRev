import { readAppVersion, readBranchName, readRecentCommits } from './lib/gitInfo.mjs';

// This build, told apart from the next one: open pages ask /api/version whether a newer build runs (see
// services/appVersion.ts). Kept in the environment, so every process of the build reads the same one.
process.env.NEXT_PUBLIC_BUILD_ID ||= process.env.VERCEL_GIT_COMMIT_SHA || `${Date.now()}`;

const nextConfig = {
  reactStrictMode: true,
  env: {
    NEXT_PUBLIC_APP_VERSION: readAppVersion(),
    NEXT_PUBLIC_GIT_BRANCH: readBranchName(),
    NEXT_PUBLIC_GIT_COMMITS: JSON.stringify(readRecentCommits()),
    NEXT_PUBLIC_BUILD_ID: process.env.NEXT_PUBLIC_BUILD_ID,
  },
  // Container images (deploy/frontend.Dockerfile) run the self-contained server; Vercel builds as usual.
  ...(process.env.NEXT_OUTPUT_STANDALONE === '1' ? { output: 'standalone' } : {}),
};

export default nextConfig;
