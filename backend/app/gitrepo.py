"""Read-only access to a Git repository. Every command is a fixed argument list, never a shell string."""
from __future__ import annotations

import os
import re
import shutil
import stat
import subprocess
import sys
import threading
from pathlib import Path
from typing import Iterator

SHA = re.compile(r"^[0-9a-fA-F]{7,40}$")
FIELD, RECORD = "\x1f", "\x1e"
LOG_FORMAT = RECORD + FIELD.join(["%H", "%an", "%aI", "%P", "%S", "%s", "%b"]) + FIELD


class GitError(Exception):
    pass


def _env() -> dict:
    return {"GIT_TERMINAL_PROMPT": "0", "PATH": os.environ.get("PATH", ""),
            **{k: v for k, v in os.environ.items()
               if k.startswith(("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SYSTEMROOT",
                                "HTTP", "http", "NO_PROXY", "SSL_", "GIT_SSL", "XDG_", "TEMP", "TMP"))}}


# quotepath off: non-ASCII file names come back as themselves, not as "caf\303\251.py".
GIT = ["git", "-c", "core.quotepath=false"]


def run(args: list[str], cwd: Path | None = None, timeout: int = 300) -> str:
    try:
        done = subprocess.run([*GIT, *args], cwd=cwd, capture_output=True, timeout=timeout, env=_env())
    except subprocess.TimeoutExpired:
        raise GitError("Git took too long and was stopped.")
    if done.returncode != 0:
        raise GitError(done.stderr.decode("utf-8", "replace").strip()[:500] or "Git command failed.")
    return done.stdout.decode("utf-8", "replace")


def check_source(source: str) -> str:
    """Accept an https URL or an existing local folder. Anything else is refused."""
    source = source.strip()
    if re.fullmatch(r"https://[\w.-]+/[\w./~-]+", source):
        return source
    path = Path(source).expanduser()
    if path.is_absolute() and (path / ".git").exists():
        return str(path)
    raise GitError("Give an https:// repository address or the full path of a folder that is a Git repository.")


