#!/usr/bin/env python3

import asyncio
import os
import time
from collections.abc import Callable
from dataclasses import asdict

from dotenv import load_dotenv
from git import Repo, GitCommandError

from fetcher import fetch_repos
from storage_yaml import save_yaml


load_dotenv()


GITHUB_PAT = os.getenv("GH_PAT")

TOPICS = ["frontend"]
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_REPO_DIR = os.path.abspath(os.path.join(BASE_DIR, "..", "ComRev_Data"))

REPO_HTTPS = "https://github.com/karoldepkap/ComRev_Data.git"

YAML_PATH = os.path.join(DATA_REPO_DIR, "repos.yaml")


# =========================
# BUILD AUTH URL
# =========================
def build_auth_repo_url():
    if not GITHUB_PAT:
        raise RuntimeError("GITHUB_PAT is required")

    return REPO_HTTPS.replace(
        "https://",
        f"https://x-access-token:{GITHUB_PAT}@",
    )


# =========================
# CLONE / LOAD REPO
# =========================
def ensure_git_repo() -> Repo:
    repo_url = build_auth_repo_url()

    try:
        if not os.path.exists(DATA_REPO_DIR):
            print(f"📥 Cloning repo → {DATA_REPO_DIR}")
            return Repo.clone_from(repo_url, DATA_REPO_DIR)

        if not os.path.exists(os.path.join(DATA_REPO_DIR, ".git")):
            raise RuntimeError(
                f"{DATA_REPO_DIR} exists but is not a git repository"
            )

        print("📁 Using existing repo")
        repo = Repo(DATA_REPO_DIR)

        # enforce authenticated remote
        repo.remotes.origin.set_url(repo_url)

        return repo

    except GitCommandError as e:
        print("❌ Git command failed during setup")
        print("STDOUT:", e.stdout)
        print("STDERR:", e.stderr)
        raise

    except Exception:
        raise


# =========================
# COMMIT + PUSH
# =========================
PUSH_ATTEMPTS = 5


def require_author(repo: Repo) -> None:
    """Raises when git knows no author to commit as: better before the long fetching than after it."""
    repo.git.var("GIT_AUTHOR_IDENT")
    repo.git.var("GIT_COMMITTER_IDENT")


def commit_file(repo: Repo, rel_path: str, message: str) -> bool:
    """Commits only `rel_path`; False when it did not change."""
    repo.git.add("--", rel_path)
    if not repo.git.diff("--cached", "--name-only", "--", rel_path):
        return False
    repo.git.commit("-m", message, "--", rel_path)
    print("📝 Git commit created")
    return True


def undo_commit(repo: Repo, rel_path: str) -> None:
    """Takes back the last commit of `rel_path` (other files are left as they are)."""
    repo.git.reset("--soft", "HEAD~1")
    repo.git.restore("--staged", "--worktree", "--", rel_path)


def publish_file(repo: Repo, rel_path: str, write_file: Callable[[], None], message: str) -> None:
    """
    Writes the file on top of the newest remote state, commits and pushes it.

    Every run makes the whole file anew, so when another run pushed meanwhile
    there is nothing to merge: take that state and write ours over it.
    """
    for attempt in range(1, PUSH_ATTEMPTS + 1):
        print("🔄 Pulling latest changes...")
        repo.git.pull("--rebase", "--autostash")
        write_file()
        if not commit_file(repo, rel_path, message):
            print("ℹ️ No changes to commit")
            return
        try:
            print("🚀 Pushing changes...")
            # Not `remotes.origin.push()`: that one does not raise when the push is rejected.
            repo.git.push("origin", "HEAD")
            print("✅ Git push complete")
            return
        except GitCommandError as e:
            print(f"⚠️ Push {attempt}/{PUSH_ATTEMPTS} failed: {e.stderr}")
            if attempt == PUSH_ATTEMPTS:
                raise
            undo_commit(repo, rel_path)
            time.sleep(attempt)


# =========================
# MAIN
# =========================
async def main():
    print("🚀 Starting GitHub fetch pipeline...")

    repo = ensure_git_repo()
    require_author(repo)

    repos = await fetch_repos()
    print(f" ========= 📦 Fetched {len(repos)} repos ========")

    if not repos:
        print("⚠️ No data found")
        return

    data = [asdict(r) for r in repos]

    await asyncio.to_thread(
        publish_file,
        repo,
        os.path.relpath(YAML_PATH, DATA_REPO_DIR),
        lambda: save_yaml(data, YAML_PATH),
        f"chore: update repos ({len(data)} items)",
    )

    print("✅ Pipeline complete")


if __name__ == "__main__":
    asyncio.run(main())
