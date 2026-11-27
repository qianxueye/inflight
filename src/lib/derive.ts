import type { Pr, Session, Snapshot, Span, StageKind, StageMedians } from "../model.ts";
import { GATE_JOB, MEDIAN_OF } from "./stage.ts";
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
  /** Times the merge queue threw this PR out, and the failed CI runs it has had. */
  ejections: number;
  failedRuns: number;
}

export type SectionKey = "shipping" | "queue" | "ready" | "checks" | "failing" | "review" | "working" | "landed" | "quiet";

export interface Group {
  key: string;
  title: string;
  /** One line under the title: the fact that makes the section worth reading. */
  summary: string | null;
  tone: Tone;
  icon: StatusKind;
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

export const failedLanes = (span: Span | undefined): string[] =>
  (span?.lanes ?? []).filter((l) => l.outcome === "failure" && l.name !== GATE_JOB).map((l) => l.name.split(" / ").at(-1)!);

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

const ordinal = (n: number): string => (n === 1 ? "1st" : n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`);

function statusOf(pr: Pr, sessions: Session[], f: Forecast, now: number, parent: Pr | undefined): Omit<Status, "brief"> {
  const agentOn = sessions.some((s) => workingOn(s, pr.branch));
  const live = runningSpan(pr);
  const since = (iso: string) => formatDuration(now - ms(iso));
  const eta = f.landsAt ? `live ~${formatClock(f.landsAt)}` : null;
  if (pr.state === "closed") return { kind: "closed", text: "Closed", fact: null, next: null, tone: "muted" };
  if (pr.state === "merged") {
    const deploy = lastSpanOf(pr, ["deploy"]);
    if (deploy?.outcome === "success" && deploy.end)
      return { kind: "live", text: "Live", fact: formatClock(ms(deploy.end)), next: null, tone: "live" };
    if (live?.kind === "deploy") return { kind: "deploying", text: "Deploying", fact: eta, next: eta, tone: "live" };
    if (live?.kind === "verify") return { kind: "building", text: "Master build", fact: eta, next: eta, tone: "queue" };
    if (pr.shippedBy?.outcome === "failure") return { kind: "failed", text: "Master run failed", fact: null, next: "fix master", tone: "danger" };
    return { kind: "merged", text: "Merged", fact: "nothing to deploy", next: null, tone: "muted" };
  }
  if (pr.isDraft) return { kind: "draft", text: "Draft", fact: agentOn ? "agent working" : `idle ${since(pr.createdAt)}`, next: null, tone: "muted" };
  if (live?.kind === "queue") {
    const pos = pr.queue?.position;
    return {
      kind: "queued",
      text: pos ? `${ordinal(pos)} in queue` : "In queue",
      fact: f.overdueBy ? `slow, ${eta ?? "no estimate"}` : eta,
      next: eta,
      tone: f.overdueBy ? "danger" : "queue",
    };
  }
  if (live?.kind === "checks") {
    const end = f.segments[0]?.end;
    return {
      kind: "checks",
      text: "Checks running",
      fact: f.overdueBy ? `${formatDuration(f.overdueBy)} over usual` : end ? `done ~${formatClock(end)}` : since(live.start),
      next: end ? `done ~${formatClock(end)}` : null,
      tone: f.overdueBy ? "danger" : "neutral",
    };
  }
  const lastCi = lastSpanOf(pr, ["checks", "queue"]);
  if (lastCi?.outcome === "failure") {
    const lanes = failedLanes(lastCi);
    const where = lanes.length ? lanes.slice(0, 2).join(", ") + (lanes.length > 2 ? ` +${lanes.length - 2}` : "") : "see the run";
    return {
      kind: lastCi.kind === "queue" ? "ejected" : "failed",
      text: lastCi.kind === "queue" ? "Ejected" : "Failed",
      fact: where,
      next: agentOn ? "agent fixing" : `fix ${lanes[0] ?? "the run"}`,
      tone: agentOn ? "neutral" : "danger",
    };
  }
  if (pr.needsYou.includes("ready-to-merge")) {
    const ready = lastSpanOf(pr, ["ready"]);
    const wait = ready ? since(ready.start) : null;
    const blocked = parent?.state === "open";
    return {
      kind: "green",
      text: "Green",
      fact: wait ? `waiting ${wait}` : null,
      next: blocked ? `queue #${parent!.number}'s stack` : "add to queue",
      tone: "attention",
    };
  }
  if (pr.needsYou.includes("review-threads")) {
    const n = pr.unresolvedThreads;
    return { kind: "threads", text: "In review", fact: `${n} open ${n === 1 ? "thread" : "threads"}`, next: "resolve threads", tone: "attention" };
  }
  if (agentOn) return { kind: "working", text: "Agent working", fact: null, next: null, tone: "neutral" };
  return { kind: "open", text: "Open", fact: `idle ${since(pr.markers.at(-1)?.at ?? pr.createdAt)}`, next: null, tone: "muted" };
}

