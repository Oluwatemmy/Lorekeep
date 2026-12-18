import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowUp, Check, ChevronsUpDown, Compass, ExternalLink, FileCode, Filter, FolderGit2, GitBranch, GitCommitHorizontal,
  History, Layers, LoaderCircle, MessageSquare, Moon, Plus, RefreshCw, Repeat, Search, Square, Sun, Trash2, TriangleAlert, X,
} from "lucide-react";
import { api, type CommitDetail, type CommitSummary, type Question, type Repo } from "./api";
import { blocksOf, count, day, dayShort, gap, month, readRoute, toDate, type Tab } from "./format";

type Citation = Question["citations"][number];
type OpenCommit = (sha: string, chat?: boolean) => void;
type Hot = { hot: string | null; setHot: (sha: string | null) => void };

const HISTORY_LIMIT = 200;
const SPRING = { type: "spring", stiffness: 420, damping: 34 } as const;
const EASE = [0.16, 1, 0.3, 1] as const;
const SUGGESTIONS = [
  { icon: Compass, text: "What were the biggest design decisions, and why were they made?" },
  { icon: Layers, text: "What changed in the last few releases?" },
  { icon: Repeat, text: "Which parts of the code have been rewritten the most, and why?" },
];
const COMMIT_SUGGESTIONS = [
  "What does this commit do, and why was it made?",
  "Review this commit. What is risky or could be done better?",
  "How else could this have been built, and what would that cost?",
];

function Mark() {
  return (
    <svg className="mark" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 2v20M7 13c7 0 10-2 10-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <circle cx="7" cy="13" r="3" fill="var(--accent)" />
      <circle cx="17" cy="6" r="2.5" fill="currentColor" />
    </svg>
  );
}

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

function Notice({ children }: { children: ReactNode }) {
  return <p className="notice" role="alert"><TriangleAlert size={16} aria-hidden="true" /><span>{children}</span></p>;
}

function Busy({ children }: { children: ReactNode }) {
  return <p className="busy" role="status"><LoaderCircle className="spin" size={16} aria-hidden="true" />{children}</p>;
}

/** A round badge with the author's initials, tinted by their name so the same person is always the same colour. */
function Avatar({ name }: { name: string }) {
  const hue = [...name].reduce((sum, ch) => sum + ch.charCodeAt(0) * 7, 0) % 360;
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  return <span className="avatar" style={{ "--hue": hue } as CSSProperties} aria-hidden="true">{initials || "?"}</span>;
}

