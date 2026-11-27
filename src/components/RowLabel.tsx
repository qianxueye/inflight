import { AlertCircleIcon, Comment01Icon, Layers01Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { CSSProperties } from "react";
import type { Row } from "../lib/derive.ts";
import type { Progress } from "../lib/flow.ts";
import { stackColor } from "../lib/stage.ts";
import { workingOn } from "../lib/tools.ts";
import { PrStateIcon, StatusIcon, ToolIcon } from "./icons.tsx";
import { Hint, PrLink, Truncate } from "./Text.tsx";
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

/** Where a run stands: one bar per state, so "7 of 12 done, 2 running" reads without a hover. */
function RunProgress({ p }: { p: Progress }) {
  const parts: Array<[string, number]> = [
    ["done", p.done],
    ["failed", p.failed],
    ["running", p.running],
    ["left", p.left],
  ];
  const tip = [
    p.runningNames.length && `Running: ${p.runningNames.join(", ")}`,
    p.leftNames.length && `Not started: ${p.leftNames.join(", ")}`,
    p.failedNames.length && `Failed: ${p.failedNames.join(", ")}`,
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <Hint content={<TextTip text={tip} />} disabled={!tip} className="run-progress">
      <span className="rp-bar">
        {parts.map(([k, n]) => n > 0 && <span key={k} className={`rp-${k}`} style={{ flexGrow: n }} />)}
      </span>
      <span className="rp-count num">
        {p.done}/{p.total}
      </span>
    </Hint>
  );
}

/** The second line of the right column says the thing that matters for this stage, and nothing the section already says. */
function StageDetail({ row, showState }: { row: Row; showState: boolean }) {
  const { status, progress } = row;
  const live = status.kind === "checks" || status.kind === "building" || (status.kind === "queued" && progress && progress.left + progress.running > 0);
  if (live && progress) return <RunProgress p={progress} />;
  if (status.kind === "failed" || status.kind === "ejected") return <span className="detail-line danger num">{status.fact}</span>;
  if (status.kind === "queued" && status.fact?.startsWith("passed")) return <span className="detail-line num">{status.fact}</span>;
  if (status.kind === "green" && status.next?.startsWith("queue #")) return <span className="detail-line num">{status.next}</span>;
  if (showState && status.fact) return <span className="detail-line num">{status.fact}</span>;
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
