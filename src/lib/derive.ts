import type { Pr, Session, Snapshot, Span, StageKind, StageMedians } from "../model.ts";
import { MEDIAN_OF } from "./stage.ts";
import { formatClock, formatDuration, ms } from "./time.ts";
import { leadSession, workingOn } from "./tools.ts";

export type Tone = "neutral" | "attention" | "danger" | "live" | "queue" | "muted";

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
  | "open"
  | "closed";

export interface Status {
  kind: StatusKind;
  /** The one phrase that says where the PR is. */
  text: string;
  /** What happens next or how long it has been, in a few words. */
  detail: string | null;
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
}

export interface StackInfo {
  /** Bottom PR of the stack; every member shares it, so it keys the stack's colour. */
  root: number;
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
}

export interface Group {
  key: string;
  title: string;
  tone: Tone;
  rows: Row[];
  /** Finished work: one compact line per PR, folded by default. */
  history: boolean;
  session?: Session;
}

const STAGE_NEXT: Partial<Record<StageKind, StageKind[]>> = {
  queue: ["verify", "deploy"],
  verify: ["deploy"],
  deploy: [],
  checks: [],
};

/** Hues kept apart from the state colours (amber, red, green, indigo) so a stack never reads as a status. */
const STACK_HUES = [192, 316, 28, 160, 262];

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
  const overdueBy = Math.max(0, elapsed - p90[key] * 1000);
  // A queue entry behind others finishes when GitHub says it merges, not when its own run would.
  const queueEta = live.kind === "queue" && pr.queue?.etaSeconds ? pr.queue.etaSeconds * 1000 : null;
  const remaining = queueEta ?? Math.max(usual - elapsed, 60_000);
  const segments: ForecastSegment[] = [{ kind: live.kind, start: now, end: now + remaining, overdue: overdueBy > 0 }];
  let cursor = now + remaining;
  for (const next of STAGE_NEXT[live.kind] ?? []) {
    const d = medians[MEDIAN_OF[next]!] * 1000;
    segments.push({ kind: next, start: cursor, end: cursor + d, overdue: false });
    cursor += d;
  }
  return { segments, landsAt: live.kind === "checks" ? null : cursor, overdueBy };
}

function failedLane(span: Span | undefined): string | null {
  return span?.lanes?.find((l) => l.outcome === "failure")?.name.split(" / ").at(-1) ?? null;
}