export default function App() {
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [route, setRoute] = useState(() => readRoute());
  const [offline, setOffline] = useState(false);
  const [health, setHealth] = useState<{ ai_available: boolean; git: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<{ sha: string; chat: boolean } | null>(null);
  const openCommit = useCallback<OpenCommit>((sha, chat = false) => setOpen({ sha, chat }), []);
  const [light, setLight] = useState(() => document.documentElement.dataset.theme === "light");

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
  };

  function switchTheme() {
    const theme = light ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("lorekeep-theme", theme);
    setLight(!light);
  }

  return (
    <div className="app">
      <div className="aurora" aria-hidden="true"><i /><i /><i /></div>

      <header className="nav glass">
        <a className="brand" href={repo ? `#/${repo.id}/ask` : "#"}><Mark />Lorekeep</a>
        {repo && <RepoSwitcher repos={repos!} repo={repo} onPick={(id) => go(id, route.tab)} onAdd={() => setAdding(true)} />}
        {repo?.status === "ready" && (
          <nav className="seg" aria-label="Views">
            {(["ask", "history"] as const).map((tab) => (
              <button key={tab} aria-current={route.tab === tab ? "page" : undefined} onClick={() => go(repo.id, tab)}>
                {route.tab === tab && <motion.span className="seg-pill" layoutId="seg" transition={SPRING} />}
                {tab === "ask" ? <MessageSquare size={15} aria-hidden="true" /> : <History size={15} aria-hidden="true" />}
                <span>{tab === "ask" ? "Ask" : "History"}</span>
              </button>
            ))}
          </nav>
        )}
        <div className="nav-end">
          <button className="icon-btn" onClick={switchTheme} aria-label={light ? "Switch to dark" : "Switch to light"} title={light ? "Switch to dark" : "Switch to light"}>
            {light ? <Moon size={17} /> : <Sun size={17} />}
          </button>
          <button className="btn primary" onClick={() => setAdding(true)}><Plus size={16} aria-hidden="true" />Add<span className="wide">repository</span></button>
        </div>
      </header>

      <main>
        {offline && <Notice>The Lorekeep server cannot be reached. Start it with <code>uvicorn app.main:app --port 8001</code>; this page reconnects by itself.</Notice>}
        {health && !health.git && <Notice>Git was not found on this computer. Install Git, then restart Lorekeep.</Notice>}
        {health && !health.ai_available && <Notice>The Claude Agent SDK is not installed, so questions cannot be answered yet. Browsing history still works.</Notice>}
        {repos === null && !offline && <Busy>Loading your repositories</Busy>}

        {repos?.length === 0 && (
          <section className="welcome">
            <span className="tile"><FolderGit2 size={26} aria-hidden="true" /></span>
            <h1>Ask why your code is the way it is</h1>
            <p className="sub">Add a repository. Lorekeep reads its history once, then answers your questions with every claim tied to a commit you can open.</p>
            <div className="panel glass"><AddForm onAdded={(r) => { loadRepos(); go(r.id); }} /></div>
          </section>
        )}

        {repo && <RepoStrip repo={repo} onChanged={loadRepos} />}
        {repo?.status === "ready" && (
          route.tab === "ask"
            ? <AskTab key={repo.id} repo={repo} onOpenCommit={openCommit} />
            : <HistoryTab key={repo.id} repo={repo} onOpenCommit={openCommit} />
        )}
      </main>

      {adding && (
        <Dialog className="modal glass" label="Add a repository" onClose={() => setAdding(false)}>
          <div className="modal-head">
            <h2>Add a repository</h2>
            <button className="icon-btn" onClick={() => setAdding(false)} aria-label="Close"><X size={18} /></button>
          </div>
          <AddForm onAdded={(r) => { setAdding(false); loadRepos(); go(r.id); }} />
        </Dialog>
      )}
      {repo && open && <CommitDrawer key={open.sha} repo={repo} sha={open.sha} startOnChat={open.chat} onOpenCommit={openCommit} onClose={() => setOpen(null)} />}
    </div>
  );
}

function RepoSwitcher({ repos, repo, onPick, onAdd }: { repos: Repo[]; repo: Repo; onPick: (id: number) => void; onAdd: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", close); };
  }, [open]);

  return (
    <div className="switcher" ref={box}>
      <button className="switcher-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <FolderGit2 size={16} aria-hidden="true" /><span>{repo.name}</span><ChevronsUpDown size={14} aria-hidden="true" />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div className="menu glass" role="menu" initial={{ opacity: 0, y: -6, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }} transition={{ duration: 0.16, ease: EASE }}>
            {repos.map((r) => (
              <button key={r.id} role="menuitem" onClick={() => { setOpen(false); onPick(r.id); }}>
                <span className={`dot ${r.status}`} aria-hidden="true" />
                <span className="menu-name">{r.name}</span>
                {r.id === repo.id && <Check size={15} aria-hidden="true" />}
              </button>
            ))}
            <hr />
            <button role="menuitem" onClick={() => { setOpen(false); onAdd(); }}><Plus size={15} aria-hidden="true" /><span className="menu-name">Add a repository</span></button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function AddForm({ onAdded }: { onAdded: (repo: Repo) => void }) {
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
      <div className="field">
        <FolderGit2 size={17} aria-hidden="true" />
        <input id="source" autoFocus spellCheck={false} autoComplete="off" placeholder="https://github.com/owner/repo" value={source} onChange={(e) => setSource(e.target.value)} />
      </div>
      <p className="hint">An https address, or the full path of a Git folder on this computer, such as <code>C:\code\shop</code>. Private repositories work when your own Git can clone them.</p>
      {error && <Notice>{error}</Notice>}
      <button className="btn primary block" type="submit" disabled={!source.trim() || busy}>
        {busy ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}{busy ? "Adding" : "Add repository"}
      </button>
    </form>
  );
}