export function status(pr: Pr, sessions: Session[], f: Forecast, now: number, parent: Pr | undefined): Status {
  const st = statusOf(pr, sessions, f, now, parent);
  const live = runningSpan(pr);
  if (st.kind === "queued") return { ...st, brief: st.text };
  if (st.kind === "checks" && live) return { ...st, brief: `running ${formatDuration(now - ms(live.start))}` };
  if (st.kind === "building" || st.kind === "deploying") return { ...st, brief: st.text };
  return { ...st, brief: st.fact === st.next ? null : st.fact };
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
  return snap.prs.map((pr) => {
    const sessions = pr.sessionIds.map((id) => sessionsById.get(id)).filter((s): s is Session => Boolean(s));
    const f = forecast(pr, now, snap.medians, snap.p90);
    const parent = pr.stackParent === null ? undefined : prsByNumber.get(pr.stackParent);
    return {
      pr,
      sessions,
      lead: leadSession(sessions, pr.branch),
      forecast: f,
      status: status(pr, sessions, f, now, parent),
      stack: stackOf.get(pr.number) ?? null,
      ejections: pr.markers.filter((m) => m.kind === "ejected").length,
      failedRuns: pr.spans.filter((s) => (s.kind === "checks" || s.kind === "queue") && s.outcome === "failure").length,
    };
  });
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
  draft: "working",
  live: "landed",
  merged: "landed",
  open: "quiet",
  closed: "quiet",
};

const SECTIONS: Array<{ key: SectionKey; title: string; tone: Tone; icon: StatusKind; history: boolean }> = [
  { key: "shipping", title: "Shipping", tone: "live", icon: "deploying", history: false },
  { key: "queue", title: "Merge queue", tone: "queue", icon: "queued", history: false },
  { key: "ready", title: "Green, not queued", tone: "attention", icon: "green", history: false },
  { key: "checks", title: "Checks running", tone: "neutral", icon: "checks", history: false },
  { key: "failing", title: "Failing", tone: "danger", icon: "failed", history: false },
  { key: "review", title: "In review", tone: "attention", icon: "threads", history: false },
  { key: "working", title: "Agents working", tone: "neutral", icon: "working", history: false },
  { key: "landed", title: "Shipped", tone: "live", icon: "live", history: true },
  { key: "quiet", title: "Quiet", tone: "muted", icon: "open", history: true },
];

const sectionOf = (r: Row): SectionKey => {
  if (r.status.kind === "draft" && r.status.fact !== "agent working") return "quiet";
  return SECTION_OF[r.status.kind];
};

const waitStart = (r: Row): number => ms(lastSpanOf(r.pr, ["ready", "checks", "queue"])?.start ?? r.pr.createdAt);

const SORT: Record<SectionKey, (a: Row, b: Row) => number> = {
  shipping: (a, b) => (a.forecast.landsAt ?? 0) - (b.forecast.landsAt ?? 0),
  queue: (a, b) => (a.pr.queue?.position ?? 99) - (b.pr.queue?.position ?? 99),
  ready: (a, b) => waitStart(a) - waitStart(b),
  checks: (a, b) => (a.forecast.segments[0]?.end ?? 0) - (b.forecast.segments[0]?.end ?? 0),
  failing: (a, b) => Number(a.status.tone !== "danger") - Number(b.status.tone !== "danger") || waitStart(b) - waitStart(a),
  review: (a, b) => b.pr.unresolvedThreads - a.pr.unresolvedThreads,
  working: (a, b) => waitStart(b) - waitStart(a),
  landed: (a, b) => ms(b.pr.mergedAt ?? b.pr.createdAt) - ms(a.pr.mergedAt ?? a.pr.createdAt),
  quiet: (a, b) => ms(b.pr.createdAt) - ms(a.pr.createdAt),
};

