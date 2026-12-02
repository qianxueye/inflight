import { appendFileSync } from "node:fs";
import { CI_WORKFLOW_FILE } from "../src/lib/pipeline.ts";
import { credentialsFromEnv, errorDetail } from "./auth.ts";

const API = "https://api.github.com";
const PER_PAGE = 100;
/** Gateway errors GitHub gives now and then and not again a moment later; plain configuration, a short bounded ladder. */
const BUSY = new Set([502, 503, 504]);
const BUSY_RETRY_MS = [1_000, 3_000];
/** The smallest page a listing falls back to when GitHub fails larger ones (100, then 50, then 25). */
const MIN_PAGE = 25;

/** A GitHub call that has not answered in this long has hung; without a limit it stalls the whole refresh for minutes. */
const REQUEST_TIMEOUT_MS = 30_000;

/** One JSON line per call (rate-limit resource, GraphQL cost) when INFLIGHT_API_LOG names a file, to measure API use. */
const API_LOG = process.env.INFLIGHT_API_LOG;
export function meter(entry: Record<string, unknown>): void {
  if (API_LOG) appendFileSync(API_LOG, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
}

const credentials = credentialsFromEnv(meter);

/** The account a REST path belongs to: `repos/{owner}/…`, `users/{owner}/…` or `orgs/{owner}/…`. */
export function ownerOf(path: string): string {
  const owner = /^(?:repos|users|orgs)\/([^/?]+)/.exec(path.replace(`${API}/`, ""))?.[1];
  if (!owner) throw new Error(`no owner in GitHub path ${path.split("?")[0]}`);
  return owner;
}

/** A response GitHub answered with an error status. */
export class GitHubError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** A call with the token of `owner`, the account the request reads; an App token GitHub refuses is renewed once. */
async function request(url: string, owner: string, init: { method?: string; body?: string } = {}): Promise<Response> {
  const path = url.replace(API, "").split("?")[0];
  const target = url.startsWith("http") ? url : `${API}/${url}`;
  // A Link URL comes from the response; the token goes to GitHub's API only.
  if (new URL(target).origin !== API) throw new Error(`GitHub link to ${new URL(target).origin} refused: only ${API} gets the token`);
  let busyRetries = 0;
  for (let attempt = 0; ; attempt++) {
    const token = await credentials.token(owner);
    const res = await fetch(target, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
    });
    meter({ resource: res.headers.get("x-ratelimit-resource"), status: res.status, path, owner });
    if (res.status === 401 && credentials.app && attempt === 0) {
      credentials.renew(owner, token);
      continue;
    }
    if (BUSY.has(res.status) && busyRetries < BUSY_RETRY_MS.length) {
      await res.body?.cancel();
      await new Promise((r) => setTimeout(r, BUSY_RETRY_MS[busyRetries++]));
      continue;
    }
    if (!res.ok) throw new GitHubError(res.status, `GitHub ${res.status} for ${url}: ${errorDetail(await res.text(), 300)}`);
    return res;
  }
}

export async function getJson<T>(path: string): Promise<T> {
  return (await (await request(path, ownerOf(path))).json()) as T;
}

/** Every page of a list endpoint, following the Link header; later pages may name the repository by id, so the owner is fixed first. */
export async function allPages<T>(path: string, pick: (page: unknown) => T[], size = PER_PAGE): Promise<T[]> {
  const owner = ownerOf(path);
  const out: T[] = [];
  let next: string | null = `${path}${path.includes("?") ? "&" : "?"}per_page=${size}`;
  try {
    while (next) {
      const res: Response = await request(next, owner);
      out.push(...pick(await res.json()));
      next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get("link") ?? "")?.[1] ?? null;
    }
  } catch (e) {
    // GitHub fails some large pages every time (a long run's jobs at 100 a page) yet serves smaller ones: start over smaller.
    if (e instanceof GitHubError && e.status >= 500 && size / 2 >= MIN_PAGE) return allPages(path, pick, size / 2);
    throw e;
  }
  return out;
}

/** A GraphQL error GitHub returned beside data: what failed and where, never the query or a token. */
export interface GqlError {
  type: string;
  path: string;
}

