import { calibration, errorBand, samples } from "../src/lib/backtest.ts";
import { agentOnBranch } from "../src/lib/tools.ts";
import { type EstimateLog, track } from "./accuracy.ts";
import { LOCAL_STALE_MS } from "../src/lib/freshness.ts";
import type { BoardState, BranchKey, DemoState, FoldedRun, DemoStatus, ImageVersion, Lane, LiveImage, LocalBranch, Marker, NeedsYou, Outcome, OwnerDecisions, Pr, PrKey, Registry, RegisteredWork, Release, ReleaseStatus, Session, Snapshot, Span, StageMedians, TextRef, TrainState, TrainStatus, WheelhouseState, WorkflowJob } from "../src/model.ts";
import type { GhJob, GhRun, GqlPr } from "./github.ts";
import { branchKey, branchRowKey, historyKey, isBatchGateRun, isTrainRepo, pipelineOf, prKey, repoId, repoShort, TRAIN_REPO } from "../src/lib/pipeline.ts";
import { lastCiOf } from "../src/lib/derive.ts";
import { english, textRef } from "../src/lib/i18n.ts";
import type { LocalEvent } from "./sessions.ts";
import type { ImageRead } from "./images.ts";
import { withImages } from "./releases.ts";
const QUEUE_BRANCH = /^gh-readonly-queue\/master\/pr-(\d+)-([0-9a-f]{40})$/;
const DEPLOY_JOB = /trigger-deploy \/ deploy$|^deploy-web/;

/**
 * A master run's deploy as one stretch: from the first deploy job's start to the last one's end, across web on
 * Cloudflare and the backend on Swarm. Skipped jobs never deployed anything and are left out; null when none ran.
 */
export function deployWindow(jobs: GhJob[]): { start: string; end: string | null; outcome: Outcome; jobs: GhJob[] } | null {
  const ran = jobs.filter((j) => DEPLOY_JOB.test(j.name) && j.started_at && j.conclusion !== "skipped");
  if (!ran.length) return null;
  const outcomes = ran.map((j) => outcome(j.status, j.conclusion));
  const done = ran.every((j) => j.completed_at);
  return {
    start: ran.map((j) => j.started_at!).sort()[0],
    end: done ? ran.map((j) => j.completed_at!).sort().at(-1)! : null,
    outcome: outcomes.includes("failure") ? "failure" : outcomes.includes("running") || outcomes.includes("queued") ? "running" : outcomes.includes("cancelled") ? "cancelled" : "success",
    jobs: ran,
  };
}
const RELEASE_BRANCH_PREFIX = "release-please--";

/** Everything GitHub contributes to a snapshot, collected on the server. */
export interface GithubData {
  sinceMs: number;
  gql: GqlPr[];
  runs: GhRun[];
  jobsByRun: Record<number, GhJob[]>;
  stats: { medians: StageMedians; p90: StageMedians };
  /** Job graphs by history key. */
  workflows: Record<string, WorkflowJob[]>;
  /** Repositories whose runs could not be read at the last try, and why. */
  runErrors: Record<string, string>;
  /** When this was last confirmed against GitHub: a full read or a webhook patch. */
  fetchedAt: string;
  /** Unused since images are read as releases; kept so saved state loads. */
  registry: Registry;
  /** Images are not attached here; they come from the Mac's upload. */
  releases: Release[];
  releaseError: string | null;
  /** Owners and repositories that could not be read at the last refresh, or only in part, and why. */
  readErrors: Record<string, string>;
}

/** Everything this Mac contributes: agent sessions, what they ran, and each worktree's branch state. Plain JSON, so it can be posted. */
export interface LocalData {
  collectedAt: string;
  sessions: Session[];
  branchesBySession: Record<string, BranchKey[]>;
  prsBySession: Record<string, PrKey[]>;
  localEvents: LocalEvent[];
  branches: Record<BranchKey, LocalBranch>;
  /** Null until an uploader that reads the merge train has posted. */
  train: TrainState | null;
  owner: OwnerDecisions | null;
  /** Absent from uploaders older than the event spool. */
  work?: RegisteredWork[] | null;
  /** Why Codex runs are missing, when they are. */
  codexError?: string | null;
  demo: DemoState | null;
  /** The train repository's images; null until an uploader that reads them has posted. */
  images: ImageRead | null;
  /** Absent from uploaders older than the Wheelhouse reader. */
  wheelhouse?: WheelhouseState | null;
}

/** The release an image on the Demo host is: a full commit as its tag, a release tag, or the short id of a published digest. */
function releaseOfImage(image: string, releases: Release[], versions: ImageVersion[]): Release | undefined {
  const tag = image.includes(":") ? image.split(":").at(-1)! : null;
  if (tag && /^[0-9a-f]{40}$/.test(tag)) return releases.find((r) => r.sha === tag);
  if (tag) return releases.find((r) => r.tag === tag);
  if (!/^[0-9a-f]{12,64}$/.test(image)) return undefined;
  const v = versions.find((x) => x.digest.startsWith(`sha256:${image}`));
  return releases.find((r) => v?.tags.includes(r.tag));
}

interface DemoView {
  /** The oldest release among the Demo host's mapped containers, and when the containers running it were created. */
  release: Release | null;
  since: string | null;
  why: TextRef | null;
  live: LiveImage[];
}

