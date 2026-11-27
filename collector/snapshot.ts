import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Lane, Marker, NeedsYou, Outcome, Pr, Snapshot, Span, StageMedians } from "../src/model.ts";
import { fetchPrs, type GhJob, type GhRun, type GqlPr, listCiRuns, listJobs, listPrNumbers, pool } from "./github.ts";
import { collectSessions, type SessionData } from "./sessions.ts";
import { localBranch, worktreesByBranch } from "./local.ts";
import { fetchWorkflow } from "./workflow.ts";
import { calibration, errorBand, samples } from "../src/lib/backtest.ts";

const REPO = "theexperiencecompany/gaia";
const HOURS = Number(process.argv[2] ?? 30);
const OUT = join(dirname(fileURLToPath(import.meta.url)), "../public/snapshot.json");
const QUEUE_BRANCH = /^gh-readonly-queue\/master\/pr-(\d+)-([0-9a-f]{40})$/;
const DEPLOY_JOB = /trigger-deploy \/ deploy$|^deploy-web/;
const MEDIAN_DAYS = 7;
const RELEASE_BRANCH_PREFIX = "release-please--";
const WORKFLOW_PATH = ".github/workflows/ci.yml";
/** The checkout whose worktrees the agents work in; every agent worktree of the repo hangs off it. */
const REPO_ROOT = process.env.INFLIGHT_REPO_ROOT ?? join(homedir(), "Projects/gaia");

function outcome(status: string, conclusion: string | null): Outcome {
  if (status === "queued" || status === "waiting" || status === "pending") return "queued";
  if (status !== "completed") return "running";
  if (conclusion === "success") return "success";
  if (conclusion === "cancelled" || conclusion === "skipped") return "cancelled";
  return "failure";
}

function lanes(jobs: GhJob[]): Lane[] {
  return jobs
    .filter((j) => j.conclusion !== "skipped" && j.started_at)
    .map((j) => ({
      name: j.name,
      start: j.started_at as string,
      end: j.completed_at,
      outcome: outcome(j.status, j.conclusion),
      url: j.html_url,
    }))
    .sort((a, b) => a.start.localeCompare(b.start));
}

function runEnd(run: GhRun, jobs: GhJob[]): string | null {
  if (run.status !== "completed") return null;
  const ends = jobs.map((j) => j.completed_at).filter((e): e is string => Boolean(e));
  return ends.length ? ends.sort().at(-1)! : run.updated_at;
}

