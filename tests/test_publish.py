"""Publishing the fetched data while another run pushes: uv run python -m unittest tests.test_publish"""

import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from git import GitCommandError, Repo

import main

DATA_FILE = "repos.yaml"


def configure(repo: Repo) -> Repo:
    with repo.config_writer() as config:
        config.set_value("user", "name", "__Test_Claude")
        config.set_value("user", "email", "test@example.invalid")
        config.set_value("core", "autocrlf", "false")
    return repo


class PublishFile(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        self.remote = Repo.init(root / "remote.git", bare=True, initial_branch="master")
        self.other = self.clone(root / "other")
        self.push_other("first\n")
        self.repo = self.clone(root / "ours")

    def clone(self, path: Path) -> Repo:
        repo = configure(Repo.clone_from(self.remote.git_dir, path))
        self.addCleanup(repo.close)
        return repo

    def push_other(self, text: str) -> None:
        Path(self.other.working_dir, DATA_FILE).write_text(text, newline="\n")
        self.other.git.add(DATA_FILE)
        self.other.git.commit("-m", text.strip())
        self.other.git.push("origin", "HEAD:master")

    def publish(self, text: str, before_write=lambda: None) -> None:
        def write_file():
            before_write()
            Path(self.repo.working_dir, DATA_FILE).write_text(text, newline="\n")

        main.publish_file(self.repo, DATA_FILE, write_file, "ours")

    def published(self) -> str:
        return self.remote.git.show(f"master:{DATA_FILE}")

    def test_another_run_pushed_while_this_one_was_fetching(self):
        self.push_other("theirs\n")
        self.publish("ours\n")
        self.assertEqual(self.published(), "ours")
        self.assertEqual(len(list(self.remote.iter_commits("master"))), 3)

    def test_another_run_pushes_just_before_our_push(self):
        pending = ["theirs\n"]
        self.publish("ours\n", lambda: pending and self.push_other(pending.pop()))
        self.assertEqual(self.published(), "ours")
        self.assertFalse(self.repo.head.is_detached)

    def test_nothing_new_makes_no_commit(self):
        self.publish("first\n")
        self.assertEqual(len(list(self.remote.iter_commits("master"))), 1)

    def test_other_changed_files_are_left_alone(self):
        note = Path(self.repo.working_dir, "note.txt")
        note.write_text("mine")
        self.publish("ours\n")
        self.assertEqual(note.read_text(), "mine")
        self.assertNotIn("note.txt", self.remote.git.ls_tree("--name-only", "master"))

    def test_a_push_that_never_succeeds_is_an_error(self):
        main.time.sleep = lambda _seconds: None
        self.repo.git.remote("set-url", "--push", "origin", str(Path(self.repo.working_dir, "missing")))
        with self.assertRaises(GitCommandError):
            self.publish("ours\n")

    def test_no_author_is_noticed_before_fetching(self):
        with self.repo.config_writer() as config:
            config.remove_section("user")
        # As on the runner: no settings of a user or of the machine, and no guessing from the computer's name.
        runner = {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
                  "GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "user.useConfigOnly", "GIT_CONFIG_VALUE_0": "true"}
        with mock.patch.dict(os.environ, runner):
            with self.assertRaises(GitCommandError):
                main.require_author(self.repo)
            author = {f"GIT_{role}_{part}": value for role in ("AUTHOR", "COMMITTER")
                      for part, value in (("NAME", "bot"), ("EMAIL", "bot@example.invalid"))}
            with mock.patch.dict(os.environ, author):
                main.require_author(self.repo)
                self.publish("ours\n")
        self.assertEqual(self.published(), "ours")


if __name__ == "__main__":
    unittest.main()
