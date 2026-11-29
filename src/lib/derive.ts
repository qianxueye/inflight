import type { BoardReview, Lane, Pr, PrKey, Session, Snapshot, Span, StageKind, StageMedians } from "../model.ts";
import { sectionMeaning, SUMMARY_MEANING } from "./explain.ts";
import { estimateEnd, flowOf, type Progress, progressOf } from "./flow.ts";
import { localRunEta, localWorkSpan, workStage } from "./local-work.ts";
import { TRAIN_REPO, BOARD_PIPELINE, isTrainRepo, pipelineOf, prRef, repoId } from "./pipeline.ts";
import { LANDS_WITH, MEDIAN_OF, MERGED, usualKey } from "./stage.ts";
import { formatClock, formatDuration, formatEta, formatIn, ms } from "./time.ts";
import { agentOnBranch, leadSession, TOOL_NAME } from "./tools.ts";

export type Tone = "neutral" | "attention" | "ready" | "danger" | "live" | "queue" | "ship" | "muted";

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

/** The train's fixed reasons in Chinese; anything else is its own text, passed through. */
const TRAIN_REASON: Record<string, string> = {
  "label hold": "hold 标签",
  draft: "草稿",
  "batch PR": "批次 PR",
  "remote review comments unreadable this round": "本轮读不到远端评审意见",
  "remote review list unreadable this round": "本轮读不到远端评审列表",
  "review thread count unreadable this round": "本轮读不到评审线程数",
};
const TRAIN_REASON_PATTERN: Array<[RegExp, (m: RegExpExecArray) => string]> = [
  [/^dropped from batch (\S+) on head \w+ \((.*)\); waits for a new push/, (m) => `被批次 ${m[1]} 移出：${trainReason(m[2])}；等新推送`],
  [/^conflict with main on (.*)$/, (m) => `与 main 冲突：${m[1]}`],
  [/^remote review pending on head \w+(?: \((\d+)m of (\d+)m\))?/, (m) => (m[1] ? `远端评审待定（${m[1]}/${m[2]} 分钟）` : "远端评审待定")],
  [/^remote review P0 findings await adjudication/, () => "远端评审 P0 问题待裁定"],
  [/^remote review findings await adjudication/, () => "远端评审问题待裁定"],
  [/^waiting for the remote review: it failed/, () => "远端评审失败，等待重试"],
  [/^waiting for the remote review: none after (\d+)m/, (m) => `远端评审 ${m[1]} 分钟未出结果`],
  [/^paused: only the rest of the failed batch \((.*)\) may start/, (m) => `合并队列暂停：只放行失败批次的其余 PR（${m[1]}）`],
  [/^PR checks failed on head/, () => "PR 检查失败"],
  [/^PR check job failed on head \w+: (.*)$/, (m) => `PR 检查作业失败：${m[1]}`],
  [/^unresolved review threads: (\d+)/, (m) => `未解决评审线程 ${m[1]} 条`],
  [/^local rerun of the tests that failed in batch (\S+) running/, (m) => `正在本地重跑批次 ${m[1]} 的失败测试`],
  [/^local rerun of the tests that failed in batch (\S+) pending/, (m) => `等待本地重跑批次 ${m[1]} 的失败测试`],
  [/^local rerun could not run 3 times/, () => "本地重跑 3 次未能运行，需要查看"],
  [/^local rerun could not run/, () => "本地重跑未能运行，10 分钟后重试"],
  [/^precheck failed on head/, () => "成员预检失败"],
  [/^member precheck would start/, () => "成员预检即将开始"],
  [/^member precheck/, () => "成员预检进行中"],
  [/^stacked on (\S+), the head branch of more than one open PR/, (m) => `叠在 ${m[1]} 上，该分支对应多个开放 PR`],
  [/^stacked on (\S+), which has no open PR and is not in main/, (m) => `叠在 ${m[1]} 上，它既无开放 PR 也不在 main 中`],
  [/^ancestor #(\d+) not eligible: (.*)$/, (m) => `下层 #${m[1]} 不符合条件：${trainReason(m[2])}`],
  [/^not based on the head \w+ of #(\d+)/, (m) => `未基于 #${m[1]} 的最新提交，需要变基`],
  [/^non-P0 thread not closed: (\S+)/, (m) => `非 P0 评审线程未关闭：${m[1]}`],
];
/** Holds that wait on the coordinator, as opposed to reviews or checks still running. */
export const HOLD_REASONS = new Set(["label hold"]);
const UNKNOWN_REASON_CHARS = 40;
export function trainReason(reason: string): string {
  if (TRAIN_REASON[reason]) return TRAIN_REASON[reason];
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
  if (r.verdict === "none") return "尚无评审";
  if (r.verdict === "clean") return r.passedAt ? `评审已通过，${formatDuration(now - ms(r.passedAt))}前` : "评审已通过";
  const levels = r.counts ? (["P0", "P1", "P2", "P3"] as const).filter((l) => r.counts![l] > 0).map((l) => `${l} ${r.counts![l]}`) : [];
  return levels.length ? `本次评审发现 ${levels.join(" · ")}` : null;
}

const joinFacts = (...parts: Array<string | null | undefined>): string | null => parts.filter(Boolean).join("；") || null;

/** The snapshot's 30-hour window: a PR with no run, mark or agent in it is quiet. Plain configuration. */
const IDLE_AFTER_MS = 30 * 60 * 60_000;
const ROLLUP_WORD = { success: "检查通过", failure: "检查失败", pending: null, none: null } as const;

function statusOf(pr: Pr, sessions: Session[], f: Forecast, now: number, parent: Pr | undefined, ahead: number | null): Omit<Status, "brief"> {
  const agentOn = agentOnBranch(sessions, pr.branchKey, pr.local);
  const pipeline = pipelineOf(pr.repo);
  const live = runningSpan(pr);
  const since = (iso: string) => formatDuration(now - ms(iso));
  const eta = f.landsAt ? `${formatIn(f.landsAt, now)}${pipeline.deployAfterMerge ? "上线" : "合并"}` : null;
  if (pr.state === "closed") return { kind: "closed", text: "已关闭", fact: null, next: null, tone: "muted" };
  if (pr.branchOnly)
    return agentOn
      ? { kind: "working", text: "Agent 工作中", fact: "无开放 PR", next: null, tone: "neutral" }
      : { kind: "open", text: "无开放 PR", fact: `${formatDuration(now - lastOn(pr, sessions))}无动静`, next: null, tone: "muted" };
  if (pr.state === "merged" && pr.release) {
    // A v* release holds the merge; the Demo host runs a release, or the read says why it cannot tell.
    const r = pr.release;
    if (r.state === "none") return { kind: "merged", text: MERGED, fact: "尚未包含在任何版本中", next: null, tone: "muted" };
    if (r.state === "unknown") return { kind: "merged", text: MERGED, fact: "版本情况未知", next: null, tone: "muted" };
    if (r.outcome === "running" || r.outcome === "queued") return { kind: "building", text: "发布中", fact: r.tag, next: null, tone: "ship" };
    if (r.outcome === "failure") return { kind: "failed", text: "发布失败", fact: r.tag, next: "修复发布", tone: "danger" };
    const d = pr.demo;
    if (d?.state === "running") return { kind: "live", text: "已在 Demo", fact: d.since ? `${d.tag} · ${formatClock(ms(d.since))}` : d.tag, next: null, tone: "ship" };
    return { kind: "merged", text: `已发布 ${r.tag}`, fact: d?.state === "behind" ? `Demo 仍运行 ${d.tag}` : "Demo 情况未知", next: null, tone: "muted" };
  }
  if (pr.state === "merged") {
    const deploy = lastSpanOf(pr, ["deploy"]);
    if (deploy?.outcome === "success" && deploy.end)
      return { kind: "live", text: "已上线", fact: formatClock(ms(deploy.end)), next: null, tone: "ship" };
    if (live?.kind === "deploy") return { kind: "deploying", text: "部署中", fact: eta, next: eta, tone: "ship" };
    if (live?.kind === "verify") {
      // Name the job master is on, so "Building" says what it is building; the bar calls this stage "Build" too.
      const step = live.lanes?.flatMap((l) => (l.end ? [] : [l.name.split(" / ").at(-1)])).at(-1);
      return { kind: "building", text: "构建中", fact: step ? `正在运行 ${step}` : eta, next: eta, tone: "ship" };
    }
    if (awaitingMasterRun(pr, now))
      return {
        kind: "building",
        text: MERGED,
        fact: `${formatDuration(now - ms(pr.mergedAt!))}前合并，main 分支的运行尚未开始`,
        next: eta,
        tone: "ship",
      };
    if (pr.shippedBy?.outcome === "failure") return { kind: "failed", text: "main 分支运行失败", fact: null, next: "修复 main", tone: "danger" };
    // Without a deploy after merge the board knows nothing past the merge, so it claims nothing.
    return { kind: "merged", text: MERGED, fact: pipeline.deployAfterMerge ? "无需部署" : null, next: null, tone: "muted" };
  }
  const t = pr.train;
  if (t?.state === "batch")
    return {
      kind: "queued",
      text: `合并批次 #${t.batchPr}`,
      fact: `${live?.kind === "queue" ? `门禁已运行 ${since(live.start)}` : "门禁尚未开始"}${t.paused ? "，合并队列已暂停" : ""}`,
      next: eta,
      tone: f.overdueBy ? "attention" : "queue",
    };
  if (pr.batchMembers && pr.state === "open")
    return {
      kind: "queued",
      text: "批次门禁",
      fact: live?.kind === "queue" ? `已运行 ${since(live.start)}` : `合并 ${pr.batchMembers.map((n) => `#${n}`).join(" ")}`,
      next: eta,
      tone: f.overdueBy ? "attention" : "queue",
    };
  if (t?.state === "queued")
    return t.paused
      ? { kind: "queued", text: "合并队列已暂停", fact: `已排队 ${since(t.since)}，暂停期间不开新批次`, next: null, tone: "attention" }
      : { kind: "queued", text: "在合并队列中排队", fact: `已排队 ${since(t.since)}`, next: null, tone: "queue" };
  if (pr.queue || live?.kind === "queue") {
    const pos = pr.queue?.position;
    // GitHub's entry state is the truth: QUEUED has no build yet, MERGEABLE built green and waits for the entries ahead.
    const state = pr.queue?.state;
    const fact =
      state === "QUEUED"
        ? "等待构建名额"
        : state === "MERGEABLE"
          ? ahead
            ? `构建通过，排在 ${prRef(pr.repo, ahead)} 之后合并`
            : "构建通过，正在合并"
          : state === "UNMERGEABLE"
            ? "无法合并：有冲突或检查失败"
            : f.overdueBy
              ? `构建比平常慢，${eta ?? "暂无估计"}`
              : eta;
    return {
      kind: "queued",
      text: pos ? `队列第 ${pos} 位` : "在队列中",
      fact,
      next: eta,
      tone: f.overdueBy ? "attention" : "queue",
    };
  }
  // No Actions run read for the head: GitHub's combined state stands in for the runs, which are about an older head.
  // A head the train holds or dropped keeps the train's word, as it did before the rollup was read.
  const trainHolds = t?.state === "dropped" || (t?.state === "excluded" && t.reason !== "draft");
  // Nothing on the PR in the window: its combined check state is old news, so the row reads as quiet, as before rollups.
  const idle = !pr.spans.length && !agentOn && !pr.markers.some((m) => now - ms(m.at) < IDLE_AFTER_MS);
  const rollup = trainHolds || idle ? null : rollupOf(pr);
  if (rollup === "pending") return { kind: "checks", text: "检查中", fact: null, next: null, tone: "neutral" };
  if (live?.kind === "checks" && !rollup) {
    const end = f.segments[0]?.end;
    return {
      kind: "checks",
      text: "检查中",
      fact: f.overdueBy ? `比平常多 ${formatDuration(f.overdueBy)}` : end ? `${formatIn(end, now)}完成` : since(live.start),
      next: end ? `${formatIn(end, now)}完成` : null,
      tone: f.overdueBy ? "attention" : "neutral",
    };
  }
  const lastCi = rollup ? undefined : lastCiOf(pr);
  const heldBy = (extra: string | null): Omit<Status, "brief"> | null => {
    if (t?.state === "dropped") return { kind: "held", text: "移出批次", fact: joinFacts(trainReason(t.reason), extra), next: "需要新推送", tone: "attention" };
    if (t?.state === "excluded" && t.reason !== "draft")
      return HOLD_REASONS.has(t.reason)
        ? { kind: "held", text: "未进合并队列", fact: joinFacts(trainReason(t.reason), extra), next: "等协调者处理", tone: "attention" }
        : { kind: "held", text: "不进合并队列", fact: joinFacts(trainReason(t.reason), extra), next: null, tone: "neutral" };
    return null;
  };
  // A head the train holds, dropped or skips as a draft stays where the train put it; a real failure is one more fact.
  const trainOwns = pr.trainReview !== null && (t?.state === "dropped" || (t?.state === "excluded" && (HOLD_REASONS.has(t.reason) || t.reason === "draft")));
  if (trainOwns && (rollup === "failure" || lastCi?.outcome === "failure")) {
    const lanes = lastCi ? [...new Set(failedLanes(lastCi, pr).map(shortJob))] : [];
    const failed = rollup === "failure" || !lanes.length ? "检查失败" : `${lanes.slice(0, 2).join("、")}${lanes.length > 2 ? ` 等 ${lanes.length} 项` : ""} 失败`;
    if (t?.state === "excluded" && t.reason === "draft") return { kind: "draft", text: "草稿", fact: failed, next: agentOn ? "Agent 工作中" : null, tone: "neutral" };
    return heldBy(failed)!;
  }
  if (rollup === "failure")
    return { kind: "failed", text: "检查失败", fact: null, next: agentOn ? "Agent 正在修复" : "检查需要修复", tone: agentOn ? "neutral" : "danger" };
  if (lastCi?.outcome === "failure") {
    const lanes = [...new Set(failedLanes(lastCi, pr).map(shortJob))];
    const where = lanes.length ? lanes.slice(0, 2).join("、") + (lanes.length > 2 ? ` 等 ${lanes.length} 项` : "") : "见运行记录";
    return {
      kind: lastCi.kind === "queue" ? "ejected" : "failed",
      text: lastCi.kind === "queue" ? "被移出队列" : "失败",
      fact: where,
      next: agentOn ? "Agent 正在修复" : lanes[0] ? `${lanes[0]} 需要修复` : "该运行需要修复",
      tone: agentOn ? "neutral" : "danger",
    };
  }
  const held = heldBy(null);
  if (held) return held;
  if (pr.isDraft && (lastCi?.outcome === "success" || rollup === "success"))
    return { kind: "draft", text: "草稿", fact: "检查通过，仍是草稿", next: agentOn ? "Agent 工作中" : "标为就绪", tone: "neutral" };
  if (pr.needsYou.includes("ready-to-merge") || rollup === "success") {
    const ready = rollup ? undefined : lastSpanOf(pr, ["ready"]);
    const wait = ready ? since(ready.start) : null;
    // Nothing is waiting here but a person: the checks passed and the PR sits outside the queue.
    const blocked = parent?.state === "open";
    return {
      kind: "green",
      text: "检查通过",
      fact: wait ? `已等待 ${wait}` : null,
      next: blocked ? `${LANDS_WITH}${prRef(parent!.repo, parent!.number)} 的堆叠一起合并` : pipeline.readyNeedsPerson ? "加入队列" : null,
      tone: "ready",
    };
  }
  if (pr.needsYou.includes("review-threads")) {
    const n = pr.unresolvedThreads;
    return { kind: "threads", text: "评审中", fact: `${n} 条未解决讨论`, next: "解决评审讨论", tone: "attention" };
  }
  const quiet = joinFacts(`${since(pr.markers.at(-1)?.at ?? pr.createdAt)}无动静`, idle ? ROLLUP_WORD[rollupOf(pr) ?? "none"] : null);
  if (pr.isDraft) return { kind: "draft", text: "草稿", fact: agentOn ? "Agent 工作中" : quiet, next: null, tone: "muted" };
  if (agentOn) return { kind: "working", text: "Agent 工作中", fact: "尚无 CI", next: "Agent 工作中", tone: "neutral" };
  return { kind: "open", text: "开放", fact: quiet, next: null, tone: "muted" };
}

/** Held and draft rows carry the train's reading of the review; a held PR whose review passed waits only for release. */
function withReview(st: Omit<Status, "brief">, pr: Pr, now: number): Omit<Status, "brief"> {
  const r = pr.trainReview;
  if (!r || (st.kind !== "held" && st.kind !== "draft")) return st;
  const fact = joinFacts(st.fact, reviewFact(r, now));
  const release = st.kind === "held" && pr.train?.state === "excluded" && HOLD_REASONS.has(pr.train.reason) && r.verdict === "clean";
  return release ? { ...st, text: "等待放行", fact } : { ...st, fact };
}

export function status(pr: Pr, sessions: Session[], f: Forecast, now: number, parent: Pr | undefined, ahead: number | null): Status {
  const st = withReview(statusOf(pr, sessions, f, now, parent, ahead), pr, now);
  const live = runningSpan(pr);
  if (st.kind === "queued") return { ...st, brief: st.text };
  if (st.kind === "checks" && live) return { ...st, brief: `已运行 ${formatDuration(now - ms(live.start))}` };
  // A merged PR still waiting for master's run says why; a running build says which job it is on.
  if (st.kind === "building" || st.kind === "deploying") return { ...st, brief: st.text === MERGED ? "等待 main 分支运行" : st.text };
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
  closed: "quiet",
};

const SECTIONS: Array<{ key: SectionKey; title: string; tone: Tone; icon: StatusKind; history: boolean }> = [
  { key: "shipping", title: "发布中", tone: "ship", icon: "deploying", history: false },
  { key: "queue", title: "合并队列", tone: "queue", icon: "queued", history: false },
  { key: "mergeQueue", title: "GitHub 合并队列", tone: "queue", icon: "queued", history: false },
  { key: "ready", title: "检查通过，待入合并队列", tone: "ready", icon: "green", history: false },
  { key: "passed", title: "检查通过", tone: "ready", icon: "green", history: false },
  { key: "checks", title: "检查中", tone: "neutral", icon: "checks", history: false },
  { key: "failing", title: "失败", tone: "danger", icon: "failed", history: false },
  { key: "local", title: "本地", tone: "neutral", icon: "working", history: false },
  { key: "held", title: "未进合并队列", tone: "attention", icon: "held", history: false },
  { key: "review", title: "评审中", tone: "attention", icon: "threads", history: false },
  { key: "working", title: "Agent 工作中", tone: "neutral", icon: "working", history: false },
  { key: "drafts", title: "草稿", tone: "muted", icon: "draft", history: false },
  { key: "landed", title: "已合并", tone: "ship", icon: "live", history: true },
  { key: "quiet", title: "无动静", tone: "muted", icon: "open", history: true },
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
  if (key === "queue" && rows.some((r) => (r.pr.train?.state === "queued" || r.pr.train?.state === "batch") && r.pr.train.paused)) return "合并队列已暂停";
  if (key === "shipping" || key === "queue" || key === "mergeQueue") {
    const last = Math.max(...rows.map((r) => r.forecast.landsAt ?? 0));
    return last ? `全部${BOARD_PIPELINE.deployAfterMerge ? "上线" : "合并"}：${formatEta(last, now)}` : null;
  }
  if (key === "ready" || key === "passed") return `最长已等待 ${formatDuration(now - waitStart(first))}`;
  if (key === "checks") return first.status.next;
  if (key === "failing") {
    const alone = rows.filter((r) => r.status.tone === "danger").length;
    // Counts PRs nobody is on right now, whether they never had an agent or theirs is idle or on another branch.
    return alone ? `${alone} 个无 Agent 修复` : "都有 Agent 在修复";
  }
  if (key === "review") return `${rows.reduce((n, r) => n + r.pr.unresolvedThreads, 0)} 条未解决讨论`;
  if (key === "landed") {
    const lives = rows.map((r) => lastSpanOf(r.pr, ["deploy"])?.end).filter((e): e is string => Boolean(e));
    return lives.length ? `最近部署 ${formatClock(Math.max(...lives.map(ms)))}` : null;
  }
  return null;
}

export type GroupBy = "stage" | "conversation" | "repo" | "none";
export type OrderBy = "merge" | "activity" | "created" | "number";

export const GROUP_LABEL: Record<GroupBy, string> = { stage: "阶段", conversation: "会话", repo: "按仓库", none: "不分组" };
export const ORDER_LABEL: Record<OrderBy, string> = { merge: "合并状态", activity: "最近活动", created: "创建时间", number: "PR 编号" };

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
      ? [{ ...s, rows: list, summary: sectionSummary(s.key, list, now), explain: sectionMeaning(s.key, list.map((r) => r.pr)), summaryExplain: SUMMARY_MEANING[s.key] ?? null }]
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
      title: session?.title ?? "本机没有对应的会话",
      summary: session ? (session.state === "running" ? "正在工作" : `${formatClock(ms(session.end))} 起空闲`) : null,
      explain: session
        ? `这个 ${TOOL_NAME[session.tool]} 会话处理过的 PR，按它检出过的分支归入。`
        : "本机没有任何 Agent 会话处理过这些 PR 的分支。",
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
        summary: `${list.length} 项`,
        explain: `${repo} 中进行中的 PR 和分支。`,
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
    title: "进行中",
    summary: null,
    explain: "进行中的 PR 和本地分支。",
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