/** A text the snapshot carries in English, with its reference for the board to word in the reader's language. */
const labelled = (ref: TextRef): { label: string; text: TextRef } => ({ label: english(ref), text: ref });

function demoView(demo: DemoState | null, releases: Release[], versions: ImageVersion[]): DemoView {
  if (!demo) return { release: null, since: null, why: textRef("snap.demoUnread"), live: [] };
  if (demo.error) return { release: null, since: null, why: textRef("snap.demoFailed", { error: demo.error }), live: [] };
  const mapped = demo.containers.flatMap((c) => {
    const rel = releaseOfImage(c.image, releases, versions);
    return rel ? [{ c, rel }] : [];
  });
  if (!mapped.length) return { release: null, since: null, why: textRef("snap.demoUnmapped"), live: [] };
  const oldest = mapped.map((m) => m.rel).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  const since = mapped.flatMap((m) => (m.rel === oldest && m.c.createdAt ? [m.c.createdAt] : [])).sort().at(-1) ?? null;
  const live: LiveImage[] = mapped.map(({ c, rel }) => ({
    repo: c.name,
    kind: "api",
    label: c.name,
    source: "demo",
    commit: rel.sha,
    status: c.status,
    healthy: /\(healthy\)/.test(c.status) ? true : /\(unhealthy\)/.test(c.status) ? false : null,
    tag: rel.tag,
  }));
  return { release: oldest, since, why: null, live };
}

/**
 * The first release made after the merge that holds the merge commit; unknown when a candidate's commits are unread.
 * Releases are cut from main, so when that one failed, the next release that did not fail ships the PR instead.
 */
export function releaseStatus(g: GqlPr, releases: Release[], error: string | null): ReleaseStatus | null {
  if (g.state !== "MERGED" || !g.mergeCommit || !g.mergedAt) return null;
  if (!releases.length) return error ? { state: "unknown", why: error } : { state: "none" };
  for (const r of releases.filter((x) => x.createdAt >= g.mergedAt!)) {
    if (r.commits === null) {
      const why = textRef("snap.releaseCommitsUnread", { tag: r.tag });
      return { state: "unknown", why: english(why), whyText: why };
    }
    if (!r.commits.includes(g.mergeCommit.oid)) continue;
    const ships = r.outcome === "failure"
      ? releases.filter((x) => x.createdAt > r.createdAt && x.outcome !== "failure").sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0] ?? r
      : r;
    return { state: "in", tag: ships.tag, outcome: ships.outcome, url: ships.url };
  }
  return { state: "none" };
}

/** A timeline row for work on a branch without a visible PR. */
/** A pushed HEAD named by the open PR whose branch contains it, a PR of its own before a merge batch that carries it. */
export function inOpenPr(lb: LocalBranch, open: Array<Pick<Pr, "branchKey" | "branch" | "number">>): LocalBranch["published"] {
  const p = lb.published;
  if (p?.where !== "pushed") return p;
  const batch = pipelineOf(lb.repo).batchPrefix;
  const keys = new Set(p.branches.map((b) => branchKey(lb.repo, b)));
  const carrying = open.filter((pr) => keys.has(pr.branchKey));
  const pr = carrying.find((c) => !batch || !c.branch.startsWith(batch)) ?? carrying[0];
  return pr ? { where: "pr", pr: pr.number } : p;
}

/** As many rounds as one branch shows. Plain configuration. */
const RUNS_SHOWN = 12;

/**
 * A PR's local state with other branches' rounds folded in. The branch with the newest round speaks for the row with
 * all of its git facts, since the board reads a round's state together with where its commit is; else the PR's own.
 */
export function withFolded(own: LocalBranch | undefined, folded: LocalBranch[]): LocalBranch {
  const all = own ? [own, ...folded] : folded;
  const newest = all.filter((b) => b.run).sort((a, b) => a.run!.since.localeCompare(b.run!.since)).at(-1);
  return {
    ...(newest ?? own ?? folded[0]),
    agentCommands: all.flatMap((b) => b.agentCommands),
    runs: all.flatMap((b) => b.runs ?? []).sort((a, b) => a.start.localeCompare(b.start)).slice(-RUNS_SHOWN),
  };
}

/**
 * Work on a branch with no PR of its own, moved to the open PR it is for: the PR its dispatch named, else the one whose
 * head it builds on. Its rounds, sessions and local events then read as that PR's. A finished round the PR or main
 * already carries is left alone; it shows as the PR's folded-round badge or not at all.
 */
