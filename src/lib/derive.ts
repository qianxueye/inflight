import type { Pr, Session, Snapshot, Span, StageKind, StageMedians } from "../model.ts";
import { MEDIAN_OF } from "./stage.ts";
import { formatClock, formatDuration, ms } from "./time.ts";
import { workingOn } from "./tools.ts";

export type Tone = "neutral" | "attention" | "danger" | "live" | "muted";

export interface Status {
  text: string;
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
  /** How far the running stage is past its usual worst case (p90). */
  overdueBy: number;
}

export type GroupKey = "needs" | "flight" | "working" | "landed" | "quiet";

export interface Row {
  pr: Pr;
  sessions: Session[];
  status: Status;
  forecast: Forecast;
  group: GroupKey;
  stackDepth: number;
}

export const GROUP_TITLES: Record<GroupKey, string> = {
  needs: "Needs you",
  flight: "In flight",
  working: "Agent working",
  landed: "Landed",
  quiet: "Quiet",
};

export const GROUP_ORDER: GroupKey[] = ["needs", "flight", "working", "landed", "quiet"];

const STAGE_NEXT: Partial<Record<StageKind, StageKind[]>> = {
  queue: ["verify", "deploy"],
  verify: ["deploy"],
  deploy: [],
  checks: [],
};

export const runningSpan = (pr: Pr): Span | undefined =>
  pr.spans.find((s) => s.end === null && (s.outcome === "running" || s.outcome === "queued") && s.kind !== "ready");

export const lastSpanOf = (pr: Pr, kinds: StageKind[]): Span | undefined =>
  pr.spans.filter((s) => kinds.includes(s.kind)).at(-1);

export function forecast(pr: Pr, now: number, medians: StageMedians, p90: StageMedians): Forecast {
  const none: Forecast = { segments: [], landsAt: null, overdueBy: 0 };
  const live = runningSpan(pr);
  if (!live) return none;
  const key = MEDIAN_OF[live.kind];
  if (!key) return none;
  const elapsed = now - ms(live.start);
  const usual = medians[key] * 1000;
  const worst = p90[key] * 1000;
  const overdueBy = Math.max(0, elapsed - worst);
  // A queue entry behind others finishes when GitHub says it merges, not when its own run would.
  const queueEta = live.kind === "queue" && pr.queue?.etaSeconds ? pr.queue.etaSeconds * 1000 : null;
  const remaining = queueEta ?? Math.max(usual - elapsed, 60_000);
  const segments: ForecastSegment[] = [{ kind: live.kind, start: now, end: now + remaining, overdue: overdueBy > 0 }];
  let cursor = now + remaining;
  for (const next of STAGE_NEXT[live.kind] ?? []) {
    const k = MEDIAN_OF[next]!;
    segments.push({ kind: next, start: cursor, end: cursor + medians[k] * 1000, overdue: false });
    cursor += medians[k] * 1000;
  }
  const landsAt = live.kind === "checks" ? null : cursor;
  return { segments, landsAt, overdueBy };
}

const ordinal = (n: number): string => (n === 1 ? "1st" : n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`);

export function status(pr: Pr, sessions: Session[], f: Forecast, now: number, parent: Pr | undefined): Status {
  const agentRunning = sessions.some((s) => workingOn(s, pr.branch));
  const live = runningSpan(pr);
  if (pr.state === "closed") return { text: "Closed", tone: "muted" };
  if (pr.state === "merged") {
    const deploy = lastSpanOf(pr, ["deploy"]);
    if (deploy?.outcome === "success" && deploy.end) return { text: `Live since ${formatClock(ms(deploy.end))}`, tone: "live" };
    if (live?.kind === "deploy") return { text: "Deploying", tone: "neutral" };
    if (live?.kind === "verify") return { text: "Building master", tone: "neutral" };
    if (pr.shippedBy?.outcome === "failure") return { text: "Master run failed", tone: "danger" };
    return { text: "Merged", tone: "neutral" };
  }
  if (pr.isDraft) return { text: "Draft", tone: "muted" };
  if (live?.kind === "queue") {
    const pos = pr.queue ? `${ordinal(pr.queue.position)} in queue` : "In queue";
    return { text: f.landsAt ? `${pos} · live ~${formatClock(f.landsAt)}` : pos, tone: f.overdueBy ? "danger" : "neutral" };
  }
  if (live?.kind === "checks") {
    const elapsed = formatDuration(now - ms(live.start));
    return { text: `Checks running · ${elapsed}`, tone: f.overdueBy ? "danger" : "neutral" };
  }
  const lastCi = lastSpanOf(pr, ["checks", "queue"]);
  if (lastCi?.outcome === "failure") {
    const where = lastCi.kind === "queue" ? "Ejected from queue" : "Checks failed";
    return { text: agentRunning ? `${where} · agent on it` : where, tone: agentRunning ? "neutral" : "danger" };
  }
  if (pr.needsYou.includes("ready-to-merge")) {
    const since = lastSpanOf(pr, ["ready"]);
    const wait = since ? ` · ${formatDuration(now - ms(since.start))}` : "";
    if (parent?.state === "open") return { text: `Ready · lands with #${parent.number}'s stack${wait}`, tone: "attention" };
    return { text: `Ready to merge${wait}`, tone: "attention" };
  }
  if (pr.needsYou.includes("review-threads")) {
    const n = pr.unresolvedThreads;
    return { text: `${n} open review ${n === 1 ? "thread" : "threads"}`, tone: "attention" };
  }
  if (agentRunning) return { text: "Agent working", tone: "neutral" };
  return { text: "Open", tone: "muted" };
}

