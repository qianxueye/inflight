import { buildRows, runningSpan } from "../src/lib/derive.ts";
import { githubCurrent } from "../src/lib/freshness.ts";
import type { Accuracy, AccuracyScore, Pr, Snapshot } from "../src/model.ts";

/** One estimate per PR this often is enough to score it without flooding the log. */
const RECORD_EVERY_MS = 2 * 60_000;
const SCORE_WINDOW_MS = 24 * 60 * 60_000;

type Kind = keyof Accuracy;

export interface Estimate {
  kind: Kind;
  /** The PR for "live"; the CI run's URL for "checks". */
  key: string;
  pr: number;
  at: number;
  predicted: number;
}

/** Estimates still waiting for their outcome, and those already scored, kept across restarts with the rest of the state. */
export interface EstimateLog {
  open: Estimate[];
  scored: Array<Estimate & { actual: number }>;
}

export const emptyLog = (): EstimateLog => ({ open: [], scored: [] });

const checksKey = (pr: Pr): string | null => {
  const s = runningSpan(pr);
  return s?.kind === "checks" ? (s.url ?? `${pr.number}:${s.start}`) : null;
};

/** Write down what the board is showing right now: each PR's live time, and when running checks will finish. */
function record(log: EstimateLog, snap: Snapshot, now: number): void {
  // Old data shows finished runs as still running; an estimate made from it would be scored against a past outcome.
  if (!githubCurrent(snap, now)) return;
  const last = new Map(log.open.map((e) => [`${e.kind}:${e.key}`, e.at]));
  const add = (e: Estimate) => {
    const prev = last.get(`${e.kind}:${e.key}`);
    if (prev === undefined || now - prev >= RECORD_EVERY_MS) log.open.push(e);
  };
  for (const { pr, forecast } of buildRows(snap, now)) {
    if (forecast.landsAt !== null) add({ kind: "live", key: String(pr.number), pr: pr.number, at: now, predicted: forecast.landsAt });
    const key = checksKey(pr);
    const first = forecast.segments[0];
    if (key && first?.kind === "checks") add({ kind: "checks", key, pr: pr.number, at: now, predicted: first.end });
  }
}

/**
 * When an estimate's outcome is known: the deploy for a live time, a green finish for checks. An ejection or a red run
 * after the estimate voids it, since no estimate covers a failure.
 */
function outcomeOf(e: Estimate, pr: Pr | undefined): number | "void" | "pending" {
  if (!pr) return "void";
  const after = (t: string) => Date.parse(t) >= e.at;
  if (e.kind === "live") {
    if (pr.markers.some((m) => m.kind === "ejected" && after(m.at)) || pr.state === "closed") return "void";
    const live = pr.markers.find((m) => m.kind === "deployed" && after(m.at));
    if (live) return Date.parse(live.at);
    // Shipped already, by a deploy from before the estimate: it never estimated anything real.
    return pr.markers.some((m) => m.kind === "deployed") ? "void" : "pending";
  }
  const run = pr.spans.find((s) => (s.url ?? `${pr.number}:${s.start}`) === e.key);
  if (!run) return "void";
  if (!run.end) return "pending";
  return run.outcome === "success" && after(run.end) ? Date.parse(run.end) : "void";
}

function resolve(log: EstimateLog, snap: Snapshot, now: number): void {
  const byNumber = new Map(snap.prs.map((p) => [p.number, p]));
  const open: Estimate[] = [];
  for (const e of log.open) {
    const out = outcomeOf(e, byNumber.get(e.pr));
    if (typeof out === "number") log.scored.push({ ...e, actual: out });
    else if (out === "pending" && now - e.at < SCORE_WINDOW_MS) open.push(e);
  }
  log.open = open;
  log.scored = log.scored.filter((s) => now - s.actual < SCORE_WINDOW_MS);
}

const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];

function score(log: EstimateLog, kind: Kind): AccuracyScore | null {
  const mine = log.scored.filter((s) => s.kind === kind);
  if (!mine.length) return null;
  const errors = mine.map((s) => (s.actual - s.predicted) / 1000);
  const abs = errors.map(Math.abs).sort((a, b) => a - b);
  return {
    estimates: mine.length,
    prs: new Set(mine.map((s) => s.pr)).size,
    medianAbsSec: quantile(abs, 0.5),
    p90AbsSec: quantile(abs, 0.9),
    biasSec: quantile(errors.sort((a, b) => a - b), 0.5),
  };
}

/** Score what has finished, log what the board shows now, and report the last day's accuracy. */
export function track(log: EstimateLog, snap: Snapshot, now: number): Accuracy {
  resolve(log, snap, now);
  record(log, snap, now);
  return { live: score(log, "live"), checks: score(log, "checks") };
}
