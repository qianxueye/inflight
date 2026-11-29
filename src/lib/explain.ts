import type { Pr, Session, StageKind } from "../model.ts";
import { BOARD_PIPELINE, branchOfKey, isTrainRepo, pipelineOf } from "./pipeline.ts";
import { type SectionKey, type Status, trainReason } from "./derive.ts";
import { LANDS_WITH, MERGED } from "./stage.ts";

/** What a section holds and why it is on the board, for the hover on its header. */
const SECTION_MEANING: Record<SectionKey, string> = {
  shipping: BOARD_PIPELINE.deployAfterMerge
    ? "已合并到 main。main 分支构建合并提交，然后部署到生产环境。"
    : "包含这些 PR 的版本正在发布：构建、推送并签名镜像。",
  queue: BOARD_PIPELINE.mergeTrain
    ? "在合并队列里：排队等下一个批次，或已在批次中跑完整门禁。批次 PR 合并后，其中的 PR 一起并入 main。"
    : "在 GitHub 合并队列中：每一项都叠在 main 和前面各项之上测试，然后按顺序合并。",
  mergeQueue: "在 GitHub 合并队列中：每一项都叠在目标分支和前面各项之上测试，然后按顺序合并。",
  ready: "检查已通过，还没有进入合并队列。",
  passed: "检查已通过，尚未合并。",
  checks: "CI 正在检查最近一次推送。",
  failing: "最近一次 CI 运行失败。红色表示没有 Agent（Claude Code 会话或 Codex 运行）在处理这个分支。",
  held: "合并队列不会合并这些 PR：带 hold 标签、被移出批次，或有其他排除原因。由协调者处理。",
  review: "有未解决的评审讨论，暂时不能合并。",
  working: "还没有 CI 可显示，但有 Agent 正在这个分支上工作。正在跑 CI 的 PR 归在 CI 所在的分组，它的 Agent 标签会显示“工作中”。",
  drafts: "草稿：标为就绪之前，合并队列不会把它们放进批次。",
  local: "尚未开 PR 的本地分支。",
  landed: "已合并到 main，最新的在前。版本由 v* 标签发布；Demo 运行哪个版本，以 Demo 环境的 docker ps 为准。",
  quiet: "仍开放，但最近没有动静：没有 CI，也没有 Agent。",
};

/** Sections that hold PRs of every repository say the train's and the Demo's part only for the train's own PRs. */
const PLAIN_MEANING: Partial<Record<SectionKey, { plain: string; train: string }>> = {
  drafts: { plain: "草稿：标为就绪之前不会合并。", train: "其中合并队列仓库的草稿，标为就绪之前合并队列不会把它们放进批次。" },
  landed: { plain: "已合并，最新的在前。", train: "其中合并队列仓库的版本由 v* 标签发布；Demo 运行哪个版本，以 Demo 环境的 docker ps 为准。" },
};

export function sectionMeaning(key: SectionKey, prs: Pr[]): string {
  const split = PLAIN_MEANING[key];
  const trainRepoPrs = prs.filter((p) => isTrainRepo(p.repo)).length;
  if (!split || trainRepoPrs === prs.length) return SECTION_MEANING[key];
  return trainRepoPrs ? `${split.plain}${split.train}` : split.plain;
}

/** What a section's one-line summary is counting. */
export const SUMMARY_MEANING: Partial<Record<SectionKey, string>> = {
  shipping: "本组最后一个 PR 预计何时上线。",
  queue: BOARD_PIPELINE.mergeTrain ? "批次门禁通过后，其中最后一个 PR 预计何时合并。" : "按队列顺序合并时，队列中最后一个 PR 预计何时上线。",
  mergeQueue: "按队列顺序合并时，队列中最后一个 PR 预计何时合并。",
  ready: "检查通过后等待最久的 PR 已等了多久。",
  passed: "检查通过后等待最久的 PR 已等了多久。",
  checks: "这些运行中最快的一个预计何时完成。",
  failing: "有几个失败的 PR 没有 Agent 在修复：没有 Agent，或 Agent 空闲、在别的分支上。统计本机的 Claude Code 会话，以及本机和各节点上的 Codex 运行。",
  review: "这些 PR 共有多少条未解决的评审讨论。",
  landed: "最近一次部署何时完成。",
};