export function status(pr: Pr, sessions: Session[], f: Forecast, now: number, parent: Pr | undefined, queueSize: number): Status {
  const agentOn = sessions.some((s) => workingOn(s, pr.branch));
  const live = runningSpan(pr);
  const since = (iso: string) => formatDuration(now - ms(iso));
  if (pr.state === "closed") return { kind: "closed", text: "Closed", detail: null, tone: "muted" };
  if (pr.state === "merged") {
    const deploy = lastSpanOf(pr, ["deploy"]);
    if (deploy?.outcome === "success" && deploy.end)
      return { kind: "live", text: `Live ${formatClock(ms(deploy.end))}`, detail: null, tone: "live" };
    if (live?.kind === "deploy") return { kind: "deploying", text: "Deploying", detail: f.landsAt ? `live ~${formatClock(f.landsAt)}` : null, tone: "live" };
    if (live?.kind === "verify")
      return { kind: "building", text: "Master build", detail: f.landsAt ? `live ~${formatClock(f.landsAt)}` : null, tone: "queue" };
    if (pr.shippedBy?.outcome === "failure") return { kind: "failed", text: "Master run failed", detail: null, tone: "danger" };
    return { kind: "merged", text: "Merged", detail: "no deploy for this change", tone: "muted" };
  }
  if (pr.isDraft) return { kind: "draft", text: "Draft", detail: agentOn ? "agent working" : null, tone: "muted" };
  if (live?.kind === "queue") {
    const pos = pr.queue ? `Queue ${pr.queue.position} of ${Math.max(queueSize, pr.queue.position)}` : "In queue";
    return { kind: "queued", text: pos, detail: f.landsAt ? `live ~${formatClock(f.landsAt)}` : null, tone: f.overdueBy ? "danger" : "queue" };
  }
  if (live?.kind === "checks") {
    const end = f.segments[0]?.end;
    return {
      kind: "checks",
      text: `Checks ${since(live.start)}`,
      detail: f.overdueBy ? `${formatDuration(f.overdueBy)} slower than usual` : end ? `done ~${formatClock(end)}` : null,
      tone: f.overdueBy ? "danger" : "neutral",
    };
  }
  const lastCi = lastSpanOf(pr, ["checks", "queue"]);
  if (lastCi?.outcome === "failure") {
    const lane = failedLane(lastCi);
    const detail = [lane, agentOn ? "agent fixing" : null].filter(Boolean).join(" · ") || null;
    return lastCi.kind === "queue"
      ? { kind: "ejected", text: "Ejected from queue", detail, tone: agentOn ? "neutral" : "danger" }
      : { kind: "failed", text: "Checks failed", detail, tone: agentOn ? "neutral" : "danger" };
  }
  if (pr.needsYou.includes("ready-to-merge")) {
    const ready = lastSpanOf(pr, ["ready"]);
    const wait = ready ? `waiting ${since(ready.start)}` : null;
    if (parent?.state === "open") return { kind: "green", text: "Green, not queued", detail: `merges with #${parent.number}`, tone: "attention" };
    return { kind: "green", text: "Green, not queued", detail: wait, tone: "attention" };
  }
  if (pr.needsYou.includes("review-threads")) {
    const n = pr.unresolvedThreads;
    return { kind: "threads", text: `${n} review ${n === 1 ? "thread" : "threads"}`, detail: null, tone: "attention" };
  }
  if (agentOn) return { kind: "working", text: "Agent working", detail: null, tone: "neutral" };
  return { kind: "open", text: "Open", detail: `idle ${since(pr.markers.at(-1)?.at ?? pr.createdAt)}`, tone: "muted" };
}

function stacks(prs: Pr[]): Map<number, StackInfo> {
  const byNumber = new Map(prs.map((p) => [p.number, p]));
  const rootOf = (p: Pr): [number, number] => {
    let depth = 0;
    let cur = p;
    while (cur.stackParent !== null && byNumber.has(cur.stackParent)) {
      cur = byNumber.get(cur.stackParent)!;
      depth += 1;
    }
    return [cur.number, depth];
  };
  const members = new Map<number, Array<[number, number]>>();
  for (const p of prs) {
    if (p.stackParent === null && p.stackChildren.length === 0) continue;
    const [root, depth] = rootOf(p);
    const list = members.get(root) ?? [];
    list.push([p.number, depth]);
    members.set(root, list);
  }
  const out = new Map<number, StackInfo>();
  [...members.keys()]
    .sort((a, b) => a - b)
    .forEach((root, i) => {
      const list = members.get(root)!;
      for (const [n, depth] of list) out.set(n, { root, hue: STACK_HUES[i % STACK_HUES.length], depth, size: list.length });
    });
  return out;
}

export function buildRows(snap: Snapshot, now: number): Row[] {
  const sessionsById = new Map(snap.sessions.map((s) => [s.id, s]));
  const prsByNumber = new Map(snap.prs.map((p) => [p.number, p]));
  const stackOf = stacks(snap.prs);
  const queueSize = snap.prs.filter((p) => p.queue).length;
  return snap.prs.map((pr) => {
    const sessions = pr.sessionIds.map((id) => sessionsById.get(id)).filter((s): s is Session => Boolean(s));
    const f = forecast(pr, now, snap.medians, snap.p90);
    const parent = pr.stackParent === null ? undefined : prsByNumber.get(pr.stackParent);
    return {
      pr,
      sessions,
      lead: leadSession(sessions, pr.branch),
      forecast: f,
      status: status(pr, sessions, f, now, parent, queueSize),
      stack: stackOf.get(pr.number) ?? null,
    };
  });
}

type Phase = "needs" | "flight" | "working" | "landed" | "quiet";

function phaseOf(r: Row): Phase {
  const k = r.status.kind;
  if (k === "closed") return "quiet";
  if (k === "live" || k === "merged") return "landed";
  if (k === "deploying" || k === "building" || k === "queued" || k === "checks") return "flight";
  if (r.status.tone === "danger" || r.status.tone === "attention") return "needs";
  if (k === "working" || k === "failed" || k === "ejected" || (k === "draft" && r.status.detail)) return "working";
  return "quiet";
}

