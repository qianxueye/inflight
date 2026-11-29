import type { Outcome, StageKind, StageMedians } from "../model.ts";

export const STAGE_LABEL: Record<StageKind, string> = {
  local: "Local",
  checks: "Checks",
  ready: "Ready, not queued",
  queue: "Queue",
  verify: "Build",
  deploy: "Deploy",
};

export const STAGE_FILL: Record<StageKind, string> = {
  local: "var(--stage-local)",
  checks: "var(--stage-checks)",
  ready: "var(--stage-ready)",
  queue: "var(--stage-queue)",
  verify: "var(--stage-verify)",
  deploy: "var(--stage-deploy)",
};

export const STAGE_INK: Record<StageKind, string> = {
  local: "var(--text-3)",
  checks: "var(--text-2)",
  ready: "var(--pr-open)",
  queue: "var(--queue)",
  verify: "var(--build)",
  deploy: "var(--ship)",
};

export const OUTCOME_LABEL: Record<Outcome, string> = {
  success: "passed",
  failure: "failed",
  cancelled: "cancelled",
  running: "running",
  queued: "waiting for a runner",
};

export const MEDIAN_OF: Partial<Record<StageKind, keyof StageMedians>> = {
  checks: "checks",
  queue: "queue",
  verify: "verify",
  deploy: "deploy",
};

export const stackColor = (hue: number): string => `hsl(${hue} 70% 68%)`;

/** The required check that only reports the other jobs' verdicts; it never says where a run broke. */
export const GATE_JOB = "quality-gate";