/** The line under the top bar: what was read and when, with Update and Remove. */
function RepoStrip({ repo, onChanged }: { repo: Repo; onChanged: () => void }) {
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
      <div className="strip">
        <p>
          <span className={`dot ${repo.status}`} aria-hidden="true" />
          {repo.status === "syncing" && "Reading the history. A large repository takes a few minutes."}
          {repo.status === "failed" && "The last attempt to read this repository failed."}
          {repo.status === "ready" && (
            <>
              {count(repo.commit_count, "commit")}
              {repo.pr_count > 0 && ` · ${count(repo.pr_count, "pull request")}`} · updated {day(repo.synced_at)}
            </>
          )}
        </p>
        {repo.web_url && <a className="ghost" href={repo.web_url} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden="true" />GitHub</a>}
        <button className="ghost" onClick={sync} disabled={repo.status === "syncing"}>
          <RefreshCw className={repo.status === "syncing" ? "spin" : ""} size={14} aria-hidden="true" />{repo.status === "syncing" ? "Updating" : "Update"}
        </button>
        <button className="ghost" onClick={remove}><Trash2 size={14} aria-hidden="true" />Remove</button>
      </div>
      {error && <Notice>{error}</Notice>}
      {repo.status === "failed" && <Notice>{repo.error}</Notice>}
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

  const workingId = questions?.find((q) => q.status === "working")?.id ?? null;
  useEffect(() => {
    if (!workingId) return;
    const timer = setInterval(load, 1000);
    return () => clearInterval(timer);
  }, [workingId, load]);

  async function ask(question: string): Promise<Question | null> {
    if (!question.trim() || workingId) return null;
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

  async function stop() {
    if (workingId) await api.stopQuestion(workingId).catch(() => undefined);
    load();
  }

  return { questions, working: workingId !== null, error, ask, remove, stop };
}

type Chat = ReturnType<typeof useQuestions>;

/** The prompt box: a glass field with the send button inside it, which turns into Stop while Claude works. */
function Prompt({ label, placeholder, chat, onAsked, context }: {
  label: string; placeholder: string; chat: Chat; onAsked?: (q: Question) => void; context?: ReactNode;
}) {
  const [text, setText] = useState("");

  async function send() {
    const created = await chat.ask(text);
    if (created) {
      setText("");
      onAsked?.(created);
    }
  }

  return (
    <form className="prompt glass" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <textarea aria-label={label} rows={1} placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
      <div className="prompt-bar">
        {context}
        <span className="prompt-hint">{chat.working ? "Reading the history" : <><kbd>Enter</kbd> to ask</>}</span>
        {chat.working
          ? <button className="send stop" type="button" onClick={chat.stop} aria-label="Stop" title="Stop"><Square size={14} fill="currentColor" /></button>
          : <button className="send" type="submit" disabled={!text.trim()} aria-label="Ask" title="Ask"><ArrowUp size={18} /></button>}
      </div>
      {chat.error && <Notice>{chat.error}</Notice>}
    </form>
  );
}

function AskTab({ repo, onOpenCommit }: { repo: Repo; onOpenCommit: OpenCommit }) {
  const chat = useQuestions(repo.id);
  const { questions, remove } = chat;
  const [currentId, setCurrentId] = useState<number | null>(null);
  const [hot, setHot] = useState<string | null>(null); // the commit under the pointer, lit in the answer and in the evidence
  const current = questions?.find((q) => q.id === currentId) ?? questions?.[0] ?? null;
  const earlier = questions?.filter((q) => q.id !== current?.id) ?? [];
  const ask = (text: string) => chat.ask(text).then((q) => q && setCurrentId(q.id));
  const prompt = (
    <Prompt label="Your question" placeholder="Why do we verify email with a code instead of a link?" chat={chat} onAsked={(q) => setCurrentId(q.id)}
      context={<span className="chip"><GitBranch size={13} aria-hidden="true" />{repo.name}</span>} />
  );

  if (questions === null) return <Busy>Loading your questions</Busy>;
  if (!current) {
    return (
      <section className="hero">
        <h1>Why is the code this way?</h1>
        <p className="sub">Ask anything about {repo.name}. Every answer points to the commits behind it.</p>
        {prompt}
        <ul className="starters">
          {SUGGESTIONS.map(({ icon: Icon, text }, i) => (
            <motion.li key={text} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.08 * i + 0.1, duration: 0.4, ease: EASE }}>
              <button className="glass" onClick={() => ask(text)}><Icon size={17} aria-hidden="true" />{text}</button>
            </motion.li>
          ))}
        </ul>
      </section>
    );
  }

  return (
    <div className="ask">
      <div className="ask-main">
        {prompt}
        <motion.article key={current.id} className="answer panel glass" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EASE }}>
          <h1>{current.question}</h1>
          <p className="meta">
            Asked {day(current.created_at)}
            {current.status === "done" && ` · ${count(current.steps.length, "lookup")} · ${count(current.citations.length, "commit")} cited`}
          </p>
          {current.status === "working" && <Steps steps={current.steps} />}
          {current.status === "failed" && <Notice>This question could not be answered. {current.answer}</Notice>}
          {current.status === "done" && current.answer && <Prose answer={current.answer} citations={current.citations} hot={hot} setHot={setHot} onOpenCommit={onOpenCommit} />}
        </motion.article>
      </div>

      <aside className="rail">
        {current.status === "done" && current.citations.length > 0 && (
          <section className="panel glass">
            <h2><GitCommitHorizontal size={16} aria-hidden="true" />Evidence</h2>
            <Evidence citations={current.citations} hot={hot} setHot={setHot} onOpenCommit={onOpenCommit} />
          </section>
        )}
        {earlier.length > 0 && (
          <section className="panel glass">
            <h2><History size={16} aria-hidden="true" />Earlier questions</h2>
            <ul className="earlier">
              {earlier.map((q) => (
                <li key={q.id}>
                  <button className="earlier-main" onClick={() => { setCurrentId(q.id); window.scrollTo({ top: 0, behavior: "smooth" }); }}>
                    <span>{q.question}</span>
                    <small>{q.status === "working" ? "Investigating" : q.status === "failed" ? "No answer" : `${count(q.citations.length, "commit")} cited`} · {day(q.created_at)}</small>
                  </button>
                  <button className="icon-btn small" aria-label={`Remove the question: ${q.question}`} title="Remove" onClick={() => remove(q.id)}><Trash2 size={14} /></button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </aside>
    </div>
  );
}

/** What Claude has looked at so far: finished lookups ticked, the current one spinning. */
function Steps({ steps }: { steps: string[] }) {
  const shown = steps.slice(-6);
  const offset = steps.length - shown.length;
  return (
    <ol className="steps" aria-label="What Claude is reading">
      <AnimatePresence initial={false}>
        {shown.map((step, i) => (
          <motion.li key={offset + i} layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }}>
            {i === shown.length - 1 ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <Check size={15} aria-hidden="true" />}
            {step}
          </motion.li>
        ))}
      </AnimatePresence>
      {steps.length === 0 && <li><LoaderCircle className="spin" size={15} aria-hidden="true" />Starting the investigation</li>}
    </ol>
  );
}

/** The cited commits in the order they were made, with the time that passed between them. */
function Evidence({ citations, hot, setHot, onOpenCommit }: { citations: Citation[]; onOpenCommit: OpenCommit } & Hot) {
  const byDate = [...citations].sort((a, b) => toDate(a.date).getTime() - toDate(b.date).getTime());
  return (
    <ol className="evidence">
      {byDate.map((c, i) => (
        <li key={c.sha}>
          {i > 0 && <span className="gap">{gap(byDate[i - 1].date, c.date)}</span>}
          <button className={hot === c.sha ? "hot" : ""} onClick={() => onOpenCommit(c.sha)}
            onMouseEnter={() => setHot(c.sha)} onMouseLeave={() => setHot(null)} onFocus={() => setHot(c.sha)} onBlur={() => setHot(null)}>
            <span className="evidence-top"><code>{c.sha.slice(0, 7)}</code><time dateTime={c.date}>{day(c.date)}</time></span>
            <span className="evidence-subject">{c.subject}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

/** An answer: paragraphs, lists, bold, code, and commit ids turned into chips that open the commit. */
function Prose({ answer, citations, hot, setHot, onOpenCommit }: { answer: string; citations: Citation[]; onOpenCommit: OpenCommit } & Hot) {
  const known = new Map(citations.map((c) => [c.cited_as, c]));
  const inline = (text: string): ReactNode[] =>
    text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[0-9a-f]{7,40}\])/g).map((part, i) => {
      if (part.startsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
      if (part.startsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
      const cite = /^\[([0-9a-f]{7,40})\]$/.exec(part);
      if (!cite) return part;
      const commit = known.get(cite[1]);
      if (!commit) return <span key={i} className="cite unknown" title="This id does not match a commit in the repository">{cite[1].slice(0, 7)} not found</span>;
      return (
        <button key={i} className={`cite ${hot === commit.sha ? "hot" : ""}`} title={commit.subject} onClick={() => onOpenCommit(commit.sha)}
          onMouseEnter={() => setHot(commit.sha)} onMouseLeave={() => setHot(null)} onFocus={() => setHot(commit.sha)} onBlur={() => setHot(null)}>
          <GitCommitHorizontal size={12} aria-hidden="true" />{cite[1].slice(0, 7)}
        </button>
      );
    });

  return (
    <div className="prose">
      {blocksOf(answer).map((block, i) =>
        block.kind === "pre" ? <pre key={i} className="code" tabIndex={0}>{block.text}</pre>
          : <p key={i} className={block.kind}>{inline(block.text)}</p>)}
    </div>
  );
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
      <div className="history-head">
        <h1>History</h1>
        <p className="meta" aria-live="polite">
          {commits && (cut
            ? `${filtered ? "First" : "Newest"} ${HISTORY_LIMIT} shown. Search to narrow.`
            : filtered ? `${count(commits.length, "commit")} of ${repo.commit_count.toLocaleString()}` : count(commits.length, "commit"))}
        </p>
      </div>
      <div className="filters">
        <div className="field glass"><Search size={16} aria-hidden="true" /><input type="search" aria-label="Search commit messages" placeholder="Search commit messages" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="field glass"><Filter size={16} aria-hidden="true" /><input type="search" aria-label="Filter by file path" placeholder="File path contains" spellCheck={false} value={path} onChange={(e) => setPath(e.target.value)} /></div>
      </div>
      {failed && <Notice>The commits could not be loaded. Check that the Lorekeep server is running.</Notice>}
      {commits === null && !failed && <Busy>Loading commits</Busy>}
      {commits?.length === 0 && <p className="empty">No commit matches. Try fewer words, or part of a file name.</p>}
      {commits && commits.length > 0 && (
        <ul className="commits panel glass">
          {commits.map((c, i) => {
            const newMonth = !filtered && (i === 0 || month(commits[i - 1].date) !== month(c.date));
            return (
              <li key={c.sha} style={{ "--i": Math.min(i, 14) } as CSSProperties}>
                {newMonth && <h2>{month(c.date)}</h2>}
                <div className="commit">
                  <button className="commit-main" onClick={() => onOpenCommit(c.sha)}>
                    <Avatar name={c.author} />
                    <span className="commit-text">
                      <span className="commit-subject">{c.subject}</span>
                      <span className="commit-meta">
                        <code>{c.sha.slice(0, 7)}</code>{c.author}
                        {c.branch && <span className="badge"><GitBranch size={12} aria-hidden="true" />{c.branch}</span>}
                      </span>
                    </span>
                    <time dateTime={c.date}>{filtered ? day(c.date) : dayShort(c.date)}</time>
                  </button>
                  <button className="ghost" aria-label={`Chat about the commit: ${c.subject}`} onClick={() => onOpenCommit(c.sha, true)}><MessageSquare size={14} aria-hidden="true" />Chat</button>
                </div>
              </li>
            );
          })}
        </ul>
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
  const asked = chat.questions?.length ?? 0;

  useEffect(() => {
    api.commit(repo.id, sha).then(setCommit).catch((err) => setError((err as Error).message));
  }, [repo.id, sha]);

  return (
    <Dialog className="drawer glass" label="Commit details" onClose={onClose}>
      <div className="drawer-head">
        <span className="chip"><GitCommitHorizontal size={13} aria-hidden="true" /><code>{sha.slice(0, 10)}</code></span>
        {repo.web_url && <a className="ghost" href={`${repo.web_url}/commit/${sha}`} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden="true" />GitHub</a>}
        <button className="icon-btn" autoFocus onClick={onClose} aria-label="Close"><X size={18} /></button>
      </div>
      {error && <Notice>This commit could not be loaded. {error}</Notice>}
      {!commit && !error && <Busy>Loading the commit</Busy>}
      {commit && (
        <>
          <h2 className="drawer-title">{commit.subject}</h2>
          <p className="byline">
            <Avatar name={commit.author} />{commit.author} · {day(commit.date)}
            {commit.branch && <span className="badge"><GitBranch size={12} aria-hidden="true" />only on {commit.branch}</span>}
          </p>
          <div className="seg" role="tablist">
            {(["changes", "chat"] as const).map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
                {tab === t && <motion.span className="seg-pill" layoutId="drawer-seg" transition={SPRING} />}
                {t === "changes" ? <FileCode size={15} aria-hidden="true" /> : <MessageSquare size={15} aria-hidden="true" />}
                <span>{t === "changes" ? "Changes" : asked ? `Chat (${asked})` : "Chat"}</span>
              </button>
            ))}
          </div>
          {tab === "chat" && <CommitChat chat={chat} onOpenCommit={onOpenCommit} />}
          {tab === "changes" && (
            <>
              {commit.body && <p className="commit-body">{commit.body}</p>}
              <h3>{count(commit.files.length, "file")} changed</h3>
              <ul className="files">
                {commit.files.map((f) => (
                  <li key={f.path}><FileCode size={14} aria-hidden="true" /><code>{f.path}</code><span className="plus">+{f.added}</span><span className="minus">−{f.deleted}</span></li>
                ))}
              </ul>
              <pre className="code diff" tabIndex={0} aria-label="Diff">
                {commit.diff.split("\n").map((line, i) => (
                  <span key={i} className={/^\+(?!\+\+ )/.test(line) ? "plus" : /^-(?!-- )/.test(line) ? "minus" : /^(@@|diff )/.test(line) ? "hunk" : ""}>{line + "\n"}</span>
                ))}
              </pre>
            </>
          )}
        </>
      )}
    </Dialog>
  );
}

/** The saved conversation about one commit: every earlier question and answer, and a box to ask the next. */
function CommitChat({ chat, onOpenCommit }: { chat: Chat; onOpenCommit: OpenCommit }) {
  const { questions, ask, remove } = chat;
  const end = useRef<HTMLDivElement>(null);

  // Bring a newly asked question into view. An arriving answer does not scroll, so it is read from its start.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [questions?.length]);

  return (
    <div className="chat">
      {questions === null && <Busy>Loading the conversation</Busy>}
      {questions?.length === 0 && (
        <ul className="starters column">
          {COMMIT_SUGGESTIONS.map((s) => <li key={s}><button className="glass" onClick={() => ask(s)}><MessageSquare size={16} aria-hidden="true" />{s}</button></li>)}
        </ul>
      )}
      {questions?.map((q) => (
        <article key={q.id} className="turn">
          <div className="bubble-row">
            {q.status !== "working" && <button className="icon-btn small" aria-label={`Remove the question: ${q.question}`} title="Remove" onClick={() => remove(q.id)}><Trash2 size={14} /></button>}
            <p className="bubble">{q.question}</p>
          </div>
          {q.status === "working" && <Steps steps={q.steps.slice(-1)} />}
          {q.status === "failed" && <Notice>This question could not be answered. {q.answer}</Notice>}
          {q.status === "done" && q.answer && <Prose answer={q.answer} citations={q.citations} hot={null} setHot={() => undefined} onOpenCommit={onOpenCommit} />}
        </article>
      ))}
      <div className="chat-foot">
        <div ref={end} />
        <Prompt label="Ask about this commit" placeholder="What would break if this were reverted?" chat={chat} />
      </div>
    </div>
  );
}
