import { AlertCircleIcon, Comment01Icon, Layers01Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { CSSProperties } from "react";
import { type Row, runningSpan } from "../lib/derive.ts";
import type { Progress } from "../lib/flow.ts";
import { useSnapshot } from "../lib/context.ts";
import { agentAbsence, prStateLabel } from "../lib/explain.ts";
import { isTrainRepo, pipelineOf, repoShort } from "../lib/pipeline.ts";
import { stackColor } from "../lib/stage.ts";
import type { Span } from "../model.ts";
import { formatClock, ms } from "../lib/time.ts";
import { agentOnBranch } from "../lib/tools.ts";
import { agentColor, agentFamily } from "../lib/agents.ts";
import { branchHue, localChip } from "../lib/local-work.ts";
import { PrStateIcon, StatusIcon, ToolIcon } from "./icons.tsx";
import { AgentFixingTip, AgentTip, EjectedTip, NoAgentTip, StackTip, StatusTip, ThreadsTip } from "./RowTips.tsx";
import { Hint, Linked, PrLink, Truncate } from "./Text.tsx";
import { runProgressSections } from "./run-progress.tsx";
import { TextTip, Tip } from "./Tips.tsx";
import "./RowLabel.css";

interface Props {
  row: Row;
  history: boolean;
  /** Grouped by agent, the section no longer says the state, so the row has to. */
  showState: boolean;
  stackAbove: boolean;
  stackBelow: boolean;
}

/** The run bar's hover: the same done, running and next lists as every other progress tooltip. */
function RunTip({ p, span }: { p: Progress; span: Span }) {
  const snap = useSnapshot();
  return (
    <Tip
      wide
      title="运行进度"
      state={`完成 ${p.done}/${p.total}`}
      lead={`这次运行的作业组：${p.done} 个完成，${p.running} 个运行中，${p.left} 个未开始${p.failed ? `，${p.failed} 个失败` : ""}。完成一组，进度条就前进一段。`}
      sections={runProgressSections(span, snap, ms(snap.generatedAt))}
    />
  );
}

/** What the bar's text says, in the same counts the tooltip lists: failed, running, and not started yet. */
function runSummary(p: Progress): string {
  if (p.failed) return `${p.failed} 个失败`;
  const parts = [p.running && `${p.running} 个运行中`, p.left && `${p.left} 个待开始`].filter(Boolean);
  // Every group finished but the run is not closed yet: "done" would claim more than GitHub does.
  return parts.length ? parts.join("，") : "即将结束";
}

/** One bar for the whole run, and where its job groups stand; the breakdown by kind of work is on hover. */
function RunBar({ p, span }: { p: Progress; span: Span }) {
  return (
    <Hint content={<RunTip p={p} span={span} />} className="runbar">
      <span className="runbar-track">
        <span className="runbar-fill" style={{ width: `${(p.done / p.total) * 100}%` }} />
        {p.failed > 0 && <span className="runbar-failed" style={{ width: `${(p.failed / p.total) * 100}%` }} />}
      </span>
      <span className={`runbar-text num${p.failed ? " tone-danger" : ""}`}>{runSummary(p)}</span>
    </Hint>
  );
}

/** The second line of the right column says the thing that matters for this stage, and nothing the section already says. */
function StageDetail({ row, showState }: { row: Row; showState: boolean }) {
  const { status, progress } = row;
  const live = status.kind === "checks" || status.kind === "building" || (status.kind === "queued" && progress && progress.left + progress.running > 0);
  const run = runningSpan(row.pr);
  if (live && progress && run) return <RunBar p={progress} span={run} />;
  // The failing job is already the right column's headline; the second line says who is on it.
  if (status.kind === "failed" || status.kind === "ejected")
    return status.tone === "danger" ? (
      <Hint content={<NoAgentTip row={row} />} className="detail-line num">
        {agentAbsence(row.lead, row.pr).short}
      </Hint>
    ) : (
      <Hint content={<AgentFixingTip />} className="detail-line num">
        Agent 正在修复
      </Hint>
    );
  if ((status.kind === "queued" || showState) && status.fact)
    return (
      <Hint content={<StatusTip row={row} />} className="detail-line num truncate">
        <Linked text={status.fact} repo={row.pr.repo} />
      </Hint>
    );
  return null;
}

/** The row's piece of its stack's bracket: the curve out of the top PR, the run past a middle one, the curve into the last. */
function StackLine({ above, below }: { above: boolean; below: boolean }) {
  const piece = above && below ? "stack-through" : below ? "stack-start" : "stack-end";
  return <span className={`stack-line ${piece}`} aria-hidden="true" />;
}

export function RowLabel({ row, history, showState, stackAbove, stackBelow }: Props) {
  const { pr, status, lead, stack } = row;
  const snap = useSnapshot();
  const work = localChip(pr);
  const local = pr.branchOnly ? pr.local : null;
  const localFacts = local ? [
    (local.unpushed ?? 0) > 0 && `${local.unpushed} 个本地提交`,
    local.lastCommitAt && `最近提交 ${formatClock(ms(local.lastCommitAt))}`,
    (local.uncommitted ?? 0) > 0 && `未提交 ${local.uncommitted} 个文件`,
  ].filter(Boolean).join(" · ") : "";
  const marked = (pr.local?.runs?.length ?? 0) > 0;
  const style = stack || marked ? ({ ...(stack ? { "--stack": stackColor(stack.hue) } : {}), ...(marked ? { "--branch-hue": branchHue(pr.branchKey) } : {}) } as unknown as CSSProperties) : undefined;
  const stackLine = stack && (stackAbove || stackBelow) ? <StackLine above={stackAbove} below={stackBelow} /> : null;

  if (history)
    return (
      <div className="row-label history" style={style}>
        {stackLine}
        <Hint content={<TextTip text={prStateLabel(pr)} />} className="pr-icon-hint">
          <PrStateIcon pr={pr} size={15} />
        </Hint>
        <Hint content={<StatusTip row={row} withTitle />} className="title truncate">
          {pr.title}
        </Hint>
        {pr.branchOnly ? <span className="pr-number">无开放 PR</span> : <PrLink repo={pr.repo} n={pr.number} className="pr-number" />}
        {work && <span className="chip num">{work}</span>}
        <Hint content={<StatusTip row={row} />} className={`history-fact tone-${status.tone}`}>
          {status.fact ?? status.text}
        </Hint>
      </div>
    );

  const agentHere = lead !== undefined && agentOnBranch(row.sessions, pr.branchKey, pr.local);
  const batchPrefix = pipelineOf(pr.repo).batchPrefix;
  return (
    <div className={`row-label${marked ? " has-runs" : ""}`} style={style}>
      {stackLine}
      <Hint content={<TextTip text={prStateLabel(pr)} />} className="pr-icon-hint">
        <PrStateIcon pr={pr} />
      </Hint>
      <div className="main">
        <Truncate text={pr.title} className="title" />
        <div className="meta">
          {!isTrainRepo(pr.repo) && (
            <Hint content={<TextTip text={pr.repo} />} className="chip">
              <span>{repoShort(pr.repo)}</span>
            </Hint>
          )}
          {!pr.branchOnly && <PrLink repo={pr.repo} n={pr.number} className="pr-number" bare />}
          {work && <span className="chip num">{work}</span>}
          {localFacts && <Truncate className="local-facts num" text={localFacts} />}
          {!pr.branchOnly && !showState &&
            (lead ? (
              <Hint content={<AgentTip session={lead} pr={pr} now={ms(snap.generatedAt)} />} className={`agent${agentHere ? " live" : ""}`} style={{ "--agent": agentColor(agentFamily(lead)) } as CSSProperties}>
                <ToolIcon tool={lead.tool} size={16} />
                {/* An agent on the branch now has its title shimmer, so it reads apart from one that worked here before. */}
                <span className={`truncate${agentHere ? " shimmer" : ""}`}>{lead.title}</span>
                {row.sessions.length > 1 && <span className="more num">+{row.sessions.length - 1}</span>}
              </Hint>
            ) : (
              <Hint content={<NoAgentTip row={row} />} className="agent none">
                无 Agent
              </Hint>
            ))}
          {row.ejections > 0 && (
            <Hint content={<EjectedTip pr={pr} />} className="chip danger">
              <AlertCircleIcon size={13} />
              <span className="num">被移出 {row.ejections} 次</span>
            </Hint>
          )}
          {batchPrefix !== null && pr.branch.startsWith(batchPrefix) && (
            <Hint content={<TextTip text="合并队列生成的批次 PR：合并后，其中各个 PR 随它一起并入 main。" />} className="chip">
              <span>合并批次</span>
            </Hint>
          )}
          {stack && (
            <Hint content={<StackTip row={row} prs={snap.prs} />} className="chip stack">
              <Layers01Icon size={13} />
              <span className="num">
                堆叠 {stack.index} · {stack.depth + 1}/{stack.size}
              </span>
            </Hint>
          )}
          {pr.unresolvedThreads > 0 && (
            <Hint content={<ThreadsTip n={pr.unresolvedThreads} />} className="chip">
              <Comment01Icon size={13} />
              <span className="num">{pr.unresolvedThreads}</span>
            </Hint>
          )}
        </div>
      </div>
      {!pr.branchOnly && <div className="side">
        {showState ? (
          <Hint content={<StatusTip row={row} />} className={`state tone-${status.tone}`}>
            <StatusIcon kind={status.kind} size={15} />
            {status.text}
          </Hint>
        ) : (
          status.brief && (
            <Hint content={<StatusTip row={row} />} className={`state num truncate tone-${status.tone}`}>
              {status.brief}
            </Hint>
          )
        )}
        <StageDetail row={row} showState={showState} />
      </div>}
    </div>
  );
}
