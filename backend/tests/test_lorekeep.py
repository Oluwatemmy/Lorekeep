"""Tests build a small real Git repository and run the engine against it. No AI is called."""
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

os.environ["LOREKEEP_DATA"] = tempfile.mkdtemp()

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import agent, db, gitrepo, ingest, tools  # noqa: E402
from app.main import app  # noqa: E402

client = TestClient(app, base_url="http://localhost")
ENV = {**os.environ, "GIT_AUTHOR_NAME": "Ada", "GIT_AUTHOR_EMAIL": "ada@example.com",
       "GIT_COMMITTER_NAME": "Ada", "GIT_COMMITTER_EMAIL": "ada@example.com"}


def git(repo: Path, *args: str, date: str = "2026-01-01T10:00:00") -> None:
    subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True,
                   env={**ENV, "GIT_AUTHOR_DATE": date, "GIT_COMMITTER_DATE": date})


@pytest.fixture(scope="module")
def source(tmp_path_factory) -> Path:
    repo = tmp_path_factory.mktemp("src") / "shop"
    repo.mkdir()
    git(repo, "init", "-q", "-b", "main")
    (repo / "cache.py").write_text("TTL = 60\n\ndef get(key):\n    return None\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "Add in-memory cache", date="2026-01-01T10:00:00")
    (repo / "cache.py").write_text("TTL = 5\n\ndef get(key):\n    return None\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "Lower cache TTL to 5 seconds",
        "-m", "Customers saw stale prices for up to a minute after a price change.", date="2026-02-01T10:00:00")
    (repo / "billing.py").write_text("def charge(amount):\n    return round(amount, 2)\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "Add billing module", date="2026-03-01T10:00:00")
    return repo


@pytest.fixture(scope="module")
def repo_id(source) -> int:
    created = client.post("/api/repos", json={"source": str(source)}).json()
    for _ in range(100):
        repo = client.get(f"/api/repos/{created['id']}").json()
        if repo["status"] != "syncing":
            break
        time.sleep(0.1)
    assert repo["status"] == "ready", repo["error"]
    assert repo["commit_count"] == 3 and repo["name"] == "shop"
    return created["id"]


def test_search_finds_the_reason_in_the_commit_body(repo_id):
    hits = db.search_commits(repo_id, "stale prices")
    assert [h["subject"] for h in hits] == ["Lower cache TTL to 5 seconds"]
    assert db.search_commits(repo_id, "caching")[0]["subject"].lower().count("cache")  # stemming: caching -> cache


def test_search_filters(repo_id):
    assert len(db.search_commits(repo_id, path="billing")) == 1
    assert len(db.search_commits(repo_id, author="Ada")) == 3
    assert len(db.search_commits(repo_id, since="2026-02-15")) == 1
    assert len(db.search_commits(repo_id, until="2026-01-15")) == 1
    assert db.search_commits(repo_id, "'; DROP TABLE commits; -- \" OR *") == []  # hostile text is harmless


def test_tools_return_evidence(repo_id):
    assert "Lower cache TTL" in tools.search_commits(repo_id, "ttl")
    history = tools.file_history(repo_id, "cache.py")
    assert history.count("\n") == 1 and "(+1 -1)" in history
    sha = db.search_commits(repo_id, "stale prices")[0]["sha"]
    shown = tools.show_commit(repo_id, sha[:8])
    assert "-TTL = 60" in shown and "+TTL = 5" in shown and "stale prices" in shown
    assert "TTL = 60" in tools.read_file(repo_id, "cache.py", at_commit=db.search_commits(repo_id, "in-memory")[0]["sha"])
    assert "TTL = 5" in tools.read_file(repo_id, "cache.py")
    assert "billing.py:1:def charge" in tools.search_code(repo_id, "def charge")
    assert sha[:7] in tools.who_changed_lines(repo_id, "cache.py", 1, 1)
    assert tools.list_files(repo_id).split() == ["billing.py", "cache.py"]
    assert "No commit starts with" in tools.show_commit(repo_id, "deadbeef")


@pytest.mark.parametrize("bad", ["../../etc/passwd", "--output=/tmp/x", "/abs/../x"])
def test_tools_refuse_unsafe_paths(repo_id, bad):
    with pytest.raises(gitrepo.GitError):
        tools.read_file(repo_id, bad)


def test_unsafe_commit_ids_are_refused(repo_id):
    with pytest.raises(gitrepo.GitError):
        gitrepo.show_diff(db.repo_path(repo_id), "--help")


def test_citations_keep_only_real_commits(repo_id):
    sha = db.search_commits(repo_id, "stale prices")[0]["sha"]
    answer = f"It was lowered [{sha[:10]}] and again [{sha[:10]}], see also [0123456789] and [not-a-sha]."
    cited = agent.citations_in(repo_id, answer)
    assert [c["sha"] for c in cited] == [sha] and cited[0]["subject"] == "Lower cache TTL to 5 seconds"


def test_resync_picks_up_only_new_commits(source, repo_id):
    (source / "billing.py").write_text("def charge(amount):\n    return amount\n")
    git(source, "add", "-A")
    git(source, "commit", "-q", "-m", "Stop rounding charges", date="2026-04-01T10:00:00")
    ingest.sync(repo_id)
    assert db.repo(repo_id)["commit_count"] == 4
    assert db.one("SELECT COUNT(*) AS n FROM commits_fts")["n"] == db.one("SELECT COUNT(*) AS n FROM commits")["n"]
    assert tools.search_commits(repo_id, "rounding").startswith(db.search_commits(repo_id, "rounding")[0]["sha"][:10])


def test_pull_requests_are_stored_and_linked(repo_id):
    sha = db.search_commits(repo_id, "stale prices")[0]["sha"]
    ingest.store_pulls(repo_id, [{"number": 7, "title": "Shorter cache TTL", "body": "Support tickets about stale prices.",
                                  "user": {"login": "ada"}, "state": "closed", "merged_at": "2026-02-01T10:05:00Z",
                                  "merge_commit_sha": sha, "html_url": "https://example.com/7"}])
    assert "#7 by ada" in tools.search_pull_requests(repo_id, "tickets")
    assert "Merged by pull request #7" in tools.show_commit(repo_id, sha)


def test_api_commits_and_detail(repo_id):
    listed = client.get(f"/api/repos/{repo_id}/commits", params={"q": "billing"}).json()
    assert listed and "body" not in listed[0]
    detail = client.get(f"/api/repos/{repo_id}/commits/{listed[0]['sha'][:8]}").json()
    assert detail["files"] and "billing.py" in detail["diff"]
    assert client.get(f"/api/repos/{repo_id}/commits/zzz").status_code == 400
    assert client.get(f"/api/repos/{repo_id}/commits/abcdef1").status_code == 404


def test_api_questions_run_in_background(repo_id, monkeypatch):
    async def fake_ask(rid, question, on_step):
        on_step("Searching commits: ttl")
        sha = db.search_commits(rid, "stale prices")[0]["sha"]
        return f"Because of stale prices [{sha[:10]}]."

    monkeypatch.setattr(agent, "_ask", fake_ask)
    asked = client.post(f"/api/repos/{repo_id}/questions", json={"question": "Why is the TTL 5?"}).json()
    assert asked["status"] == "working"
    for _ in range(100):
        got = client.get(f"/api/questions/{asked['id']}").json()
        if got["status"] != "working":
            break
        time.sleep(0.05)
    assert got["status"] == "done" and got["steps"] == ["Searching commits: ttl"]
    assert got["citations"][0]["subject"] == "Lower cache TTL to 5 seconds"
    assert client.get(f"/api/repos/{repo_id}/questions").json()[0]["id"] == asked["id"]


def test_a_commit_has_its_own_conversation_that_remembers_what_was_said(repo_id, monkeypatch):
    prompts = []

    async def fake_ask(rid, prompt, on_step):
        prompts.append(prompt)
        return f"Answer {len(prompts)}."

    monkeypatch.setattr(agent, "_ask", fake_ask)
    sha = db.search_commits(repo_id, "stale prices")[0]["sha"]
    url = f"/api/repos/{repo_id}/questions"
    for text in ["What does this commit do?", "How else could it have been built?"]:
        asked = client.post(url, json={"question": text, "commit": sha[:10]}).json()
        assert asked["commit_sha"] == sha
        for _ in range(100):
            if client.get(f"/api/questions/{asked['id']}").json()["status"] != "working":
                break
            time.sleep(0.05)
    assert sha in prompts[0] and "Earlier in this conversation" not in prompts[0]
    assert "They asked: What does this commit do?\nYou answered: Answer 1." in prompts[1]
    chat = client.get(url, params={"commit": sha}).json()
    assert [q["answer"] for q in chat] == ["Answer 1.", "Answer 2."]  # oldest first
    assert all(q["commit_sha"] is None for q in client.get(url).json())  # kept out of the repository's own list
    assert client.post(url, json={"question": "And this one?", "commit": "abcdef1"}).status_code == 404


def test_a_running_question_can_be_stopped(repo_id, monkeypatch):
    import asyncio

    async def slow_ask(rid, prompt, on_step):
        await asyncio.sleep(60)

    monkeypatch.setattr(agent, "_ask", slow_ask)
    asked = client.post(f"/api/repos/{repo_id}/questions", json={"question": "Take your time"}).json()
    for _ in range(100):
        if asked["id"] in agent._running:
            break
        time.sleep(0.05)
    assert client.post(f"/api/questions/{asked['id']}/stop").status_code == 200
    for _ in range(100):
        got = client.get(f"/api/questions/{asked['id']}").json()
        if got["status"] != "working":
            break
        time.sleep(0.05)
    assert got["status"] == "failed" and got["answer"].startswith("You stopped")


def test_commits_on_other_branches_are_stored_and_marked_until_merged(source, repo_id):
    git(source, "checkout", "-q", "-b", "experiment")
    (source / "cache.py").write_text("TTL = 1\n", encoding="utf-8")
    git(source, "commit", "-q", "-am", "Try a one second TTL", date="2026-06-01T10:00:00")
    git(source, "checkout", "-q", "main")
    ingest.sync(repo_id)
    hit = db.search_commits(repo_id, "one second")[0]
    assert hit["branch"] == "experiment"
    assert "only on branch experiment" in tools.search_commits(repo_id, "one second")
    assert "not on the main branch" in tools.show_commit(repo_id, hit["sha"])
    assert client.get(f"/api/repos/{repo_id}/commits", params={"q": "one second"}).json()[0]["branch"] == "experiment"
    assert db.search_commits(repo_id, "billing")[0]["branch"] is None

    git(source, "merge", "-q", "experiment")
    ingest.sync(repo_id)
    assert db.search_commits(repo_id, "one second")[0]["branch"] is None
    assert db.one("SELECT COUNT(*) AS n FROM commits_fts")["n"] == db.one("SELECT COUNT(*) AS n FROM commits")["n"]


def test_issues_and_comments_are_stored_and_readable(repo_id):
    ingest.store_discussions(
        repo_id,
        issues=[{"number": 9, "title": "Prices lag after an update", "body": "Seen by three customers.",
                 "user": {"login": "bea"}, "state": "closed", "created_at": "2026-01-20T09:00:00Z", "html_url": "https://example.com/9"}],
        comments=[{"id": 1, "issue_url": "https://api.example.com/repos/a/b/issues/9", "user": {"login": "ada"},
                   "body": "The cache holds them for a minute.", "created_at": "2026-01-21T09:00:00Z"}],
        review_comments=[{"id": 1, "pull_request_url": "https://api.example.com/repos/a/b/pulls/7", "user": {"login": "bea"},
                          "body": "Could this be configurable?", "created_at": "2026-02-01T09:00:00Z", "path": "cache.py"}],
    )
    found = tools.search_discussions(repo_id, "customers configurable")
    assert "Issue #9 by bea" in found and "Comment on #7 on cache.py by bea" in found
    issue = tools.show_discussion(repo_id, 9)
    assert issue.startswith("Issue #9 by bea (closed): Prices lag") and "The cache holds them" in issue
    pull = tools.show_discussion(repo_id, "7")
    assert pull.startswith("Pull request #7") and "Could this be configurable?" in pull
    assert "No pull request or issue #99" in tools.show_discussion(repo_id, 99)


def test_api_rejects_bad_sources_and_duplicates(source, repo_id):
    for bad in ["ext::sh -c id", "ssh://host/repo", "file:///etc", "http://insecure/x", "/definitely/not/a/repo"]:
        assert client.post("/api/repos", json={"source": bad}).status_code == 400, bad
    assert client.post("/api/repos", json={"source": str(source)}).status_code == 409


def test_non_ascii_file_names_are_stored_as_themselves(source, repo_id):
    (source / "café.py").write_text("x = 1\n", encoding="utf-8")
    git(source, "add", "-A")
    git(source, "commit", "-q", "-m", "Add the cafe module", date="2026-05-01T10:00:00")
    ingest.sync(repo_id)
    assert "Add the cafe module" in tools.file_history(repo_id, "café.py")
    assert "café.py" in tools.list_files(repo_id)


def test_reading_a_file_at_a_bad_commit_is_an_error_not_the_current_file(repo_id):
    for bad in ["HEAD~1", "main", "zzz"]:
        with pytest.raises(gitrepo.GitError):
            tools.read_file(repo_id, "cache.py", at_commit=bad)
    assert "No commit starts with" in tools.show_commit(repo_id, "") and db.commit(repo_id, "%") is None


def test_other_host_names_are_refused():
    assert TestClient(app, base_url="http://evil.example").get("/api/repos").status_code == 400


def test_removing_a_repository_deletes_its_clone(source, tmp_path):
    shutil.copytree(source, tmp_path / "copy")
    created = client.post("/api/repos", json={"source": str(tmp_path / "copy")}).json()
    for _ in range(100):
        if client.get(f"/api/repos/{created['id']}").json()["status"] != "syncing":
            break
        time.sleep(0.1)
    path = db.repo_path(created["id"])
    assert (path / ".git").exists()
    assert client.delete(f"/api/repos/{created['id']}").status_code == 204
    assert not path.exists()  # Git's read-only object files used to survive this on Windows


def test_delete_removes_everything(source):
    rid = db.execute("INSERT INTO repos (name, source, status) VALUES ('tmp', ?, 'syncing')", (str(source) + "#copy",))
    db.store_commits(rid, [{"sha": "a" * 40, "author": "x", "date": "2026-01-01", "parents": [], "subject": "s",
                            "body": "", "files": [("f.py", 1, 0)]}])
    assert client.delete(f"/api/repos/{rid}").status_code == 204
    assert db.query("SELECT 1 FROM commits WHERE repo_id = ?", (rid,)) == []
    assert db.query("SELECT 1 FROM commit_files WHERE repo_id = ?", (rid,)) == []
    assert db.one("SELECT COUNT(*) AS n FROM commits_fts")["n"] == db.one("SELECT COUNT(*) AS n FROM commits")["n"]