/** Whose move it is: the thing a glance at a stuck PR needs most; `queued` and `building` here are the train's repository's. */
const WAITING_ON: Partial<Record<Status["kind"], string>> = {
  deploying: "部署作业",
  building: BOARD_PIPELINE.deployAfterMerge ? "main 分支构建" : "版本发布",
  queued: BOARD_PIPELINE.mergeTrain ? "合并队列" : "GitHub 合并队列",
  held: "协调者",
  checks: "CI",
  ...(BOARD_PIPELINE.readyNeedsPerson ? { green: "有人把它加入合并队列" } : {}),
  threads: "评审回复",
  draft: "有人把它标为就绪",
  working: "Agent",
  open: "无人处理",
};

/** One plain sentence on what the PR's state means and what happens next. */
export function statusMeaning(status: Status, pr: Pr): string {
  switch (status.kind) {
    case "live":
      return BOARD_PIPELINE.deployAfterMerge ? "已上线。" : `已包含在 ${pr.release?.state === "in" ? pr.release.tag : "某个版本"} 中，Demo 正在运行包含它的版本。`;
    case "deploying":
      return "已合并并构建完成，部署作业正在上线。";
    case "building":
      if (pr.release?.state === "in") return `包含它的版本 ${pr.release.tag} 正在发布：构建、推送并签名镜像。`;
      return status.text === MERGED
        ? "已合并，但 main 分支对合并提交的构建还没开始。"
        : "已合并。main 分支正在构建合并提交，之后部署。";
    case "merged": {
      const r = pr.release;
      if (r?.state === "in")
        return pr.demo?.state === "behind"
          ? `已包含在 ${r.tag} 中，镜像已发布；Demo 仍在运行 ${pr.demo.tag}。`
          : `已包含在 ${r.tag} 中，镜像已发布；读不到 Demo 现在运行的版本${pr.demo?.state === "unknown" ? `（${pr.demo.why}）` : ""}。`;
      if (r?.state === "none") return "已合并到 main，还没有包含在任何版本（v* 标签）中。";
      if (r?.state === "unknown") return `已合并到 main；读不到它是否已包含在某个版本中（${r.why}）。`;
      return pipelineOf(pr.repo).deployAfterMerge ? "已合并，但没有运行部署：其中没有要发布到生产环境的内容。" : `已合并到 ${pr.base}。`;
    }
    case "queued":
      if (pr.train?.state === "batch") return `在合并批次 #${pr.train.batchPr} 中：合并队列把它和其他 PR 合在一起跑完整门禁，门禁通过后批次 PR 合并，它随之并入 main。`;
      if (pr.train?.state === "queued")
        return pr.train.paused ? "已进入合并队列，但合并队列已暂停（PAUSED），暂停期间不会开新批次。" : "已进入合并队列，等下一个批次。";
      if (pr.batchMembers) return `合并队列生成的批次 PR，正在跑完整门禁；通过后合并，其中的 PR（${pr.batchMembers.map((n) => `#${n}`).join("、")}）随之并入 main。`;
      if (pr.queue?.state === "QUEUED") return "在合并队列中，尚未构建：GitHub 一次只构建几项，它在等名额。";
      if (pr.queue?.state === "MERGEABLE") return "合并队列构建已通过，前面各项合并后它就合并。";
      return "正在合并队列中构建：叠在 main 和前面每一项之上测试。";
    case "checks":
      return "CI 正在检查最近一次推送。";
    case "failed":
      if (pr.state === "merged" && pr.release?.state === "in") return `版本 ${pr.release.tag} 的发布运行失败。`;
      return status.fact ? `最近一次推送的 CI 失败（${status.fact}）。` : "最近一次推送的检查失败。";
    case "ejected":
      return `被合并队列移出：叠在 main 之上测试时 ${status.fact} 失败。`;
    case "green":
      return status.next?.startsWith(LANDS_WITH)
        ? "检查已通过，但它叠在堆叠中下面的 PR 之上，那个 PR 要先合并。请把整个堆叠一起合并。"
        : pipelineOf(pr.repo).readyNeedsPerson
          ? "检查已通过，也没有阻碍，等人把它加入合并队列。"
          : pipelineOf(pr.repo).mergeTrain
            ? "检查已通过，还没有进入合并队列。"
            : "检查已通过，尚未合并。";
    case "threads":
      return "有未解决的评审讨论，暂时不能合并。";
    case "draft":
      return pipelineOf(pr.repo).mergeTrain ? "这是草稿。标为就绪之前，合并队列不会把它放进批次。" : "这是草稿，标为就绪之前不会合并。";
    case "working":
      return "有 Agent 正在这个分支上工作，还没有 CI 运行可显示。";
    case "held":
      return pr.train?.state === "dropped"
        ? `合并队列把这个提交移出了批次 ${pr.train.batch}：${trainReason(pr.train.reason)}。有新推送后才会重新排队。`
        : `合并队列本轮没有选它：${status.fact ?? "原因未知"}。${["未进合并队列", "等待放行"].includes(status.text) ? "" : "条件满足后合并队列会自行选它。"}`;
    case "closed":
      return "未合并就关闭了。";
    case "open":
      return "仍开放，最近没有 CI，也没有 Agent 活动。";
  }
}

