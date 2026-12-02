import type { Pr, Session, StageKind } from "../model.ts";
import { BOARD_PIPELINE, branchOfKey, isTrainRepo, pipelineOf } from "./pipeline.ts";
import { type SectionKey, type Status, trainReason } from "./derive.ts";
import { publishedTail } from "./local-work.ts";
import { t } from "./i18n.ts";
import { landsWith, merged } from "./stage.ts";

/** What a section holds and why it is on the board, for the hover on its header. */
const sectionText = (key: SectionKey): string => {
  if (key === "shipping") return t(BOARD_PIPELINE.deployAfterMerge ? "explain.section.shipping.deploy" : "explain.section.shipping.release");
  if (key === "queue") return t(BOARD_PIPELINE.mergeTrain ? "explain.section.queue.train" : "explain.section.queue.github");
  return t(`explain.section.${key}`);
};

/** Sections that hold PRs of every repository say the train's and the Demo's part only for the train's own PRs. */
const SPLIT_MEANING: Partial<Record<SectionKey, true>> = { drafts: true, landed: true };

export function sectionMeaning(key: SectionKey, prs: Pr[]): string {
  const trainRepoPrs = prs.filter((p) => isTrainRepo(p.repo)).length;
  if (!SPLIT_MEANING[key] || trainRepoPrs === prs.length) return sectionText(key);
  const split = key === "drafts" ? "drafts" : "landed";
  const plain = t(`explain.plain.${split}`);
  return trainRepoPrs ? `${plain}${t("join.sentences")}${t(`explain.plain.${split}.train`)}` : plain;
}

/** What a section's one-line summary is counting. */
export function summaryMeaning(key: SectionKey): string | null {
  if (key === "queue") return t(BOARD_PIPELINE.mergeTrain ? "explain.summary.queue.train" : "explain.summary.queue.github");
  if (key === "shipping" || key === "mergeQueue" || key === "ready" || key === "passed" || key === "checks" || key === "failing" || key === "review" || key === "landed")
    return t(`explain.summary.${key}`);
  return null;
}

/** Whose move it is: the thing a glance at a stuck PR needs most; `queued` and `building` here are the train's repository's. */
function waitingOnTrain(kind: Status["kind"]): string | null {
  switch (kind) {
    case "deploying":
      return t("explain.wait.deploying");
    case "building":
      return t(BOARD_PIPELINE.deployAfterMerge ? "explain.wait.building.main" : "explain.wait.building.release");
    case "queued":
      return t(BOARD_PIPELINE.mergeTrain ? "explain.wait.queued.train" : "explain.wait.queued.github");
    case "held":
      return t("explain.wait.held");
    case "checks":
      return t("explain.wait.checks");
    case "green":
      return BOARD_PIPELINE.readyNeedsPerson ? t("explain.wait.green") : null;
    case "threads":
      return t("explain.wait.threads");
    case "draft":
      return t("explain.wait.draft");
    case "working":
      return t("explain.wait.working");
    case "open":
      return t("explain.wait.open");
    default:
      return null;
  }
}

