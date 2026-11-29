import type { MarkerKind, Outcome, StageKind } from "../model.ts";

/** `plain` marks belong to a repository without the merge train, releases or the Demo. */
export type KeyMark =
  | { kind: "stage"; stage: StageKind; outcome: Outcome; plain?: boolean }
  | { kind: "projection"; stage: StageKind; overdue: boolean }
  | { kind: "marker"; marker: MarkerKind; ok: boolean; plain?: boolean }
  | { kind: "activity" }
  | { kind: "local"; failed: boolean }
  | { kind: "deploy" };

const STAGE_MEANING: Record<StageKind, string> = {
  checks: "PR 最近一次推送的 CI",
  ready: "检查已通过，还没有进入合并队列",
  queue: "合并批次的门禁运行：这个 PR 和同批的 PR 合在一起跑完整门禁",
  verify: "版本发布：构建、推送并签名镜像",
  deploy: "安装到 Demo",
  local: "Agent 所在机器上的本地检查",
};

const PLAIN_STAGE_MEANING: Record<StageKind, string> = {
  ...STAGE_MEANING,
  ready: "检查已通过，尚未合并",
  queue: "合并队列运行：叠在目标分支和前面各项之上测试",
  verify: "构建",
  deploy: "部署",
};

const MARKER_MEANING: Record<MarkerKind, string> = {
  opened: "PR 创建",
  enqueued: "进入合并批次",
  ejected: "未合并就被移出合并批次",
  merged: "合并到 main",
  deployed: "Demo 开始运行包含它的版本",
  commit: "一次本地提交及其钩子",
  push: "推送",
  gate: "一次本地 CI 检查",
};

const PLAIN_MARKER_MEANING: Record<MarkerKind, string> = {
  ...MARKER_MEANING,
  enqueued: "加入合并队列",
  ejected: "未合并就被移出合并队列",
  merged: "合并",
  deployed: "部署完成",
};

/** What a mark on the timeline means, in one sentence. */
export function meaning(mark: KeyMark): string {
  if (mark.kind === "stage") {
    if (mark.outcome === "failure") return `红色：这次${mark.stage === "queue" ? "合并队列运行" : "运行"}失败`;
    if (mark.outcome === "cancelled") return "只有轮廓：这次运行被取消了";
    const said = (mark.plain ? PLAIN_STAGE_MEANING : STAGE_MEANING)[mark.stage];
    if (mark.outcome === "running" || mark.outcome === "queued") return `${said}，正在运行：实心部分是已用时间，渐隐部分是预计还需的时间`;
    return said;
  }
  if (mark.kind === "projection")
    return mark.overdue
      ? "琥珀色虚线：预计的后续阶段，但这一阶段已经比最近 10 次中的 9 次都慢"
      : "虚线：预计的后续阶段，每个阶段一种颜色，终点是 PR 预计完成的时间";
  if (mark.kind === "marker") {
    const said = (mark.plain ? PLAIN_MARKER_MEANING : MARKER_MEANING)[mark.marker];
    return mark.ok ? said : `${said}，失败了`;
  }
  if (mark.kind === "activity") return "条形下方的细线：有 Agent 在这个分支上工作，颜色表示模型（Claude 橙、Codex 绿、Gemini 红、DeepSeek 蓝、其他灰）；工作时变亮，圆点表示它的提交和本地检查";
  if (mark.kind === "local") return mark.failed ? "条形下方的红色：失败的本地检查" : "条形下方的暖灰色：运行超过一分钟的本地检查";
  return "时间轴上的地球图标：一次部署";
}
