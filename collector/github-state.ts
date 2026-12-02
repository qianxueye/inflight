import type { PrKey, StageMedians, TextRef, WorkflowJob } from "../src/model.ts";
import { textRef } from "../src/lib/i18n.ts";
import { deployWindow, type GithubData, quantile } from "./assemble.ts";
import { type GhJob, type GhRun, type GqlPr, listCiRuns, listJobs, listPrRuns, pool, searchPrs } from "./github.ts";
import type { Progress } from "./refresh-progress.ts";
import { collectReleases, type CommitCache } from "./releases.ts";
import { TRAIN_REPO, CI_WORKFLOW_FILE, historyKey, isTrainRepo, pipelineOf, prKey, repoId, WATCHED_OWNERS } from "../src/lib/pipeline.ts";
import { fetchWorkflow } from "./workflow.ts";

const MEDIAN_DAYS = 7;
const WORKFLOW_PATH = `.github/workflows/${CI_WORKFLOW_FILE}`;
const TRAIN_DEFAULT_BRANCH = "main";
/** Stage medians, job graphs and the full window search change slowly; re-reading them hourly keeps a refresh cheap. Plain configuration. */
const SLOW_DATA_TTL_MS = 60 * 60_000;
/** An incremental search reaches back this far before the last one, so the search index's lag loses no update. Plain configuration. */
const SEARCH_OVERLAP_MS = 2 * 60_000;
/** A repository nobody touched is still re-read this often, for runs started by anything else. Plain configuration. */
const QUIET_REPO_RUNS_MS = 60 * 60_000;

interface RepoRuns {
  at: number;
  runs: GhRun[];
  error: string | null;
}

/** What the server keeps between refreshes so each one only asks GitHub for what can have changed. */
export interface GithubCache {
  /** A finished attempt's jobs never change, so they are fetched once per attempt; a rerun keeps the run id. */
  jobs: Map<number, { attempt: number; jobs: GhJob[] }>;
  stats: { at: number; value: { medians: StageMedians; p90: StageMedians } } | null;
  /** Job graphs by history key. */
  workflows: Map<string, { at: number; value: WorkflowJob[] }>;
  commits: CommitCache;
  releases: { at: number; value: Awaited<ReturnType<typeof collectReleases>> } | null;
  /** Every PR the searches found that is open or changed in the window. */
  prs: Map<PrKey, GqlPr>;
  /** When each owner's search last answered, and its last whole-window search, by lowercased login. */
  searched: Map<string, { at: number; windowAt: number }>;
  /** The train repository's CI runs at the last read that answered. */
  ciRuns: GhRun[];
  /** Pull-request runs of every repository but the train repository, by repository id. */
  repoRuns: Map<string, RepoRuns>;
}

export const emptyCache = (): GithubCache => ({
  jobs: new Map(),
  stats: null,
  workflows: new Map(),
  commits: new Map(),
  releases: null,
  prs: new Map(),
  searched: new Map(),
  ciRuns: [],
  repoRuns: new Map(),
});

const NO_MEDIANS: StageMedians = { checks: 0, queue: 0, verify: 0, deploy: 0 };

/** A new v* tag should show within minutes, not within the hour the slow data waits. */
const RELEASE_TTL_MS = 10 * 60_000;

/** GitHub's search takes whole seconds in UTC. */
const searchTime = (t: number) => `${new Date(t).toISOString().slice(0, 19)}Z`;

