import { AlertCircleIcon, CheckmarkCircle02Icon, Clock01Icon, Comment01Icon, Layers01Icon, Loading03Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { CSSProperties } from "react";
import type { Row } from "../lib/derive.ts";
import type { Category, Progress } from "../lib/flow.ts";
import { useSnapshot } from "../lib/context.ts";
import { agentAbsence, prStateLabel } from "../lib/explain.ts";
import { stackColor } from "../lib/stage.ts";
import { ms } from "../lib/time.ts";
import { agentOnBranch } from "../lib/tools.ts";
import { PrStateIcon, StatusIcon, ToolIcon } from "./icons.tsx";
import { AgentFixingTip, AgentTip, EjectedTip, NoAgentTip, StackTip, StatusTip, ThreadsTip } from "./RowTips.tsx";
import { Hint, Linked, PrLink, Truncate } from "./Text.tsx";
import { TextTip } from "./Tips.tsx";
import "./RowLabel.css";

interface Props {
  row: Row;
  history: boolean;
  /** Grouped by agent, the section no longer says the state, so the row has to. */
  showState: boolean;
  stackAbove: boolean;
  stackBelow: boolean;
}

const CATEGORY_STATE = (c: Category) => (c.failed ? "failed" : c.running ? "running" : c.left === c.total ? "left" : c.left ? "running" : "done");

function CategoryIcon({ state }: { state: string }) {
  if (state === "done") return <CheckmarkCircle02Icon size={13} />;
  if (state === "failed") return <AlertCircleIcon size={13} />;
  if (state === "running") return <Loading03Icon size={13} className="spin" />;
  return <Clock01Icon size={13} />;
}

function CategoryTip({ p }: { p: Progress }) {
  return (
    <div className="tip">
      <div className="tip-head">
        <span className="tip-title">Run progress</span>
        <span className="tip-state num">
          {p.done} of {p.total} done
        </span>
      </div>
      <p className="tip-lead">
        The bar is this run's job groups: green done{p.failed ? ", red failed" : ""}, the rest running or not started. Each kind of work below.
      </p>
      <div className="tip-cats">
        {p.categories.map((c) => {
          const state = CATEGORY_STATE(c);
          return (
            <div key={c.name} className="tip-cat">
              <span className={`tip-cat-name cat-${state}`}>
                <CategoryIcon state={state} />
                {c.name}
              </span>
              <span className="tip-cat-bar">
                <span className={`tip-cat-fill f-${state}`} style={{ width: `${((c.done + c.failed) / c.total) * 100}%` }} />
              </span>
              <span className="tip-cat-count num">
                {c.done}/{c.total}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** One bar for the whole run, and how many job groups are left; the breakdown by kind of work is on hover. */
function RunBar({ p }: { p: Progress }) {
  const left = p.total - p.done - p.failed;
  return (
    <Hint content={<CategoryTip p={p} />} className="runbar">
      <span className="runbar-track">
        <span className="runbar-fill" style={{ width: `${(p.done / p.total) * 100}%` }} />
        {p.failed > 0 && <span className="runbar-failed" style={{ width: `${(p.failed / p.total) * 100}%` }} />}
      </span>
      <span className={`runbar-text num${p.failed ? " tone-danger" : ""}`}>{p.failed ? `${p.failed} failed` : left ? `${left} left` : "done"}</span>
    </Hint>
  );
}

/** The second line of the right column says the thing that matters for this stage, and nothing the section already says. */
function StageDetail({ row, showState }: { row: Row; showState: boolean }) {
  const { status, progress } = row;
  const live = status.kind === "checks" || status.kind === "building" || (status.kind === "queued" && progress && progress.left + progress.running > 0);
  if (live && progress) return <RunBar p={progress} />;
  // The failing job is already the right column's headline; the second line says who is on it.
  if (status.kind === "failed" || status.kind === "ejected")
    return status.tone === "danger" ? (
      <Hint content={<NoAgentTip row={row} />} className="detail-line num">
        {agentAbsence(row.lead, row.pr).short}
      </Hint>
    ) : (
      <Hint content={<AgentFixingTip />} className="detail-line num">
        agent fixing
      </Hint>
    );
  if ((status.kind === "queued" || showState) && status.fact)
    return (
      <Hint content={<StatusTip row={row} />} className="detail-line num truncate">
        <Linked text={status.fact} />
      </Hint>
    );
  return null;
}

function StackLine({ above, below }: { above: boolean; below: boolean }) {
  return (
    <span className="stack-line" aria-hidden="true">
      {above && <span className="stack-up" />}
      {below && <span className="stack-down" />}
      <span className="stack-node" />
    </span>
  );
}

export function RowLabel({ row, history, showState, stackAbove, stackBelow }: Props) {
  const { pr, status, lead, stack } = row;
  const snap = useSnapshot();
  const style = stack ? ({ "--stack": stackColor(stack.hue) } as CSSProperties) : undefined;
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
        <PrLink n={pr.number} className="pr-number" />
        <Hint content={<StatusTip row={row} />} className={`history-fact tone-${status.tone}`}>
          {status.fact ?? status.text}
        </Hint>
      </div>
    );

  const agentHere = lead !== undefined && agentOnBranch(row.sessions, pr.branch, pr.local);
  return (
    <div className="row-label" style={style}>
      {stackLine}
      <Hint content={<TextTip text={prStateLabel(pr)} />} className="pr-icon-hint">
        <PrStateIcon pr={pr} />
      </Hint>
      <div className="main">
        <Truncate text={pr.title} className="title" />
        <div className="meta">
          <PrLink n={pr.number} className="pr-number" />
          {!showState &&
            (lead ? (
              <Hint content={<AgentTip session={lead} pr={pr} now={ms(snap.generatedAt)} />} className={`agent${agentHere ? " live" : ""}`}>
                <ToolIcon tool={lead.tool} size={16} />
                <span className="truncate">{lead.title}</span>
                {row.sessions.length > 1 && <span className="more num">+{row.sessions.length - 1}</span>}
                {/* Said in words, not only a shade: an agent on the branch now reads apart from one that was here before. */}
                {agentHere && (
                  <span className="agent-working">
                    <span className="live-dot" aria-hidden />
                    working
                  </span>
                )}
              </Hint>
            ) : (
              <Hint content={<NoAgentTip row={row} />} className="agent none">
                no local agent
              </Hint>
            ))}
          {row.ejections > 0 && (
            <Hint content={<EjectedTip pr={pr} />} className="chip danger">
              <AlertCircleIcon size={13} />
              <span className="num">ejected {row.ejections}×</span>
            </Hint>
          )}
          {stack && (
            <Hint content={<StackTip row={row} prs={snap.prs} />} className="chip stack">
              <Layers01Icon size={13} />
              <span className="num">
                Stack {stack.index} · {stack.depth + 1}/{stack.size}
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
      <div className="side">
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
      </div>
    </div>
  );
}
