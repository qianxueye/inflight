import type { CodexRunState, LocalBranch, Pr, Span } from "../model.ts";
import type { Row } from "./derive.ts";
import { ms } from "./time.ts";

export const RUN_LABEL: Record<CodexRunState, string> = {
  running: "Codex 运行中",
  awaiting: "待收取",
  committed: "已本地提交",
  unknown: "状态未知",
  ended: "运行已结束",
  none: "无活动运行",
  failed: "运行失败",
  gone: "找不到工作树",
  "output-not-in-worktree": "工作树中没有任务产出",
  superseded: "已有更新的运行",
};

export const WORK_STAGES = ["running", "awaiting", "committed", "pushed", "opened", "checks", "queue", "verify", "deploy"] as const;
export type WorkStage = (typeof WORK_STAGES)[number];

export function localChip(pr: Pr): string | null {
  const local = pr.local;
  if (!local) return null;
  const state = local.run?.state;
  if (state === "running" || state === "awaiting" || state === "committed" || state === "unknown") return RUN_LABEL[state];
  if (pr.branchOnly) return state && state !== "none" ? RUN_LABEL[state] : null;
  if (local.unpushed && local.unpushed > 0) return `本地 +${local.unpushed}`;
  if (local.uncommitted && local.uncommitted > 0) return `未提交 ${local.uncommitted} 个文件`;
  return null;
}

export function workStage({ pr, status }: Row): WorkStage | null {
  if (pr.branchOnly) {
    const local = pr.local;
    const run = local?.run?.state;
    if (run === "running" || run === "awaiting") return run;
    if (local?.unpushed === 0 && (run === "committed" || (local.aheadMain ?? 0) > 0)) return "pushed";
    if (run === "committed" || (local?.unpushed ?? 0) > 0 || (local?.unpushed === null && (local.aheadMain ?? 0) > 0)) return "committed";
    return null;
  }
  if (pr.demo?.state === "running" || pr.spans.some((s) => s.kind === "deploy")) return "deploy";
  if (pr.release?.state === "in" || pr.spans.some((s) => s.kind === "verify")) return "verify";
  if (status.kind === "queued" || pr.spans.some((s) => s.kind === "queue")) return "queue";
  if (status.kind === "checks" || pr.spans.some((s) => s.kind === "checks")) return "checks";
  return "opened";
}

export function localRunEta(run: LocalBranch["run"], now: number): number | null {
  if (run?.state !== "running" || run.etaSeconds === undefined) return null;
  const expected = ms(run.since) + run.etaSeconds * 1000;
  return expected > now ? expected : null;
}

export function localWorkSpan({ pr, sessions }: Row, stage: WorkStage | null, now: number): { span: Span; eta: number | null; elapsed: number | null } | null {
  const local = pr.local;
  if (!pr.branchOnly || !local || local.runs?.length) return null;

  const run = local.run;
  const since = run?.since ?? pr.createdAt;
  const observedEnd = run && sessions.find((s) => s.tool === "codex" && s.id === `codex:${run.task}` &&
    s.start === since && s.branch === pr.branchKey && s.runState === run.state)?.end;
  let start = since;
  let end: string | null | undefined;
  let label: string;
  let eta: number | null = null;

  if (stage === "running" && run) {
    eta = localRunEta(run, now);
    end = null;
    label = RUN_LABEL.running;
  } else if (stage === "awaiting") {
    start = observedEnd ?? since;
    end = null;
    label = RUN_LABEL.awaiting;
  } else if (stage === "committed" || stage === "pushed") {
    end = local.lastCommitAt ?? undefined;
    if (end && ms(end) < ms(start)) start = end;
    label = stage === "pushed" ? "已推送" : RUN_LABEL.committed;
  } else if (run) {
    end = observedEnd ?? undefined;
    label = RUN_LABEL[run.state];
  } else {
    return null;
  }

  const elapsed = end === undefined ? null : (end === null ? now : ms(end)) - ms(start);
  const span: Span = { kind: "local", start, end: end === undefined ? start : end, outcome: end === null ? "running" : "success", label };
  return { span, eta, elapsed };
}

/** Hues clear of the agent colours (orange, green, red, blue), so a branch marker is never read as a model. */
const BRANCH_HUES = [95, 105, 195, 210, 300, 315, 330, 345];

/** A fixed hue per branch, so the same work keeps its colour from local card to PR row. */
export function branchHue(branchKey: string): number {
  let h = 2166136261;
  for (let i = 0; i < branchKey.length; i++) h = Math.imul(h ^ branchKey.charCodeAt(i), 16777619);
  return BRANCH_HUES[(h >>> 0) % BRANCH_HUES.length];
}

export function branchTag(branch: string): string {
  const segment = branch.slice(branch.lastIndexOf("/") + 1);
  const stripped = segment.replace(/^\d+[-_]/, "");
  return (stripped || segment).slice(0, 8).toLowerCase();
}

/** The agent colour of the model family: every GPT model is Codex green, DeepSeek blue, and so on. */
export function modelHue(model: string | null): string {
  const m = (model ?? "").toLowerCase();
  if (/^(gpt|o\d|codex)/.test(m)) return "var(--agent-codex)";
  if (m.startsWith("deepseek")) return "var(--agent-deepseek)";
  if (m.startsWith("claude")) return "var(--agent-claude)";
  if (m.startsWith("gemini")) return "var(--agent-gemini)";
  return "var(--agent-other)";
}
