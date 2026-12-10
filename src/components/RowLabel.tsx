import { AlertCircleIcon, Comment01Icon, Folder01Icon, GitBranchIcon, Layers01Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { CSSProperties } from "react";
import { type Row, runningSpan } from "../lib/derive.ts";
import type { Progress } from "../lib/flow.ts";
import { useSnapshot } from "../lib/context.ts";
import { agentAbsence, onThisMac, prStateLabel } from "../lib/explain.ts";
import { t } from "../lib/i18n.ts";
import { isTrainRepo, pipelineOf, repoShort } from "../lib/pipeline.ts";
import { stackColor } from "../lib/stage.ts";
import type { Pr, Span } from "../model.ts";
import { formatClock, ms } from "../lib/time.ts";
import { agentOnBranch } from "../lib/tools.ts";
import { agentColor, agentFamily } from "../lib/agents.ts";
import { branchHue, localChip, localChipPlace } from "../lib/local-work.ts";
import { PlaceIcon, PrStateIcon, RowStatusIcon, ToolIcon } from "./icons.tsx";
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
  /** Rows sit under their agent's section, so the row need not name the agent. */
  agentGrouped?: boolean;
  stackAbove: boolean;
  stackBelow: boolean;
}

/** The run bar's hover: the same done, running and next lists as every other progress tooltip. */
function RunTip({ p, span }: { p: Progress; span: Span }) {
  const snap = useSnapshot();
  return (
    <Tip
      wide
      title={t("rowlabel.runProgress")}
      state={t("rowlabel.doneOf", { done: p.done, total: p.total })}
      lead={t("rowlabel.runLead", { done: p.done, running: p.running, queued: p.queued, left: p.left, failed: p.failed })}
      sections={runProgressSections(span, snap, ms(snap.generatedAt))}
    />
  );
}

