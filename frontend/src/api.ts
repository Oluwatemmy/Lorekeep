export interface Repo {
  id: number;
  name: string;
  source: string;
  web_url: string | null;
  status: "syncing" | "ready" | "failed";
  error: string | null;
  commit_count: number;
  pr_count: number;
  synced_at: string | null;
}

export interface CommitSummary {
  sha: string;
  author: string;
  date: string;
  subject: string;
  /** Set when the commit is only on that branch, not on main. */
  branch?: string | null;
}

export interface CommitDetail extends CommitSummary {
  body: string;
  files: { path: string; added: number; deleted: number }[];
  diff: string;
}

export interface Question {
  id: number;
  repo_id: number;
  commit_sha: string | null;
  question: string;
  status: "working" | "done" | "failed";
  steps: string[];
  answer: string | null;
  citations: (CommitSummary & { cited_as: string })[];
  created_at: string;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const body = await response.json();
      if (typeof body.detail === "string") message = body.detail;
    } catch {
      /* keep the generic message */
    }
    throw new Error(message);
  }
  return response.status === 204 ? (undefined as T) : response.json();
}

const post = (body?: unknown): RequestInit => ({ method: "POST", body: body ? JSON.stringify(body) : undefined });

export const api = {
  health: () => request<{ ok: boolean; ai_available: boolean; git: boolean }>("/api/health"),
  repos: () => request<Repo[]>("/api/repos"),
  addRepo: (source: string) => request<Repo>("/api/repos", post({ source })),
  syncRepo: (id: number) => request<Repo>(`/api/repos/${id}/sync`, post()),
  removeRepo: (id: number) => request<void>(`/api/repos/${id}`, { method: "DELETE" }),
  commits: (id: number, q: string, path: string, limit: number) =>
    request<CommitSummary[]>(`/api/repos/${id}/commits?q=${encodeURIComponent(q)}&path=${encodeURIComponent(path)}&limit=${limit}`),
  commit: (id: number, sha: string) => request<CommitDetail>(`/api/repos/${id}/commits/${sha}`),
  /** With `commit`, the conversation about that commit (oldest first) instead of the repository's questions. */
  questions: (id: number, commit?: string) => request<Question[]>(`/api/repos/${id}/questions${commit ? `?commit=${commit}` : ""}`),
  ask: (id: number, question: string, commit?: string) => request<Question>(`/api/repos/${id}/questions`, post({ question, commit })),
  question: (id: number) => request<Question>(`/api/questions/${id}`),
  stopQuestion: (id: number) => request<Question>(`/api/questions/${id}/stop`, post()),
  removeQuestion: (id: number) => request<void>(`/api/questions/${id}`, { method: "DELETE" }),
};
