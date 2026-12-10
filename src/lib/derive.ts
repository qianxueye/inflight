import type { BoardReview, Lane, Pr, PrKey, Published, Session, Snapshot, Span, StageKind, StageMedians } from "../model.ts";
import { sectionMeaning, summaryMeaning } from "./explain.ts";
import { estimateEnd, flowOf, type Progress, progressOf } from "./flow.ts";
import { commitPlace, localRunEta, localWorkSpan, publishedLabel, runLabel, workStage } from "./local-work.ts";
import { TRAIN_REPO, BOARD_PIPELINE, isTrainRepo, pipelineOf, prRef, repoId } from "./pipeline.ts";
import { t, type PlainKey } from "./i18n.ts";
import { landsWith, MEDIAN_OF, merged, usualKey } from "./stage.ts";
import { formatClock, formatDuration, formatEta, formatIn, ms } from "./time.ts";
import { agentOnBranch, leadSession, runningModel, toolName } from "./tools.ts";

export type Tone = "neutral" | "attention" | "ready" | "danger" | "live" | "queue" | "ship" | "committed" | "merged" | "muted";

export type StatusKind =
  | "live"
  | "deploying"
  | "building"
  | "merged"
  | "queued"
  | "checks"
  | "failed"
  | "ejected"
  | "green"
  | "threads"
  | "draft"
  | "working"
  | "held"
  | "open"
  | "committed"
  | "closed";

export interface Status {
  kind: StatusKind;
  /** Where the PR is, said once. */
  text: string;
  /** The one number that matters for this state: how long, which place, which lane. */
  fact: string | null;
  /** What happens next, drawn where the rail ends. */
  next: string | null;
  /** The row's right column in the pipeline view, where the section already names the state: never a repeat of next. */
  brief: string | null;
  tone: Tone;
}

export interface ForecastSegment {
  kind: StageKind;
  start: number;
  end: number;
  overdue: boolean;
}

export interface Forecast {
  segments: ForecastSegment[];
  /** When the PR is expected live in production, if the path there is all machines. */
  landsAt: number | null;
  overdueBy: number;
  /** Jobs already past their typical time; worth naming, but not on their own a slow run. */
  overrunning: string[];
}

export interface StackInfo {
  /** Bottom PR of the stack; every member shares it, so it keys the stack's colour. */
  root: PrKey;
  /** Stack 1, Stack 2…: tells two stacks apart in words as well as colour. */
  index: number;
  hue: number;
  depth: number;
  size: number;
}

export interface Row {
  pr: Pr;
  sessions: Session[];
  lead: Session | undefined;
  status: Status;
  forecast: Forecast;
  stack: StackInfo | null;
  /** Times the merge queue threw this PR out, and the failed CI runs it has had. */
  ejections: number;
  failedRuns: number;
  /** Groups done, running and left in the run this PR is waiting on right now. */
  progress: Progress | null;
  /** The queue entry directly ahead of this one, in the same repository, which has to merge first. */
  queueAhead: number | null;
}

export type SectionKey = "shipping" | "queue" | "mergeQueue" | "ready" | "passed" | "checks" | "failing" | "held" | "review" | "working" | "drafts" | "local" | "landed" | "quiet";

export interface Group {
  key: string;
  title: string;
  /** One line under the title: the fact that makes the section worth reading. */
  summary: string | null;
  /** What the section holds, and what its summary counts, for the hover on its header. */
  explain: string | null;
  summaryExplain: string | null;
  tone: Tone;
  icon: StatusKind;
  rows: Row[];
  /** Finished work: one compact line per PR, folded by default. */
  history: boolean;
  session?: Session;
}


/** Hues kept apart from the state colours (amber, red, green, indigo) so a stack never reads as a status. */
const STACK_HUES = [192, 316, 28, 160, 262];

/** The stage a PR is in right now. Once merged, only master's build and deploy count; a queue run still winding down does not. */
export const runningSpan = (pr: Pr): Span | undefined =>
  pr.spans.find(
    (s) =>
      s.end === null &&
      (s.outcome === "running" || s.outcome === "queued") &&
      s.kind !== "ready" &&
      (pr.state !== "merged" || s.kind === "verify" || s.kind === "deploy"),
  );

/** A master run normally appears within minutes of a merge; past this, a missing one is outside the window, not pending. */
const MASTER_RUN_GRACE_MS = 60 * 60_000;

/** Merged recently, and master's run for the merge commit has not shown up yet. */
const awaitingMasterRun = (pr: Pr, now: number): boolean =>
  pipelineOf(pr.repo).deployAfterMerge &&
  pr.state === "merged" &&
  pr.mergedAt !== null &&
  now - ms(pr.mergedAt) < MASTER_RUN_GRACE_MS &&
  !pr.spans.some((s) => s.kind === "verify" || s.kind === "deploy");

export const lastSpanOf = (pr: Pr, kinds: StageKind[]): Span | undefined => {
  const wanted = new Set(kinds);
  return pr.spans.findLast((s) => wanted.has(s.kind));
};

