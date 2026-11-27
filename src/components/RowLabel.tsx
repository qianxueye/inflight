import { AlertCircleIcon, CheckmarkCircle02Icon, Clock01Icon, Comment01Icon, Layers01Icon, Loading03Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { CSSProperties } from "react";
import type { Row } from "../lib/derive.ts";
import type { Category, Progress } from "../lib/flow.ts";
import { stackColor } from "../lib/stage.ts";
import { workingOn } from "../lib/tools.ts";
import { PrStateIcon, StatusIcon, ToolIcon } from "./icons.tsx";
import { Hint, Linked, PrLink, Truncate } from "./Text.tsx";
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
    return status.tone === "danger" ? <span className="detail-line num">no agent on it</span> : <span className="detail-line num">agent fixing</span>;
  if (status.kind === "queued" && status.fact) return <span className="detail-line num"><Linked text={status.fact} /></span>;
  if (status.kind === "green" && status.next?.startsWith("lands with")) return <span className="detail-line num"><Linked text={status.next} /></span>;
  if (showState && status.fact) return <span className="detail-line num"><Linked text={status.fact} /></span>;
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
  const style = stack ? ({ "--stack": stackColor(stack.hue) } as CSSProperties) : undefined;
  const stackLine = stack && (stackAbove || stackBelow) ? <StackLine above={stackAbove} below={stackBelow} /> : null;

  if (history)
    return (
      <div className="row-label history" style={style}>
        {stackLine}
        <PrStateIcon pr={pr} size={15} />
        <Truncate text={pr.title} className="title" />
        <PrLink n={pr.number} className="pr-number" />
        <span className={`fact tone-${status.tone}`}>{status.fact ?? status.text}</span>
      </div>
    );

  const agentHere = lead && workingOn(lead, pr.branch);
  return (
    <div className="row-label" style={style}>
      {stackLine}
      <PrStateIcon pr={pr} />
      <div className="main">
        <Truncate text={pr.title} className="title" />
        <div className="meta">
          <PrLink n={pr.number} className="pr-number" />
          {!showState &&
            (lead ? (
              <span className={`agent${agentHere ? " live" : ""}`}>
                <ToolIcon tool={lead.tool} size={16} />
                <Truncate text={lead.title} />
                {row.sessions.length > 1 && <span className="more num">+{row.sessions.length - 1}</span>}
              </span>
            ) : (
              <span className="agent none">no local agent</span>
            ))}
          {row.ejections > 0 && (
            <span className="chip danger" title={`Ejected from the merge queue ${row.ejections} times`}>
              <AlertCircleIcon size={13} />
              <span className="num">ejected {row.ejections}×</span>
            </span>
          )}
          {stack && (
            <span className="chip stack" title={`Stack ${stack.index}: PR ${stack.depth + 1} of ${stack.size}, counted from the bottom`}>
              <Layers01Icon size={13} />
              <span className="num">
                Stack {stack.index} · {stack.depth + 1}/{stack.size}
              </span>
            </span>
          )}
          {pr.unresolvedThreads > 0 && (
            <span className="chip" title={`${pr.unresolvedThreads} unresolved review ${pr.unresolvedThreads === 1 ? "thread" : "threads"}`}>
              <Comment01Icon size={13} />
              <span className="num">{pr.unresolvedThreads}</span>
            </span>
          )}
        </div>
      </div>
      <div className="side">
        {showState ? (
          <span className={`state tone-${status.tone}`}>
            <StatusIcon kind={status.kind} size={15} />
            {status.text}
          </span>
        ) : (
          status.brief && <span className={`state num tone-${status.tone}`}>{status.brief}</span>
        )}
        <StageDetail row={row} showState={showState} />
      </div>
    </div>
  );
}
