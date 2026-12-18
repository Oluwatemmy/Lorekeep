import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, type CommitDetail, type CommitSummary, type Question, type Repo } from "./api";

type Tab = "ask" | "history";
type Citation = Question["citations"][number];
type OpenCommit = (sha: string, chat?: boolean) => void;

const HISTORY_LIMIT = 200;
const COMMIT_SUGGESTIONS = [
  "What does this commit do, and why was it made?",
  "Review this commit. What is risky or could be done better?",
  "How else could this have been built, and what would that cost?",
];
const SUGGESTIONS = [
  "What were the biggest design decisions, and why were they made?",
  "What changed in the last few releases?",
  "Which parts of the code have been rewritten the most, and why?",
];

function toDate(value: string): Date {
  return new Date(value.includes("T") ? value : value.replace(" ", "T") + "Z");
}

function day(value: string | null): string {
  return value ? toDate(value).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "";
}

function count(n: number, noun: string): string {
  return `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;
}

/** How long after `earlier` the `later` commit was made, in words: "3 weeks later". */
function gap(earlier: string, later: string): string {
  const days = Math.round((toDate(later).getTime() - toDate(earlier).getTime()) / 86_400_000);
  if (days < 1) return "the same day";
  if (days < 14) return `${count(days, "day")} later`;
  if (days < 60) return `${count(Math.round(days / 7), "week")} later`;
  if (days < 730) return `${count(Math.round(days / 30.4), "month")} later`;
  return `${count(Math.round(days / 365), "year")} later`;
}

/** The address bar remembers the open repository and tab: #/2/history */
function readRoute(): { repoId: number | null; tab: Tab } {
  const match = /^#\/(\d+)(?:\/(ask|history))?/.exec(window.location.hash);
  return { repoId: match ? Number(match[1]) : null, tab: match?.[2] === "history" ? "history" : "ask" };
}

const Mark = () => (
  <svg className="mark" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
    <path d="M7 2v20M7 13c7 0 10-2 10-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    <circle cx="7" cy="13" r="3.25" fill="var(--surface)" stroke="currentColor" strokeWidth="2" />
    <circle cx="17" cy="6" r="2.5" fill="currentColor" />
  </svg>
);

function Dialog({ className, label, onClose, children }: { className: string; label: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  return (
    // A click on the dialog element itself is a click on the backdrop: the body covers the rest.
    <dialog ref={ref} className={className} aria-label={label} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()}>
      <div className="dialog-body">{children}</div>
    </dialog>
  );
}

function Skeleton({ rows }: { rows: number }) {
  return (
    <div className="skeleton" aria-label="Loading" role="status">
      {Array.from({ length: rows }, (_, i) => <span key={i} style={{ width: `${88 - ((i * 23) % 40)}%` }} />)}
    </div>
  );
}

export default function App() {
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [route, setRoute] = useState(readRoute);
  const [offline, setOffline] = useState(false);
  const [health, setHealth] = useState<{ ai_available: boolean; git: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [open, setOpen] = useState<{ sha: string; chat: boolean } | null>(null);
  const openCommit = useCallback<OpenCommit>((sha, chat = false) => setOpen({ sha, chat }), []);
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme ?? "");

  const loadRepos = useCallback(async () => {
    try {
      setRepos(await api.repos());
      setOffline(false);
    } catch {
      setOffline(true);
    }
  }, []);

  useEffect(() => {
    loadRepos();
    api.health().then(setHealth).catch(() => undefined);
    const onHash = () => setRoute(readRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [loadRepos]);

  // Keep checking while a repository is syncing, and while the server cannot be reached.
  const syncing = repos?.some((r) => r.status === "syncing") ?? false;
  useEffect(() => {
    if (!syncing && !offline) return;
    const timer = setInterval(loadRepos, offline ? 4000 : 1500);
    return () => clearInterval(timer);
  }, [syncing, offline, loadRepos]);

  const repo = repos?.find((r) => r.id === route.repoId) ?? repos?.[0] ?? null;
  const go = (repoId: number, tab: Tab = "ask") => {
    window.location.hash = `#/${repoId}/${tab}`;
    setMenuOpen(false);
  };

  function switchTheme() {
    const dark = theme ? theme === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
    const next = dark ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("lorekeep-theme", next);
    setTheme(next);
  }

  const nav = (
    <>
      <div className="brand"><Mark /><span>Lorekeep</span></div>
      <nav aria-label="Repositories">
        <h2 className="group">Repositories</h2>
        {repos?.length === 0 && <p className="nav-empty">None added yet.</p>}
        <ul>
          {repos?.map((r) => (
            <li key={r.id}>
              <button className="nav-row" aria-current={r.id === repo?.id ? "page" : undefined} onClick={() => go(r.id, route.tab)}>
                <span className="nav-name">{r.name}</span>
                <span className="nav-sub">
                  {r.status === "syncing" ? "Reading history" : r.status === "failed" ? "Could not be read" : count(r.commit_count, "commit")}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <button className="btn add-repo" onClick={() => { setMenuOpen(false); setAdding(true); }}>Add repository</button>
      </nav>
      <div className="nav-foot">
        {health && !health.git && <p className="notice">Git was not found on this computer. Install Git, then restart Lorekeep.</p>}
        {health && !health.ai_available && <p className="notice">The Claude Agent SDK is not installed, so questions cannot be answered yet. Browsing history still works.</p>}
        <p>History and answers are stored on this computer.</p>
        <button className="btn text" onClick={switchTheme}>Switch light and dark</button>
      </div>
    </>
  );

  return (
    <div className="shell">
      <aside className="sidebar">{nav}</aside>
      <header className="topbar">
        <div className="brand"><Mark /><span>Lorekeep</span></div>
        <button className="btn" onClick={() => setMenuOpen(true)}>Repositories</button>
      </header>

      <main className="sheet">
        <div className="content">
          {offline && (
            <p className="block-error" role="alert">
              The Lorekeep server cannot be reached. Start it with <code>uvicorn app.main:app --port 8001</code>; this page reconnects by itself.
            </p>
          )}
          {repos === null && !offline && <Skeleton rows={6} />}
          {repos?.length === 0 && (
            <section className="first-run">
              <h1>Add a repository</h1>
              <p className="lede">Lorekeep reads its history once, then answers questions about why the code is the way it is, with every claim tied to a commit you can open.</p>
              <AddForm onAdded={(r) => { loadRepos(); go(r.id); }} />
            </section>
          )}
          {repo && <RepoView key={repo.id} repo={repo} tab={route.tab} setTab={(tab) => go(repo.id, tab)} onOpenCommit={openCommit} onChanged={loadRepos} />}
        </div>
      </main>

      {menuOpen && <Dialog className="menu" label="Repositories" onClose={() => setMenuOpen(false)}>
        <button className="btn text close" onClick={() => setMenuOpen(false)}>Close</button>
        {nav}
      </Dialog>}
      {adding && <Dialog className="modal" label="Add a repository" onClose={() => setAdding(false)}>
        <h2>Add a repository</h2>
        <AddForm onAdded={(r) => { setAdding(false); loadRepos(); go(r.id); }} onCancel={() => setAdding(false)} />
      </Dialog>}
      {repo && open && <CommitDrawer key={open.sha} repo={repo} sha={open.sha} startOnChat={open.chat} onOpenCommit={openCommit} onClose={() => setOpen(null)} />}
    </div>
  );
}

function AddForm({ onAdded, onCancel }: { onAdded: (repo: Repo) => void; onCancel?: () => void }) {
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      onAdded(await api.addRepo(source.trim()));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form className="add-form" onSubmit={submit}>
      <label htmlFor="source">Repository address or folder</label>
      <input id="source" autoFocus spellCheck={false} autoComplete="off" placeholder="https://github.com/owner/repo" value={source} onChange={(e) => setSource(e.target.value)} />
      <p className="hint">An https address, or the full path of a Git folder on this computer, such as <code>C:\code\shop</code>. Private repositories work when your own Git can clone them.</p>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="actions">
        {onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}
        <button className="btn primary" type="submit" disabled={!source.trim() || busy}>{busy ? "Adding" : "Add repository"}</button>
      </div>
    </form>
  );
}

function RepoView({ repo, tab, setTab, onOpenCommit, onChanged }: {
  repo: Repo; tab: Tab; setTab: (t: Tab) => void; onOpenCommit: OpenCommit; onChanged: () => void;
}) {
  const [error, setError] = useState("");

  async function run(action: () => Promise<unknown>) {
    setError("");
    try {
      await action();
    } catch (err) {
      setError((err as Error).message);
    }
    onChanged();
  }
  const sync = () => run(() => api.syncRepo(repo.id));
  function remove() {
    if (window.confirm(`Remove ${repo.name} and its saved questions from Lorekeep? The repository itself is not touched.`)) run(() => api.removeRepo(repo.id));
  }

  return (
    <>
      <header className="title-row">
        <div>
          <h1>{repo.name}</h1>
          <p className="subline">
            {repo.status === "syncing" && "Reading the history. A large repository takes a few minutes."}
            {repo.status === "failed" && "The last attempt to read this repository failed."}
            {repo.status === "ready" && (
              <>
                {count(repo.commit_count, "commit")}
                {repo.pr_count > 0 && ` · ${count(repo.pr_count, "pull request")}`} · updated {day(repo.synced_at)}
                {repo.web_url && <> · <a href={repo.web_url} target="_blank" rel="noreferrer">Open on GitHub</a></>}
              </>
            )}
          </p>
        </div>
        <div className="actions">
          <button className="btn" onClick={sync} disabled={repo.status === "syncing"}>{repo.status === "syncing" ? "Updating" : "Update"}</button>
          <button className="btn text danger" onClick={remove}>Remove</button>
        </div>
      </header>
      {error && <p className="block-error" role="alert">{error}</p>}

      {repo.status === "failed" && (
        <p className="block-error" role="alert">
          {repo.error} <button className="btn text" onClick={sync}>Try again</button>
        </p>
      )}
      {repo.status === "syncing" && <Skeleton rows={5} />}
      {repo.status === "ready" && (
        <>
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected={tab === "ask"} onClick={() => setTab("ask")}>Ask</button>
            <button role="tab" aria-selected={tab === "history"} onClick={() => setTab("history")}>History</button>
          </div>
          {tab === "ask" ? <AskTab repo={repo} onOpenCommit={onOpenCommit} /> : <HistoryTab repo={repo} onOpenCommit={onOpenCommit} />}
        </>
      )}
    </>
  );
}

/** A list of questions (the repository's, or one commit's conversation), kept fresh while one is being answered. */
function useQuestions(repoId: number, commit?: string) {
  const [questions, setQuestions] = useState<Question[] | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => api.questions(repoId, commit).then(setQuestions).catch(() => undefined), [repoId, commit]);
  useEffect(() => {
    load();
  }, [load]);

  const working = questions?.some((q) => q.status === "working") ?? false;
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(load, 1000);
    return () => clearInterval(timer);
  }, [working, load]);

  async function ask(question: string): Promise<Question | null> {
    if (!question.trim() || working) return null;
    setError("");
    try {
      const created = await api.ask(repoId, question.trim(), commit);
      await load();
      return created;
    } catch (err) {
      setError((err as Error).message);
      return null;
    }
  }

  async function remove(id: number) {
    await api.removeQuestion(id).catch(() => undefined);
    load();
  }

  return { questions, working, error, ask, remove };
}

