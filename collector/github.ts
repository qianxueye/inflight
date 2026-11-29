import { execFileSync } from "node:child_process";

const API = "https://api.github.com";
const PER_PAGE = 100;

/** The gh CLI's own login, read once: one credential for the Mac and the server, nothing extra to configure. */
let cachedToken: string | null = null;
function token(): string {
  cachedToken ??= process.env.GITHUB_TOKEN ?? execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
  return cachedToken;
}

/** A GitHub call that has not answered in this long has hung; without a limit it stalls the whole refresh for minutes. */
const REQUEST_TIMEOUT_MS = 30_000;

async function request(url: string, init: { method?: string; body?: string } = {}): Promise<Response> {
  const res = await fetch(url.startsWith("http") ? url : `${API}/${url}`, {
    ...init,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { authorization: `Bearer ${token()}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
  });
  if (!res.ok) throw new Error(`GitHub ${res.status} for ${url}: ${(await res.text()).slice(0, 300)}`);
  return res;
}

export async function getJson<T>(path: string): Promise<T> {
  return (await (await request(path)).json()) as T;
}

/** Every page of a list endpoint, following the Link header. */
async function allPages<T>(path: string, pick: (page: unknown) => T[]): Promise<T[]> {
  const out: T[] = [];
  let next: string | null = `${path}${path.includes("?") ? "&" : "?"}per_page=${PER_PAGE}`;
  while (next) {
    const res: Response = await request(next);
    out.push(...pick(await res.json()));
    next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get("link") ?? "")?.[1] ?? null;
  }
  return out;
}

async function graphql<T>(query: string): Promise<T> {
  const res = await request("graphql", { method: "POST", body: JSON.stringify({ query }) });
  const body = (await res.json()) as { data: T; errors?: unknown };
  if (body.errors) throw new Error(`GitHub GraphQL: ${JSON.stringify(body.errors).slice(0, 300)}`);
  return body.data;
}

export async function pool<I, O>(items: I[], size: number, fn: (item: I) => Promise<O>): Promise<O[]> {
  const out: O[] = new Array(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

export interface GhRun {
  id: number;
  event: string;
  head_branch: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
  created_at: string;
  run_started_at: string;
  updated_at: string;
  html_url: string;
  run_attempt: number;
}

export interface GhJob {
  name: string;
  html_url: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
}

export async function listCiRuns(repo: string, since: string, extra = ""): Promise<GhRun[]> {
  return allPages(`repos/${repo}/actions/workflows/ci.yml/runs?created=>=${since}${extra}`, (p) => (p as { workflow_runs: GhRun[] }).workflow_runs);
}

export async function listJobs(repo: string, runId: number): Promise<GhJob[]> {
  return allPages(`repos/${repo}/actions/runs/${runId}/jobs`, (p) => (p as { jobs: GhJob[] }).jobs);
}

export interface GqlPr {
  number: number;
  title: string;
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  isDraft: boolean;
  createdAt: string;
  mergedAt: string | null;
  headRefName: string;
  baseRefName: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  mergeStateStatus: string;
  mergeCommit: { oid: string } | null;
  statusCheckRollup: { state: string } | null;
  mergeQueueEntry: { position: number; state: string; estimatedTimeToMerge: number | null } | null;
  reviewThreads: { nodes: Array<{ isResolved: boolean; isOutdated: boolean }> };
  timelineItems: {
    nodes: Array<{ __typename: string; createdAt: string; reason?: string }>;
  };
}

const PR_FIELDS = `
  number title url state isDraft createdAt mergedAt headRefName baseRefName
  additions deletions changedFiles mergeStateStatus
  mergeCommit { oid }
  statusCheckRollup { state }
  mergeQueueEntry { position state estimatedTimeToMerge }
  reviewThreads(first: 100) { nodes { isResolved isOutdated } }
  timelineItems(last: 60, itemTypes: [ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT, MERGED_EVENT]) {
    nodes {
      __typename
      ... on AddedToMergeQueueEvent { createdAt }
      ... on RemovedFromMergeQueueEvent { createdAt reason }
      ... on MergedEvent { createdAt }
    }
  }`;

export async function fetchPrs(repo: string, numbers: number[]): Promise<GqlPr[]> {
  const [owner, name] = repo.split("/");
  const chunks: number[][] = [];
  for (let i = 0; i < numbers.length; i += 10) chunks.push(numbers.slice(i, i + 10));
  const results = await pool(chunks, 3, async (chunk) => {
    const body = chunk.map((n) => `pr${n}: pullRequest(number: ${n}) { ${PR_FIELDS} }`).join("\n");
    const query = `query { repository(owner: "${owner}", name: "${name}") { ${body} } }`;
    const res = await graphql<{ repository: Record<string, GqlPr> }>(query);
    return Object.values(res.repository);
  });
  return results.flat();
}

export async function listPrNumbers(repo: string, sinceDate: string): Promise<number[]> {
  const [touched, open] = await Promise.all([
    allPages(`search/issues?q=${encodeURIComponent(`repo:${repo} is:pr updated:>=${sinceDate}`)}`, (p) => (p as { items: Array<{ number: number }> }).items),
    allPages(`repos/${repo}/pulls?state=open`, (p) => p as Array<{ number: number }>),
  ]);
  return [...new Set([...touched, ...open].map((x) => x.number))].sort((a, b) => b - a);
}

/** Every event the board reads: PRs and the queue, review threads, CI runs and their jobs, and deploys. */
export const WEBHOOK_EVENTS = [
  "pull_request",
  "pull_request_review",
  "pull_request_review_thread",
  "merge_group",
  "workflow_run",
  "workflow_job",
  "check_suite",
  "deployment_status",
  "push",
];
const WEBHOOK_MARKER = "/api/github";

/** Create the board's webhook on the repo, or move the existing one to `url`; returns its id. */
export async function ensureWebhook(repo: string, url: string, secret: string): Promise<number> {
  const hooks = await getJson<Array<{ id: number; config: { url?: string } }>>(`repos/${repo}/hooks`);
  const existing = hooks.find((h) => h.config.url?.endsWith(WEBHOOK_MARKER) && h.config.url.includes("trycloudflare.com"));
  const body = JSON.stringify({ active: true, events: WEBHOOK_EVENTS, config: { url, content_type: "json", secret, insecure_ssl: "0" } });
  const res = existing
    ? await request(`repos/${repo}/hooks/${existing.id}`, { method: "PATCH", body })
    : await request(`repos/${repo}/hooks`, { method: "POST", body: JSON.stringify({ name: "web", ...JSON.parse(body) }) });
  return ((await res.json()) as { id: number }).id;
}
