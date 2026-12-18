"""SQLite storage: repositories, their commits (with full-text search), pull requests and questions."""
from __future__ import annotations

import json
import os
import re
import sqlite3
import threading
from pathlib import Path

DATA_DIR = Path(os.environ.get("LOREKEEP_DATA", Path(__file__).parent.parent / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
REPOS_DIR = DATA_DIR / "repos"

lock = threading.RLock()
conn = sqlite3.connect(DATA_DIR / "lorekeep.db", check_same_thread=False)
conn.row_factory = sqlite3.Row
conn.executescript(
    """
    CREATE TABLE IF NOT EXISTS repos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        source TEXT NOT NULL UNIQUE,
        web_url TEXT,                 -- https://github.com/owner/name when known
        ref TEXT,
        head TEXT,
        status TEXT NOT NULL,         -- syncing | ready | failed
        error TEXT,
        commit_count INTEGER DEFAULT 0,
        pr_count INTEGER DEFAULT 0,
        synced_at TEXT
    );
    CREATE TABLE IF NOT EXISTS commits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo_id INTEGER NOT NULL,
        sha TEXT NOT NULL,
        author TEXT, date TEXT, subject TEXT, body TEXT,
        is_merge INTEGER DEFAULT 0,
        branch TEXT,                  -- NULL on the main branch; otherwise the branch this commit is only on
        UNIQUE (repo_id, sha)
    );
    CREATE TABLE IF NOT EXISTS commit_files (
        repo_id INTEGER NOT NULL, sha TEXT NOT NULL, path TEXT NOT NULL, added INTEGER, deleted INTEGER
    );
    CREATE INDEX IF NOT EXISTS commit_files_path ON commit_files (repo_id, path);
    CREATE INDEX IF NOT EXISTS commit_files_sha ON commit_files (repo_id, sha);
    CREATE VIRTUAL TABLE IF NOT EXISTS commits_fts USING fts5(subject, body, paths, tokenize='porter unicode61');
    CREATE TABLE IF NOT EXISTS pulls (
        repo_id INTEGER NOT NULL, number INTEGER NOT NULL, title TEXT, body TEXT, author TEXT,
        state TEXT, merged_at TEXT, merge_sha TEXT, url TEXT,
        UNIQUE (repo_id, number)
    );
    CREATE TABLE IF NOT EXISTS issues (
        repo_id INTEGER NOT NULL, number INTEGER NOT NULL, title TEXT, body TEXT, author TEXT,
        state TEXT, created_at TEXT, url TEXT,
        UNIQUE (repo_id, number)
    );
    CREATE TABLE IF NOT EXISTS comments (     -- on issues and pull requests; kind is 'comment' or 'review'
        repo_id INTEGER NOT NULL, kind TEXT NOT NULL, id INTEGER NOT NULL, number INTEGER,
        author TEXT, body TEXT, created_at TEXT, path TEXT,
        UNIQUE (repo_id, kind, id)
    );
    CREATE INDEX IF NOT EXISTS comments_number ON comments (repo_id, number);
    CREATE TABLE IF NOT EXISTS questions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo_id INTEGER NOT NULL,
        commit_sha TEXT,              -- set when the question belongs to the conversation about one commit
        question TEXT NOT NULL,
        status TEXT NOT NULL,         -- working | done | failed
        steps TEXT NOT NULL DEFAULT '[]',
        answer TEXT,
        citations TEXT NOT NULL DEFAULT '[]',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    """
)
if "commit_sha" not in {row["name"] for row in conn.execute("PRAGMA table_info(questions)")}:
    conn.execute("ALTER TABLE questions ADD COLUMN commit_sha TEXT")  # databases made before commit conversations
if "branch" not in {row["name"] for row in conn.execute("PRAGMA table_info(commits)")}:
    conn.execute("ALTER TABLE commits ADD COLUMN branch TEXT")  # databases made before other branches were read
conn.commit()


def query(sql: str, params: tuple = ()) -> list[dict]:
    with lock:
        return [dict(row) for row in conn.execute(sql, params).fetchall()]


def one(sql: str, params: tuple = ()) -> dict | None:
    rows = query(sql, params)
    return rows[0] if rows else None


def execute(sql: str, params: tuple = ()) -> int:
    with lock:
        cur = conn.execute(sql, params)
        conn.commit()
        return cur.lastrowid


def repo(repo_id: int) -> dict | None:
    return one("SELECT * FROM repos WHERE id = ?", (repo_id,))


def repo_path(repo_id: int) -> Path:
    return REPOS_DIR / str(repo_id)


def store_commits(repo_id: int, commits: list[dict]) -> int:
    """Insert commits that are not stored yet. Returns how many were new."""
    new = 0
    # In batches, so a first sync of a large repository does not hold the lock (and freeze the API) throughout.
    for start in range(0, len(commits), 500):
        with lock:
            for c in commits[start:start + 500]:
                cur = conn.execute(
                    "INSERT OR IGNORE INTO commits (repo_id, sha, author, date, subject, body, is_merge, branch) VALUES (?,?,?,?,?,?,?,?)",
                    (repo_id, c["sha"], c["author"], c["date"], c["subject"], c["body"], int(len(c["parents"]) > 1), c.get("branch")),
                )
                if not cur.rowcount:
                    if not c.get("branch"):  # seen before on a branch, and now merged into main
                        conn.execute("UPDATE commits SET branch = NULL WHERE repo_id = ? AND sha = ?", (repo_id, c["sha"]))
                    continue
                new += 1
                conn.executemany(
                    "INSERT INTO commit_files (repo_id, sha, path, added, deleted) VALUES (?,?,?,?,?)",
                    [(repo_id, c["sha"], path, added, deleted) for path, added, deleted in c["files"]],
                )
                conn.execute(
                    "INSERT INTO commits_fts (rowid, subject, body, paths) VALUES (?,?,?,?)",
                    (cur.lastrowid, c["subject"], c["body"], " ".join(path for path, _, _ in c["files"])),
                )
            conn.commit()
    return new


def delete_repo(repo_id: int) -> None:
    with lock:
        conn.execute("DELETE FROM commits_fts WHERE rowid IN (SELECT id FROM commits WHERE repo_id = ?)", (repo_id,))
        for table in ("commits", "commit_files", "pulls", "issues", "comments", "questions"):
            conn.execute(f"DELETE FROM {table} WHERE repo_id = ?", (repo_id,))
        conn.execute("DELETE FROM repos WHERE id = ?", (repo_id,))
        conn.commit()


def fts_query(text: str) -> str | None:
    """Turn free text into a safe full-text query: any of the words, prefixes allowed."""
    words = [w for w in re.findall(r"[A-Za-z0-9_]{2,}", text)][:12]
    return " OR ".join(f'"{w}"*' for w in words) if words else None


def search_commits(repo_id: int, text: str = "", path: str = "", author: str = "",
                   since: str = "", until: str = "", limit: int = 25) -> list[dict]:
    where, params = ["c.repo_id = ?"], [repo_id]
    match = fts_query(text) if text else None
    if path:
        where.append("EXISTS (SELECT 1 FROM commit_files f WHERE f.repo_id = c.repo_id AND f.sha = c.sha AND f.path LIKE ?)")
        params.append(f"%{path}%")
    if author:
        where.append("c.author LIKE ?")
        params.append(f"%{author}%")
    if since:
        where.append("c.date >= ?")
        params.append(since)
    if until:
        where.append("c.date <= ?")
        params.append(until + "T23:59:59")
    if match:
        sql = (f"SELECT c.sha, c.author, c.date, c.subject, c.body, c.branch FROM commits_fts JOIN commits c ON c.id = commits_fts.rowid "
               f"WHERE commits_fts MATCH ? AND {' AND '.join(where)} ORDER BY bm25(commits_fts, 4.0, 2.0, 1.0) LIMIT ?")
        params = [match, *params]
    else:
        sql = f"SELECT c.sha, c.author, c.date, c.subject, c.body, c.branch FROM commits c WHERE {' AND '.join(where)} ORDER BY c.date DESC LIMIT ?"
    return query(sql, (*params, limit))


def commit(repo_id: int, sha_prefix: str) -> dict | None:
    if not re.fullmatch(r"[0-9a-fA-F]{7,40}", sha_prefix):  # an empty or wildcard prefix would match any commit
        return None
    row = one("SELECT sha, author, date, subject, body, is_merge, branch FROM commits WHERE repo_id = ? AND sha LIKE ? LIMIT 1",
              (repo_id, sha_prefix.lower() + "%"))
    if row:
        row["files"] = query("SELECT path, added, deleted FROM commit_files WHERE repo_id = ? AND sha = ?", (repo_id, row["sha"]))
    return row


def loads(value: str) -> list:
    return json.loads(value or "[]")