/** What the bar's text says, in the same counts the tooltip lists: failed, running, and not started yet. */
function runSummary(p: Progress): string {
  if (p.failed) return t("rowlabel.failed", { n: p.failed });
  const parts = [p.running && t("rowlabel.running", { n: p.running }), p.queued && t("rowlabel.queued", { n: p.queued }), p.left && t("rowlabel.next", { n: p.left })].filter(Boolean);
  // Every group finished but the run is not closed yet: "done" would claim more than GitHub does.
  return parts.length ? parts.join(t("join.list")) : t("rowlabel.ending");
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
  const live = status.kind === "checks" || status.kind === "building" || (status.kind === "queued" && progress && progress.left + progress.running + progress.queued > 0);
  const run = runningSpan(row.pr);
  if (live && progress && run) return <RunBar p={progress} span={run} />;
  // A held PR or one with open threads that an agent is working on says so, as a failing one does.
  if ((status.kind === "held" || status.kind === "threads") && agentOnBranch(row.sessions, row.pr.branchKey, row.pr.local))
    return (
      <Hint content={<AgentFixingTip />} className="detail-line num">
        {t("next.agentFixing")}
      </Hint>
    );
  // The failing job is already the right column's headline; the second line says who is on it.
  if (status.kind === "failed" || status.kind === "ejected")
    return status.tone === "danger" ? (
      <Hint content={<NoAgentTip row={row} />} className="detail-line num">
        {agentAbsence(row.lead, row.pr).short}
      </Hint>
    ) : (
      <Hint content={<AgentFixingTip />} className="detail-line num">
        {t("next.agentFixing")}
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

/** Where a PR row has its number, a branch row names what holds the work: a worktree on this Mac, or a node's branch. */
function BranchRef({ pr }: { pr: Pr }) {
  const worktree = onThisMac(pr);
  const path = pr.local?.worktree ?? "";
  return (
    <Hint content={<TextTip text={prStateLabel(pr)} />} className="pr-number branch-ref num">
      {worktree ? <Folder01Icon size={13} /> : <GitBranchIcon size={13} />}
      <span className="truncate">{t(worktree ? "rowlabel.worktree" : "rowlabel.branch", { name: worktree ? path.slice(path.lastIndexOf("/") + 1) : pr.branch })}</span>
    </Hint>
  );
}

export function RowLabel({ row, history, showState, agentGrouped = false, stackAbove, stackBelow }: Props) {
  const { pr, status, lead, stack } = row;
  const snap = useSnapshot();
  // A branch row says its state on the right, as a PR row does; the chip is for local work on a PR's row.
  const work = pr.branchOnly ? null : localChip(pr);
  const place = pr.branchOnly ? null : localChipPlace(pr);
  // The local section holds rows in different states, so a branch row always says its own.
  const stateShown = showState || pr.branchOnly;
  const local = pr.branchOnly ? pr.local : null;
  const localFacts = local ? [
    (local.unpushed ?? 0) > 0 && t("rowlabel.localCommits", { n: local.unpushed! }),
    local.onlyHere != null && t("rowlabel.onlyHere", { n: local.onlyHere }),
    local.lastCommitAt && t("rowlabel.lastCommit", { at: formatClock(ms(local.lastCommitAt)) }),
    (local.uncommitted ?? 0) > 0 && t("local.uncommittedChip", { n: local.uncommitted! }),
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
        {pr.branchOnly ? <span className="pr-number">{t("status.noOpenPr")}</span> : <PrLink repo={pr.repo} n={pr.number} className="pr-number" />}
        {work && <span className={`chip num${place ? ` place-${place}` : ""}`} data-place={place ?? undefined}>{place && <PlaceIcon place={place} />}<span>{work}</span></span>}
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
          {pr.branchOnly ? <BranchRef pr={pr} /> : <PrLink repo={pr.repo} n={pr.number} className="pr-number" bare />}
          {work && <span className={`chip num${place ? ` place-${place}` : ""}`} data-place={place ?? undefined}>{place && <PlaceIcon place={place} />}<span>{work}</span></span>}
          {localFacts && <Truncate className="local-facts num" text={localFacts} />}
          {!agentGrouped &&
            (lead ? (
              <Hint content={<AgentTip session={lead} pr={pr} now={ms(snap.generatedAt)} />} className={`agent${agentHere ? " live" : ""}`} style={{ "--agent": agentColor(agentFamily(lead)) } as CSSProperties}>
                <ToolIcon tool={lead.tool} model={lead.model} size={16} />
                {/* An agent on the branch now has its title shimmer, so it reads apart from one that worked here before. */}
                <span className={`truncate${agentHere ? " shimmer" : ""}`}>{lead.title}</span>
                {row.sessions.length > 1 && <span className="more num">+{row.sessions.length - 1}</span>}
              </Hint>
            ) : (
              <Hint content={<NoAgentTip row={row} />} className="agent none">
                {t("explain.absent.none")}
              </Hint>
            ))}
          {row.ejections > 0 && (
            <Hint content={<EjectedTip pr={pr} />} className="chip danger">
              <AlertCircleIcon size={13} />
              <span className="num">{t("rowlabel.ejected", { n: row.ejections })}</span>
            </Hint>
          )}
          {pr.foldedRuns?.length ? (
            <Hint
              content={<Tip title={t("rowlabel.foldedRunsTip")} facts={pr.foldedRuns.map((r) => [r.task, [r.branch, r.lastCommitAt && t("rowlabel.lastCommit", { at: formatClock(ms(r.lastCommitAt)) })].filter(Boolean).join(" · ")])} />}
              className="chip place-pr folded"
            >
              <PlaceIcon place="pr" />
              <span className="num">{t("rowlabel.foldedRuns", { n: pr.foldedRuns.length, task: pr.foldedRuns[0].task })}</span>
            </Hint>
          ) : null}
          {batchPrefix !== null && pr.branch.startsWith(batchPrefix) && (
            <Hint content={<TextTip text={t("rowlabel.batchPrTip")} />} className="chip">
              <span>{t("rowlabel.batchPr")}</span>
            </Hint>
          )}
          {stack && (
            <Hint content={<StackTip row={row} prs={snap.prs} />} className="chip stack">
              <Layers01Icon size={13} />
              <span className="num">
                {t("rowtip.stack", { n: stack.index })} · {stack.depth + 1}/{stack.size}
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
        {stateShown ? (
          <Hint content={<StatusTip row={row} />} className={`state tone-${status.tone}`}>
            <RowStatusIcon row={row} size={15} />
            {status.text}
          </Hint>
        ) : (
          status.brief && (
            <Hint content={<StatusTip row={row} />} className={`state num truncate tone-${status.tone}`}>
              {status.brief}
            </Hint>
          )
        )}
        <StageDetail row={row} showState={stateShown} />
      </div>
    </div>
  );
}