export function foldIntoPrs(gql: GqlPr[], local: LocalData): LocalData {
  const heads = new Set(gql.map((g) => branchKey(g.repository.nameWithOwner, g.headRefName)));
  const open = gql.filter((g) => g.state === "OPEN");
  const openHeads = open.map((g) => ({ branchKey: branchKey(g.repository.nameWithOwner, g.headRefName), branch: g.headRefName, number: g.number }));
  const hosts = open.filter((g) => !g.headRefName.startsWith(RELEASE_BRANCH_PREFIX));
  const moved = new Map<BranchKey, BranchKey>();
  for (const [key, lb] of Object.entries(local.branches)) {
    if (heads.has(key)) continue;
    const published = inOpenPr(lb, openHeads);
    if (lb.run?.state === "committed" && (published?.where === "main" || published?.where === "pr")) continue;
    const ofRepo = hosts.filter((g) => repoId(g.repository.nameWithOwner) === repoId(lb.repo));
    const host = ofRepo.find((g) => g.number === lb.dispatchedFor) ?? ofRepo.find((g) => g.headRefName === lb.buildsOn);
    if (host) moved.set(key, branchKey(host.repository.nameWithOwner, host.headRefName));
  }
  if (!moved.size) return local;
  const to = (k: BranchKey): BranchKey => moved.get(k) ?? k;
  const branches: Record<BranchKey, LocalBranch> = {};
  const into = new Map<BranchKey, LocalBranch[]>();
  for (const [key, lb] of Object.entries(local.branches)) {
    if (moved.has(key)) into.set(to(key), [...(into.get(to(key)) ?? []), lb]);
    else branches[key] = lb;
  }
  for (const [key, folded] of into) branches[key] = withFolded(local.branches[key], folded);
  const sessions = local.sessions.map((s) => {
    const keys = Object.keys(s.branchActivity);
    if (!keys.some((k) => moved.has(k)) && !(s.branch && moved.has(s.branch))) return s;
    const activity: Session["branchActivity"] = {};
    for (const k of keys) activity[to(k)] = [...(activity[to(k)] ?? []), ...s.branchActivity[k]].sort((a, b) => a[0].localeCompare(b[0]));
    return { ...s, branch: s.branch && to(s.branch), branchActivity: activity };
  });
  return {
    ...local,
    branches,
    sessions,
    branchesBySession: Object.fromEntries(Object.entries(local.branchesBySession).map(([id, keys]) => [id, [...new Set(keys.map(to))]])),
    localEvents: local.localEvents.map((e) => (e.branch && moved.has(e.branch) ? { ...e, branch: to(e.branch) } : e)),
  };
}

function branchRow(key: BranchKey, local: LocalData, lb: LocalBranch): Pr {
  const agentTask = local.sessions.find((s) => s.state === "running" && s.branch === key && s.tool !== "codex")?.title;
  const sessionIds = local.sessions.flatMap((s) => (local.branchesBySession[s.id]?.includes(key) ? [s.id] : []));
  const markers: Marker[] = [];
  const spans: Span[] = [];
  for (const e of local.localEvents) {
    if (e.branch !== key) continue;
    markers.push({ kind: e.kind, at: e.at, label: e.label, ok: e.ok, durationMs: e.durationMs, ...(e.text && { text: e.text }) });
    if (e.durationMs > 60_000)
      spans.push({ kind: "local", start: e.at, end: new Date(Date.parse(e.at) + e.durationMs).toISOString(), outcome: e.ok ? "success" : "failure", label: e.label, ...(e.text && { text: e.text }) });
  }
  const firstSeen = local.sessions
    .filter((s) => sessionIds.includes(s.id))
    .flatMap((s) => (s.branchActivity[key] ?? s.activity).map((a) => a[0]))
    .sort()[0];
  const base = lb.defaultBranch ?? "main";
  return {
    key: branchRowKey(lb.repo, lb.branch),
    rowKey: key,
    repo: lb.repo,
    number: 0,
    branchKey: key,
    defaultBranch: base,
    // A Codex round names its task; an agent working the branch now names its own; else uncommitted work is a local merge.
    title: lb.run?.task ?? agentTask ?? ((lb.uncommitted ?? 0) > 0 ? english(textRef("snap.mergeMainLocally")) : lb.branch),
    ...(!lb.run?.task && !agentTask && (lb.uncommitted ?? 0) > 0 && { titleText: textRef("snap.mergeMainLocally") }),
    url: "",
    branch: lb.branch,
    base,
    state: "open",
    isDraft: false,
    createdAt: lb.run?.since ?? firstSeen ?? lb.lastCommitAt ?? local.collectedAt,
    mergedAt: null,
    additions: 0,
    deletions: 0,
    changedFiles: 0,
    stackParent: null,
    stackChildren: [],
    mergeState: "UNKNOWN",
    unresolvedThreads: 0,
    queue: null,
    spans: spans.sort((a, b) => a.start.localeCompare(b.start)),
    markers: markers.sort((a, b) => a.at.localeCompare(b.at)),
    sessionIds,
    needsYou: [],
    train: null,
    trainReview: null,
    batchMembers: null,
    checksRollup: null,
    headRunsRead: false,
    headSha: null,
    branchOnly: true,
    release: null,
    demo: null,
    shippedBy: null,
    local: lb,
  };
}

const sameHead = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);