function quantile(values: number[], q: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

async function stageStats(): Promise<{ medians: StageMedians; p90: StageMedians }> {
  const since = new Date(Date.now() - MEDIAN_DAYS * 86400_000).toISOString().slice(0, 10);
  const runs = (await listCiRuns(REPO, since, "&status=success")).filter((r) => r.run_attempt === 1);
  const secs = (r: GhRun) => (Date.parse(r.updated_at) - Date.parse(r.run_started_at)) / 1000;
  const checks = runs.filter((r) => r.event === "pull_request").map(secs);
  const queue = runs.filter((r) => r.event === "merge_group").map(secs);
  const master = runs.filter((r) => r.event === "push" && r.head_branch === "master").slice(0, 25);
  const split = await pool(master, 6, async (r) => {
    const jobs = await listJobs(REPO, r.id);
    const deploy = jobs.find((j) => DEPLOY_JOB.test(j.name) && j.started_at && j.completed_at);
    if (!deploy) return null;
    return {
      verify: (Date.parse(deploy.started_at!) - Date.parse(r.run_started_at)) / 1000,
      deploy: (Date.parse(deploy.completed_at!) - Date.parse(deploy.started_at!)) / 1000,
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

function runSpan(kind: Span["kind"], run: GhRun, jobs: GhJob[], label: string): Span {
  return {
    kind,
    start: run.run_started_at,
    end: runEnd(run, jobs),
    outcome: outcome(run.status, run.conclusion),
    label: run.run_attempt > 1 ? `${label} (attempt ${run.run_attempt})` : label,
    url: run.html_url,
    lanes: lanes(jobs),
    skipped: jobs.filter((j) => j.conclusion === "skipped").map((j) => j.name),
  };
}

interface Built {
  pr: Pr;
  master: GhRun | null;
}

function buildPr(
  g: GqlPr,
  runs: GhRun[],
  jobsByRun: Map<number, GhJob[]>,
  groupHeadToPr: Map<string, number>,
  sessions: SessionData,
): Built {
  const spans: Span[] = [];
  const markers: Marker[] = [{ kind: "opened", at: g.createdAt, label: "PR opened", ok: true }];
  const jobs = (r: GhRun) => jobsByRun.get(r.id) ?? [];

  const prRuns = runs
    .filter((r) => r.event === "pull_request" && r.head_branch === g.headRefName)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const r of prRuns) {
    markers.push({ kind: "push", at: r.created_at, label: `pushed ${r.head_sha.slice(0, 7)}`, ok: true });
    spans.push(runSpan("checks", r, jobs(r), "PR checks"));
  }

  const queueRuns = runs
    .filter((r) => r.event === "merge_group" && QUEUE_BRANCH.exec(r.head_branch)?.[1] === String(g.number))
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const r of queueRuns) {
    const base = QUEUE_BRANCH.exec(r.head_branch)![2];
    const span = runSpan("queue", r, jobs(r), "Merge queue");
    const behind = groupHeadToPr.get(base);
    if (behind) span.behindPr = behind;
    spans.push(span);
  }

  for (const t of g.timelineItems.nodes) {
    if (t.__typename === "AddedToMergeQueueEvent")
      markers.push({ kind: "enqueued", at: t.createdAt, label: "added to merge queue", ok: true });
    if (t.__typename === "RemovedFromMergeQueueEvent" && t.reason?.toLowerCase() !== "merged")
      markers.push({ kind: "ejected", at: t.createdAt, label: `ejected: ${(t.reason ?? "unknown").toLowerCase().replaceAll("_", " ")}`, ok: false });
    if (t.__typename === "MergedEvent") markers.push({ kind: "merged", at: t.createdAt, label: "merged", ok: true });
  }

  // Green checks waiting for someone to queue them is the one stretch that is on the founder.
  const greenChecks = spans.filter((s) => s.kind === "checks" && s.outcome === "success" && s.end);
  const enqueues = markers.filter((m) => m.kind === "enqueued").map((m) => m.at).sort();
  let previousEnqueue = "";
  for (const at of enqueues) {
    const green = greenChecks.filter((s) => s.end! <= at).at(-1);
    if (green && green.end! > previousEnqueue)
      spans.push({ kind: "ready", start: green.end!, end: at, outcome: "success", label: "Green, not queued" });
    previousEnqueue = at;
  }
  const inQueue = g.mergeQueueEntry !== null;
  const lastGreen = greenChecks.at(-1);
  const lastCi = [...spans.filter((s) => s.kind === "checks" || s.kind === "queue")].sort((a, b) => a.start.localeCompare(b.start)).at(-1);
  const waitingToQueue =
    g.state === "OPEN" && !g.isDraft && !inQueue && lastGreen !== undefined && lastCi === lastGreen && lastGreen.end! > previousEnqueue;
  if (waitingToQueue)
    spans.push({ kind: "ready", start: lastGreen.end!, end: null, outcome: "running", label: "Green, not queued" });

  let master: GhRun | null = null;
  if (g.mergeCommit && g.state === "MERGED") {
    master = runs.find((r) => r.event === "push" && r.head_sha === g.mergeCommit!.oid) ?? null;
    if (master) {
      const mj = jobs(master);
      const deploy = mj.find((j) => DEPLOY_JOB.test(j.name) && j.started_at && j.conclusion !== "skipped");
      const verifyEnd = deploy?.started_at ?? runEnd(master, mj);
      spans.push({
        kind: "verify",
        start: master.run_started_at,
        end: verifyEnd,
        outcome: deploy ? "success" : outcome(master.status, master.conclusion),
        label: "Master build",
        url: master.html_url,
        lanes: lanes(mj.filter((j) => !DEPLOY_JOB.test(j.name))),
      });
      if (deploy) {
        const o = outcome(deploy.status, deploy.conclusion);
        spans.push({
          kind: "deploy",
          start: deploy.started_at!,
          end: deploy.completed_at,
          outcome: o,
          label: "Deploy",
          url: master.html_url,
          lanes: lanes(mj.filter((j) => DEPLOY_JOB.test(j.name))),
        });
        if (deploy.completed_at && o === "success")
          markers.push({ kind: "deployed", at: deploy.completed_at, label: "live in production", ok: true });
      }
    }
  }

  const sessionIds = sessions.sessions
    .filter((s) => sessions.branchesBySession.get(s.id)?.has(g.headRefName) || sessions.prsBySession.get(s.id)?.has(g.number))
    .map((s) => s.id);
  for (const e of sessions.localEvents) {
    if (e.branch !== g.headRefName) continue;
    markers.push({ kind: e.kind, at: e.at, label: e.label, ok: e.ok, durationMs: e.durationMs });
    if (e.durationMs > 60_000)
      spans.push({
        kind: "local",
        start: e.at,
        end: new Date(Date.parse(e.at) + e.durationMs).toISOString(),
        outcome: e.ok ? "success" : "failure",
        label: e.label,
      });
  }

  // An outdated thread points at code that is gone; only live, unresolved ones ask anything of anyone.
  const unresolved = g.reviewThreads.nodes.filter((t) => !t.isResolved && !t.isOutdated).length;
  const needsYou: NeedsYou[] = [];
  const open = g.state === "OPEN" && !g.isDraft;
  const agentLive = sessions.sessions.some((s) => sessionIds.includes(s.id) && s.state === "running" && s.branch === g.headRefName);
  if (waitingToQueue) needsYou.push("ready-to-merge");
  if (open && lastCi?.outcome === "failure" && !agentLive) needsYou.push("failed-unattended");
  if (open && unresolved > 0) needsYou.push("review-threads");

  return {
    pr: {
      number: g.number,
      title: g.title,
      url: g.url,
      branch: g.headRefName,
      base: g.baseRefName,
      state: g.state === "MERGED" ? "merged" : g.state === "CLOSED" ? "closed" : "open",
      isDraft: g.isDraft,
      createdAt: g.createdAt,
      mergedAt: g.mergedAt,
      additions: g.additions,
      deletions: g.deletions,
      changedFiles: g.changedFiles,
      stackParent: null,
      stackChildren: [],
      mergeState: g.mergeStateStatus,
      unresolvedThreads: unresolved,
      queue: g.mergeQueueEntry
        ? { position: g.mergeQueueEntry.position, state: g.mergeQueueEntry.state, etaSeconds: g.mergeQueueEntry.estimatedTimeToMerge }
        : null,
      spans: spans.sort((a, b) => a.start.localeCompare(b.start)),
      markers: markers.sort((a, b) => a.at.localeCompare(b.at)),
      sessionIds,
      needsYou,
      shippedBy: null,
      local: null,
    },
    master,
  };
}

/** A superseded master run is cancelled; the next run that finishes ships its PRs too. */
function linkShipping(built: Built[], runs: GhRun[]): void {
  const pushes = runs.filter((r) => r.event === "push" && r.head_branch === "master").sort((a, b) => a.created_at.localeCompare(b.created_at));
  const shipper = new Map<number, GhRun>();
  for (const b of built) {
    if (!b.master) continue;
    const ship = pushes.find((r) => r.created_at >= b.master!.created_at && r.conclusion !== "cancelled") ?? b.master;
    shipper.set(b.pr.number, ship);
  }
  for (const b of built) {
    const ship = shipper.get(b.pr.number);
    if (!ship) continue;
    const withPrs = [...shipper].filter(([n, r]) => r.id === ship.id && n !== b.pr.number).map(([n]) => n);
    b.pr.shippedBy = { runId: ship.id, url: ship.html_url, withPrs, outcome: outcome(ship.status, ship.conclusion) };
  }
}

function linkStacks(prs: Pr[]): void {
  const byBranch = new Map(prs.map((p) => [p.branch, p]));
  for (const p of prs) {
    if (p.base === "master") continue;
    const parent = byBranch.get(p.base);
    if (!parent) continue;
    p.stackParent = parent.number;
    parent.stackChildren.push(p.number);
  }
}

/** Backtested on finished runs, the 70th percentile of each job's time gives the least biased run ETA. */
const JOB_TYPICAL_QUANTILE = 0.7;

/** Typical seconds per job, keyed by stage and job name: the same job does more work in the merge queue than on a PR. */
function jobTypicals(prs: Pr[]): Record<string, number> {
  const byKey = new Map<string, number[]>();
  for (const p of prs)
    for (const s of p.spans)
      for (const l of s.lanes ?? []) {
        if (l.outcome !== "success" || !l.end) continue;
        const key = `${s.kind}:${l.name}`;
        const list = byKey.get(key) ?? [];
        list.push((Date.parse(l.end) - Date.parse(l.start)) / 1000);
        byKey.set(key, list);
      }
  return Object.fromEntries([...byKey].map(([key, secs]) => [key, quantile(secs, JOB_TYPICAL_QUANTILE)]));
}

/** A queue run is only "behind" a PR whose group was still unmerged when the run started. */
function dropMergedQueueParents(prs: Pr[]): void {
  const mergedAt = new Map(prs.map((p) => [p.number, p.mergedAt]));
  for (const p of prs)
    for (const s of p.spans) {
      if (s.behindPr === undefined) continue;
      const m = mergedAt.get(s.behindPr);
      if (m && m <= s.start) delete s.behindPr;
    }
}

async function main(): Promise<void> {
  const sinceMs = Date.now() - HOURS * 3600_000;
  const since = new Date(sinceMs).toISOString();
  const [numbers, runs, sessions, stats, workflow] = await Promise.all([
    listPrNumbers(REPO, since.slice(0, 10)),
    listCiRuns(REPO, since.slice(0, 19)),
    collectSessions(sinceMs),
    stageStats(),
    fetchWorkflow(REPO, WORKFLOW_PATH),
  ]);
  const gql = await fetchPrs(REPO, numbers);
  const jobsList = await pool(runs, 8, (r) => listJobs(REPO, r.id));
  const jobsByRun = new Map(runs.map((r, i) => [r.id, jobsList[i]]));
  const groupHeadToPr = new Map<string, number>();
  for (const r of runs) {
    const m = QUEUE_BRANCH.exec(r.head_branch);
    if (m) groupHeadToPr.set(r.head_sha, Number(m[1]));
  }
  const built = gql.map((g) => buildPr(g, runs, jobsByRun, groupHeadToPr, sessions));
  linkShipping(built, runs);
  const prs = built
    .map((b) => b.pr)
    .filter((p) => !p.branch.startsWith(RELEASE_BRANCH_PREFIX))
    .filter((p) => p.spans.length > 0 || p.markers.some((m) => m.at >= since) || p.sessionIds.length > 0);
  linkStacks(prs);
  const worktrees = await worktreesByBranch(REPO_ROOT);
  await pool(
    prs.filter((p) => p.state === "open" && worktrees.has(p.branch)),
    4,
    async (p) => {
      p.local = await localBranch(worktrees.get(p.branch)!, p.branch);
    },
  );
  dropMergedQueueParents(prs);
  const linked = new Set(prs.flatMap((p) => p.sessionIds));
  const jobMedians = jobTypicals(prs);
  const replay = samples({ prs, workflow, jobMedians });
  const etaFactor = calibration(replay);
  const snapshot: Snapshot = {
    generatedAt: new Date().toISOString(),
    windowStart: since,
    repo: REPO,
    prs,
    sessions: sessions.sessions.filter((s) => linked.has(s.id) || s.end >= since),
    medians: stats.medians,
    p90: stats.p90,
    workflow,
    jobMedians,
    etaFactor,
    etaBand: errorBand(replay, etaFactor),
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(snapshot, null, 2));
  console.log(`${prs.length} PRs, ${snapshot.sessions.length} sessions, ${runs.length} CI runs -> ${OUT}`);
}

await main();
