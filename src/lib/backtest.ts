import type { Snapshot, Span, StageKind } from "../model.ts";
import { buildFlow, estimateEnd } from "./flow.ts";

export const BACKTEST_CUTS = [0.25, 0.5, 0.75];
export type CalibratedStage = Extract<StageKind, "checks" | "queue">;
export const CALIBRATED_STAGES: CalibratedStage[] = ["checks", "queue"];

/** A finished run as it looked at `at`: later jobs not yet started, running ones not yet finished. */
export function asOf(span: Span, at: number): Span {
  const lanes = (span.lanes ?? [])
    .filter((l) => Date.parse(l.start) <= at)
    .map((l) => (l.end && Date.parse(l.end) <= at ? l : { ...l, end: null, outcome: "running" as const }));
  return { ...span, end: null, outcome: "running", lanes };
}

export interface Sample {
  kind: CalibratedStage;
  cut: number;
  at: number;
  estimated: number;
  actual: number;
}

/** Every finished green run replayed at each cut, with what the engine would have said and what happened. */
export function samples(snap: Pick<Snapshot, "prs" | "workflow" | "jobMedians">): Sample[] {
  const out: Sample[] = [];
  for (const pr of snap.prs)
    for (const s of pr.spans) {
      if (!CALIBRATED_STAGES.includes(s.kind as CalibratedStage) || s.outcome !== "success" || !s.end || !s.lanes?.length) continue;
      const start = Date.parse(s.start);
      const end = Date.parse(s.end);
      for (const cut of BACKTEST_CUTS) {
        const at = start + (end - start) * cut;
        const estimated = estimateEnd(buildFlow(asOf(s, at), snap.workflow, snap.jobMedians, at), at).end;
        out.push({ kind: s.kind as CalibratedStage, cut, at, estimated, actual: end });
      }
    }
  return out;
}

/** The factor that makes "time left" unbiased: median of actual over estimated remaining time, per stage. */
export function calibration(all: Sample[]): Record<CalibratedStage, number> {
  const factor = (kind: CalibratedStage) => {
    const ratios = all
      .filter((s) => s.kind === kind && s.estimated - s.at > 60_000)
      .map((s) => (s.actual - s.at) / (s.estimated - s.at))
      .sort((a, b) => a - b);
    return ratios.length ? ratios[Math.floor(ratios.length / 2)] : 1;
  };
  return { checks: factor("checks"), queue: factor("queue") };
}

/** After calibration, the error nine runs in ten stayed within, so an ETA can say how sure it is. */
export function errorBand(all: Sample[], k: Record<CalibratedStage, number>): Record<CalibratedStage, number> {
  const band = (kind: CalibratedStage) => {
    const abs = all
      .filter((s) => s.kind === kind)
      .map((s) => Math.abs(s.at + (s.estimated - s.at) * k[kind] - s.actual) / 1000)
      .sort((a, b) => a - b);
    return abs.length ? abs[Math.floor(abs.length * 0.9)] : 0;
  };
  return { checks: band("checks"), queue: band("queue") };
}