/** One plain sentence on what the PR's state means and what happens next. */
export function statusMeaning(status: Status, pr: Pr): string {
  switch (status.kind) {
    case "live":
      return BOARD_PIPELINE.deployAfterMerge ? t("explain.status.live") : t("explain.status.liveRelease", { tag: pr.release?.state === "in" ? pr.release.tag : t("explain.someRelease") });
    case "deploying":
      return t("explain.status.deploying");
    case "building":
      if (pr.release?.state === "in") return t("explain.status.releasing", { tag: pr.release.tag });
      return status.text === merged() ? t("explain.status.buildNotStarted") : t("explain.status.building");
    case "merged": {
      const r = pr.release;
      if (r?.state === "in")
        return pr.demo?.state === "behind"
          ? t("explain.status.inReleaseDemoBehind", { tag: r.tag, demo: pr.demo.tag })
          : t("explain.status.inReleaseDemoUnknown", { tag: r.tag, why: pr.demo?.state === "unknown" ? pr.demo.why : null });
      if (r?.state === "none") return t("explain.status.notInRelease");
      if (r?.state === "unknown") return t("explain.status.releaseUnknown", { why: r.why });
      return pipelineOf(pr.repo).deployAfterMerge ? t("explain.status.nothingToDeploy") : t("explain.status.mergedInto", { base: pr.base });
    }
    case "queued":
      if (pr.train?.state === "batch") return t("explain.status.inBatch", { n: pr.train.batchPr });
      if (pr.train?.state === "queued") return pr.train.paused ? t("explain.status.trainPaused") : t("explain.status.trainQueued");
      if (pr.batchMembers) return t("explain.status.batchPr", { prs: pr.batchMembers.map((n) => `#${n}`).join(t("join.list")) });
      if (pr.queue?.state === "QUEUED") return t("explain.status.queueWaiting");
      if (pr.queue?.state === "MERGEABLE") return t("explain.status.queueMergeable");
      return t("explain.status.queueBuilding");
    case "checks":
      return t("explain.status.checks");
    case "failed":
      if (pr.state === "merged" && pr.release?.state === "in") return t("explain.status.releaseFailed", { tag: pr.release.tag });
      return status.fact ? t("explain.status.failed", { fact: status.fact }) : t("explain.status.checksFailed");
    case "ejected":
      return t("explain.status.ejected", { fact: status.fact ?? "" });
    case "green":
      return status.next?.startsWith(landsWith())
        ? t("explain.status.greenStacked")
        : pipelineOf(pr.repo).readyNeedsPerson
          ? t("explain.status.greenNeedsPerson")
          : pipelineOf(pr.repo).mergeTrain
            ? t("explain.status.greenTrain")
            : t("explain.status.greenPlain");
    case "threads":
      return t("explain.status.threads");
    case "draft":
      return pipelineOf(pr.repo).mergeTrain ? t("explain.status.draftTrain") : t("explain.status.draftPlain");
    case "working":
      return t("explain.status.working");
    case "held":
      return pr.train?.state === "dropped"
        ? t("explain.status.dropped", { batch: pr.train.batch, reason: trainReason(pr.train.reason) })
        : t("explain.status.notPicked", {
            fact: status.fact ?? t("explain.unknownReason"),
            selfPicks: ![t("status.held.notQueued"), t("status.awaitingRelease")].includes(status.text),
          });
    case "closed":
      return t("explain.status.closed");
    case "open":
      return t("explain.status.open");
    case "committed":
      return publishedTail(pr.local?.published)?.why ?? t("gap.local.committedWhy", { by: pr.local?.lastCommitBy ?? null });
  }
}

export function waitingOn(status: Status, agentOn: boolean, pr: Pr): string | null {
  if (status.kind === "failed" || status.kind === "ejected") return agentOn ? t("explain.wait.agentOnBranch") : t("explain.wait.fixNobody");
  if (!pipelineOf(pr.repo).mergeTrain) {
    if (status.kind === "queued") return t("explain.wait.queued.github");
    if (status.kind === "green") return t("explain.wait.greenPlain");
  }
  return waitingOnTrain(status.kind);
}

/** How each running stage reads in a sentence. */
export const stagePhrase = (kind: StageKind): string =>
  kind === "verify" ? t(BOARD_PIPELINE.deployAfterMerge ? "explain.stage.verify.main" : "explain.stage.verify.release") : t(`explain.stage.${kind}`);

/** Where a branch row's branch lives: a worktree on this Mac, or only a node's run. */
export const onThisMac = (pr: Pr): boolean => pr.local?.worktree.startsWith("/") ?? false;

function branchLabel(pr: Pr): string {
  if (onThisMac(pr)) return t("explain.pr.worktree", { path: pr.local!.worktree });
  const host = pr.local?.worktree.split(":")[0];
  return host ? t("explain.pr.nodeBranch", { host }) : t("explain.pr.branch");
}

export const prStateLabel = (pr: Pr): string =>
  pr.branchOnly ? branchLabel(pr) : t(pr.state === "open" ? (pr.isDraft ? "explain.pr.draft" : "explain.pr.open") : pr.state === "merged" ? "explain.pr.merged" : "explain.pr.closed");

/** Why nobody is fixing a failing PR, said so it never contradicts the agent chip beside it. */
export function agentAbsence(lead: Session | undefined, pr: Pr): { short: string; detail: string } {
  if (!lead) return { short: t("explain.absent.none"), detail: t("explain.absent.noneDetail") };
  if (lead.state === "running" && lead.branch !== pr.branchKey)
    return {
      short: t("explain.absent.elsewhere"),
      detail: t("explain.absent.elsewhereDetail", { title: lead.title, branch: lead.branch ? branchOfKey(lead.branch) : null }),
    };
  if (lead.state === "waiting") return { short: t("explain.absent.waiting"), detail: t("explain.absent.waitingDetail", { title: lead.title }) };
  return { short: t("explain.absent.idle"), detail: t("explain.absent.idleDetail", { title: lead.title }) };
}