/** One GraphQL request for one owner; data that arrives with errors is kept and the errors returned beside it. */
async function graphql<T>(owner: string, query: string, variables: Record<string, unknown> = {}): Promise<{ data: T; errors: GqlError[] }> {
  const res = await request("graphql", owner, { method: "POST", body: JSON.stringify({ query, variables }) });
  const body = (await res.json()) as { data?: (T & { rateLimit?: { cost: number } }) | null; errors?: Array<{ type?: string; path?: Array<string | number> }> };
  if (body.data?.rateLimit) meter({ resource: "graphql-cost", cost: body.data.rateLimit.cost, owner });
  const errors = (body.errors ?? []).map((e) => ({ type: e.type ?? "ERROR", path: (e.path ?? []).join(".") }));
  for (const e of errors) console.error(`[inflight] GitHub GraphQL error type=${e.type} path=${e.path || "-"} owner=${owner}`);
  if (!body.data) throw new Error(`GitHub GraphQL for ${owner}: ${errors.map((e) => e.type).join(", ") || "no data"}`);
  return { data: body.data, errors };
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
  /** owner/name, set by the reader: one list holds runs of every repository. */
  repo: string;
  /** The workflow file, such as ".github/workflows/ci.yml". */
  path: string;
  /** The workflow's name. */
  name?: string;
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

/** Whether jobs belong to the run's current attempt: a rerun keeps the run id, and an older attempt's jobs started before it. */
export const ofCurrentAttempt = (jobs: GhJob[], run: GhRun): boolean =>
  jobs.every((j) => !j.started_at || Date.parse(j.started_at) >= Date.parse(run.run_started_at));

export async function listCiRuns(repo: string, since: string, extra = ""): Promise<GhRun[]> {
  const runs = await allPages(`repos/${repo}/actions/workflows/${CI_WORKFLOW_FILE}/runs?created=>=${since}${extra}`, (p) => (p as { workflow_runs: GhRun[] }).workflow_runs);
  return runs.map((r) => ({ ...r, repo }));
}

/** One page of a repository's pull-request runs since `since`, every workflow. */
export async function listPrRuns(repo: string, since: string): Promise<GhRun[]> {
  const page = await getJson<{ workflow_runs: GhRun[] }>(`repos/${repo}/actions/runs?event=pull_request&created=>=${since}&per_page=${PER_PAGE}`);
  return page.workflow_runs.map((r) => ({ ...r, repo }));
}

export async function listJobs(repo: string, runId: number): Promise<GhJob[]> {
  return allPages(`repos/${repo}/actions/runs/${runId}/jobs`, (p) => (p as { jobs: GhJob[] }).jobs);
}

export interface GqlPr {
  number: number;
  updatedAt: string;
  repository: { nameWithOwner: string; defaultBranchRef: { name: string } | null };
  title: string;
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  isDraft: boolean;
  createdAt: string;
  mergedAt: string | null;
  headRefName: string;
  /** Absent in state saved before it was read. */
  headRefOid?: string;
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
  number title url state isDraft createdAt mergedAt headRefName headRefOid baseRefName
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

const SEARCH_PAGE = 50;

/** Every PR a search of one owner finds, all pages, with the fields the board reads; the search's own count is metered too. */
export async function searchPrs(owner: string, query: string): Promise<{ prs: GqlPr[]; errors: GqlError[] }> {
  const out: GqlPr[] = [];
  const errors: GqlError[] = [];
  let after: string | null = null;
  do {
    const q = `query($q: String!, $after: String) {
      rateLimit { cost }
      search(type: ISSUE, query: $q, first: ${SEARCH_PAGE}, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { ... on PullRequest { ${PR_FIELDS} updatedAt repository { nameWithOwner defaultBranchRef { name } } } }
      }
    }`;
    type Page = { search: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Array<GqlPr | Record<string, never> | null> } | null };
    const res: { data: Page; errors: GqlError[] } = await graphql(owner, q, { q: query, after });
    errors.push(...res.errors);
    const search = res.data.search;
    if (!search) throw new Error(`GitHub GraphQL search for ${owner} returned no results: ${res.errors.map((e) => e.type).join(", ")}`);
    meter({ resource: "search-query", query, results: search.nodes.length, owner });
    out.push(...search.nodes.filter((n): n is GqlPr => n !== null && "number" in n));
    after = search.pageInfo.hasNextPage ? search.pageInfo.endCursor : null;
  } while (after);
  return { prs: out, errors };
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
    ? await request(`repos/${repo}/hooks/${existing.id}`, ownerOf(`repos/${repo}`), { method: "PATCH", body })
    : await request(`repos/${repo}/hooks`, ownerOf(`repos/${repo}`), { method: "POST", body: JSON.stringify({ name: "web", ...JSON.parse(body) }) });
  return ((await res.json()) as { id: number }).id;
}
