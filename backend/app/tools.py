"""The read-only tools the AI uses to investigate a repository. Each returns plain text."""
from __future__ import annotations

from . import db, gitrepo


def _line(c: dict) -> str:
    return f"{c['sha'][:10]}  {c['date'][:10]}  {c['author']}  {c['subject']}"


def search_commits(repo_id: int, text: str = "", path: str = "", author: str = "",
                   since: str = "", until: str = "") -> str:
    rows = db.search_commits(repo_id, text, path, author, since, until, limit=25)
    if not rows:
        return "No commits matched. Try other words, or search the code with search_code."
    out = []
    for c in rows:
        body = " ".join(c["body"].split())
        out.append(_line(c) + (f"\n    {body[:220]}" if body else ""))
    return "\n".join(out)


def show_commit(repo_id: int, sha: str, path: str = "") -> str:
    c = db.commit(repo_id, sha.strip())
    if not c:
        return f"No commit starts with {sha!r} in this repository."
    diff = gitrepo.show_diff(db.repo_path(repo_id), c["sha"], path or None)
    pulls = db.query("SELECT number, title FROM pulls WHERE repo_id = ? AND merge_sha = ?", (repo_id, c["sha"]))
    linked = "".join(f"\nMerged by pull request #{p['number']}: {p['title']}" for p in pulls)
    return f"commit {c['sha']}\nAuthor: {c['author']}\nDate: {c['date']}{linked}\n\n{c['subject']}\n\n{c['body']}\n\n{diff}"


def file_history(repo_id: int, path: str) -> str:
    rows = db.query(
        "SELECT c.sha, c.author, c.date, c.subject, f.added, f.deleted FROM commit_files f "
        "JOIN commits c ON c.repo_id = f.repo_id AND c.sha = f.sha "
        "WHERE f.repo_id = ? AND f.path = ? ORDER BY c.date DESC LIMIT 60",
        (repo_id, path.strip().lstrip("/")),
    )
    if not rows:
        return f"No commit touched exactly {path!r}. Use list_files to check the path."
    return "\n".join(f"{_line(r)}  (+{r['added']} -{r['deleted']})" for r in rows)


def list_files(repo_id: int, prefix: str = "") -> str:
    repo = db.repo(repo_id)
    files = gitrepo.list_files(db.repo_path(repo_id), repo["ref"], prefix)
    if not files:
        return "No files there."
    return "\n".join(files[:400]) + (f"\n... ({len(files) - 400} more)" if len(files) > 400 else "")


def read_file(repo_id: int, path: str, at_commit: str = "") -> str:
    repo = db.repo(repo_id)
    return gitrepo.read_file(db.repo_path(repo_id), repo["ref"], path, at_commit)


def search_code(repo_id: int, text: str) -> str:
    repo = db.repo(repo_id)
    return gitrepo.grep(db.repo_path(repo_id), repo["ref"], text)


def who_changed_lines(repo_id: int, path: str, start: int, end: int) -> str:
    repo = db.repo(repo_id)
    return gitrepo.blame(db.repo_path(repo_id), repo["ref"], path, start, end)


def search_pull_requests(repo_id: int, text: str) -> str:
    words = [w for w in text.split() if len(w) > 1][:6]
    if not words:
        return "Give some words to search for."
    clause = " OR ".join("(title LIKE ? OR body LIKE ?)" for _ in words)
    params = [p for w in words for p in (f"%{w}%", f"%{w}%")]
    rows = db.query(
        f"SELECT number, title, body, author, state, merged_at, merge_sha FROM pulls "
        f"WHERE repo_id = ? AND ({clause}) ORDER BY number DESC LIMIT 12", (repo_id, *params))
    if not rows:
        return "No pull requests matched (or none are stored for this repository)."
    out = []
    for p in rows:
        merged = f"merged {p['merged_at'][:10]} as {p['merge_sha'][:10]}" if p["merged_at"] and p["merge_sha"] else p["state"]
        out.append(f"#{p['number']} by {p['author']} ({merged}): {p['title']}\n    {' '.join((p['body'] or '').split())[:500]}")
    return "\n".join(out)
