import type { Outcome, StageKind, StageMedians } from "../model.ts";
import { t } from "./i18n.ts";
import type { Pipeline } from "./pipeline.ts";

/** A stage's name in the PR's own repository: only the train's repository has batches, releases and the Demo. */
export const stageLabel = (kind: StageKind, pipeline: Pipeline): string => t(`stage.${pipeline.mergeTrain ? "train" : "plain"}.${kind}`);

/** Status texts other code tells apart, so the wording lives in one place. */
export const merged = (): string => t("status.merged");
export const landsWith = (): string => t("status.landsWith");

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

/** What the merge train's own cancellation of a run is called. */
export const handedLabel = (why: "batch active" | "held"): string => t(why === "held" ? "handed.held" : "handed.batchActive");

export const outcomeLabel = (outcome: Outcome): string => t(`outcome.${outcome}`);

export const MEDIAN_OF: Partial<Record<StageKind, keyof StageMedians>> = {
  checks: "checks",
  queue: "queue",
  verify: "verify",
  deploy: "deploy",
};

/** The stage's run-level usual time, where one means anything for this repository. */
export const usualKey = (kind: StageKind, pipeline: Pipeline): keyof StageMedians | undefined =>
  !pipeline.stageStats || (kind === "checks" && !pipeline.checksRunUsual) ? undefined : MEDIAN_OF[kind];

export const stackColor = (hue: number): string => `hsl(${hue} 70% 68%)`;
