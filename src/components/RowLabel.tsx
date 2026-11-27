import { Comment01Icon, Layers01Icon } from "@theexperiencecompany/gaia-icons/stroke-rounded";
import type { CSSProperties } from "react";
import type { Row } from "../lib/derive.ts";
import { stackColor } from "../lib/stage.ts";
import { PrStateIcon, StatusIcon, ToolIcon } from "./icons.tsx";
import "./RowLabel.css";

interface Props {
  row: Row;
  history: boolean;
  showAgent: boolean;
}

export function RowLabel({ row, history, showAgent }: Props) {
  const { pr, status, lead, stack } = row;
  const style = stack ? ({ "--stack": stackColor(stack.hue) } as CSSProperties) : undefined;
  if (history)
    return (
      <div className="row-label history" style={style}>
        <span className="line1">
          <PrStateIcon pr={pr} size={15} />
          <span className="pr-number num">#{pr.number}</span>
          <span className="title">{pr.title}</span>
          <span className={`status tone-${status.tone}`}>
            <StatusIcon kind={status.kind} size={14} />
            <span className="num">{status.text}</span>
          </span>
        </span>
      </div>
    );
  return (
    <div className={`row-label${stack ? " in-stack" : ""}${stack && stack.depth > 0 ? " stack-child" : ""}`} style={style}>
      {stack && <span className="stack-rail" />}
      <span className="line1">
        <PrStateIcon pr={pr} />
        <span className="title">{pr.title}</span>
        <span className={`status tone-${status.tone}`}>
          <StatusIcon kind={status.kind} />
          <span className="num">{status.text}</span>
        </span>
      </span>
      <span className="line2">
        <span className="pr-number num">#{pr.number}</span>
        {showAgent &&
          (lead ? (
            <span className={`agent${lead.state === "running" && lead.branch === pr.branch ? " live" : ""}`}>
              <ToolIcon tool={lead.tool} size={16} />
              <span className="agent-title">{lead.title}</span>
              {row.sessions.length > 1 && <span className="more num">+{row.sessions.length - 1}</span>}
            </span>
          ) : (
            <span className="agent none">no local agent</span>
          ))}
        {stack && (
          <span className="chip stack-chip">
            <Layers01Icon size={13} strokeWidth={2} />
            <span className="num">
              stack {stack.depth + 1}/{stack.size}
            </span>
          </span>
        )}
        {pr.unresolvedThreads > 0 && status.kind !== "threads" && (
          <span className="chip">
            <Comment01Icon size={13} strokeWidth={2} />
            <span className="num">{pr.unresolvedThreads}</span>
          </span>
        )}
        {status.detail && <span className="detail num">{status.detail}</span>}
      </span>
    </div>
  );
}
