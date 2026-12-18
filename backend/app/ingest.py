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
            _store_log(repo_id, gitrepo.read_log(path, ref, since=repo["head"]))
        except gitrepo.GitError:  # the old head is gone (history was rewritten): read everything
            _store_log(repo_id, gitrepo.read_log(path, ref))
        # ponytail: other branches are re-read in full on every sync; remember their heads if that gets slow.
        _store_log(repo_id, gitrepo.read_log(path, ref, other_branches=True))
        pr_count = sync_github(repo_id, gitrepo.github_slug(repo["source"]))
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


def _store_log(repo_id: int, commits) -> None:
    """Store a stream of commits in batches, so memory stays flat however long the history is."""
    batch = []
    for commit in commits:
        batch.append(commit)
        if len(batch) == 500:
            db.store_commits(repo_id, batch)
            batch = []
    db.store_commits(repo_id, batch)


def _gh_pages(endpoint: str) -> list[dict]:
    """Every page of a GitHub list endpoint, through the GitHub CLI. Empty when it cannot be fetched."""
    try:
        done = subprocess.run(["gh", "api", "--paginate", f"{endpoint}{'&' if '?' in endpoint else '?'}per_page=100"],
                              capture_output=True, timeout=600)
        if done.returncode != 0:
            return []
        # --paginate prints one JSON array per page, back to back.
        items, decoder, text, pos = [], json.JSONDecoder(), done.stdout.decode("utf-8", "replace"), 0
        while pos < len(text):
            page, pos = decoder.raw_decode(text, pos)
            items += page
            while pos < len(text) and text[pos].isspace():
                pos += 1
        return items
    except (OSError, subprocess.TimeoutExpired, ValueError, TypeError):
        return []


def sync_github(repo_id: int, slug: str | None) -> int:
    """Store pull requests, issues and their comments, using the GitHub CLI if it is installed and logged in.

    This is optional context. Any failure here leaves the commit history usable.
    """
    if not slug or not shutil.which("gh"):
        return 0
    # ponytail: everything is fetched again on every sync; pass the API's `since` if a busy repository makes this slow.
    store_pulls(repo_id, _gh_pages(f"repos/{slug}/pulls?state=all"))
    store_discussions(
        repo_id,
        issues=[i for i in _gh_pages(f"repos/{slug}/issues?state=all") if "pull_request" not in i],
        comments=_gh_pages(f"repos/{slug}/issues/comments"),
        review_comments=_gh_pages(f"repos/{slug}/pulls/comments"),
    )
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


def _number(url: str | None) -> int | None:
    """The issue or pull request number at the end of an API address: .../issues/12 -> 12."""
    tail = (url or "").rstrip("/").rsplit("/", 1)[-1]
    return int(tail) if tail.isdigit() else None


def store_discussions(repo_id: int, issues: list[dict] = (), comments: list[dict] = (),
                      review_comments: list[dict] = ()) -> None:
    with db.lock:
        for i in issues:
            db.conn.execute(
                "INSERT OR REPLACE INTO issues (repo_id, number, title, body, author, state, created_at, url) VALUES (?,?,?,?,?,?,?,?)",
                (repo_id, i.get("number"), i.get("title") or "", i.get("body") or "", (i.get("user") or {}).get("login"),
                 i.get("state"), i.get("created_at"), i.get("html_url")),
            )
        for kind, rows, link in (("comment", comments, "issue_url"), ("review", review_comments, "pull_request_url")):
            for c in rows:
                db.conn.execute(
                    "INSERT OR REPLACE INTO comments (repo_id, kind, id, number, author, body, created_at, path) VALUES (?,?,?,?,?,?,?,?)",
                    (repo_id, kind, c.get("id"), _number(c.get(link)), (c.get("user") or {}).get("login"),
                     c.get("body") or "", c.get("created_at"), c.get("path")),
                )
        db.conn.commit()