function AskTab({ repo, onOpenCommit }: { repo: Repo; onOpenCommit: OpenCommit }) {
  const { questions, working, error, ask: send, remove } = useQuestions(repo.id);
  const [text, setText] = useState("");
  const [currentId, setCurrentId] = useState<number | null>(null);
  const [hot, setHot] = useState<string | null>(null); // the commit under the pointer, lit in both the answer and the thread
  const current = questions?.find((q) => q.id === currentId) ?? questions?.[0] ?? null;

  async function ask(question: string) {
    const created = await send(question);
    if (created) {
      setCurrentId(created.id);
      setText("");
    }
  }

  const thread = current ? [...current.citations].sort((a, b) => toDate(a.date).getTime() - toDate(b.date).getTime()) : [];
  const earlier = questions?.filter((q) => q.id !== current?.id) ?? [];

  return (
    <div className="ask">
      <div className="ask-main">
        <form className="composer" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
          <label htmlFor="question">Ask about this repository's history</label>
          <textarea id="question" rows={2} placeholder="Why do we verify email with a code instead of a link?" value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(text); } }} />
          <div className="composer-foot">
            <span className="hint">{working ? "One investigation runs at a time." : "Enter to ask, Shift and Enter for a new line."}</span>
            <button className="btn primary" type="submit" disabled={!text.trim() || working}>{working ? "Investigating" : "Ask"}</button>
          </div>
          {error && <p className="field-error" role="alert">{error}</p>}
        </form>

        {questions === null && <Skeleton rows={5} />}
        {questions?.length === 0 && !current && (
          <section className="starters">
            <h2>Questions to start with</h2>
            <ul>
              {SUGGESTIONS.map((s) => <li key={s}><button className="row-link" onClick={() => ask(s)}>{s}</button></li>)}
            </ul>
          </section>
        )}
        {current && <Answer question={current} hot={hot} setHot={setHot} onOpenCommit={onOpenCommit} />}
      </div>

      {(current || earlier.length > 0) && (
        <aside className="rail">
          {current?.status === "working" && (
            <section className="panel" aria-live="polite">
              <h2>What Claude is reading</h2>
              {current.steps.length === 0 ? <p className="hint">Starting the investigation.</p> : (
                <ol className="thread">
                  {current.steps.slice(-8).map((step, i, shown) => (
                    <li key={current.steps.length - shown.length + i} className={i === shown.length - 1 ? "hot" : ""}><p className="thread-step">{step}</p></li>
                  ))}
                </ol>
              )}
            </section>
          )}
          {current?.status === "done" && (
            <section className="panel">
              <h2>Commits this answer rests on</h2>
              {thread.length === 0 ? <p className="hint">This answer cites no commits, so nothing in it can be checked against the history.</p> : (
                <ol className="thread">
                  {thread.map((c, i) => (
                    <li key={c.sha} className={hot === c.sha ? "hot" : ""}>
                      {i > 0 && <p className="thread-gap">{gap(thread[i - 1].date, c.date)}</p>}
                      <button className="thread-item" onClick={() => onOpenCommit(c.sha)} onMouseEnter={() => setHot(c.sha)} onMouseLeave={() => setHot(null)} onFocus={() => setHot(c.sha)} onBlur={() => setHot(null)}>
                        <span className="thread-meta"><time dateTime={c.date}>{day(c.date)}</time><code>{c.sha.slice(0, 7)}</code></span>
                        <span className="thread-subject">{c.subject}</span>
                        <span className="thread-author">{c.author}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          )}
          {earlier.length > 0 && (
            <section className="earlier">
              <h2>Earlier questions</h2>
              <ul>
                {earlier.map((q) => (
                  <li key={q.id}>
                    <button className="row-link" onClick={() => setCurrentId(q.id)}>
                      <span>{q.question}</span>
                      <span className="row-sub">{q.status === "working" ? "Investigating" : q.status === "failed" ? "Failed" : `${count(q.citations.length, "commit")} cited`} · {day(q.created_at)}</span>
                    </button>
                    <button className="btn text" aria-label={`Remove the question: ${q.question}`} onClick={() => remove(q.id)}>Remove</button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      )}
    </div>
  );
}

function Answer({ question, hot, setHot, onOpenCommit }: {
  question: Question; hot: string | null; setHot: (sha: string | null) => void; onOpenCommit: OpenCommit;
}) {
  const known = new Map(question.citations.map((c) => [c.cited_as, c]));
  return (
    <article className="answer">
      <h2>{question.question}</h2>
      <p className="subline">
        Asked {day(question.created_at)}
        {question.status === "working" && ` · ${count(question.steps.length, "step")} so far`}
        {question.status === "done" && ` · ${count(question.steps.length, "lookup")} in the history · ${count(question.citations.length, "commit")} cited`}
      </p>
      {question.status === "working" && <Skeleton rows={4} />}
      {question.status === "failed" && <p className="block-error" role="alert">This question could not be answered. {question.answer}</p>}
      {question.status === "done" && question.answer && (
        <div className="prose">{renderAnswer(question.answer, known, hot, setHot, onOpenCommit)}</div>
      )}
    </article>
  );
}

/** Minimal formatter for the answer: paragraphs, "- " lists, **bold**, `code` and [commit] links. */
function renderAnswer(text: string, known: Map<string, Citation>, hot: string | null, setHot: (sha: string | null) => void, open: (sha: string) => void): ReactNode[] {
  const inline = (line: string, key: string): ReactNode[] =>
    line.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[0-9a-f]{7,40}\])/g).map((part, i) => {
      const k = `${key}-${i}`;
      if (part.startsWith("**")) return <strong key={k}>{part.slice(2, -2)}</strong>;
      if (part.startsWith("`")) return <code key={k}>{part.slice(1, -1)}</code>;
      const cite = /^\[([0-9a-f]{7,40})\]$/.exec(part);
      if (cite) {
        const commit = known.get(cite[1]);
        return commit
          ? <button key={k} className={`cite ${hot === commit.sha ? "hot" : ""}`} onClick={() => open(commit.sha)} title={commit.subject}
              onMouseEnter={() => setHot(commit.sha)} onMouseLeave={() => setHot(null)} onFocus={() => setHot(commit.sha)} onBlur={() => setHot(null)}>{cite[1].slice(0, 7)}</button>
          : <span key={k} className="cite unknown" title="This id does not match a commit in the repository">{cite[1].slice(0, 7)} not found</span>;
      }
      return part;
    });

  const blocks: ReactNode[] = [];
  let items: string[] = [];
  const flush = () => {
    if (items.length) blocks.push(<ul key={`ul-${blocks.length}`}>{items.map((item, i) => <li key={i}>{inline(item, `li-${blocks.length}-${i}`)}</li>)}</ul>);
    items = [];
  };
  let code: string[] | null = null; // the lines of an open ``` block
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("```")) {
      flush();
      if (code) blocks.push(<pre key={`pre-${blocks.length}`} className="diff" tabIndex={0}><span>{code.join("\n")}</span></pre>);
      code = code ? null : [];
    } else if (code) code.push(raw);
    else if (/^[-*] /.test(line)) items.push(line.slice(2));
    else {
      flush();
      if (line) blocks.push(<p key={`p-${blocks.length}`}>{inline(line.replace(/^#+\s*/, ""), `p-${blocks.length}`)}</p>);
    }
  }
  flush();
  if (code) blocks.push(<pre key="pre-open" className="diff" tabIndex={0}><span>{code.join("\n")}</span></pre>);
  return blocks;
}

function HistoryTab({ repo, onOpenCommit }: { repo: Repo; onOpenCommit: OpenCommit }) {
  const [q, setQ] = useState("");
  const [path, setPath] = useState("");
  const [commits, setCommits] = useState<CommitSummary[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let stale = false; // a slower, older search must not overwrite a newer one
    const timer = setTimeout(() => {
      api.commits(repo.id, q, path, HISTORY_LIMIT)
        .then((rows) => { if (!stale) { setCommits(rows); setFailed(false); } })
        .catch(() => { if (!stale) setFailed(true); });
    }, 200);
    return () => { stale = true; clearTimeout(timer); };
  }, [repo.id, q, path]);

  const filtered = !!(q.trim() || path.trim());
  const cut = commits?.length === HISTORY_LIMIT;

  return (
    <section className="history">
      <div className="toolbar">
        <input type="search" aria-label="Search commit messages" placeholder="Search messages" value={q} onChange={(e) => setQ(e.target.value)} />
        <input type="search" aria-label="Filter by file path" placeholder="File path contains" spellCheck={false} value={path} onChange={(e) => setPath(e.target.value)} />
        <p className="tally" aria-live="polite">
          {commits && (cut
            ? `${filtered ? "First" : "Newest"} ${HISTORY_LIMIT} of ${filtered ? "the matches" : count(repo.commit_count, "commit")}. Search to narrow.`
            : `${count(commits.length, "commit")}${filtered ? ` of ${repo.commit_count.toLocaleString()}` : ""}`)}
        </p>
      </div>
      {failed && <p className="block-error" role="alert">The commits could not be loaded. Check that the Lorekeep server is running.</p>}
      {commits === null && !failed && <Skeleton rows={8} />}
      {commits?.length === 0 && <p className="empty">No commit matches. Try fewer words, or part of a file name.</p>}
      {commits && commits.length > 0 && (
        <>
          <div className="commit-head" aria-hidden="true"><span>Commit</span><span>Message</span><span>Author</span><span>Date</span></div>
          <ul className="commits">
            {commits.map((c) => (
              <li key={c.sha}>
                <button className="commit-row" onClick={() => onOpenCommit(c.sha)}>
                  <code>{c.sha.slice(0, 7)}</code>
                  <span className="commit-subject">{c.subject}</span>
                  <span className="commit-author">{c.author}</span>
                  <time dateTime={c.date}>{day(c.date)}</time>
                </button>
                <button className="btn" aria-label={`Chat about the commit: ${c.subject}`} onClick={() => onOpenCommit(c.sha, true)}>Chat</button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function CommitDrawer({ repo, sha, startOnChat, onOpenCommit, onClose }: {
  repo: Repo; sha: string; startOnChat: boolean; onOpenCommit: OpenCommit; onClose: () => void;
}) {
  const [commit, setCommit] = useState<CommitDetail | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"changes" | "chat">(startOnChat ? "chat" : "changes");
  const chat = useQuestions(repo.id, sha);

  useEffect(() => {
    setCommit(null);
    setError("");
    api.commit(repo.id, sha).then(setCommit).catch((err) => setError((err as Error).message));
  }, [repo.id, sha]);

  return (
    <Dialog className="drawer" label="Commit details" onClose={onClose}>
      <div className="drawer-head">
        <code>{sha.slice(0, 10)}</code>
        {repo.web_url && <a href={`${repo.web_url}/commit/${sha}`} target="_blank" rel="noreferrer">Open on GitHub</a>}
        <button className="btn" autoFocus onClick={onClose}>Close</button>
      </div>
      {error && <p className="block-error" role="alert">This commit could not be loaded. {error}</p>}
      {!commit && !error && <Skeleton rows={10} />}
      {commit && (
        <>
          <h2>{commit.subject}</h2>
          <p className="subline">{commit.author} · {day(commit.date)}</p>
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected={tab === "changes"} onClick={() => setTab("changes")}>Changes</button>
            <button role="tab" aria-selected={tab === "chat"} onClick={() => setTab("chat")}>
              Chat{chat.questions && chat.questions.length > 0 ? ` (${chat.questions.length})` : ""}
            </button>
          </div>
          {tab === "chat" && <CommitChat chat={chat} onOpenCommit={onOpenCommit} />}
          {tab === "changes" && <>
          {commit.body && <p className="commit-body">{commit.body}</p>}
          <h3>{count(commit.files.length, "file")} changed</h3>
          <ul className="files">
            {commit.files.map((f) => (
              <li key={f.path}><code>{f.path}</code><span className="add">+{f.added}</span><span className="del">−{f.deleted}</span></li>
            ))}
          </ul>
          <pre className="diff" tabIndex={0} aria-label="Diff">
            {commit.diff.split("\n").map((line, i) => (
              <span key={i} className={/^\+(?!\+\+ )/.test(line) ? "add" : /^-(?!-- )/.test(line) ? "del" : /^(@@|diff )/.test(line) ? "meta" : ""}>{line + "\n"}</span>
            ))}
          </pre>
          </>}
        </>
      )}
    </Dialog>
  );
}

/** The saved conversation about one commit: every earlier question and answer, and a box to ask the next. */
function CommitChat({ chat, onOpenCommit }: { chat: ReturnType<typeof useQuestions>; onOpenCommit: OpenCommit }) {
  const { questions, working, error, ask, remove } = chat;
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);

  // Bring a newly asked question into view. An arriving answer does not scroll, so it is read from its start.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [questions?.length]);

  async function send(question: string) {
    if (await ask(question)) setText("");
  }

  return (
    <div className="chat">
      {questions === null && <Skeleton rows={4} />}
      {questions?.length === 0 && (
        <section className="starters">
          <h3>Nothing asked about this commit yet</h3>
          <ul>
            {COMMIT_SUGGESTIONS.map((s) => <li key={s}><button className="row-link" onClick={() => send(s)}>{s}</button></li>)}
          </ul>
        </section>
      )}
      {questions?.map((q) => (
        <article key={q.id} className="turn">
          <div className="turn-head">
            <h3>{q.question}</h3>
            {q.status !== "working" && <button className="btn text" aria-label={`Remove the question: ${q.question}`} onClick={() => remove(q.id)}>Remove</button>}
          </div>
          <p className="subline">
            {day(q.created_at)}
            {q.status === "working" && ` · ${q.steps[q.steps.length - 1] ?? "Starting the investigation"}`}
            {q.status === "done" && ` · ${count(q.steps.length, "lookup")} in the history`}
          </p>
          {q.status === "working" && <Skeleton rows={3} />}
          {q.status === "failed" && <p className="block-error" role="alert">This question could not be answered. {q.answer}</p>}
          {q.status === "done" && q.answer && (
            <div className="prose">{renderAnswer(q.answer, new Map(q.citations.map((c) => [c.cited_as, c])), null, () => undefined, onOpenCommit)}</div>
          )}
        </article>
      ))}
      <form className="composer" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <div ref={end} />
        <textarea aria-label="Ask about this commit" rows={1} placeholder="Ask about this commit" value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(text); } }} />
        <div className="composer-foot">
          <span className="hint">{working ? "Claude is reading the history." : "This conversation is saved with the commit."}</span>
          <button className="btn primary" type="submit" disabled={!text.trim() || working}>{working ? "Investigating" : "Ask"}</button>
        </div>
        {error && <p className="field-error" role="alert">{error}</p>}
      </form>
    </div>
  );
}
