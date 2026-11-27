import { AlertCircleIcon, Comment01Icon, Layers01Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { CSSProperties } from "react";
import type { Row } from "../lib/derive.ts";
import { stackColor } from "../lib/stage.ts";
import { workingOn } from "../lib/tools.ts";
import { PrStateIcon, StatusIcon, ToolIcon } from "./icons.tsx";
import { PrLink, Truncate } from "./Text.tsx";
import "./RowLabel.css";

interface Props {
  row: Row;
  history: boolean;
  /** Grouped by agent, the section no longer says the state, so the row has to. */
  showState: boolean;
  stackAbove: boolean;
  stackBelow: boolean;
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
          {row.ejections === 0 && row.failedRuns > 1 && pr.state === "open" && (
            <span className="chip danger-soft" title={`${row.failedRuns} failed CI runs on this PR`}>
              <span className="num">{row.failedRuns} failed runs</span>
            </span>
          )}
          {stack && (
            <span className="chip stack" title={`Stack of ${stack.size}, this is PR ${stack.depth + 1} from the bottom`}>
              <Layers01Icon size={13} />
              <span className="num">
                {stack.depth + 1}/{stack.size}
              </span>
            </span>
          )}
          {pr.unresolvedThreads > 0 && (
            <span className="chip" title={`${pr.unresolvedThreads} unresolved review threads`}>
              <Comment01Icon size={13} />
              <span className="num">{pr.unresolvedThreads}</span>
            </span>
          )}
        </div>
      </div>
      <div className="side">
        {showState ? (
          <>
            <span className={`state tone-${status.tone}`}>
              <StatusIcon kind={status.kind} size={15} />
              {status.text}
            </span>
            {status.fact && <span className="fact-sub num">{status.fact}</span>}
          </>
        ) : (
          status.brief && <span className={`state num tone-${status.tone}`}>{status.brief}</span>
        )}
      </div>
    </div>
  );
}
