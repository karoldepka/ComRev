import { readAppVersion, readBranchName, readRecentCommits } from './lib/gitInfo.mjs';

const nextConfig = {
  reactStrictMode: true,
  env: {
    NEXT_PUBLIC_APP_VERSION: readAppVersion(),
    NEXT_PUBLIC_GIT_BRANCH: readBranchName(),
    NEXT_PUBLIC_GIT_COMMITS: JSON.stringify(readRecentCommits()),
  },
  // Container images (deploy/frontend.Dockerfile) run the self-contained server; Vercel builds as usual.
  ...(process.env.NEXT_OUTPUT_STANDALONE === '1' ? { output: 'standalone' } : {}),
};

export default nextConfig;