/** The train's record of this PR's current head; a head GitHub has not named, or an unreadable train, is unknown. */
function trainStatus(g: GqlPr, train: TrainState | null, openBatch: (pr: number) => { id: string; pr: number } | undefined): TrainStatus {
  if (!train) return { state: "unknown", why: "no merge-train data from the Mac yet" };
  if (train.error) return { state: "unknown", why: train.error };
  if (!g.headRefOid) return { state: "unknown", why: "head commit not read yet" };
  const head = g.headRefOid;
  const mine = <T extends { pr: number; head: string }>(list: T[]) => list.filter((e) => e.pr === g.number && sameHead(e.head, head));
  const batch = openBatch(g.number);
  const dropped = mine(train.dropped).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  const paused = train.paused ?? false;
  if (batch && !(dropped && dropped.batch === batch.id)) return { state: "batch", batchPr: batch.pr, batchId: batch.id, paused };
  if (dropped) return { state: "dropped", batch: dropped.batch, reason: dropped.reason, since: dropped.at };
  const excluded = mine(train.excluded).at(-1);
  if (excluded) return { state: "excluded", reason: excluded.reason };
  const queued = mine(train.queued).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  if (queued) return { state: "queued", since: queued.at, paused };
  return { state: "none" };
}

/** The train's gate runs for every batch this PR was in, as its queue stage, with when it joined and left each. */
function trainSpans(g: GqlPr, runs: GhRun[], jobsByRun: Record<number, GhJob[]>, train: TrainState | null, created: Map<number, string>, batchPrefix: string): { spans: Span[]; markers: Marker[] } {
  const spans: Span[] = [];
  const markers: Marker[] = [];
  for (const b of train?.batches ?? []) {
    if (!b.members.includes(g.number)) continue;
    const gate = runs.filter((r) => isBatchGateRun(r, batchPrefix) && r.head_branch === `${batchPrefix}${b.id}`);
    for (const r of gate) spans.push(runSpan("queue", r, jobsByRun[r.id] ?? [], textRef("snap.batch", { n: b.pr })));
    const joined = created.get(b.pr) ?? gate.map((r) => r.created_at).sort()[0];
    if (joined) markers.push({ kind: "enqueued", at: joined, ...labelled(textRef("snap.batchJoined", { n: b.pr })), ok: true });
    const out = train!.dropped.find((d) => d.pr === g.number && d.batch === b.id);
    if (out) markers.push({ kind: "ejected", at: out.at, ...labelled(textRef("snap.batchDropped", { n: b.pr, reason: out.reason })), ok: false });
  }
  return { spans, markers };
}

export function outcome(status: string, conclusion: string | null): Outcome {
  if (status === "queued" || status === "waiting" || status === "pending") return "queued";
  if (status !== "completed") return "running";
  if (conclusion === "success") return "success";
  if (conclusion === "cancelled" || conclusion === "skipped") return "cancelled";
  return "failure";
}

function lanes(jobs: GhJob[]): Lane[] {
  return jobs
    .flatMap((j) =>
      j.conclusion !== "skipped" && j.started_at
        ? [{ name: j.name, start: j.started_at, end: j.completed_at, outcome: outcome(j.status, j.conclusion), url: j.html_url }]
        : [],
    )
    .sort((a, b) => a.start.localeCompare(b.start));
}

export function runEnd(run: GhRun, jobs: GhJob[]): string | null {
  if (run.status !== "completed") return null;
  const ends = jobs.map((j) => j.completed_at).filter((e): e is string => Boolean(e));
  return ends.length ? ends.sort().at(-1)! : run.updated_at;
}

