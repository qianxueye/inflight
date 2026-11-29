import type { Outcome, StageKind, StageMedians } from "../model.ts";
import type { Pipeline } from "./pipeline.ts";

const TRAIN_STAGE_LABEL: Record<StageKind, string> = {
  local: "本地",
  checks: "检查",
  ready: "检查通过，待入合并队列",
  queue: "合并批次",
  verify: "发布镜像",
  deploy: "Demo",
};

const PLAIN_STAGE_LABEL: Record<StageKind, string> = {
  local: "本地",
  checks: "检查",
  ready: "检查通过，待合并",
  queue: "GitHub 合并队列",
  verify: "构建",
  deploy: "部署",
};

/** A stage's name in the PR's own repository: only the train's repository has batches, releases and the Demo. */
export const stageLabel = (kind: StageKind, pipeline: Pipeline): string => (pipeline.mergeTrain ? TRAIN_STAGE_LABEL : PLAIN_STAGE_LABEL)[kind];

/** Status texts other code tells apart, so the wording lives in one place. */
export const MERGED = "已合并";
export const LANDS_WITH = "与 ";
/** The label the uploader gives a local commit mark. */
export const COMMIT_LABEL = "提交及钩子";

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
export const HANDED_LABEL = { "batch active": "交给合并批次", held: "因 hold 被合并队列取消" } as const;

export const OUTCOME_LABEL: Record<Outcome, string> = {
  success: "通过",
  failure: "失败",
  cancelled: "已取消",
  running: "运行中",
  queued: "等待运行器",
};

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