const PLAIN_WAITING_ON: Partial<Record<Status["kind"], string>> = { queued: "GitHub 合并队列", green: "有人合并它" };

export function waitingOn(status: Status, agentOn: boolean, pr: Pr): string | null {
  if (status.kind === "failed" || status.kind === "ejected") return agentOn ? "分支上的 Agent" : "修复，但没有 Agent 在处理";
  if (!pipelineOf(pr.repo).mergeTrain) return PLAIN_WAITING_ON[status.kind] ?? WAITING_ON[status.kind] ?? null;
  return WAITING_ON[status.kind] ?? null;
}

/** How each running stage reads in a sentence. */
export const STAGE_PHRASE: Record<StageKind, string> = {
  checks: "CI 检查",
  queue: "合并队列运行",
  verify: BOARD_PIPELINE.deployAfterMerge ? "main 分支构建" : "版本发布",
  deploy: "部署",
  ready: "等待",
  local: "本地检查",
};

export const prStateLabel = (pr: Pr): string => (pr.branchOnly ? "没有开放 PR 的分支" : pr.state === "open" ? (pr.isDraft ? "草稿 PR" : "开放的 PR") : pr.state === "merged" ? "已合并的 PR" : "已关闭的 PR");

/** Why nobody is fixing a failing PR, said so it never contradicts the agent chip beside it. */
export function agentAbsence(lead: Session | undefined, pr: Pr): { short: string; detail: string } {
  if (!lead)
    return {
      short: "无 Agent",
      detail: "最近没有 Claude Code 会话或 Codex 运行（本机和各节点）处理过这个分支，所以没有谁在修复或跟进它。",
    };
  if (lead.state === "running" && lead.branch !== pr.branchKey)
    return {
      short: "Agent 在别的分支",
      detail: `“${lead.title}”之前处理过这个分支，但现在在 ${lead.branch ? branchOfKey(lead.branch) : "别的分支"} 上工作，所以没有谁在修复这个分支。`,
    };
  if (lead.state === "waiting")
    return { short: "Agent 等你回复", detail: `“${lead.title}”处理过这个分支，正在等回复，之后才会继续。` };
  return { short: "Agent 空闲", detail: `“${lead.title}”处理过这个分支，但这一轮已结束；有人再给它指令之前，没有谁在修复它。` };
}