def clone(source: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    # No working files are checked out: everything is read straight from Git's own storage.
    run(["clone", "--no-checkout", "--quiet", "--", source, str(dest)], timeout=1800)


def fetch(repo: Path) -> None:
    run(["fetch", "--quiet", "--prune", "origin"], repo, timeout=1800)


def default_ref(repo: Path) -> str:
    for args in (["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], ["rev-parse", "--abbrev-ref", "HEAD"]):
        try:
            ref = run(args, repo).strip()
            if ref and ref != "HEAD":
                return ref
        except GitError:
            continue
    raise GitError("Could not find the repository's main branch.")


def head_sha(repo: Path, ref: str) -> str:
    return run(["rev-parse", ref], repo).strip()


def read_log(repo: Path, ref: str, since: str | None = None, other_branches: bool = False) -> Iterator[dict]:
    """Commits reachable from ref, newest first, with the files each one touched.

    Give `since` (a commit id already stored) to read only what came after it. With `other_branches`,
    reads instead the commits on the remote's other branches that ref does not contain, each with its branch.
    The log is streamed, so a repository of any size is read in constant memory.
    """
    revisions = ["--remotes=origin", "--not", ref] if other_branches else [f"{since}..{ref}" if since else ref]
    proc = subprocess.Popen([*GIT, "log", f"--format={LOG_FORMAT}", "--numstat", "--no-renames", *revisions],
                            cwd=repo, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=_env())
    timer = threading.Timer(1800, proc.kill)
    timer.start()
    try:
        pending = b""
        while chunk := proc.stdout.read(1 << 20):
            *records, pending = (pending + chunk).split(RECORD.encode())
            for record in records:
                if record:
                    yield _parse_commit(record, other_branches)
        if pending:
            yield _parse_commit(pending, other_branches)
        error = proc.stderr.read().decode("utf-8", "replace").strip()
        if proc.wait() != 0:
            raise GitError(error[:500] or "Git could not read the history.")
    finally:
        timer.cancel()
        if proc.poll() is None:
            proc.kill()
        proc.stdout.close()
        proc.stderr.close()


def _parse_commit(record: bytes, with_branch: bool) -> dict:
    sha, author, date, parents, source, subject, body, stats = record.decode("utf-8", "replace").split(FIELD, 7)
    files = []
    for line in stats.strip().splitlines():
        parts = line.split("\t")
        if len(parts) == 3:
            added, deleted, path = parts
            files.append((path, int(added) if added.isdigit() else 0, int(deleted) if deleted.isdigit() else 0))
    return {"sha": sha, "author": author, "date": date, "parents": parents.split(), "subject": subject,
            "body": body.strip(), "files": files,
            "branch": source.removeprefix("refs/remotes/").removeprefix("origin/") if with_branch else None}


def _safe_path(path: str) -> str:
    path = path.strip().replace("\\", "/").lstrip("/")
    if not path or path.startswith("-") or ".." in path.split("/") or "\x00" in path:
        raise GitError("That is not a valid file path.")
    return path


def _safe_sha(sha: str) -> str:
    if not SHA.match(sha.strip()):
        raise GitError("That is not a valid commit id.")
    return sha.strip()


def show_diff(repo: Path, sha: str, path: str | None = None, max_chars: int = 30_000) -> str:
    args = ["show", "--format=", "--stat", "--patch", "--no-color", _safe_sha(sha)]
    if path:
        args += ["--", _safe_path(path)]
    text = run(args, repo)
    return text if len(text) <= max_chars else text[:max_chars] + f"\n... (cut, {len(text) - max_chars} more characters)"


def read_file(repo: Path, ref: str, path: str, at_commit: str = "", max_chars: int = 30_000) -> str:
    """The file at `ref`, or at `at_commit` when given. A bad commit id is an error, never a silent fallback."""
    if at_commit.strip():
        ref = _safe_sha(at_commit)
    text = run(["show", f"{ref}:{_safe_path(path)}"], repo)
    return text if len(text) <= max_chars else text[:max_chars] + "\n... (cut)"


def list_files(repo: Path, ref: str, prefix: str = "") -> list[str]:
    args = ["ls-tree", "-r", "--name-only", ref]
    if prefix:
        args += ["--", _safe_path(prefix)]
    return run(args, repo).splitlines()


def grep(repo: Path, ref: str, pattern: str, limit: int = 60) -> str:
    if not pattern.strip():
        raise GitError("Give some text to search for.")
    try:
        lines = run(["grep", "-n", "-I", "-i", "--fixed-strings", "-e", pattern, ref], repo).splitlines()
    except GitError:
        return "No matches."
    lines = [line.split(":", 1)[1][:240] for line in lines]  # drop the "ref:" prefix
    return "\n".join(lines[:limit]) + (f"\n... ({len(lines) - limit} more matches)" if len(lines) > limit else "")


def blame(repo: Path, ref: str, path: str, start: int, end: int) -> str:
    start, end = max(1, int(start)), max(1, int(end))
    if end < start or end - start > 200:
        raise GitError("Ask for at most 200 lines, with the end after the start.")
    return run(["blame", "--date=short", "-L", f"{start},{end}", ref, "--", _safe_path(path)], repo)


def remove_tree(path: Path) -> None:
    """Delete a clone. Git marks its object files read-only, which stops a plain rmtree on Windows."""
    def force(func, target, _exc):
        os.chmod(target, stat.S_IWRITE)
        func(target)

    if path.exists():
        shutil.rmtree(path, **{"onexc" if sys.version_info >= (3, 12) else "onerror": force})


def github_slug(source: str) -> str | None:
    match = re.fullmatch(r"https://github\.com/([\w.-]+)/([\w.-]+?)(?:\.git)?/?", source)
    return f"{match.group(1)}/{match.group(2)}" if match else None