export function quantile(values: number[], q: number): number {
  if (!values.length) return 0;
  const s = values.toSorted((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

/** A run as a stage; `name` is a coded text, or a workflow's own name. */
function runSpan(kind: Span["kind"], run: GhRun, jobs: GhJob[], name: TextRef | string): Span {
  const text = typeof name === "string" ? textRef("snap.name", { name }) : name;
  const label = english(text);
  return {
    kind,
    history: historyKey(run.repo, run.path),
    sha: run.head_sha,
    start: run.run_started_at,
    end: runEnd(run, jobs),
    outcome: outcome(run.status, run.conclusion),
    label: run.run_attempt > 1 ? english(textRef("snap.attempt", { label, n: run.run_attempt })) : label,
    text,
    url: run.html_url,
    lanes: lanes(jobs),
    skipped: jobs.flatMap((j) => (j.conclusion === "skipped" ? [j.name] : [])),
    runId: run.id,
    attempt: run.run_attempt,
  };
}

/** Marks the runs the train cancelled itself; they read as handed over, never as a failure. */
function markHanded(spans: Span[], cancelled: BoardState["cancelledRuns"]): void {
  for (const s of spans) {
    const c = cancelled.find((x) => x.run === s.runId && x.attempt === s.attempt);
    if (!c) continue;
    s.outcome = "cancelled";
    s.handed = c.why;
  }
}

interface Built {
  pr: Pr;
  master: GhRun | null;
}

interface TrainView {
  openBatch: (pr: number) => { id: string; pr: number } | undefined;
  /** The train repository PRs only, by number: when each was created. */
  created: Map<number, string>;
  /** board-state.json while it is current; null otherwise, and every board rule is off. */
  board: BoardState | null;
  releases: Release[];
  releaseError: string | null;
  demo: DemoView;
}

/** `runs` are the PR's repository's runs only: a branch name means nothing across repositories. */
function buildPr(
  g: GqlPr,
  runs: GhRun[],
  jobsByRun: Record<number, GhJob[]>,
  groupHeadToPr: Map<string, number>,
  sessions: LocalData,
  view: TrainView,
): Built {
  const spans: Span[] = [];
  const markers: Marker[] = [{ kind: "opened", at: g.createdAt, ...labelled(textRef("snap.opened")), ok: true }];
  const jobs = (r: GhRun) => jobsByRun[r.id] ?? [];
  const repo = g.repository.nameWithOwner;
  const pipeline = pipelineOf(repo);
  const key = prKey(repo, g.number);
  const bk = branchKey(repo, g.headRefName);

  const isBatchPr = pipeline.batchPrefix !== null && g.headRefName.startsWith(pipeline.batchPrefix);
  const prRuns = runs
    .filter((r) => (isBatchPr ? isBatchGateRun(r, pipeline.batchPrefix!) : r.event === "pull_request") && r.head_branch === g.headRefName)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const pushed = new Set<string>();
  for (const r of prRuns) {
    // Several workflows start on one push; it is one push mark.
    if (!pushed.has(r.head_sha)) markers.push({ kind: "push", at: r.created_at, ...labelled(textRef("snap.pushed", { sha: r.head_sha.slice(0, 7) })), ok: true });
    pushed.add(r.head_sha);
    // A run GitHub skipped whole never ran; the push mark says all there is to say.
    if (r.status === "completed" && r.conclusion === "skipped") continue;
    // A batch PR's own run is the train's gate, so it reads as the queue stage.
    spans.push(isBatchPr ? runSpan("queue", r, jobs(r), textRef("snap.batchGate")) : runSpan("checks", r, jobs(r), pipeline.mergeTrain ? textRef("snap.prChecks") : (r.name ?? textRef("snap.prChecks"))));
  }
  const fromTrain = pipeline.mergeTrain && !isBatchPr ? trainSpans(g, runs, jobsByRun, sessions.train, view.created, pipeline.batchPrefix!) : { spans: [], markers: [] };
  spans.push(...fromTrain.spans);
  markers.push(...fromTrain.markers);
  if (pipeline.mergeTrain && view.board) markHanded(spans, view.board.cancelledRuns);
  const train = pipeline.mergeTrain && g.state === "OPEN" && !isBatchPr ? trainStatus(g, sessions.train, view.openBatch) : null;
  // Queued and in-batch heads have the queue stage instead, as a GitHub queue entry does; any other green PR waits in green.
  const inTrain = train?.state === "queued" || train?.state === "batch";

  const queueRuns = runs
    .filter((r) => r.event === "merge_group" && QUEUE_BRANCH.exec(r.head_branch)?.[1] === String(g.number))
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const r of queueRuns) {
    const base = QUEUE_BRANCH.exec(r.head_branch)![2];
    const span = runSpan("queue", r, jobs(r), textRef("snap.githubQueue"));
    const behind = groupHeadToPr.get(base);
    if (behind) span.behindPr = behind;
    spans.push(span);
  }

  for (const t of g.timelineItems.nodes) {
    if (t.__typename === "AddedToMergeQueueEvent")
      markers.push({ kind: "enqueued", at: t.createdAt, ...labelled(textRef("snap.addedToQueue")), ok: true });
    if (t.__typename === "RemovedFromMergeQueueEvent" && t.reason?.toLowerCase() !== "merged")
      markers.push({ kind: "ejected", at: t.createdAt, ...labelled(textRef("snap.ejected", { why: t.reason ? t.reason.toLowerCase().replaceAll("_", " ") : null })), ok: false });
    if (t.__typename === "MergedEvent") markers.push({ kind: "merged", at: t.createdAt, ...labelled(textRef("snap.merged")), ok: true });
  }

  // Green checks waiting for someone to queue them is the one stretch that is on the founder.
  const readyLabel = labelled(textRef(pipeline.mergeTrain ? "snap.readyTrain" : "snap.readyPlain"));
  const greenChecks = spans.filter((s) => s.kind === "checks" && s.outcome === "success" && s.end);
  const enqueues = markers.flatMap((m) => (m.kind === "enqueued" ? [m.at] : [])).sort();
  let previousEnqueue = "";
  for (const at of enqueues) {
    const green = greenChecks.filter((s) => s.end! <= at).at(-1);
    if (green && green.end! > previousEnqueue)
      spans.push({ kind: "ready", start: green.end!, end: at, outcome: "success", ...readyLabel });
    previousEnqueue = at;
  }
  const inQueue = g.mergeQueueEntry !== null;
  const lastGreen = greenChecks.at(-1);
  const lastCi = lastCiOf({ spans: spans.toSorted((a, b) => a.start.localeCompare(b.start)), headSha: g.headRefOid ?? null });
  const waitingToQueue =
    g.state === "OPEN" &&
    !g.isDraft &&
    !inQueue &&
    !inTrain &&
    !isBatchPr &&
    lastGreen !== undefined &&
    lastCi === lastGreen &&
    lastGreen.end! > previousEnqueue;
  if (waitingToQueue)
    spans.push({ kind: "ready", start: lastGreen.end!, end: null, outcome: "running", ...readyLabel });

  let master: GhRun | null = null;
  if (g.mergeCommit && g.state === "MERGED") {
    // The merge queue lands several PRs in one push and master builds only the newest commit, so a PR without a run
    // of its own ships in the first master run that started at or after it merged.
    const pushes = runs.filter((r) => r.event === "push" && r.head_branch === (g.repository.defaultBranchRef?.name ?? "main")).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const own =
      pushes.find((r) => r.head_sha === g.mergeCommit!.oid) ??
      (g.mergedAt ? (pushes.find((r) => r.created_at >= g.mergedAt!) ?? null) : null);
    // Master cancels a run a newer push supersedes; the newer run builds this commit too and is the one that ships it.
    master = own?.conclusion === "cancelled" ? (pushes.find((r) => r.created_at > own.created_at && r.conclusion !== "cancelled") ?? own) : own;
    if (own && master && own !== master)
      spans.push({
        kind: "verify",
        start: own.run_started_at,
        end: runEnd(own, jobs(own)),
        outcome: "cancelled",
        ...labelled(textRef("snap.mainBuild")),
        url: own.html_url,
        lanes: lanes(jobs(own)),
      });
    if (master) {
      const mj = jobs(master);
      const deploy = deployWindow(mj);
      const verifyEnd = deploy?.start ?? runEnd(master, mj);
      spans.push({
        kind: "verify",
        start: master.run_started_at,
        end: verifyEnd,
        outcome: deploy ? "success" : outcome(master.status, master.conclusion),
        ...labelled(textRef("snap.mainBuild")),
        url: master.html_url,
        lanes: lanes(mj.filter((j) => !DEPLOY_JOB.test(j.name))),
      });
      if (deploy) {
        spans.push({
          kind: "deploy",
          start: deploy.start,
          end: deploy.end,
          outcome: deploy.outcome,
          ...labelled(textRef("snap.deploy")),
          url: master.html_url,
          lanes: lanes(deploy.jobs),
        });
        if (deploy.end && deploy.outcome === "success") markers.push({ kind: "deployed", at: deploy.end, ...labelled(textRef("snap.live")), ok: true });
      }
    }
  }

  // A merged PR's release run is its build stage; the Demo host running a release that holds it is the Demo mark.
  const release = pipeline.releases ? releaseStatus(g, view.releases, view.releaseError) : null;
  let demo: DemoStatus | null = null;
  if (release?.state === "in") {
    const rel = view.releases.find((r) => r.tag === release.tag)!;
    spans.push({ kind: "verify", start: rel.start, end: rel.end, outcome: rel.outcome, ...labelled(textRef("snap.releaseImages", { tag: rel.tag })), url: rel.url, lanes: lanes(jobsByRun[rel.runId] ?? []) });
    const d = view.demo;
    demo = !d.release
      ? { state: "unknown", why: english(d.why ?? textRef("snap.unknown")), whyText: d.why ?? textRef("snap.unknown") }
      : d.release.createdAt >= rel.createdAt
        ? { state: "running", tag: d.release.tag, since: d.since }
        : { state: "behind", tag: d.release.tag };
    if (demo.state === "running" && demo.since) markers.push({ kind: "deployed", at: demo.since, ...labelled(textRef("snap.demoRunning", { tag: demo.tag })), ok: true });
  }

  const sessionIds = sessions.sessions.flatMap((s) =>
    sessions.branchesBySession[s.id]?.includes(bk) || sessions.prsBySession[s.id]?.includes(key) ? [s.id] : [],
  );
  for (const e of sessions.localEvents) {
    if (e.branch !== bk) continue;
    markers.push({ kind: e.kind, at: e.at, label: e.label, ok: e.ok, durationMs: e.durationMs, ...(e.text && { text: e.text }) });
    if (e.durationMs > 60_000)
      spans.push({
        kind: "local",
        start: e.at,
        end: new Date(Date.parse(e.at) + e.durationMs).toISOString(),
        outcome: e.ok ? "success" : "failure",
        label: e.label,
        ...(e.text && { text: e.text }),
      });
  }

  // An outdated thread points at code that is gone; only live, unresolved ones ask anything of anyone.
  const unresolved = g.reviewThreads.nodes.filter((t) => !t.isResolved && !t.isOutdated).length;
  const needsYou: NeedsYou[] = [];
  const open = g.state === "OPEN" && !g.isDraft;
  const branchLocal = sessions.branches[bk] ?? null;
  const onPr = new Set(sessionIds);
  const agentLive = branchLocal?.run?.state === "running" || agentOnBranch(
    sessions.sessions.filter((s) => onPr.has(s.id)),
    bk,
    branchLocal,
  );
  if (waitingToQueue) needsYou.push("ready-to-merge");
  if (open && lastCi?.outcome === "failure" && !agentLive && branchLocal?.run?.state !== "awaiting") needsYou.push("failed-unattended");
  if (open && unresolved > 0) needsYou.push("review-threads");
  if (train?.state === "dropped" || (train?.state === "excluded" && train.reason === "label hold")) needsYou.push("train-hold");

  return {
    pr: {
      key,
      rowKey: g.headRefName ? bk : key,
      repo,
      number: g.number,
      branchKey: bk,
      defaultBranch: g.repository.defaultBranchRef?.name ?? "main",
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
      train,
      trainReview: (train && g.headRefOid ? view.board?.prs.find((e) => e.pr === g.number && e.head === g.headRefOid)?.review : null) ?? null,
      batchMembers: isBatchPr ? (sessions.train?.batches.find((b) => b.pr === g.number)?.members ?? null) : null,
      checksRollup: g.statusCheckRollup?.state ?? null,
      headRunsRead: g.headRefOid !== undefined && prRuns.some((r) => r.head_sha === g.headRefOid),
      headSha: g.headRefOid ?? null,
      branchOnly: false,
      release,
      demo,
      shippedBy: null,
      local: g.state === "OPEN" || (branchLocal?.unpushed ?? 0) > 0 ? branchLocal : null,
    },
    master,
  };
}

/** Which PRs each master run shipped together; buildPr already chose the run that ships each one. */
function linkShipping(built: Built[]): void {
  const shipper = new Map(built.flatMap((b) => (b.master ? [[b.pr.key, b.master] as const] : [])));
  for (const b of built) {
    const ship = shipper.get(b.pr.key);
    if (!ship) continue;
    const withPrs = [...shipper].flatMap(([k, r]) => (r.id === ship.id && k !== b.pr.key ? [k] : []));
    b.pr.shippedBy = { runId: ship.id, sha: ship.head_sha, url: ship.html_url, withPrs, outcome: outcome(ship.status, ship.conclusion) };
  }
}

function linkStacks(prs: Pr[]): void {
  const byBranch = new Map(prs.map((p) => [p.branchKey, p]));
  for (const p of prs) {
    if (p.base === p.defaultBranch) continue;
    const parent = byBranch.get(branchKey(p.repo, p.base));
    if (!parent) continue;
    p.stackParent = parent.key;
    parent.stackChildren.push(p.key);
  }
}

/** Every green job's duration in the window, by history key and then "stage:job name", shortest first. */
function jobDurations(prs: Pr[]): Record<string, Record<string, number[]>> {
  const byKey = new Map<string, Map<string, number[]>>();
  for (const p of prs)
    for (const s of p.spans)
      for (const l of s.lanes ?? []) {
        if (l.outcome !== "success" || !l.end || s.history === undefined) continue;
        const history = byKey.get(s.history) ?? new Map<string, number[]>();
        const key = `${s.kind}:${l.name}`;
        const list = history.get(key) ?? [];
        list.push(Math.round((Date.parse(l.end) - Date.parse(l.start)) / 1000));
        history.set(key, list);
        byKey.set(s.history, history);
      }
  return Object.fromEntries([...byKey].map(([h, jobs]) => [h, Object.fromEntries([...jobs].map(([key, secs]) => [key, secs.sort((a, b) => a - b)]))]));
}

/** A queue run is only "behind" a PR whose group was still unmerged when the run started. */
function dropMergedQueueParents(prs: Pr[]): void {
  const mergedAt = new Map(prs.map((p) => [p.key, p.mergedAt]));
  for (const p of prs)
    for (const s of p.spans) {
      if (s.behindPr === undefined) continue;
      const m = mergedAt.get(prKey(p.repo, s.behindPr));
      if (m && m <= s.start) delete s.behindPr;
    }
}

/** Partial read errors as one line, owner or repository first; null when every read answered. */
function readErrorText(errors: Record<string, string> | undefined): string | null {
  const parts = Object.entries(errors ?? {}).map(([what, why]) => `${what}: ${why}`);
  return parts.length ? parts.join("; ") : null;
}

/** One snapshot from the two halves: GitHub's runs and PRs, and this Mac's agents and worktrees. */
/** A stopped run's row stays this long after the stop, then leaves the board if it was replaced or left no work. Plain configuration. */
const STOPPED_GRACE_MS = 30 * 60_000;

export function assemble(server: GithubData, uploaded: LocalData, githubError: string | null, log: EstimateLog | null): Snapshot {
  const local = foldIntoPrs(server.gql, uploaded);
  const gh: GithubData = { ...server, releases: withImages(server.releases ?? [], local.images ?? null) };
  const since = new Date(gh.sinceMs).toISOString();
  const runsByRepo = new Map<string, GhRun[]>();
  for (const r of gh.runs) runsByRepo.set(repoId(r.repo), [...(runsByRepo.get(repoId(r.repo)) ?? []), r]);
  const groupHeadToPr = new Map<string, number>();
  for (const r of gh.runs) {
    const m = QUEUE_BRANCH.exec(r.head_branch);
    if (m) groupHeadToPr.set(r.head_sha, Number(m[1]));
  }
  // Batch member numbers refer to PRs in the train repository.
  const trainRepoPrs = gh.gql.filter((g) => isTrainRepo(g.repository.nameWithOwner));
  const prState = new Map(trainRepoPrs.map((g) => [g.number, g]));
  const batchPrefix = pipelineOf(TRAIN_REPO).batchPrefix ?? "";
  const view: TrainView = {
    // A batch is open while its batch PR is; the members it opened with are in it unless dropped since. The PR list is
    // polled and a run arrives by webhook, so a gate still going on the batch branch keeps its batch open until the PR is read.
    openBatch: (n) =>
      local.train?.batches.findLast((b) => {
        if (!b.members.includes(n)) return false;
        const state = prState.get(b.pr)?.state;
        return state === "OPEN" || (state === undefined && gh.runs.some((r) => isTrainRepo(r.repo) && isBatchGateRun(r, batchPrefix) && r.head_branch === `${batchPrefix}${b.id}` && r.status !== "completed"));
      }),
    created: new Map(trainRepoPrs.map((g) => [g.number, g.createdAt])),
    board: Date.now() - Date.parse(local.collectedAt) > LOCAL_STALE_MS ? null : (local.train?.board ?? null),
    releases: gh.releases ?? [],
    releaseError: gh.releaseError ?? null,
    demo: demoView(local.demo, gh.releases ?? [], local.images?.versions ?? []),
  };
  const built = gh.gql.map((g) => buildPr(g, runsByRepo.get(repoId(g.repository.nameWithOwner)) ?? [], gh.jobsByRun, groupHeadToPr, local, view));
  linkShipping(built);
  // Every open PR has a row, idle or not; a closed or merged one only when something happened to it in the window.
  const prs = built.flatMap(({ pr: p }) =>
    !p.branch.startsWith(RELEASE_BRANCH_PREFIX) && (p.state === "open" || p.spans.length > 0 || p.markers.some((m) => m.at >= since) || p.sessionIds.length > 0) ? [p] : [],
  );
  const visibleBranches = new Set(prs.map((p) => p.branchKey));
  const prBranches = new Set(built.map(({ pr }) => pr.branchKey));
  const openPrs = built.flatMap(({ pr }) => (pr.state === "open" ? [pr] : []));
  const folded = new Map<Pr, FoldedRun[]>();
  for (const [key, lb] of Object.entries(local.branches)) {
    if (visibleBranches.has(key) || (prBranches.has(key) && lb.branch.startsWith(RELEASE_BRANCH_PREFIX))) continue;
    const unpushed = (lb.unpushed ?? 0) > 0;
    const published = inOpenPr(lb, openPrs);
    // A finished round whose work main or an open PR already carries needs no row: main's is done, a PR's shows on that PR.
    if (lb.run?.state === "committed" && (published?.where === "main" || published?.where === "pr")) {
      const carrier = published.where === "pr" ? openPrs.find((p) => repoId(p.repo) === repoId(lb.repo) && p.number === published.pr) : undefined;
      if (carrier) folded.set(carrier, [...(folded.get(carrier) ?? []), { task: lb.run.task, branch: lb.branch, lastCommitAt: lb.lastCommitAt }]);
      continue;
    }
    const row = branchRow(key, local, { ...lb, published });
    const live = local.sessions.some((s) => row.sessionIds.includes(s.id) && s.state === "running" && s.branch === key);
    const stoppedAway = lb.run?.state === "stopped" && Date.parse(local.collectedAt) - Date.parse(lb.run.endedAt ?? lb.run.since) > STOPPED_GRACE_MS
      && (Boolean(lb.run.supersededBy) || (!unpushed && !((lb.uncommitted ?? 0) > 0)));
    const work = lb.run
      ? ["running", "awaiting", "committed", "failed", "stopped"].includes(lb.run.state) && !stoppedAway
      : (lb.uncommitted ?? 0) > 0 || unpushed || (row.sessionIds.length > 0 && ((lb.aheadMain ?? 0) > 0 || live));
    if (prBranches.has(key) ? unpushed : work) prs.push(row);
  }
  for (const [carrier, runs] of folded) carrier.foldedRuns = runs;
  linkStacks(prs);
  dropMergedQueueParents(prs);
  const linked = new Set(prs.flatMap((p) => p.sessionIds));
  const durations = jobDurations(prs);
  const replay = samples({ prs, workflows: gh.workflows, jobDurations: durations });
  const etaFactor = calibration(replay);
  const now = Date.now();
  const snap: Snapshot = {
    generatedAt: new Date(now).toISOString(),
    windowStart: since,
    prs,
    sessions: local.sessions.filter((s) => linked.has(s.id) || s.end >= since),
    medians: gh.stats.medians,
    p90: gh.stats.p90,
    workflows: gh.workflows,
    jobDurations: durations,
    etaFactor,
    etaBand: errorBand(replay, etaFactor),
    sources: { githubAt: gh.fetchedAt, localAt: local.collectedAt, githubError: githubError ?? readErrorText(gh.readErrors) },
    accuracy: { live: null, checks: null },
    registry: {
      builds: Object.fromEntries(
        (gh.releases ?? []).flatMap((r) =>
          r.digest
            ? [[r.sha, [{ repo: repoShort(TRAIN_REPO), kind: "api" as const, label: r.tag, tag: r.tag, digest: r.digest, createdAt: r.imageCreatedAt, sizeBytes: r.sizeBytes, platforms: [], live: view.demo.release?.tag === r.tag }]]]
            : [],
        ),
      ),
      live: view.demo.live,
      readAt: local.demo?.readAt ?? new Date(0).toISOString(),
    },
    demo: local.demo ? { readAt: local.demo.readAt, error: view.demo.why && english(view.demo.why), ...(view.demo.why && { errorText: view.demo.why }) } : null,
    releaseError: gh.releaseError ?? null,
    owner: local.owner,
    work: local.work ?? null,
    wheelhouse: local.wheelhouse ?? null,
    train: local.train ? { readAt: local.train.readAt, paused: local.train.paused ?? false, longestWait: local.train.longestWait, error: local.train.error, boardIssue: local.train.boardIssue ?? null } : null,
  };
  if (log) snap.accuracy = track(log, snap, now);
  return snap;
}