/** Stacked PRs stay together, bottom first, in the slot of whichever member sorts first. */
function keepStacksTogether(sorted: Row[]): Row[] {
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

function sectionSummary(key: SectionKey, rows: Row[], now: number): string | null {
  const first = rows[0];
  if (!first) return null;
  if (key === "shipping" || key === "queue") {
    const last = Math.max(...rows.map((r) => r.forecast.landsAt ?? 0));
    return last ? `all live by ~${formatClock(last)}` : null;
  }
  if (key === "ready") return `oldest waiting ${formatDuration(now - waitStart(first))}`;
  if (key === "checks") return first.status.next;
  if (key === "failing") {
    const alone = rows.filter((r) => r.status.tone === "danger").length;
    return alone ? `${alone} with no agent on it` : "agents on all of them";
  }
  if (key === "review") return `${rows.reduce((n, r) => n + r.pr.unresolvedThreads, 0)} open threads`;
  if (key === "landed") {
    const lives = rows.map((r) => lastSpanOf(r.pr, ["deploy"])?.end).filter((e): e is string => Boolean(e));
    return lives.length ? `last deploy ${formatClock(Math.max(...lives.map(ms)))}` : null;
  }
  return null;
}

export function groupByStatus(rows: Row[], now: number): Group[] {
  return SECTIONS.map((s) => {
    const list = keepStacksTogether(rows.filter((r) => sectionOf(r) === s.key).sort(SORT[s.key]));
    return { ...s, rows: list, summary: sectionSummary(s.key, list, now) };
  }).filter((g) => g.rows.length);
}

const isHistory = (r: Row) => sectionOf(r) === "landed" || sectionOf(r) === "quiet";

/** Pipeline position of a row, so agent groups list their PRs in the same order the status view does. */
const PIPELINE = new Map(SECTIONS.map((s, i) => [s.key, i]));

export function groupByAgent(rows: Row[], now: number): Group[] {
  const bySession = new Map<string, Row[]>();
  for (const r of rows.filter((x) => !isHistory(x))) {
    const key = r.lead?.id ?? "none";
    const list = bySession.get(key) ?? [];
    list.push(r);
    bySession.set(key, list);
  }
  const groups: Group[] = [...bySession].map(([key, list]) => {
    const session = list[0].lead;
    const sorted = keepStacksTogether(
      [...list].sort((a, b) => PIPELINE.get(sectionOf(a))! - PIPELINE.get(sectionOf(b))! || SORT[sectionOf(a)](a, b)),
    );
    return {
      key,
      title: session?.title ?? "No local agent",
      summary: session ? (session.state === "running" ? "working now" : `idle since ${formatClock(ms(session.end))}`) : "opened elsewhere",
      tone: session?.state === "running" ? "live" : "muted",
      icon: "working",
      rows: sorted,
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
  return [...groups, ...groupByStatus(rows.filter(isHistory), now)];
}

export interface Summary {
  needYou: { ready: number; failing: number; review: number };
  next: Array<{ pr: number; at: number }>;
  landed: number;
  lastDeploy: number | null;
}

export function summarize(rows: Row[]): Summary {
  const inSection = (k: SectionKey) => rows.filter((r) => sectionOf(r) === k);
  const deploys = rows.map((r) => lastSpanOf(r.pr, ["deploy"])).filter((d) => d?.outcome === "success" && d.end);
  return {
    needYou: {
      ready: inSection("ready").length,
      failing: inSection("failing").filter((r) => r.status.tone === "danger").length,
      review: inSection("review").length,
    },
    next: rows
      .filter((r) => r.forecast.landsAt)
      .map((r) => ({ pr: r.pr.number, at: r.forecast.landsAt! }))
      .sort((a, b) => a.at - b.at),
    landed: inSection("landed").length,
    lastDeploy: deploys.length ? Math.max(...deploys.map((d) => ms(d!.end!))) : null,
  };
}

export interface Deploy {
  at: number;
  prs: number[];
}

/** Every production deploy in the window, with the PRs it shipped, for the marks along the time axis. */
export function deploys(rows: Row[]): Deploy[] {
  const byRun = new Map<number, Deploy>();
  for (const r of rows) {
    const d = lastSpanOf(r.pr, ["deploy"]);
    if (!r.pr.shippedBy || d?.outcome !== "success" || !d.end) continue;
    const entry = byRun.get(r.pr.shippedBy.runId) ?? { at: ms(d.end), prs: [] };
    entry.prs.push(r.pr.number);
    byRun.set(r.pr.shippedBy.runId, entry);
  }
  return [...byRun.values()].sort((a, b) => a.at - b.at);
}