/** Within a group: broken first, then things waiting on you, then the rest by when they land. */
const RANK: Record<StatusKind, number> = {
  failed: 0,
  ejected: 0,
  threads: 1,
  green: 2,
  deploying: 3,
  building: 3,
  queued: 4,
  checks: 5,
  working: 6,
  draft: 7,
  open: 8,
  live: 9,
  merged: 9,
  closed: 10,
};

function order(rows: Row[]): Row[] {
  const sorted = [...rows].sort(
    (a, b) =>
      RANK[a.status.kind] - RANK[b.status.kind] ||
      (a.pr.queue?.position ?? 99) - (b.pr.queue?.position ?? 99) ||
      ms(b.pr.mergedAt ?? b.pr.createdAt) - ms(a.pr.mergedAt ?? a.pr.createdAt),
  );
  // Stacks stay together, bottom PR first, in the slot of their best-ranked member.
  const out: Row[] = [];
  const placed = new Set<number>();
  for (const r of sorted) {
    if (placed.has(r.pr.number)) continue;
    const members = r.stack
      ? sorted.filter((m) => m.stack?.root === r.stack!.root).sort((a, b) => a.stack!.depth - b.stack!.depth)
      : [r];
    for (const m of members) {
      out.push(m);
      placed.add(m.pr.number);
    }
  }
  return out;
}

const PHASES: Array<{ key: Phase; title: string; tone: Tone; history: boolean }> = [
  { key: "needs", title: "Needs you", tone: "attention", history: false },
  { key: "flight", title: "In flight", tone: "queue", history: false },
  { key: "working", title: "Agents working", tone: "neutral", history: false },
  { key: "landed", title: "Shipped", tone: "live", history: true },
  { key: "quiet", title: "Quiet", tone: "muted", history: true },
];

const isHistory = (r: Row) => phaseOf(r) === "landed" || phaseOf(r) === "quiet";

export function groupByStatus(rows: Row[]): Group[] {
  return PHASES.map((p) => ({ ...p, rows: order(rows.filter((r) => phaseOf(r) === p.key)) })).filter((g) => g.rows.length);
}

export function groupByAgent(rows: Row[]): Group[] {
  const bySession = new Map<string, Row[]>();
  for (const r of rows.filter((x) => !isHistory(x))) {
    const key = r.lead?.id ?? "none";
    const list = bySession.get(key) ?? [];
    list.push(r);
    bySession.set(key, list);
  }
  const groups: Group[] = [...bySession].map(([key, list]) => {
    const session = list[0].lead;
    return {
      key,
      title: session?.title ?? "No local agent",
      tone: session?.state === "running" ? "live" : "muted",
      rows: order(list),
      history: false,
      session,
    };
  });
  groups.sort(
    (a, b) =>
      Number(b.session?.state === "running") - Number(a.session?.state === "running") ||
      Number(a.key === "none") - Number(b.key === "none") ||
      b.rows.length - a.rows.length,
  );
  return [...groups, ...groupByStatus(rows.filter(isHistory))];
}

export interface QueueEntry {
  pr: number;
  position: number;
  landsAt: number | null;
  slow: boolean;
}

export interface Summary {
  needs: number;
  checks: number;
  shipping: number;
  shippedToday: number;
  queue: QueueEntry[];
}

export function summarize(rows: Row[]): Summary {
  const count = (...k: StatusKind[]) => rows.filter((r) => k.includes(r.status.kind)).length;
  return {
    needs: rows.filter((r) => phaseOf(r) === "needs").length,
    checks: count("checks"),
    shipping: count("building", "deploying"),
    shippedToday: rows.filter((r) => phaseOf(r) === "landed").length,
    queue: rows
      .filter((r) => r.pr.queue)
      .map((r) => ({ pr: r.pr.number, position: r.pr.queue!.position, landsAt: r.forecast.landsAt, slow: r.forecast.overdueBy > 0 }))
      .sort((a, b) => a.position - b.position),
  };
}
