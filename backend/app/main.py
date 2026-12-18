"""HTTP API for Lorekeep. Run with: uvicorn app.main:app --port 8001"""
from __future__ import annotations

import shutil
import threading
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import agent, db, gitrepo, ingest

app = FastAPI(title="Lorekeep")
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
                   allow_methods=["*"], allow_headers=["*"])
# Lorekeep has no login and is meant for this computer only. Refusing other Host names stops a web page
# from reaching it through DNS rebinding.
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "[::1]"])

# A restart leaves nothing running, so anything still marked as in progress was interrupted.
db.execute("UPDATE repos SET status = 'failed', error = 'Interrupted. Sync again.' WHERE status = 'syncing'")
db.execute("UPDATE questions SET status = 'failed', answer = 'Interrupted by a restart. Ask again.' WHERE status = 'working'")


class RepoRequest(BaseModel):
    source: str = Field(min_length=3, max_length=500)


class QuestionRequest(BaseModel):
    question: str = Field(min_length=3, max_length=2000)
    commit: str | None = None  # a commit id: the question joins the conversation about that commit


def _background(fn, *args) -> None:
    threading.Thread(target=fn, args=args, daemon=True).start()


def _repo_or_404(repo_id: int) -> dict:
    repo = db.repo(repo_id)
    if not repo:
        raise HTTPException(404, "Repository not found")
    return repo


def _commit_or_error(repo_id: int, sha: str) -> dict:
    if not gitrepo.SHA.match(sha):
        raise HTTPException(400, "Not a commit id")
    commit = db.commit(repo_id, sha)
    if not commit:
        raise HTTPException(404, "Commit not found")
    return commit


def _question(row: dict) -> dict:
    return {**row, "steps": db.loads(row["steps"]), "citations": db.loads(row["citations"])}


@app.get("/api/health")
def health() -> dict:
    try:
        import claude_agent_sdk  # noqa: F401
        ai = True
    except ImportError:
        ai = False
    return {"ok": True, "ai_available": ai, "git": bool(shutil.which("git"))}


@app.get("/api/repos")
def list_repos() -> list[dict]:
    return db.query("SELECT * FROM repos ORDER BY id DESC")


@app.post("/api/repos")
def add_repo(request: RepoRequest) -> dict:
    try:
        source = gitrepo.check_source(request.source)
    except gitrepo.GitError as exc:
        raise HTTPException(400, str(exc))
    if db.one("SELECT id FROM repos WHERE source = ?", (source,)):
        raise HTTPException(409, "That repository is already added.")
    name = source.rstrip("/").replace("\\", "/").rsplit("/", 1)[-1].removesuffix(".git")
    slug = gitrepo.github_slug(source)
    repo_id = db.execute("INSERT INTO repos (name, source, web_url, status) VALUES (?, ?, ?, 'syncing')",
                         (name, source, f"https://github.com/{slug}" if slug else None))
    _background(ingest.sync, repo_id)
    return db.repo(repo_id)


@app.get("/api/repos/{repo_id}")
def get_repo(repo_id: int) -> dict:
    return _repo_or_404(repo_id)


@app.post("/api/repos/{repo_id}/sync")
def sync_repo(repo_id: int) -> dict:
    if _repo_or_404(repo_id)["status"] == "syncing":
        raise HTTPException(409, "Already syncing.")
    db.execute("UPDATE repos SET status = 'syncing', error = NULL WHERE id = ?", (repo_id,))
    _background(ingest.sync, repo_id)
    return db.repo(repo_id)


@app.delete("/api/repos/{repo_id}", status_code=204)
def delete_repo(repo_id: int) -> None:
    _repo_or_404(repo_id)
    db.delete_repo(repo_id)
    try:
        gitrepo.remove_tree(db.repo_path(repo_id))
    except OSError:
        pass  # a sync still has the folder open; ingest.sync removes it when that sync ends


@app.get("/api/repos/{repo_id}/commits")
def list_commits(repo_id: int, q: str = "", path: str = "", limit: int = 100) -> list[dict]:
    _repo_or_404(repo_id)
    rows = db.search_commits(repo_id, q, path, limit=max(1, min(limit, 1000)))
    return [{k: r[k] for k in ("sha", "author", "date", "subject", "branch")} for r in rows]


@app.get("/api/repos/{repo_id}/commits/{sha}")
def get_commit(repo_id: int, sha: str) -> dict:
    _repo_or_404(repo_id)
    commit = _commit_or_error(repo_id, sha)
    try:
        commit["diff"] = gitrepo.show_diff(db.repo_path(repo_id), commit["sha"], max_chars=120_000)
    except gitrepo.GitError as exc:
        commit["diff"] = f"Could not load the diff: {exc}"
    return commit


@app.get("/api/repos/{repo_id}/questions")
def list_questions(repo_id: int, commit: str = "") -> list[dict]:
    """The repository's questions, newest first; or with `commit`, the conversation about that commit, oldest first."""
    _repo_or_404(repo_id)
    if commit:
        rows = db.query("SELECT * FROM questions WHERE repo_id = ? AND commit_sha = ? ORDER BY id LIMIT 200",
                        (repo_id, _commit_or_error(repo_id, commit)["sha"]))
    else:
        rows = db.query("SELECT * FROM questions WHERE repo_id = ? AND commit_sha IS NULL ORDER BY id DESC LIMIT 50", (repo_id,))
    return [_question(r) for r in rows]


@app.post("/api/repos/{repo_id}/questions")
def ask(repo_id: int, request: QuestionRequest) -> dict:
    if _repo_or_404(repo_id)["status"] != "ready":
        raise HTTPException(409, "The repository is not ready yet.")
    sha = _commit_or_error(repo_id, request.commit)["sha"] if request.commit else None
    question_id = db.execute("INSERT INTO questions (repo_id, commit_sha, question, status) VALUES (?, ?, ?, 'working')",
                             (repo_id, sha, request.question.strip()))
    _background(agent.answer_question, question_id)
    return _question(db.one("SELECT * FROM questions WHERE id = ?", (question_id,)))


@app.get("/api/questions/{question_id}")
def get_question(question_id: int) -> dict:
    row = db.one("SELECT * FROM questions WHERE id = ?", (question_id,))
    if not row:
        raise HTTPException(404, "Question not found")
    return _question(row)


@app.post("/api/questions/{question_id}/stop")
def stop_question(question_id: int) -> dict:
    """Ask a running investigation to stop. The question turns to failed within a moment."""
    agent.stop(question_id)
    return get_question(question_id)


@app.delete("/api/questions/{question_id}", status_code=204)
def delete_question(question_id: int) -> None:
    agent.stop(question_id)
    db.execute("DELETE FROM questions WHERE id = ?", (question_id,))


_dist = Path(__file__).parent.parent.parent / "frontend" / "dist"
if _dist.is_dir():
    app.mount("/", StaticFiles(directory=_dist, html=True), name="frontend")