async function stageStats(jobsOf: (r: GhRun) => Promise<GhJob[]>): Promise<{ medians: StageMedians; p90: StageMedians }> {
  const since = new Date(Date.now() - MEDIAN_DAYS * 86400_000).toISOString().slice(0, 10);
  const runs = (await listCiRuns(TRAIN_REPO, since, "&status=success")).filter((r) => r.run_attempt === 1);
  const secs = (r: GhRun) => (Date.parse(r.updated_at) - Date.parse(r.run_started_at)) / 1000;
  const batchPrefix = pipelineOf(TRAIN_REPO).batchPrefix!;
  // A batch PR's run is the train's full gate, the queue stage; a member PR's own run is its checks.
  const isBatch = (r: GhRun) => r.event === "pull_request" && r.head_branch.startsWith(batchPrefix);
  const checks = runs.flatMap((r) => (r.event === "pull_request" && !isBatch(r) ? [secs(r)] : []));
  const queue = runs.flatMap((r) => (r.event === "merge_group" || isBatch(r) ? [secs(r)] : []));
  const master = runs.filter((r) => r.event === "push" && r.head_branch === TRAIN_DEFAULT_BRANCH).slice(0, 25);
  const split = await pool(master, 6, async (r) => {
    const jobs = await jobsOf(r);
    // Timed the same way the board draws a deploy; a skipped job's one-second stamps once made "usually 0s".
    const deploy = deployWindow(jobs);
    if (!deploy?.end || deploy.outcome !== "success") return null;
    return {
      verify: (Date.parse(deploy.start) - Date.parse(r.run_started_at)) / 1000,
      deploy: (Date.parse(deploy.end) - Date.parse(deploy.start)) / 1000,
    };
  });
  const s = split.filter((x): x is { verify: number; deploy: number } => x !== null);
  const at = (q: number): StageMedians => ({
    checks: quantile(checks, q),
    queue: quantile(queue, q),
    verify: quantile(s.map((x) => x.verify), q),
    deploy: quantile(s.map((x) => x.deploy), q),
  });
  return { medians: at(0.5), p90: at(0.9) };
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Every watched owner's open PRs, and those updated since its last search; hourly, everything updated in the window.
 * PRs neither open nor updated in the window leave the cache, except an owner's whose search failed or came back partial.
 */
async function searchAll(sinceMs: number, cache: GithubCache, started: number, errors: Record<string, string>): Promise<{ prs: GqlPr[]; full: boolean }> {
  // The window is read by whole UTC days, so a PR the window's runs or sessions still reach is never cut at the edge.
  const windowDay = new Date(sinceMs).toISOString().slice(0, 10);
  const open = new Set<PrKey>();
  const unsure = new Set<string>();
  let anyFull = false;
  await Promise.all(
    WATCHED_OWNERS.map(async (o) => {
      const login = o.login.toLowerCase();
      const last = cache.searched.get(login);
      const full = !last || started - last.windowAt >= SLOW_DATA_TTL_MS;
      anyFull ||= full;
      const from = full ? windowDay : searchTime(last.at - SEARCH_OVERLAP_MS);
      try {
        const [opened, changed] = await Promise.all([searchPrs(o.login, `is:pr is:open ${o.qualifier}`), searchPrs(o.login, `is:pr ${o.qualifier} updated:>=${from}`)]);
        for (const g of opened.prs) open.add(prKey(g.repository.nameWithOwner, g.number));
        for (const g of [...opened.prs, ...changed.prs]) cache.prs.set(prKey(g.repository.nameWithOwner, g.number), g);
        const partial = [...opened.errors, ...changed.errors];
        if (partial.length) {
          unsure.add(login);
          errors[o.login] = `GraphQL ${partial.map((e) => `${e.type} at ${e.path || "-"}`).join("; ")}`.slice(0, 300);
        }
        cache.searched.set(login, { at: started, windowAt: full ? started : last.windowAt });
      } catch (e) {
        // An owner that cannot be read keeps its last PRs and its search times, so the next search covers the gap.
        unsure.add(login);
        errors[o.login] = message(e);
      }
    }),
  );
  for (const [key, g] of cache.prs)
    if (!open.has(key) && !unsure.has(g.repository.nameWithOwner.split("/")[0].toLowerCase()) && Date.parse(g.updatedAt) < Date.parse(windowDay)) cache.prs.delete(key);
  return { prs: [...cache.prs.values()], full: anyFull };
}

/** A repository is re-read when its last read had a run still going, one of its PRs changed since, or the read is an hour old. */
function hot(entry: RepoRuns | undefined, prs: GqlPr[], now: number): boolean {
  if (!entry) return true;
  return entry.runs.some((r) => r.status !== "completed") || prs.some((g) => Date.parse(g.updatedAt) > entry.at) || now - entry.at >= QUIET_REPO_RUNS_MS;
}

/** A run's jobs, read once per finished attempt. */
export async function cachedJobs(cache: Pick<GithubCache, "jobs">, r: GhRun, read: (repo: string, runId: number) => Promise<GhJob[]>): Promise<GhJob[]> {
  const hit = cache.jobs.get(r.id);
  if (hit?.attempt === r.run_attempt) return hit.jobs;
  const jobs = await read(r.repo, r.id);
  if (r.status === "completed") cache.jobs.set(r.id, { attempt: r.run_attempt, jobs });
  return jobs;
}

export async function collectGithub(sinceMs: number, cache: GithubCache, progress: Progress): Promise<GithubData> {
  const started = Date.now();
  /** Owners and repositories that could not be read, or only in part; their last data stays on the board. */
  const readErrors: Record<string, string> = {};
  const keep = <T,>(key: string, fallback: () => T) => (e: unknown): T => {
    readErrors[key] ??= message(e);
    return fallback();
  };
  const since = new Date(sinceMs).toISOString();
  const jobsOf = (r: GhRun) => cachedJobs(cache, r, listJobs);
  const fresh = <T,>(entry: { at: number; value: T } | null | undefined) => (entry && Date.now() - entry.at < SLOW_DATA_TTL_MS ? entry.value : null);
  const slow = <T,>(name: TextRef, entry: { at: number; value: T } | null, read: () => Promise<T>, store: (value: T) => void): Promise<T> => {
    const hit = fresh(entry);
    if (hit) {
      progress.cached(name, textRef("refresh.cachedHour", { m: Math.round((Date.now() - entry!.at) / 60_000) }));
      return Promise.resolve(hit);
    }
    return progress.step(name, async () => {
      const value = await read();
      store(value);
      return value;
    });
  };
  const trainRepoKey = historyKey(TRAIN_REPO, WORKFLOW_PATH);
  const [search, trainRepoRuns, stats] = await Promise.all([
    progress.step(textRef("refresh.step.prs"), async (note) => {
      const s = await searchAll(sinceMs, cache, started, readErrors);
      note(textRef("refresh.detail.prs", { prs: s.prs.length, repos: new Set(s.prs.map((g) => repoId(g.repository.nameWithOwner))).size, full: s.full ? 1 : 0 }));
      return s;
    }),
    TRAIN_REPO ? progress
      .step(textRef("refresh.step.ciRuns"), async (note) => {
        const r = await listCiRuns(TRAIN_REPO, since.slice(0, 19));
        note(textRef("refresh.detail.runs", { n: r.length }));
        return (cache.ciRuns = r.map((x) => ({ ...x, path: x.path ?? WORKFLOW_PATH })));
      })
      .catch(keep(TRAIN_REPO, () => cache.ciRuns.filter((r) => r.created_at >= since))) : [],
    TRAIN_REPO ? slow(textRef("refresh.step.stats"), cache.stats, () => stageStats(jobsOf), (value) => (cache.stats = { at: Date.now(), value })).catch(
      keep(TRAIN_REPO, () => cache.stats?.value ?? { medians: NO_MEDIANS, p90: NO_MEDIANS }),
    ) : { medians: NO_MEDIANS, p90: NO_MEDIANS },
    TRAIN_REPO ? slow(textRef("refresh.step.graph", { file: CI_WORKFLOW_FILE }), cache.workflows.get(trainRepoKey) ?? null, () => fetchWorkflow(TRAIN_REPO, WORKFLOW_PATH), (value) => cache.workflows.set(trainRepoKey, { at: Date.now(), value })).catch(
      keep(TRAIN_REPO, () => cache.workflows.get(trainRepoKey)?.value ?? []),
    ) : [],
  ]);
  const gql = search.prs;

  // Every other repository with a PR on the board, read only when something there can have changed.
  const byRepo = new Map<string, { repo: string; prs: GqlPr[] }>();
  for (const g of gql) {
    const repo = g.repository.nameWithOwner;
    if (isTrainRepo(repo)) continue;
    const entry = byRepo.get(repoId(repo)) ?? { repo, prs: [] };
    entry.prs.push(g);
    byRepo.set(repoId(repo), entry);
  }
  await progress.step(textRef("refresh.step.otherRuns"), async (note) => {
    const due = [...byRepo].filter(([id, { prs }]) => hot(cache.repoRuns.get(id), prs, started));
    note(textRef("refresh.detail.otherRuns", { due: due.length, total: byRepo.size }));
    await pool(due, 4, async ([id, { repo }]) => {
      try {
        cache.repoRuns.set(id, { at: started, runs: await listPrRuns(repo, since.slice(0, 19)), error: null });
      } catch (e) {
        // An unreadable repository keeps its last runs and says why; the next hour tries again.
        const last = cache.repoRuns.get(id);
        cache.repoRuns.set(id, { at: started, runs: last?.runs ?? [], error: e instanceof Error ? e.message : String(e) });
      }
    });
  });
  const otherRuns = [...byRepo.keys()].flatMap((id) => (cache.repoRuns.get(id)?.runs ?? []).filter((r) => r.created_at >= since));
  const runs = [...trainRepoRuns, ...otherRuns];

  const workflowPaths = new Map<string, { repo: string; path: string }>();
  for (const r of otherRuns) if (r.path?.startsWith(".github/workflows/")) workflowPaths.set(historyKey(r.repo, r.path), { repo: r.repo, path: r.path });
  const graphs = progress.step(textRef("refresh.step.otherGraphs"), async (note) => {
    const due = [...workflowPaths].filter(([key]) => !fresh(cache.workflows.get(key)));
    note(textRef("refresh.detail.otherGraphs", { due: due.length, total: workflowPaths.size }));
    await pool(due, 4, async ([key, { repo, path }]) => {
      // A workflow that cannot be read has no graph; its runs still draw, each job on its own.
      const value = await fetchWorkflow(repo, path).catch(() => []);
      cache.workflows.set(key, { at: Date.now(), value });
    });
  });

  const releaseRead = async (fromMs: number): Promise<{ value: Awaited<ReturnType<typeof collectReleases>> | null; error: string | null }> => {
    if (!TRAIN_REPO) return { value: null, error: null };
    const hit = cache.releases && Date.now() - cache.releases.at < RELEASE_TTL_MS ? cache.releases : null;
    if (hit) {
      progress.cached(textRef("refresh.step.releases"), textRef("refresh.cachedTenMinutes", { m: Math.round((Date.now() - hit.at) / 60_000) }));
      return { value: hit.value, error: null };
    }
    try {
      const value = await progress.step(textRef("refresh.step.releases"), async (note) => {
        const v = await collectReleases(fromMs, jobsOf, cache.commits);
        note(textRef("refresh.detail.releases", { n: v.releases.length }));
        return v;
      });
      cache.releases = { at: Date.now(), value };
      return { value, error: null };
    } catch (e) {
      // A failed read keeps the last good one, and says so, rather than failing the whole refresh.
      return { value: cache.releases?.value ?? null, error: e instanceof Error ? e.message : String(e) };
    }
  };
  const [jobsList] = await Promise.all([
    progress.step(textRef("refresh.step.jobs"), async (note) => {
      const known = runs.filter((r) => cache.jobs.get(r.id)?.attempt === r.run_attempt).length;
      let done = 0;
      const tell = () => note(textRef("refresh.detail.jobs", { done, total: runs.length, cached: known }));
      tell();
      return pool(runs, 8, async (r) => {
        // A run whose jobs cannot be read draws without them; the next refresh tries again.
        const jobs = await jobsOf(r).catch(keep(r.repo, (): GhJob[] => []));
        done += 1;
        tell();
        return jobs;
      });
    }),
    graphs,
  ]);
  // A release can hold any merged PR from the train repository, so commits are read back to the oldest merge among them.
  const oldestMerge = Math.min(sinceMs, ...gql.flatMap((g) => (g.mergedAt && isTrainRepo(g.repository.nameWithOwner) ? [Date.parse(g.mergedAt)] : [])));
  const rel = await releaseRead(oldestMerge);
  const workflows: Record<string, WorkflowJob[]> = {};
  for (const key of [...(TRAIN_REPO ? [trainRepoKey] : []), ...workflowPaths.keys()]) workflows[key] = cache.workflows.get(key)?.value ?? [];
  return {
    sinceMs,
    gql,
    runs,
    jobsByRun: { ...rel.value?.jobsByRun, ...Object.fromEntries(runs.map((r, i) => [r.id, jobsList[i]])) },
    releases: rel.value?.releases ?? [],
    releaseError: rel.error,
    runErrors: Object.fromEntries([...byRepo].flatMap(([id, { repo }]) => {
      const error = cache.repoRuns.get(id)?.error;
      return error ? [[repo, error]] : [];
    })),
    stats,
    workflows,
    registry: { builds: {}, live: [], readAt: new Date().toISOString() },
    fetchedAt: new Date().toISOString(),
    readErrors,
  };
}
