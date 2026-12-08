import type { CodexRunState, LocalBranch, Pr, Published, Span } from "../model.ts";
import type { Row } from "./derive.ts";
import { t } from "./i18n.ts";
import { ms } from "./time.ts";

export const runLabel = (state: CodexRunState): string => t(`run.${state}`);

export const WORK_STAGES = ["running", "awaiting", "committed", "pushed", "opened", "checks", "queue", "verify", "deploy"] as const;
export type WorkStage = (typeof WORK_STAGES)[number];

/** Where a committed branch's work is, as its badge and bar colour show it; "committed" is only here, or not known. */
export type CommitPlace = "main" | "pr" | "pushed" | "committed";

export const commitPlace = (p: Published | null | undefined): CommitPlace => (!p || p.where === "local" ? "committed" : p.where);

/** On a PR's own row, a commit its branch already carries is that PR's work: nothing to badge. */
const carriedByOwnPr = (pr: Pr): boolean => {
  const p = pr.local?.published;
  return !pr.branchOnly && p?.where === "pushed" && p.branches.includes(pr.branch);
};

/** The committed branch's place when its last round committed; null for any other run state. */
export function localChipPlace(pr: Pr): CommitPlace | null {
  return pr.local?.run?.state === "committed" && !carriedByOwnPr(pr) ? commitPlace(pr.local.published) : null;
}

/** The short state of a committed HEAD git found beyond this machine; null when it is only here or git could not tell. */
export function publishedLabel(p: Published | null | undefined, capital = false): string | null {
  switch (p?.where) {
    case "main":
      return t(capital ? "status.inMain" : "local.inMain");
    case "pr":
      return t(capital ? "status.inPr" : "local.inPr", { n: p.pr });
    case "pushed":
      return t(capital ? "status.pushed" : "local.pushed");
    default:
      return null;
  }
}

/** A committed round's tail once git found its commit beyond this machine; null while it is only here or unknown. */
export function publishedTail(p: Published | null | undefined): { label: string; why: string; kind: Exclude<CommitPlace, "committed"> } | null {
  switch (p?.where) {
    case "main":
      return { label: t("gap.local.inMain"), why: t("gap.local.inMainWhy"), kind: "main" };
    case "pr":
      return { label: t("gap.local.inPr", { n: p.pr }), why: t("gap.local.inPrWhy", { n: p.pr }), kind: "pr" };
    case "pushed":
      return { label: t("gap.local.pushed", { branch: p.branches[0] }), why: t("gap.local.pushedWhy"), kind: "pushed" };
    default:
      return null;
  }
}

export function localChip(pr: Pr): string | null {
  const local = pr.local;
  if (!local) return null;
  const state = local.run?.state;
  if (state === "committed" && carriedByOwnPr(pr)) return null;
  if (state === "committed" && publishedLabel(local.published)) return publishedLabel(local.published);
  if (state === "running" || state === "awaiting" || state === "committed" || state === "unknown") return runLabel(state);
  if (pr.branchOnly) return state && state !== "none" ? runLabel(state) : null;
  if (local.unpushed && local.unpushed > 0) return t("local.unpushedChip", { n: local.unpushed });
  if (local.uncommitted && local.uncommitted > 0) return t("local.uncommittedChip", { n: local.uncommitted });
  return null;
}

export function workStage({ pr, status }: Row): WorkStage | null {
  if (pr.branchOnly) {
    const local = pr.local;
    const run = local?.run?.state;
    if (run === "running" || run === "awaiting") return run;
    if (run === "committed" && publishedLabel(local?.published)) return "pushed";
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
  // Work agents did on the branch is drawn as their own pieces, so no span covers it.
  if (!local.run && sessions.some((s) => s.tool !== "codex" && (s.branchActivity[pr.branchKey]?.length ?? 0) > 0)) return null;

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
    label = runLabel("running");
  } else if (stage === "awaiting") {
    start = observedEnd ?? since;
    end = null;
    label = runLabel("awaiting");
  } else if (stage === "committed" || stage === "pushed") {
    end = local.lastCommitAt ?? undefined;
    if (end && ms(end) < ms(start)) start = end;
    label = stage === "pushed" ? (publishedLabel(local.published) ?? t("local.pushed")) : runLabel("committed");
  } else if (run) {
    end = observedEnd ?? undefined;
    label = runLabel(run.state);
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
  if (m.startsWith("qwen")) return "var(--agent-qwen)";
  if (m.startsWith("claude")) return "var(--agent-claude)";
  if (m.startsWith("gemini")) return "var(--agent-gemini)";
  return "var(--agent-other)";
}
