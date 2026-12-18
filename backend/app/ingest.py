"""Clone or update a repository and store its history."""
from __future__ import annotations

import json
import shutil
import subprocess

from . import db, gitrepo


def sync(repo_id: int) -> None:
    """Runs in a background thread. Records success or the error on the repository row."""
    repo = db.repo(repo_id)
    path = db.repo_path(repo_id)
    try:
        if (path / ".git").exists():
            gitrepo.fetch(path)
        else:
            gitrepo.remove_tree(path)
            gitrepo.clone(repo["source"], path)
        ref = gitrepo.default_ref(path)
        head = gitrepo.head_sha(path, ref)
        try:  # only what is new since the last sync
            commits = gitrepo.read_log(path, ref, since=repo["head"])
        except gitrepo.GitError:  # the old head is gone (history was rewritten): read everything
            commits = gitrepo.read_log(path, ref)
        db.store_commits(repo_id, commits)
        pr_count = sync_pulls(repo_id, gitrepo.github_slug(repo["source"]))
        count = db.one("SELECT COUNT(*) AS n FROM commits WHERE repo_id = ?", (repo_id,))["n"]
        db.execute(
            "UPDATE repos SET status = 'ready', error = NULL, ref = ?, head = ?, commit_count = ?, "
            "pr_count = ?, synced_at = CURRENT_TIMESTAMP WHERE id = ?",
            (ref, head, count, pr_count, repo_id),
        )
    except Exception as exc:
        db.execute("UPDATE repos SET status = 'failed', error = ? WHERE id = ?", (str(exc)[:500], repo_id))
    if not db.repo(repo_id):  # removed while this sync was running: clear what it stored meanwhile
        db.delete_repo(repo_id)
        try:
            gitrepo.remove_tree(path)
        except OSError:
            pass


def sync_pulls(repo_id: int, slug: str | None) -> int:
    """Store pull request titles and descriptions, using the GitHub CLI if it is installed and logged in.

    Pull requests are optional context. Any failure here leaves the commit history usable.
    """
    if not slug or not shutil.which("gh"):
        return 0
    try:
        done = subprocess.run(
            ["gh", "api", "--paginate", f"repos/{slug}/pulls?state=all&per_page=100"],
            capture_output=True, timeout=300,
        )
        if done.returncode != 0:
            return 0
        # --paginate prints one JSON array per page, back to back.
        pulls = []
        decoder, text, pos = json.JSONDecoder(), done.stdout.decode("utf-8", "replace"), 0
        while pos < len(text):
            page, pos = decoder.raw_decode(text, pos)
            pulls += page
            while pos < len(text) and text[pos].isspace():
                pos += 1
    except (OSError, subprocess.TimeoutExpired, ValueError):
        return 0
    store_pulls(repo_id, pulls)
    return db.one("SELECT COUNT(*) AS n FROM pulls WHERE repo_id = ?", (repo_id,))["n"]


def store_pulls(repo_id: int, pulls: list[dict]) -> None:
    with db.lock:
        for pr in pulls:
            db.conn.execute(
                "INSERT OR REPLACE INTO pulls (repo_id, number, title, body, author, state, merged_at, merge_sha, url) "
                "VALUES (?,?,?,?,?,?,?,?,?)",
                (repo_id, pr.get("number"), pr.get("title") or "", pr.get("body") or "",
                 (pr.get("user") or {}).get("login"), pr.get("state"), pr.get("merged_at"),
                 pr.get("merge_commit_sha"), pr.get("html_url")),
            )
        db.conn.commit()
