# Lorekeep

**Ask why your code is the way it is.**

Lorekeep reads a Git repository's history, lets Claude investigate it with read-only tools, and answers in plain language. Every claim is tied to the commit it rests on, and you can open that commit and its diff in one click. If the history does not say why, the answer says so.

It runs on your own computer: a small Python server, a SQLite file and a web page.

![An answer in Lorekeep: the question, the answer with commit ids as chips, and the cited commits listed in date order beside it](docs/ask.png)

## Contents

- [What it does](#what-it-does)
- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Using it](#using-it)
- [Configuration](#configuration)
- [Privacy and security](#privacy-and-security)
- [HTTP API](#http-api)
- [Development](#development)
- [Project layout](#project-layout)
- [Limits](#limits)
- [License](#license)

## What it does

- **Answers questions about a repository's history.** "Why do we verify email with a code instead of a link?" "What changed in the last few releases?" Claude searches commits, reads diffs and follows files back through time before it answers.
- **Shows its evidence.** Commit ids in an answer are checked against the stored history. Real ones become links, and the cited commits are listed beside the answer in date order with the time between them. Ids that match nothing are marked as not found.
- **Lets you talk about one commit.** Open any commit and ask what it does, ask for a review, or ask how it could have been built another way. The conversation is saved with the commit and later questions remember the earlier ones.
- **Lets you browse the history yourself.** Search commit messages, filter by file path, and read any commit's message, changed files and diff.
- **Reads more than the main branch.** Commits that exist only on another branch are stored and marked, and answers say when they rely on one. With the GitHub CLI installed, issues and the comments on issues and pull requests are stored too.
- **Works on phones, dark or light.** The page folds down to a phone screen. It is dark by default, with a light version one click away in the top bar.

![The History tab: commits grouped by month, each with its author, id and date](docs/history.png)

## How it works

```
 Browser  ──/api──>  FastAPI server  ──>  SQLite (commits, full-text index, questions)
    ^                     │           ──>  a clone of the repository, with no files checked out
    └── polls while ──────┘
        work is running   └── background threads: sync a repository, answer a question
```

1. **Sync.** The repository is cloned without checking out any files. Every commit on the main branch is stored in SQLite with a full-text index over its message and changed file names. Later syncs read only the new commits. If the GitHub CLI (`gh`) is installed and logged in, pull request titles and descriptions are stored too.
2. **Ask.** The question goes to Claude through the Claude Agent SDK, together with ten read-only tools: search commits, show a commit and its diff, trace a file's history, list files, read a file now or at a past commit, search the code, see who last changed given lines, search pull requests, search issues and comments, and read one discussion in full. Claude has no other tools: it cannot run commands, write files or reach the network.
3. **Cite.** When the answer arrives, each commit id in it is looked up. The matches are stored with the answer and shown as the evidence thread.

## Requirements

| Need | Version | Why |
| --- | --- | --- |
| Python | 3.10 or newer | the server |
| Node.js | 20 or newer | building the web page |
| Git | any recent version | reading repositories |
| A Claude login | `claude setup-token`, or being logged in to Claude Code | answering questions |
| GitHub CLI (`gh`) | optional | storing pull request titles and descriptions |

Browsing history works without a Claude login. Only asking questions needs one.

## Quick start

Build the web page once:

```
cd frontend
npm install
npm run build
```

Then start the server.

Windows:

```
cd backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --port 8001
```

macOS and Linux:

```
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --port 8001
```

Open <http://localhost:8001>.

> **Billing.** If `ANTHROPIC_API_KEY` is set in the server's environment, questions are billed to that API key. Unset it to use your Claude subscription instead.

## Using it

1. **Add a repository.** Choose **Add repository** in the top bar and give an `https://` address, or the full path of a Git folder on this computer. Private repositories work when your own Git can clone them. The first sync of a large repository takes a few minutes.
2. **Ask.** Type a question on the Ask tab. While Claude investigates, the page lists what it is reading. One investigation runs at a time. **Stop** ends it early, and one that takes longer than ten minutes is stopped for you.
3. **Check the answer.** Click a commit id in the answer, or its entry in the Evidence panel, to open that commit.
4. **Talk about a commit.** On the History tab, choose **Chat** on a commit, or open a commit and switch to its Chat tab.
5. **Update.** Choose **Update** on a repository to fetch new commits.

The address bar keeps the open repository and tab (`#/2/history`), so a refresh or a bookmark returns to the same place.

## Configuration

These are environment variables read when the server starts. None is required.

| Variable | Default | What it does |
| --- | --- | --- |
| `LOREKEEP_DATA` | `backend/data` | Folder for the database and the repository clones. |
| `LOREKEEP_MODEL` | your Claude login's default | The Claude model that answers questions. |
| `LOREKEEP_MAX_USD` | no limit | The most one question may cost, in US dollars, for example `0.50`. The investigation stops when it is reached. |

## Privacy and security

- **What stays on your computer.** The clones, the commit index, your questions and the answers all live under the data folder. Removing a repository in Lorekeep deletes its clone and its questions. Your original repository is never modified.
- **What is sent to Claude.** Asking a question sends the question, and whichever commit messages, diffs and file contents Claude chooses to read, to Anthropic under your Claude login. Check that this is acceptable before adding a company repository.
- **The server is for this computer only.** There is no login. It answers only requests addressed to `localhost` or `127.0.0.1`, which stops other websites from reaching it through your browser. Do not expose it to a network.
- **The investigation is isolated.** Claude gets the ten repository tools and nothing else: none of your own Claude Code settings, instructions, plugins or connectors are loaded. Text inside commits and files is treated as data, never as instructions.
- **Git is called safely.** Every Git command is a fixed argument list, never a shell string. Repository addresses, file paths and commit ids are validated before use.

## HTTP API

The web page uses this API, and you can too. All paths are under `http://localhost:8001`.

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/health` | Whether Git and the Claude Agent SDK are available. |
| `GET` | `/api/repos` | List repositories. |
| `POST` | `/api/repos` | Add a repository: `{"source": "https://… or a folder path"}`. Starts a sync. |
| `GET` | `/api/repos/{id}` | One repository and its sync status. |
| `POST` | `/api/repos/{id}/sync` | Fetch new commits. |
| `DELETE` | `/api/repos/{id}` | Remove a repository, its clone and its questions. |
| `GET` | `/api/repos/{id}/commits` | Search commits. Query: `q`, `path`, `limit` (up to 1000). |
| `GET` | `/api/repos/{id}/commits/{sha}` | One commit with its files and diff. |
| `GET` | `/api/repos/{id}/questions` | The repository's questions, newest first. With `?commit={sha}`, the conversation about that commit, oldest first. |
| `POST` | `/api/repos/{id}/questions` | Ask: `{"question": "…"}`. Add `"commit": "{sha}"` to ask within a commit's conversation. |
| `GET` | `/api/questions/{id}` | One question with its status, steps, answer and citations. |
| `POST` | `/api/questions/{id}/stop` | Stop a running investigation. |
| `DELETE` | `/api/questions/{id}` | Delete a question. |

Syncing and answering run in the background. Poll the repository or the question until its `status` leaves `syncing` or `working`.

## Development

```
cd backend
pip install -r requirements-dev.txt
pytest                                      # builds a small real Git repository; makes no AI calls
uvicorn app.main:app --reload --port 8001   # API with reload
```

```
cd frontend
npm run dev        # the page on http://localhost:5173, sending /api to port 8001
npm test           # unit tests for dates, routes and answer parsing
npm run build      # type-check, then build into frontend/dist
```

## Project layout

```
backend/
  app/
    main.py        HTTP API, and serving the built web page
    db.py          SQLite storage and commit search
    gitrepo.py     read-only Git commands and input checks
    ingest.py      clone, update, store commits and pull requests
    tools.py       the ten tools Claude investigates with
    agent.py       the question-answering agent and citation checking
  tests/           one test file that runs the whole engine against a real repository
frontend/
  src/
    App.tsx        the whole interface
    api.ts         typed calls to the HTTP API
    styles.css     the design: tokens, layout, light and dark themes
```

## Limits

- An answer is only as good as the history. With short commit messages, more of the answer is inferred from code changes, and the answer says which parts are inference.
- A citation proves the commit exists. It does not prove the commit says what the answer claims, so open the commit when it matters.
- Other branches are read from the remote Lorekeep cloned. A branch that exists only on your own computer is seen only when you add that folder as the repository.
- Issues, comments and pull requests need the [GitHub CLI](https://cli.github.com/), logged in, and a GitHub repository. They are fetched again in full on every update.
- A review or a "how else could this be built" answer is Claude's opinion of the diff. Nothing is run or tested.
- The history is read as a stream, so memory stays flat, but the first sync of a very large repository (hundreds of thousands of commits) can take many minutes and has not been measured.

## License

[MIT](LICENSE).
