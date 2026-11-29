import type { Snapshot, Span, StageKind } from "../model.ts";
import { buildFlow, estimateEnd } from "./flow.ts";

export const BACKTEST_CUTS = [0.25, 0.5, 0.75];
export type CalibratedStage = Extract<StageKind, "checks" | "queue">;
export const CALIBRATED_STAGES: CalibratedStage[] = ["checks", "queue"];

/** A finished run as it looked at `at`: later jobs not yet started, running ones not yet finished. */
export function asOf(span: Span, at: number): Span {
  const lanes = (span.lanes ?? []).flatMap((l) =>
    Date.parse(l.start) <= at ? [l.end && Date.parse(l.end) <= at ? l : { ...l, end: null, outcome: "running" as const }] : [],
  );
  return { ...span, end: null, outcome: "running", lanes };
}

export interface Sample {
  kind: CalibratedStage;
  cut: number;
  at: number;
  estimated: number;
  actual: number;
}

/** The job history without this run's own jobs, so a replay is judged only on what was known about other runs. */
function withoutRun(durations: Record<string, number[]>, span: Span): Record<string, number[]> {
  const out = { ...durations };
  for (const l of span.lanes ?? []) {
    if (l.outcome !== "success" || !l.end) continue;
    const key = `${span.kind}:${l.name}`;
    const own = Math.round((Date.parse(l.end) - Date.parse(l.start)) / 1000);
    const list = out[key];
    const i = list?.indexOf(own) ?? -1;
    if (i >= 0) out[key] = list.toSpliced(i, 1);
  }
  return out;
}

/** Every finished green run replayed at each cut, with what the engine would have said and what happened. */
export function samples(snap: Pick<Snapshot, "prs" | "workflow" | "jobDurations">): Sample[] {
  const out: Sample[] = [];
  for (const pr of snap.prs)
    for (const s of pr.spans) {
      if (!CALIBRATED_STAGES.includes(s.kind as CalibratedStage) || s.outcome !== "success" || !s.end || !s.lanes?.length) continue;
      const start = Date.parse(s.start);
      const end = Date.parse(s.end);
      const history = withoutRun(snap.jobDurations, s);
      for (const cut of BACKTEST_CUTS) {
        const at = start + (end - start) * cut;
        const estimated = estimateEnd(buildFlow(asOf(s, at), snap.workflow, history, at), at).end;
        out.push({ kind: s.kind as CalibratedStage, cut, at, estimated, actual: end });
      }
    }
  return out;
}

/** The factor that makes "time left" unbiased: median of actual over estimated remaining time, per stage. */
export function calibration(all: Sample[]): Record<CalibratedStage, number> {
  const factor = (kind: CalibratedStage) => {
    const ratios = all
      .flatMap((s) => (s.kind === kind && s.estimated - s.at > 60_000 ? [(s.actual - s.at) / (s.estimated - s.at)] : []))
      .sort((a, b) => a - b);
    return ratios.length ? ratios[Math.floor(ratios.length / 2)] : 1;
  };
  return { checks: factor("checks"), queue: factor("queue") };
}

/** After calibration, the error nine runs in ten stayed within, so an ETA can say how sure it is. */
export function errorBand(all: Sample[], k: Record<CalibratedStage, number>): Record<CalibratedStage, number> {
  const band = (kind: CalibratedStage) => {
    const abs = all
      .flatMap((s) => (s.kind === kind ? [Math.abs(s.at + (s.estimated - s.at) * k[kind] - s.actual) / 1000] : []))
      .sort((a, b) => a - b);
    return abs.length ? abs[Math.floor(abs.length * 0.9)] : 0;
  };
  return { checks: band("checks"), queue: band("queue") };
}