/** "mutation (app/x.py (services))" -> "mutation": the job, without its matrix or shard detail. */
export const shortJob = (name: string): string => name.replace(/\s*\(.*$/, "");

export const failedLanes = (span: Span | undefined, pr: Pr): string[] =>
  (span?.lanes ?? []).flatMap((l) => (l.outcome === "failure" && !pipelineOf(pr.repo).gateJobs.includes(l.name) ? [l.name.split(" / ").at(-1)!] : []));

/**
 * The CI run that says how the PR's checks went: the latest one, unless another workflow's latest run on the head failed.
 * `spans` in start order; one workflow, as in the train repository, is just the latest run.
 */
export function lastCiOf(pr: Pick<Pr, "spans" | "headSha">): Span | undefined {
  const ci = pr.spans.filter((s) => s.kind === "checks" || s.kind === "queue");
  if (new Set(ci.map((s) => s.history)).size <= 1) return ci.at(-1);
  const onHead = ci.filter((s) => s.sha === pr.headSha);
  const runs = onHead.length ? onHead : ci;
  const latest = new Map(runs.map((s) => [s.history, s]));
  return [...latest.values()].filter((s) => s.outcome === "failure").at(-1) ?? runs.at(-1);
}

const NO_STATS: StageMedians = { checks: 0, queue: 0, verify: 0, deploy: 0 };
/** Stage medians where the repository has them; elsewhere none, so nothing is forecast from another repository's times. */
const statsOf = (pr: Pr, snap: Snapshot): { medians: StageMedians; p90: StageMedians } =>
  pipelineOf(pr.repo).stageStats ? snap : { medians: NO_STATS, p90: NO_STATS };

/** Forecast for one PR from its own run's job graph; queue order is applied afterwards across all entries. */
export function forecast(pr: Pr, now: number, snap: Snapshot): Forecast {
  const none: Forecast = { segments: [], landsAt: null, overdueBy: 0, overrunning: [] };
  const live = runningSpan(pr);
  const pipeline = pipelineOf(pr.repo);
  const { medians, p90 } = statsOf(pr, snap);
  const verifyMs = medians.verify * 1000;
  const deployMs = medians.deploy * 1000;
  if (!live && awaitingMasterRun(pr, now) && pr.mergedAt) {
    const verifyEnd = Math.max(now + 60_000, ms(pr.mergedAt) + verifyMs);
    return {
      segments: [
        { kind: "verify", start: now, end: verifyEnd, overdue: false },
        { kind: "deploy", start: verifyEnd, end: verifyEnd + deployMs, overdue: false },
      ],
      landsAt: verifyEnd + deployMs,
      overdueBy: 0,
      overrunning: [],
    };
  }
  if (!live) {
    // Passed its queue run and waits for the entries ahead; the queue pass sets when.
    if (pr.queue) return { segments: [{ kind: "queue", start: now, end: now, overdue: false }], landsAt: now + verifyMs + deployMs, overdueBy: 0, overrunning: [] };
    return none;
  }
  const key = MEDIAN_OF[live.kind];
  if (!key) return none;
  const elapsed = now - ms(live.start);
  const est = live.lanes?.length ? estimateEnd(flowOf(live, snap, now), now) : null;
  // The job-graph estimate, stretched by the factor that made last window's estimates for this stage unbiased.
  const factor = live.kind === "checks" || live.kind === "queue" ? (snap.etaFactor[live.history ?? ""]?.[live.kind] ?? 1) : 1;
  const usual = usualKey(live.kind, pipeline);
  const end = est ? now + (est.end - now) * factor : usual ? Math.max(ms(live.start) + medians[usual] * 1000, now + 60_000) : null;
  // No job graph yet and no usual time to fall back on: no estimate rather than a made-up one.
  if (end === null) return none;
  const overdueBy = usual ? Math.max(0, elapsed - p90[usual] * 1000) : 0;
  // Red means the stage as a whole is slower than 9 in 10 recent runs, not that one job is a little long.
  const overdue = overdueBy > 0;
  const segments: ForecastSegment[] = [{ kind: live.kind, start: now, end, overdue }];
  let cursor = end;
  const after: Partial<Record<StageKind, StageKind[]>> = { queue: ["verify", "deploy"], verify: ["deploy"] };
  for (const next of pipeline.deployAfterMerge ? (after[live.kind] ?? []) : []) {
    const d = next === "verify" ? verifyMs : deployMs;
    segments.push({ kind: next, start: cursor, end: cursor + d, overdue: false });
    cursor += d;
  }
  return { segments, landsAt: live.kind === "checks" ? null : cursor, overdueBy, overrunning: est?.overrunning ?? [] };
}

/**
 * A queue entry merges no earlier than the one ahead of it. GitHub builds only a few entries at once (state QUEUED means
 * no build yet), so a waiting entry's build starts when the entry that many places ahead of it merges.
 */
function applyQueueOrder(rows: Row[], now: number, snap: Snapshot): void {
  const repos = new Set(rows.flatMap((r) => (r.pr.queue ? [repoId(r.pr.repo)] : [])));
  for (const repo of repos) applyRepoQueueOrder(rows.filter((r) => r.pr.queue && repoId(r.pr.repo) === repo), now, snap);
}

/** One repository's merge queue; positions mean nothing across repositories. */
function applyRepoQueueOrder(rows: Row[], now: number, snap: Snapshot): void {
  const queued = rows.sort((a, b) => a.pr.queue!.position - b.pr.queue!.position);
  const building = queued.filter((r) => r.pr.queue!.state !== "QUEUED").length;
  const { medians } = statsOf(queued[0].pr, snap);
  const queueRunMs = medians.queue * 1000;
  const verify = medians.verify * 1000;
  const deploy = medians.deploy * 1000;
  const mergeAt: number[] = [];
  queued.forEach((r, i) => {
    const waiting = r.pr.queue!.state === "QUEUED";
    const slotFrees = waiting && building > 0 && i - building >= 0 ? mergeAt[i - building] : now;
    const own = waiting ? Math.max(now, slotFrees) + queueRunMs : (r.forecast.segments.find((s) => s.kind === "queue")?.end ?? now);
    mergeAt[i] = Math.max(own, i ? mergeAt[i - 1] : now);
    const overdue = r.forecast.segments[0]?.overdue ?? false;
    r.forecast = {
      segments: [
        { kind: "queue", start: now, end: mergeAt[i], overdue },
        { kind: "verify", start: mergeAt[i], end: mergeAt[i] + verify, overdue: false },
        { kind: "deploy", start: mergeAt[i] + verify, end: mergeAt[i] + verify + deploy, overdue: false },
      ],
      landsAt: mergeAt[i] + verify + deploy,
      overdueBy: r.forecast.overdueBy,
      overrunning: r.forecast.overrunning,
    };
    r.queueAhead = i ? queued[i - 1].pr.number : null;
  });
}

/** The train's fixed reasons, worded for the board; anything else is its own text, passed through. */
const TRAIN_REASON: Record<string, PlainKey> = {
  "label hold": "reason.labelHold",
  draft: "reason.draft",
  "batch PR": "reason.batchPr",
  "remote review comments unreadable this round": "reason.commentsUnreadable",
  "remote review list unreadable this round": "reason.reviewListUnreadable",
  "review thread count unreadable this round": "reason.threadCountUnreadable",
};
const TRAIN_REASON_PATTERN: Array<[RegExp, (m: RegExpExecArray) => string]> = [
  [/^dropped from batch (\S+) on head \w+ \((.*)\); waits for a new push/, (m) => t("reason.droppedFromBatch", { batch: m[1], reason: trainReason(m[2]) })],
  [/^conflict with main on (.*)$/, (m) => t("reason.conflict", { files: m[1] })],
  [/^remote review pending on head \w+(?: \((\d+)m of (\d+)m\))?/, (m) => (m[1] ? t("reason.reviewPendingFor", { m: m[1], of: m[2] }) : t("reason.reviewPending"))],
  [/^remote review P0 findings await adjudication/, () => t("reason.p0Findings")],
  [/^remote review findings await adjudication/, () => t("reason.findings")],
  [/^waiting for the remote review: it failed/, () => t("reason.reviewFailed")],
  [/^waiting for the remote review: none after (\d+)m/, (m) => t("reason.reviewNone", { m: m[1] })],
  [/^paused: only the rest of the failed batch \((.*)\) may start/, (m) => t("reason.paused", { prs: m[1] })],
  [/^PR checks failed on head/, () => t("reason.prChecksFailed")],
  [/^PR check job failed on head \w+: (.*)$/, (m) => t("reason.prJobFailed", { job: m[1] })],
  [/^unresolved review threads: (\d+)/, (m) => t("reason.threads", { n: m[1] })],
  [/^local rerun of the tests that failed in batch (\S+) running/, (m) => t("reason.rerunRunning", { batch: m[1] })],
  [/^local rerun of the tests that failed in batch (\S+) pending/, (m) => t("reason.rerunPending", { batch: m[1] })],
  [/^local rerun could not run 3 times/, () => t("reason.rerunStuck")],
  [/^local rerun could not run/, () => t("reason.rerunRetry")],
  [/^precheck failed on head/, () => t("reason.precheckFailed")],
  [/^member precheck would start/, () => t("reason.precheckSoon")],
  [/^member precheck/, () => t("reason.precheckRunning")],
  [/^stacked on (\S+), the head branch of more than one open PR/, (m) => t("reason.stackedAmbiguous", { branch: m[1] })],
  [/^stacked on (\S+), which has no open PR and is not in main/, (m) => t("reason.stackedOrphan", { branch: m[1] })],
  [/^ancestor #(\d+) not eligible: (.*)$/, (m) => t("reason.ancestor", { n: m[1], reason: trainReason(m[2]) })],
  [/^not based on the head \w+ of #(\d+)/, (m) => t("reason.notBased", { n: m[1] })],
  [/^non-P0 thread not closed: (\S+)/, (m) => t("reason.nonP0Thread", { thread: m[1] })],
];
/** Holds that wait on the coordinator, as opposed to reviews or checks still running. */
export const HOLD_REASONS = new Set(["label hold"]);
const UNKNOWN_REASON_CHARS = 40;
export function trainReason(reason: string): string {
  if (TRAIN_REASON[reason]) return t(TRAIN_REASON[reason]);
  for (const [re, say] of TRAIN_REASON_PATTERN) {
    const m = re.exec(reason);
    if (m) return say(m);
  }
  return reason.length > UNKNOWN_REASON_CHARS ? `${reason.slice(0, UNKNOWN_REASON_CHARS)}…` : reason;
}

/** The last time anything happened on the branch: a mark, or an agent working on it. */
const lastOn = (pr: Pr, sessions: Session[]): number =>
  Math.max(
    ms(pr.createdAt), ms(pr.markers.at(-1)?.at ?? pr.createdAt),
    ...(pr.local?.lastCommitAt ? [ms(pr.local.lastCommitAt)] : []),
    ...(pr.local?.run ? [ms(pr.local.run.since)] : []),
    ...sessions.flatMap((s) => (s.branchActivity[pr.branchKey] ?? []).map((b) => ms(b[1]))),
  );

/** GitHub's combined check state, for a head no Actions run was read for; null when the runs say it, or there is none. */
function rollupOf(pr: Pr): "success" | "failure" | "pending" | null {
  if (pr.headRunsRead || !pr.checksRollup) return null;
  if (pr.checksRollup === "SUCCESS") return "success";
  if (pr.checksRollup === "FAILURE" || pr.checksRollup === "ERROR") return "failure";
  return "pending";
}

/** What the train read of the head's remote review, as a fact; counts are findings posted, answered or not. */
function reviewFact(r: BoardReview, now: number): string | null {
  if (r.verdict === "none") return t("review.none");
  if (r.verdict === "clean") return r.passedAt ? t("review.passedAgo", { d: formatDuration(now - ms(r.passedAt)) }) : t("review.passed");
  const levels = r.counts ? (["P0", "P1", "P2", "P3"] as const).filter((l) => r.counts![l] > 0).map((l) => `${l} ${r.counts![l]}`) : [];
  return levels.length ? t("review.found", { levels: levels.join(" · ") }) : null;
}

const joinFacts = (...parts: Array<string | null | undefined>): string | null => parts.filter(Boolean).join(t("join.facts")) || null;
/** "lint, test +3": the first two job names, and how many more failed. */
const laneList = (lanes: string[]): string => lanes.slice(0, 2).join(t("join.list")) + (lanes.length > 2 ? t("status.lanesMore", { n: lanes.length }) : "");

/** The snapshot's 30-hour window: a PR with no run, mark or agent in it is quiet. Plain configuration. */
const IDLE_AFTER_MS = 30 * 60 * 60_000;
const ROLLUP_WORD = { success: "rollup.success", failure: "rollup.failure", pending: null, none: null } as const;

/** A branch whose last round committed, told by where git found the commit: only here, pushed, in an open PR or in main. */
function committedStatus(p: Published | null | undefined): Omit<Status, "brief"> {
  const text = publishedLabel(p, true);
  if (!text) return { kind: "committed", text: t("status.committed"), fact: t("status.noOpenPr"), next: null, tone: "committed" };
  const tone = ({ main: "merged", pr: "ready", pushed: "neutral", committed: "committed" } as const)[commitPlace(p)];
  return { kind: "committed", text, fact: p?.where === "pushed" ? t("status.noOpenPr") : null, next: null, tone };
}

function statusOf(pr: Pr, sessions: Session[], f: Forecast, now: number, parent: Pr | undefined, ahead: number | null): Omit<Status, "brief"> {
  const agentOn = agentOnBranch(sessions, pr.branchKey, pr.local);
  const pipeline = pipelineOf(pr.repo);
  const live = runningSpan(pr);
  const since = (iso: string) => formatDuration(now - ms(iso));
  const eta = f.landsAt ? t(pipeline.deployAfterMerge ? "status.etaLive" : "status.etaMerge", { in: formatIn(f.landsAt, now) }) : null;
  const mergedText = merged();
  if (pr.state === "closed") return { kind: "closed", text: t("status.closed"), fact: null, next: null, tone: "muted" };
  if (pr.branchOnly) {
    // A branch row's state is its newest local round's, worded as the round chip words it.
    const run = pr.local?.run;
    const idle = t("status.idleFor", { d: formatDuration(now - lastOn(pr, sessions)) });
    if (run?.state === "running") return { kind: "working", text: runLabel("running", runningModel(pr.local)), fact: t("status.runningFor", { d: formatDuration(now - ms(run.since)) }), next: null, tone: "live" };
    if (agentOn) return { kind: "working", text: t("status.agentWorking"), fact: t("status.noOpenPr"), next: null, tone: "neutral" };
    if (pr.local?.runs?.at(-1)?.state === "committed") return committedStatus(pr.local.published);
    if (run?.state === "awaiting") return { kind: "open", text: runLabel("awaiting"), fact: idle, next: null, tone: "attention" };
    if (run?.state === "stopped") return { kind: "open", text: runLabel("stopped"), fact: run.supersededBy ? t("status.supersededBy", { task: run.supersededBy }) : null, next: null, tone: "muted" };
    if (run?.state === "failed") return { kind: "open", text: runLabel("failed"), fact: idle, next: null, tone: "danger" };
    return { kind: "open", text: t("status.noOpenPr"), fact: idle, next: null, tone: "muted" };
  }
  if (pr.state === "merged" && pr.release) {
    // A v* release holds the merge; the Demo host runs a release, or the read says why it cannot tell.
    const r = pr.release;
    if (r.state === "none") return { kind: "merged", text: mergedText, fact: t("status.release.none"), next: null, tone: "muted" };
    if (r.state === "unknown") return { kind: "merged", text: mergedText, fact: t("status.release.unknown"), next: null, tone: "muted" };
    if (r.outcome === "running" || r.outcome === "queued") return { kind: "building", text: t("status.release.running"), fact: r.tag, next: null, tone: "ship" };
    if (r.outcome === "failure") return { kind: "failed", text: t("status.release.failed"), fact: r.tag, next: t("status.release.fix"), tone: "danger" };
    const d = pr.demo;
    if (d?.state === "running") return { kind: "live", text: t("status.release.onDemo"), fact: d.since ? `${d.tag} · ${formatClock(ms(d.since))}` : d.tag, next: null, tone: "ship" };
    return { kind: "merged", text: t("status.release.released", { tag: r.tag }), fact: d?.state === "behind" ? t("status.release.demoBehind", { tag: d.tag }) : t("status.release.demoUnknown"), next: null, tone: "muted" };
  }
  if (pr.state === "merged") {
    const deploy = lastSpanOf(pr, ["deploy"]);
    if (deploy?.outcome === "success" && deploy.end)
      return { kind: "live", text: t("status.live"), fact: formatClock(ms(deploy.end)), next: null, tone: "ship" };
    if (live?.kind === "deploy") return { kind: "deploying", text: t("status.deploying"), fact: eta, next: eta, tone: "ship" };
    if (live?.kind === "verify") {
      // Name the job master is on, so "Building" says what it is building; the bar calls this stage "Build" too.
      const step = live.lanes?.flatMap((l) => (l.end ? [] : [l.name.split(" / ").at(-1)])).at(-1);
      return { kind: "building", text: t("status.building"), fact: step ? t("status.buildingStep", { step }) : eta, next: eta, tone: "ship" };
    }
    if (awaitingMasterRun(pr, now))
      return {
        kind: "building",
        text: mergedText,
        fact: t("status.mainNotStarted", { d: formatDuration(now - ms(pr.mergedAt!)) }),
        next: eta,
        tone: "ship",
      };
    if (pr.shippedBy?.outcome === "failure") return { kind: "failed", text: t("status.mainFailed"), fact: null, next: t("status.fixMain"), tone: "danger" };
    // Without a deploy after merge the board knows nothing past the merge, so it claims nothing.
    return { kind: "merged", text: mergedText, fact: pipeline.deployAfterMerge ? t("status.nothingToDeploy") : null, next: null, tone: "muted" };
  }
  const train = pr.train;
  if (train?.state === "batch")
    return {
      kind: "queued",
      text: t("status.batch", { n: train.batchPr }),
      fact: `${live?.kind === "queue" ? t("status.gateRunning", { d: since(live.start) }) : t("status.gateNotStarted")}${train.paused ? t("status.pausedSuffix") : ""}`,
      next: eta,
      tone: f.overdueBy ? "attention" : "queue",
    };
  if (pr.batchMembers && pr.state === "open")
    return {
      kind: "queued",
      text: t("status.batchGate"),
      fact: live?.kind === "queue" ? t("status.runningFor", { d: since(live.start) }) : t("status.mergesMembers", { prs: pr.batchMembers.map((n) => `#${n}`).join(" ") }),
      next: eta,
      tone: f.overdueBy ? "attention" : "queue",
    };
  if (train?.state === "queued")
    return train.paused
      ? { kind: "queued", text: t("status.queuePaused"), fact: t("status.queuedPaused", { d: since(train.since) }), next: null, tone: "attention" }
      : { kind: "queued", text: t("status.inTrainQueue"), fact: t("status.queuedFor", { d: since(train.since) }), next: null, tone: "queue" };
  if (pr.queue || live?.kind === "queue") {
    const pos = pr.queue?.position;
    // GitHub's entry state is the truth: QUEUED has no build yet, MERGEABLE built green and waits for the entries ahead.
    const state = pr.queue?.state;
    const fact =
      state === "QUEUED"
        ? t("status.queue.waitingSlot")
        : state === "MERGEABLE"
          ? ahead
            ? t("status.queue.mergesAfter", { ref: prRef(pr.repo, ahead) })
            : t("status.queue.merging")
          : state === "UNMERGEABLE"
            ? t("status.queue.unmergeable")
            : f.overdueBy
              ? t("status.queue.slow", { eta: eta ?? t("status.noEstimate") })
              : eta;
    return {
      kind: "queued",
      text: pos ? t("status.queue.position", { pos }) : t("status.queue.in"),
      fact,
      next: eta,
      tone: f.overdueBy ? "attention" : "queue",
    };
  }
  // No Actions run read for the head: GitHub's combined state stands in for the runs, which are about an older head.
  // A head the train holds or dropped keeps the train's word, as it did before the rollup was read.
  const trainHolds = train?.state === "dropped" || (train?.state === "excluded" && train.reason !== "draft");
  // Nothing on the PR in the window: its combined check state is old news, so the row reads as quiet, as before rollups.
  const idle = !pr.spans.length && !agentOn && !pr.markers.some((m) => now - ms(m.at) < IDLE_AFTER_MS);
  const rollup = trainHolds || idle ? null : rollupOf(pr);
  if (rollup === "pending") return { kind: "checks", text: t("status.checks"), fact: null, next: null, tone: "neutral" };
  // A run still waiting for a runner has started nothing; it is not running, however long it has waited.
  if (live?.kind === "checks" && !rollup && live.outcome === "queued")
    return { kind: "checks", text: t("status.checksQueued"), fact: t("status.waitingRunner", { d: since(live.start) }), next: null, tone: "attention" };
  if (live?.kind === "checks" && !rollup) {
    const end = f.segments[0]?.end;
    return {
      kind: "checks",
      text: t("status.checks"),
      fact: f.overdueBy ? t("status.overUsual", { d: formatDuration(f.overdueBy) }) : end ? t("status.doneIn", { in: formatIn(end, now) }) : since(live.start),
      next: end ? t("status.doneIn", { in: formatIn(end, now) }) : null,
      tone: f.overdueBy ? "attention" : "neutral",
    };
  }
  const lastCi = rollup ? undefined : lastCiOf(pr);
  const heldBy = (extra: string | null): Omit<Status, "brief"> | null => {
    if (train?.state === "dropped")
      return { kind: "held", text: t("status.held.dropped"), fact: joinFacts(trainReason(train.reason), extra), next: agentOn ? t("next.agentFixing") : t("status.held.needsPush"), tone: agentOn ? "neutral" : "attention" };
    if (train?.state === "excluded" && train.reason !== "draft")
      return HOLD_REASONS.has(train.reason)
        ? { kind: "held", text: t("status.held.notQueued"), fact: joinFacts(trainReason(train.reason), extra), next: agentOn ? t("next.agentFixing") : t("status.held.coordinator"), tone: agentOn ? "neutral" : "attention" }
        : { kind: "held", text: t("status.held.kept"), fact: joinFacts(trainReason(train.reason), extra), next: agentOn ? t("next.agentFixing") : null, tone: "neutral" };
    return null;
  };
  // A head the train holds, dropped or skips as a draft stays where the train put it; a real failure is one more fact.
  const trainOwns = pr.trainReview !== null && (train?.state === "dropped" || (train?.state === "excluded" && (HOLD_REASONS.has(train.reason) || train.reason === "draft")));
  if (trainOwns && (rollup === "failure" || lastCi?.outcome === "failure")) {
    const lanes = lastCi ? [...new Set(failedLanes(lastCi, pr).map(shortJob))] : [];
    const failed = rollup === "failure" || !lanes.length ? t("rollup.failure") : t("status.lanesFailed", { lanes: laneList(lanes) });
    if (train?.state === "excluded" && train.reason === "draft") return { kind: "draft", text: t("status.draft"), fact: failed, next: agentOn ? t("next.agentWorking") : null, tone: "neutral" };
    return heldBy(failed)!;
  }
  if (rollup === "failure")
    return { kind: "failed", text: t("status.checksFailed"), fact: null, next: agentOn ? t("next.agentFixing") : t("next.checksNeedFix"), tone: agentOn ? "neutral" : "danger" };
  if (lastCi?.outcome === "failure") {
    const lanes = [...new Set(failedLanes(lastCi, pr).map(shortJob))];
    const where = lanes.length ? laneList(lanes) : t("status.seeRun");
    return {
      kind: lastCi.kind === "queue" ? "ejected" : "failed",
      text: lastCi.kind === "queue" ? t("status.ejected") : t("status.failed"),
      fact: where,
      next: agentOn ? t("next.agentFixing") : lanes[0] ? t("next.laneNeedsFix", { lane: lanes[0] }) : t("next.runNeedsFix"),
      tone: agentOn ? "neutral" : "danger",
    };
  }
  const held = heldBy(null);
  if (held) return held;
  if (pr.isDraft && (lastCi?.outcome === "success" || rollup === "success"))
    return { kind: "draft", text: t("status.draft"), fact: t("status.draftGreen"), next: agentOn ? t("next.agentWorking") : t("next.markReady"), tone: "neutral" };
  if (pr.needsYou.includes("ready-to-merge") || rollup === "success") {
    const ready = rollup ? undefined : lastSpanOf(pr, ["ready"]);
    const wait = ready ? since(ready.start) : null;
    // Nothing is waiting here but a person: the checks passed and the PR sits outside the queue.
    const blocked = parent?.state === "open";
    return {
      kind: "green",
      text: t("status.ready"),
      fact: wait ? t("status.readyFor", { d: wait }) : null,
      next: blocked ? `${landsWith()}${t("status.landsWithStack", { ref: prRef(parent!.repo, parent!.number) })}` : pipeline.readyNeedsPerson ? t("next.addToQueue") : null,
      tone: "ready",
    };
  }
  if (pr.needsYou.includes("review-threads")) {
    const n = pr.unresolvedThreads;
    return { kind: "threads", text: t("status.inReview"), fact: t("status.openThreads", { n }), next: agentOn ? t("next.agentFixing") : t("next.resolveThreads"), tone: agentOn ? "neutral" : "attention" };
  }
  const word = idle ? ROLLUP_WORD[rollupOf(pr) ?? "none"] : null;
  const quiet = joinFacts(t("status.idleFor", { d: since(pr.markers.at(-1)?.at ?? pr.createdAt) }), word && t(word));
  if (pr.isDraft) return { kind: "draft", text: t("status.draft"), fact: agentOn ? t("next.agentWorking") : quiet, next: null, tone: "muted" };
  if (agentOn) return { kind: "working", text: t("status.agentWorking"), fact: t("status.noCi"), next: t("next.agentWorking"), tone: "neutral" };
  return { kind: "open", text: t("status.open"), fact: quiet, next: null, tone: "muted" };
}

/** Held and draft rows carry the train's reading of the review; a held PR whose review passed waits only for release. */
function withReview(st: Omit<Status, "brief">, pr: Pr, now: number): Omit<Status, "brief"> {
  const r = pr.trainReview;
  if (!r || (st.kind !== "held" && st.kind !== "draft")) return st;
  const fact = joinFacts(st.fact, reviewFact(r, now));
  const release = st.kind === "held" && pr.train?.state === "excluded" && HOLD_REASONS.has(pr.train.reason) && r.verdict === "clean";
  return release ? { ...st, text: t("status.awaitingRelease"), fact } : { ...st, fact };
}

export function status(pr: Pr, sessions: Session[], f: Forecast, now: number, parent: Pr | undefined, ahead: number | null): Status {
  const st = withReview(statusOf(pr, sessions, f, now, parent, ahead), pr, now);
  const live = runningSpan(pr);
  if (st.kind === "queued") return { ...st, brief: st.text };
  if (st.kind === "checks" && live) return { ...st, brief: t(live.outcome === "queued" ? "status.queuedFor" : "status.runningFor", { d: formatDuration(now - ms(live.start)) }) };
  // A merged PR still waiting for master's run says why; a running build says which job it is on.
  if (st.kind === "building" || st.kind === "deploying") return { ...st, brief: st.text === merged() ? t("status.waitingMain") : st.text };
  return { ...st, brief: st.fact === st.next ? null : st.fact };
}

function stacks(prs: Pr[]): Map<PrKey, StackInfo> {
  const byKey = new Map(prs.map((p) => [p.key, p]));
  const rootOf = (p: Pr): [Pr, number] => {
    let depth = 0;
    let cur = p;
    while (cur.stackParent !== null && byKey.has(cur.stackParent)) {
      cur = byKey.get(cur.stackParent)!;
      depth += 1;
    }
    return [cur, depth];
  };
  const members = new Map<PrKey, Array<[PrKey, number]>>();
  const roots = new Map<PrKey, Pr>();
  for (const p of prs) {
    if (p.stackParent === null && p.stackChildren.length === 0) continue;
    const [root, depth] = rootOf(p);
    const list = members.get(root.key) ?? [];
    list.push([p.key, depth]);
    members.set(root.key, list);
    roots.set(root.key, root);
  }
  const out = new Map<PrKey, StackInfo>();
  [...members.keys()]
    .sort((a, b) => roots.get(a)!.number - roots.get(b)!.number || a.localeCompare(b))
    .forEach((root, i) => {
      const list = members.get(root)!;
      for (const [n, depth] of list) out.set(n, { root, index: i + 1, hue: STACK_HUES[i % STACK_HUES.length], depth, size: list.length });
    });
  return out;
}

export function buildRows(snap: Snapshot, now: number): Row[] {
  const sessionsById = new Map(snap.sessions.map((s) => [s.id, s]));
  const prsByKey = new Map(snap.prs.map((p) => [p.key, p]));
  const branchOwners = new Map<string, Pr>();
  for (const pr of snap.prs) {
    const key = pr.rowKey ?? (pr.branch ? pr.branchKey ?? pr.key : pr.key);
    const owner = branchOwners.get(key);
    const openFirst = Number(pr.state === "open") - Number(owner?.state === "open");
    if (!owner || openFirst > 0 || (openFirst === 0 && pr.createdAt > owner.createdAt)) {
      branchOwners.set(key, pr);
    }
  }
  const stackOf = stacks(snap.prs);
  const rows: Row[] = snap.prs.map((item) => {
    const key = item.rowKey ?? (item.branch ? item.branchKey ?? item.key : item.key);
    const rowKey = branchOwners.get(key) === item ? key : item.key;
    const pr = item.rowKey === rowKey ? item : { ...item, rowKey };
    const sessions = pr.sessionIds.map((id) => sessionsById.get(id)).filter((s): s is Session => Boolean(s));
    const live = runningSpan(pr);
    return {
      pr,
      sessions,
      lead: leadSession(sessions, pr.branchKey),
      forecast: forecast(pr, now, snap),
      status: { kind: "open", text: "", fact: null, next: null, brief: null, tone: "muted" },
      stack: stackOf.get(pr.key) ?? null,
      ejections: pr.markers.filter((m) => m.kind === "ejected").length,
      failedRuns: pr.spans.filter((s) => (s.kind === "checks" || s.kind === "queue") && s.outcome === "failure").length,
      progress: live?.lanes?.length ? progressOf(flowOf(live, snap, now)) : null,
      queueAhead: null,
    };
  });
  applyQueueOrder(rows, now, snap);
  for (const r of rows) {
    const parent = r.pr.stackParent === null ? undefined : prsByKey.get(r.pr.stackParent);
    r.status = status(r.pr, r.sessions, r.forecast, now, parent, r.queueAhead);
  }
  return rows;
}

/** The board reads top to bottom in the order a PR travels: closest to production first. */
const SECTION_OF: Record<StatusKind, SectionKey> = {
  deploying: "shipping",
  building: "shipping",
  queued: "queue",
  green: "ready",
  checks: "checks",
  failed: "failing",
  ejected: "failing",
  threads: "review",
  working: "working",
  draft: "drafts",
  held: "held",
  live: "landed",
  merged: "landed",
  open: "quiet",
  committed: "quiet",
  closed: "quiet",
};

const SECTIONS: Array<{ key: SectionKey; tone: Tone; icon: StatusKind; history: boolean }> = [
  { key: "shipping", tone: "ship", icon: "deploying", history: false },
  { key: "queue", tone: "queue", icon: "queued", history: false },
  { key: "mergeQueue", tone: "queue", icon: "queued", history: false },
  { key: "ready", tone: "ready", icon: "green", history: false },
  { key: "passed", tone: "ready", icon: "green", history: false },
  { key: "checks", tone: "neutral", icon: "checks", history: false },
  { key: "failing", tone: "danger", icon: "failed", history: false },
  { key: "local", tone: "neutral", icon: "working", history: false },
  { key: "held", tone: "attention", icon: "held", history: false },
  { key: "review", tone: "attention", icon: "threads", history: false },
  { key: "working", tone: "neutral", icon: "working", history: false },
  { key: "drafts", tone: "muted", icon: "draft", history: false },
  { key: "landed", tone: "ship", icon: "live", history: true },
  { key: "quiet", tone: "muted", icon: "open", history: true },
];

/** Outside the train's repository, a green or queued PR waits for a merge, not for the train. */
const sectionOf = (r: Row): SectionKey => {
  if (r.pr.branchOnly) return "local";
  const key = SECTION_OF[r.status.kind];
  if (pipelineOf(r.pr.repo).mergeTrain) return key;
  return key === "ready" ? "passed" : key === "queue" ? "mergeQueue" : key;
};

const waitStart = (r: Row): number => ms(lastSpanOf(r.pr, ["ready", "checks", "queue"])?.start ?? r.pr.createdAt);

/** Batch members first, then the train queue in the order it was joined. */
const trainOrder = (r: Row): number => (r.pr.train?.state === "batch" ? 0 : r.pr.train?.state === "queued" ? ms(r.pr.train.since) : Number.MAX_SAFE_INTEGER);

const SORT: Record<SectionKey, (a: Row, b: Row) => number> = {
  shipping: (a, b) => (a.forecast.landsAt ?? 0) - (b.forecast.landsAt ?? 0),
  queue: (a, b) => (a.pr.queue?.position ?? 99) - (b.pr.queue?.position ?? 99) || trainOrder(a) - trainOrder(b),
  mergeQueue: (a, b) => a.pr.repo.localeCompare(b.pr.repo) || (a.pr.queue?.position ?? 99) - (b.pr.queue?.position ?? 99),
  ready: (a, b) => waitStart(a) - waitStart(b),
  passed: (a, b) => waitStart(a) - waitStart(b),
  checks: (a, b) => (a.forecast.segments[0]?.end ?? 0) - (b.forecast.segments[0]?.end ?? 0),
  held: (a, b) => b.pr.number - a.pr.number,
  failing: (a, b) => Number(a.status.tone !== "danger") - Number(b.status.tone !== "danger") || waitStart(b) - waitStart(a),
  review: (a, b) => b.pr.unresolvedThreads - a.pr.unresolvedThreads,
  working: (a, b) => waitStart(b) - waitStart(a),
  drafts: (a, b) => waitStart(b) - waitStart(a),
  local: (a, b) => lastOn(b.pr, b.sessions) - lastOn(a.pr, a.sessions),
  landed: (a, b) => ms(b.pr.mergedAt ?? b.pr.createdAt) - ms(a.pr.mergedAt ?? a.pr.createdAt),
  quiet: (a, b) => ms(b.pr.createdAt) - ms(a.pr.createdAt),
};

/** Stacked PRs stay together, bottom first, in the slot of whichever member sorts first. */
function keepStacksTogether(sorted: Row[]): Row[] {
  const out: Row[] = [];
  const placed = new Set<PrKey>();
  for (const r of sorted) {
    if (placed.has(r.pr.key)) continue;
    const members = r.stack
      ? sorted.filter((m) => m.stack?.root === r.stack!.root).sort((a, b) => a.stack!.depth - b.stack!.depth)
      : [r];
    for (const m of members) {
      out.push(m);
      placed.add(m.pr.key);
    }
  }
  return out;
}

function sectionSummary(key: SectionKey, rows: Row[], now: number): string | null {
  const first = rows[0];
  if (!first) return null;
  if (key === "queue" && rows.some((r) => (r.pr.train?.state === "queued" || r.pr.train?.state === "batch") && r.pr.train.paused)) return t("status.queuePaused");
  if (key === "shipping" || key === "queue" || key === "mergeQueue") {
    const last = Math.max(...rows.map((r) => r.forecast.landsAt ?? 0));
    return last ? t(BOARD_PIPELINE.deployAfterMerge ? "summary.allLive" : "summary.allMerged", { eta: formatEta(last, now) }) : null;
  }
  if (key === "ready" || key === "passed") return t("summary.longestReady", { d: formatDuration(now - waitStart(first)) });
  if (key === "checks") return first.status.next;
  if (key === "failing") {
    const alone = rows.filter((r) => r.status.tone === "danger").length;
    // Counts PRs nobody is on right now, whether they never had an agent or theirs is idle or on another branch.
    return alone ? t("summary.nobodyFixing", { n: alone }) : t("summary.allFixing");
  }
  if (key === "review") return t("status.openThreads", { n: rows.reduce((n, r) => n + r.pr.unresolvedThreads, 0) });
  if (key === "landed") {
    const lives = rows.map((r) => lastSpanOf(r.pr, ["deploy"])?.end).filter((e): e is string => Boolean(e));
    return lives.length ? t("summary.lastDeploy", { at: formatClock(Math.max(...lives.map(ms))) }) : null;
  }
  return null;
}

export type GroupBy = "stage" | "conversation" | "repo" | "none";
export type OrderBy = "merge" | "activity" | "created" | "number";

export const groupLabels = (): Record<GroupBy, string> => ({ stage: t("group.stage"), conversation: t("group.conversation"), repo: t("group.repo"), none: t("group.none") });
export const orderLabels = (): Record<OrderBy, string> => ({ merge: t("order.merge"), activity: t("order.activity"), created: t("order.created"), number: t("order.number") });

const lastActivity = (r: Row): number =>
  Math.max(ms(r.pr.markers.at(-1)?.at ?? r.pr.createdAt), ...r.sessions.flatMap((s) => (s.branchActivity[r.pr.branchKey] ?? []).map((b) => ms(b[1]))));

const isHistory = (r: Row) => sectionOf(r) === "landed" || sectionOf(r) === "quiet";

/** Pipeline position of a row: merge-status order is this, then each section's own order. */
const PIPELINE = new Map(SECTIONS.map((s, i) => [s.key, i]));

function comparator(order: OrderBy): (a: Row, b: Row) => number {
  if (order === "activity") return (a, b) => lastActivity(b) - lastActivity(a);
  if (order === "created") return (a, b) => ms(b.pr.createdAt) - ms(a.pr.createdAt);
  if (order === "number") return (a, b) => b.pr.number - a.pr.number || a.pr.key.localeCompare(b.pr.key);
  return (a, b) => PIPELINE.get(sectionOf(a))! - PIPELINE.get(sectionOf(b))! || SORT[sectionOf(a)](a, b);
}

function sorted(rows: Row[], order: OrderBy): Row[] {
  const prs = keepStacksTogether(rows.filter((r) => !r.pr.branchOnly).sort(comparator(order)));
  const cards = rows.filter((r) => r.pr.branchOnly).sort(SORT.local);
  const awaiting = (r: Row) => r.pr.local?.run?.state === "awaiting";
  return [...cards.filter(awaiting), ...prs, ...cards.filter((r) => !awaiting(r))];
}

function stageGroups(rows: Row[], now: number, order: OrderBy): Group[] {
  return SECTIONS.flatMap((s) => {
    const list = sorted(
      rows.filter((r) => sectionOf(r) === s.key),
      order,
    );
    return list.length
      ? [{ ...s, title: t(`section.${s.key}`), rows: list, summary: sectionSummary(s.key, list, now), explain: sectionMeaning(s.key, list.map((r) => r.pr)), summaryExplain: summaryMeaning(s.key) }]
      : [];
  });
}

function conversationGroups(rows: Row[], order: OrderBy): Group[] {
  const bySession = new Map<string, Row[]>();
  for (const r of rows) {
    const key = r.lead?.id ?? "none";
    const list = bySession.get(key) ?? [];
    list.push(r);
    bySession.set(key, list);
  }
  const groups: Group[] = [...bySession].map(([key, list]) => {
    const session = list[0].lead;
    return {
      key,
      title: session?.title ?? t("group.noSession"),
      summary: session ? (session.state === "running" ? t("group.workingNow") : t("group.idleSince", { at: formatClock(ms(session.end)) })) : null,
      explain: session ? t("group.sessionExplain", { tool: toolName(session.tool, session.model) }) : t("group.noSessionExplain"),
      summaryExplain: null,
      tone: session?.state === "running" ? "live" : "muted",
      icon: "working",
      rows: sorted(list, order),
      history: false,
      session,
    };
  });
  return groups.sort(
    (a, b) =>
      Number(b.session?.state === "running") - Number(a.session?.state === "running") ||
      Number(a.key === "none") - Number(b.key === "none") ||
      b.rows.length - a.rows.length,
  );
}

/** One group per repository, the train's first, then the busiest. */
function repoGroups(rows: Row[], order: OrderBy): Group[] {
  const byRepo = new Map<string, Row[]>();
  for (const r of rows) byRepo.set(repoId(r.pr.repo), [...(byRepo.get(repoId(r.pr.repo)) ?? []), r]);
  return [...byRepo]
    .map(([key, list]): Group => {
      const repo = list[0].pr.repo;
      return {
        key: `repo:${key}`,
        title: repo,
        summary: t("group.items", { n: list.length }),
        explain: t("group.repoExplain", { repo }),
        summaryExplain: null,
        tone: "neutral",
        icon: "open",
        rows: sorted(list, order),
        history: false,
      };
    })
    .sort((a, b) => Number(b.key === `repo:${repoId(TRAIN_REPO)}`) - Number(a.key === `repo:${repoId(TRAIN_REPO)}`) || b.rows.length - a.rows.length || a.title.localeCompare(b.title));
}

/** Group and order the board the way Linear's display options do; finished work always folds at the bottom. */
export function groupRows(rows: Row[], now: number, group: GroupBy, order: OrderBy): Group[] {
  if (group === "stage") return stageGroups(rows, now, order);
  const active = rows.filter((r) => !isHistory(r));
  const history = stageGroups(rows.filter(isHistory), now, order);
  if (group === "conversation") return [...conversationGroups(active, order), ...history];
  if (group === "repo") return [...repoGroups(active, order), ...history];
  const all: Group = {
    key: "all",
    title: t("group.all"),
    summary: null,
    explain: t("group.allExplain"),
    summaryExplain: null,
    tone: "neutral",
    icon: "open",
    rows: sorted(active, order),
    history: false,
  };
  return [all, ...history];
}

export interface SummaryPr {
  pr: PrKey;
  /** "#12" in the train repository, "web#12" elsewhere. */
  ref: string;
  title: string;
  /** Why it is in this list, in a few words. */
  why: string;
}

export interface NeedYou {
  ready: number;
  failing: number;
  review: number;
  held: number;
  prs: SummaryPr[];
}

export interface Summary {
  /** What needs a person: the train repository's, which the coordinator handles, and every other project's apart. */
  needYou: NeedYou;
  otherNeedYou: NeedYou;
  next: Array<{ pr: PrKey; ref: string; at: number; title: string; stage: string }>;
  landed: number;
  landedPrs: SummaryPr[];
  lastDeploy: number | null;
}

/** When a landed PR went live, or merged for one that never deployed. */
const liveAt = (r: Row): number => {
  const d = lastSpanOf(r.pr, ["deploy"]);
  return d?.end && d.outcome === "success" ? ms(d.end) : ms(r.pr.mergedAt ?? r.pr.createdAt);
};

/** The PRs of these rows that wait on a person. */
function needYouOf(rows: Row[]): NeedYou {
  const inSection = (k: SectionKey) => rows.filter((r) => sectionOf(r) === k);
  // With a merge train, a green PR waits for the train, not for a person.
  const ready = [...inSection("ready"), ...inSection("passed")].filter((r) => pipelineOf(r.pr.repo).readyNeedsPerson);
  const failing = inSection("failing").filter((r) => r.status.tone === "danger");
  const review = inSection("review");
  // Only holds and drops wait on the coordinator; a head the train skips for a pending review waits on the review.
  const held = inSection("held").filter((r) => r.pr.needsYou.includes("train-hold"));
  const item = (r: Row, why: string | null): SummaryPr => ({ pr: r.pr.key, ref: prRef(r.pr.repo, r.pr.number), title: r.pr.title, why: why ?? r.status.text });
  return {
    ready: ready.length,
    failing: failing.length,
    review: review.length,
    held: held.length,
    prs: [...held.map((r) => item(r, r.status.fact)), ...ready.map((r) => item(r, r.status.fact)), ...failing.map((r) => item(r, r.status.next)), ...review.map((r) => item(r, r.status.fact))],
  };
}

export function summarize(rows: Row[]): Summary {
  const inSection = (k: SectionKey) => rows.filter((r) => sectionOf(r) === k);
  const deploys = rows.flatMap((r) => {
    const d = lastSpanOf(r.pr, ["deploy"]);
    return d?.outcome === "success" && d.end ? [d] : [];
  });
  const item = (r: Row, why: string | null): SummaryPr => ({ pr: r.pr.key, ref: prRef(r.pr.repo, r.pr.number), title: r.pr.title, why: why ?? r.status.text });
  const landed = inSection("landed");
  return {
    needYou: needYouOf(rows.filter((r) => isTrainRepo(r.pr.repo))),
    otherNeedYou: needYouOf(rows.filter((r) => !isTrainRepo(r.pr.repo))),
    next: rows
      .flatMap((r) =>
        r.forecast.landsAt
          ? [{ pr: r.pr.key, ref: prRef(r.pr.repo, r.pr.number), at: r.forecast.landsAt, title: r.pr.title, stage: r.status.text, position: r.pr.queue?.position ?? Number.MAX_SAFE_INTEGER }]
          : [],
      )
      .sort((a, b) => a.at - b.at || a.position - b.position),
    landed: landed.length,
    landedPrs: landed
      .toSorted((a, b) => liveAt(b) - liveAt(a))
      .map((r) => item(r, r.status.kind === "live" ? `${r.status.text} ${r.status.fact}` : r.status.fact)),
    lastDeploy: deploys.length ? Math.max(...deploys.map((d) => ms(d.end!))) : null,
  };
}

export interface Deploy {
  at: number;
  start: number;
  url: string;
  /** The master commit it deployed, which names the images it shipped. */
  sha: string;
  /** The deploy jobs: web on Cloudflare, backend on the Swarm host. */
  jobs: Lane[];
  prs: Array<{ key: PrKey; repo: string; number: number; title: string }>;
}

/** Every production deploy in the window, with the PRs it shipped, for the marks along the time axis. */
export function deploys(rows: Row[]): Deploy[] {
  const byRun = new Map<number, Deploy>();
  for (const r of rows) {
    const d = lastSpanOf(r.pr, ["deploy"]);
    if (!r.pr.shippedBy || d?.outcome !== "success" || !d.end) continue;
    const entry = byRun.get(r.pr.shippedBy.runId) ?? { at: ms(d.end), start: ms(d.start), url: r.pr.shippedBy.url, sha: r.pr.shippedBy.sha, jobs: d.lanes ?? [], prs: [] };
    entry.prs.push({ key: r.pr.key, repo: r.pr.repo, number: r.pr.number, title: r.pr.title });
    byRun.set(r.pr.shippedBy.runId, entry);
  }
  return [...byRun.values()].sort((a, b) => a.at - b.at);
}

/** At least this much past and future stays in view, so a quiet board still shows where now is. */
const FIT_MIN_PAST = 60 * 60_000;
const FIT_MIN_FUTURE = 20 * 60_000;
/** The board opens on at most the last 3 hours; longer waits run past the left edge. Plain configuration. */
const FIT_MAX_PAST = 3 * 60 * 60_000;
const FIT_MARGIN = 0.02;

/** The time range the board opens on: from the oldest work still in progress to the last expected live time. */
export function fitWindow(rows: Row[], now: number): { from: number; to: number } {
  const active = rows.filter((r) => !isHistory(r));
  const local = active.flatMap((r) => {
    const work = r.pr.branchOnly ? localWorkSpan(r, workStage(r), now) : null;
    return work ? [work] : [];
  });
  // A row with no run in the window has nothing to show yet, however long ago its PR was opened.
  const starts = active.flatMap((r) => (r.pr.spans.length ? [Math.min(...r.pr.spans.map((s) => ms(s.start)))] : []));
  const runStarts = active.flatMap(({ pr }) => (pr.local?.runs ?? []).map((run) => ms(run.start)));
  const runEtas = active.flatMap(({ pr }) => pr.local?.runs?.at(-1)?.end === null ? [localRunEta(pr.local.run, now) ?? now] : []);
  const ends = active.flatMap((r) => r.forecast.segments.map((s) => s.end));
  const from = Math.max(now - FIT_MAX_PAST, Math.min(now - FIT_MIN_PAST, ...starts, ...runStarts, ...local.map(({ span }) => ms(span.start))));
  const to = Math.max(now + FIT_MIN_FUTURE, ...ends, ...runEtas, ...local.map(({ eta }) => eta ?? now));
  const pad = (to - from) * FIT_MARGIN;
  return { from: from - pad, to: to + pad };
}
