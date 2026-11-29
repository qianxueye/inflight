import { AlertCircleIcon, Comment01Icon, Layers01Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { CSSProperties } from "react";
import { type Row, runningSpan } from "../lib/derive.ts";
import type { Progress } from "../lib/flow.ts";
import { useSnapshot } from "../lib/context.ts";
import { agentAbsence, prStateLabel } from "../lib/explain.ts";
import { stackColor } from "../lib/stage.ts";
import type { Span } from "../model.ts";
import { ms } from "../lib/time.ts";
import { agentOnBranch } from "../lib/tools.ts";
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
      title="Run progress"
      state={`${p.done} of ${p.total} done`}
      lead={`This run's job groups: ${p.done} done, ${p.running} running, ${p.left} not started yet${p.failed ? `, ${p.failed} failed` : ""}. The bar fills as they finish.`}
      sections={runProgressSections(span, snap, ms(snap.generatedAt))}
    />
  );
}

/** What the bar's text says, in the same counts the tooltip lists: failed, running, and not started yet. */
function runSummary(p: Progress): string {
  if (p.failed) return `${p.failed} failed`;
  const parts = [p.running && `${p.running} running`, p.left && `${p.left} next`].filter(Boolean);
  // Every group finished but the run is not closed yet: "done" would claim more than GitHub does.
  return parts.length ? parts.join(", ") : "finishing";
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

/** The row's piece of its stack's bracket: the curve out of the top PR, the run past a middle one, the curve into the last. */
function StackLine({ above, below }: { above: boolean; below: boolean }) {
  const piece = above && below ? "stack-through" : below ? "stack-start" : "stack-end";
  return <span className={`stack-line ${piece}`} aria-hidden="true" />;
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
                {/* An agent on the branch now has its title shimmer, so it reads apart from one that worked here before. */}
                <span className={`truncate${agentHere ? " shimmer" : ""}`}>{lead.title}</span>
                {row.sessions.length > 1 && <span className="more num">+{row.sessions.length - 1}</span>}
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