function groupOf(pr: Pr, sessions: Session[], f: Forecast): GroupKey {
  if (pr.state === "closed") return "quiet";
  const live = runningSpan(pr);
  if (pr.state === "merged") return live ? "flight" : "landed";
  if (pr.needsYou.length && !live) return "needs";
  if (live || pr.queue || f.segments.length) return "flight";
  if (sessions.some((s) => workingOn(s, pr.branch))) return "working";
  return "quiet";
}

/** Stacked children sit directly under their parent when both are in the same group. */
function nestStacks(rows: Row[]): Row[] {
  const inGroup = new Map(rows.map((r) => [r.pr.number, r]));
  const out: Row[] = [];
  const place = (r: Row, depth: number) => {
    out.push({ ...r, stackDepth: depth });
    for (const c of r.pr.stackChildren) {
      const child = inGroup.get(c);
      if (child) place(child, depth + 1);
    }
  };
  for (const r of rows) if (r.pr.stackParent === null || !inGroup.has(r.pr.stackParent)) place(r, 0);
  return out;
}

const DAY_MS = 86_400_000;
/** Broken first, then review threads, then ready-to-merge; oldest wait first within each. */
const NEEDS_SEVERITY: Record<Pr["needsYou"][number], number> = { "failed-unattended": 0, "review-threads": 1, "ready-to-merge": 2 };

const sortKey: Record<GroupKey, (r: Row) => number> = {
  needs: (r) =>
    Math.min(...r.pr.needsYou.map((n) => NEEDS_SEVERITY[n])) * 365 * DAY_MS +
    ms(lastSpanOf(r.pr, ["ready", "checks", "queue"])?.start ?? r.pr.createdAt),
  flight: (r) => r.forecast.landsAt ?? r.forecast.segments.at(-1)?.end ?? Number.MAX_SAFE_INTEGER,
  working: (r) => -Math.max(...r.sessions.map((s) => ms(s.end))),
  landed: (r) => -ms(r.pr.mergedAt ?? r.pr.createdAt),
  quiet: (r) => -ms(r.pr.createdAt),
};

export function buildRows(snap: Snapshot, now: number): Map<GroupKey, Row[]> {
  const sessionsById = new Map(snap.sessions.map((s) => [s.id, s]));
  const prsByNumber = new Map(snap.prs.map((p) => [p.number, p]));
  const rows = snap.prs.map((pr) => {
    const sessions = pr.sessionIds.map((id) => sessionsById.get(id)).filter((s): s is Session => Boolean(s));
    const f = forecast(pr, now, snap.medians, snap.p90);
    return { pr, sessions, forecast: f, status: status(pr, sessions, f, now, pr.stackParent === null ? undefined : prsByNumber.get(pr.stackParent)), group: groupOf(pr, sessions, f), stackDepth: 0 };
  });
  const groups = new Map<GroupKey, Row[]>();
  for (const key of GROUP_ORDER) {
    const g = rows.filter((r) => r.group === key).sort((a, b) => sortKey[key](a) - sortKey[key](b));
    if (g.length) groups.set(key, nestStacks(g));
  }
  return groups;
}

export interface Summary {
  needs: number;
  inQueue: number;
  checks: number;
  deploying: number;
  nextLanding: { pr: number; at: number } | null;
}

export function summarize(groups: Map<GroupKey, Row[]>): Summary {
  const all = [...groups.values()].flat();
  const live = (k: StageKind) => all.filter((r) => runningSpan(r.pr)?.kind === k).length;
  const next = all
    .filter((r) => r.forecast.landsAt)
    .sort((a, b) => a.forecast.landsAt! - b.forecast.landsAt!)
    .at(0);
  return {
    needs: groups.get("needs")?.length ?? 0,
    inQueue: live("queue"),
    checks: live("checks"),
    deploying: live("verify") + live("deploy"),
    nextLanding: next ? { pr: next.pr.number, at: next.forecast.landsAt! } : null,
  };
}
