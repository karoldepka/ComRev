import logger from '../utils/logger';

export type CommitInfo = {
  sha: string;
  shortSha: string;
  title: string;
  date: string;
  author: string;
};

export type BuildInfo = {
  version: string;
  /** The git branch it was built from ('' when unknown). */
  branch: string;
  commits: CommitInfo[];
};

function parseCommits(raw: string | undefined): CommitInfo[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is CommitInfo => (
      typeof item === 'object' &&
      item !== null &&
      typeof (item as CommitInfo).sha === 'string' &&
      typeof (item as CommitInfo).shortSha === 'string' &&
      typeof (item as CommitInfo).title === 'string'
    )).map((item) => ({
      sha: item.sha,
      shortSha: item.shortSha,
      title: item.title,
      date: typeof item.date === 'string' ? item.date : '',
      author: typeof item.author === 'string' ? item.author : '',
    }));
  } catch (error) {
    logger.warn({ error: String(error) }, 'Failed to parse NEXT_PUBLIC_GIT_COMMITS');
    return [];
  }
}

/** Build-time metadata embedded into the bundle (available offline too). */
export function getBuildInfo(): BuildInfo {
  return {
    version: process.env.NEXT_PUBLIC_APP_VERSION ?? '0.1.0',
    branch: process.env.NEXT_PUBLIC_GIT_BRANCH ?? '',
    commits: parseCommits(process.env.NEXT_PUBLIC_GIT_COMMITS),
  };
}
