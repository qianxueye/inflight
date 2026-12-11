import { Fragment, memo, type CSSProperties, type MouseEvent } from "react";
import type { ForecastSegment, Row } from "../lib/derive.ts";
import { failedLanes } from "../lib/derive.ts";
import { gapStates, railEnd, railWait } from "../lib/gap-states.ts";
import { useSnapshot } from "../lib/context.ts";
import { t } from "../lib/i18n.ts";
import { branchHue, localRunEta, localWorkSpan, runLabel, WORK_STAGES, type WorkStage } from "../lib/local-work.ts";
import { handedLabel, STAGE_FILL, STAGE_INK, stageLabel } from "../lib/stage.ts";
import { formatClock, formatDay, formatDuration, formatSpan, ms, type Scale } from "../lib/time.ts";
import { agentName, agentOnBranch, workingOn } from "../lib/tools.ts";
import { agentColor, agentFamily } from "../lib/agents.ts";
import type { Marker, Pr, PrKey, Span } from "../model.ts";
import { Hint } from "./Text.tsx";
import { ProgressPill } from "./ProgressPill.tsx";
import { ShippedNoteTip, StatusTip } from "./RowTips.tsx";
import { ActivityTip, ForecastTip, MarkerTip, SpanTip, Tip } from "./Tips.tsx";
import { CheckmarkCircle02Icon, GitMergeIcon, GitPullRequestIcon, Globe02Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import { pipelineOf, prRef } from "../lib/pipeline.ts";
import { RowStatusIcon, ToolIcon, rowTone, toolTone } from "./icons.tsx";
import "./Track.css";

const LABEL_CHAR_PX = 6.8;
/** A CJK character is about two Latin characters wide. */
const textUnits = (s: string): number => [...s].reduce((n, c) => n + (c.codePointAt(0)! >= 0x2e80 ? 2 : 1), 0);
const LABEL_PAD_PX = 20;
const BAR_MARKERS = new Set<Marker["kind"]>(["opened", "enqueued", "ejected", "merged", "deployed"]);
const LOCAL_MARKERS = new Set<Marker["kind"]>(["commit", "gate"]);
/** Local runs shorter than this are drawn only when they failed; long ones get a bar. */
const LONG_LOCAL_MS = 60_000;
const NEXT_GAP_PX = 10;

interface Props {
  row: Row;
  stage: WorkStage | null;
  scale: Scale;
  now: number;
  history: boolean;
  onOpenRun: (pr: PrKey, spanStart: string) => void;
}

const SHIPPING = new Set(["verify", "deploy"]);

/** Master's build and the deploy after it are one wait to the eye, "until live": draw them as one part. */
function projectionParts(segments: ForecastSegment[]): ForecastSegment[] {
  const out: ForecastSegment[] = [];
  // A stage already past its estimate has no time left to draw, but it is still running slow: the next part says so.
  let slowCarry = false;
  for (const f of segments) {
    if (f.end <= f.start) {
      slowCarry ||= f.overdue;
      continue;
    }
    const part = { ...f, overdue: f.overdue || slowCarry };
    slowCarry = false;
    const last = out.at(-1);
    if (last && SHIPPING.has(last.kind) && SHIPPING.has(part.kind)) out[out.length - 1] = { ...last, kind: "deploy", end: part.end, overdue: last.overdue || part.overdue };
    else out.push(part);
  }
  return out;
}

/**
 * What each dashed part is. The first counts from now ("merges in 8m"); a later one names the work it is, with its
 * length ("build + deploy 25m"), so the parts add up to the live time after them instead of reading as a second
 * live time.
 */
function partLabels(f: ForecastSegment, first: boolean): string[] {
  const dur = formatSpan(f.end - f.start);
  if (f.kind !== "checks" && f.kind !== "queue" && f.kind !== "deploy") return [dur];
  return first ? [t(`track.part.${f.kind}.now`, { d: dur }), dur] : [t(`track.part.${f.kind}.then`, { d: dur }), `+${dur}`];
}

/** The width a label takes, the same measure fit() uses. */
const labelRoom = (label: string | null): number => (label ? textUnits(label) * LABEL_CHAR_PX + LABEL_PAD_PX : 0);

/** The longest label that fits the segment, or none. */
function fit(candidates: string[], width: number): string | null {
  return candidates.find((c) => labelRoom(c) <= width) ?? null;
}

function labels(s: Span, pr: Pr, now: number): string[] {
  const dur = formatSpan((s.end ? ms(s.end) : now) - ms(s.start));
  const name = s.kind === "local" ? s.label : stageLabel(s.kind, pipelineOf(pr.repo));
  if (s.outcome === "failure") {
    const lane = failedLanes(s, pr)[0];
    return [...(lane ? [t("track.laneFailed", { lane, d: dur }), lane] : []), t("track.failed", { d: dur }), t("outcome.failure")];
  }
  if (s.handed) return [handedLabel(s.handed), ""];
  if (s.outcome === "cancelled") return [t("outcome.cancelled"), ""];
  if (s.kind === "checks" && s.outcome === "success") return [t("track.checksPassed", { d: dur }), t("track.passed", { d: dur }), dur];
  // A running stage's length is time spent so far; the dashes after it are the time still to go.
  if (!s.end) return [t("track.soFarNamed", { name, d: dur }), t("track.soFar", { d: dur }), dur];
  if (s.behindPr !== undefined) return [t("track.behind", { name, ref: prRef(pr.repo, s.behindPr), d: dur }), `${name} ${dur}`, dur];
  return [`${name} ${dur}`, dur];
}

/** For a landed PR: how long the queue held it and how long master took to put it live. */
function shippedNote(row: Row): string | null {
  const { pr } = row;
  const queue = pr.spans.filter((s) => s.kind === "queue" && s.outcome === "success").at(-1);
  const deploy = pr.spans.filter((s) => s.kind === "deploy" && s.outcome === "success").at(-1);
  const parts = [
    queue?.end ? t("track.queueTook", { d: formatDuration(ms(queue.end) - ms(queue.start)) }) : null,
    deploy?.end && pr.mergedAt ? t("track.liveAfterMerge", { d: formatDuration(ms(deploy.end) - ms(pr.mergedAt)) }) : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

function extent(row: Row, now: number): [number, number] {
  const { pr } = row;
  const starts = [ms(pr.createdAt), ...pr.spans.map((s) => ms(s.start))];
  for (const run of pr.local?.runs ?? []) starts.push(ms(run.start));
  return [Math.min(...starts), railEnd(pr, now)];
}

function spanStyle(span: Span, scale: Scale, now: number): CSSProperties & { left: number; width: number } {
  const left = scale.x(ms(span.start));
  const right = scale.x(span.end ? ms(span.end) : now);
  const failed = span.outcome === "failure";
  return {
    left,
    width: Math.max(span.end ? 3 : 10, right - left),
    backgroundColor: failed ? "var(--stage-failure)" : STAGE_FILL[span.kind],
    color: failed ? "var(--danger)" : STAGE_INK[span.kind],
  };
}

export const Track = memo(function Track({ row, stage, scale, now, history, onOpenRun }: Props) {
  const { pr, forecast, status } = row;
  const snap = useSnapshot();
  const [start, end] = extent(row, now);
  const barLeft = scale.x(start);
  const stages = pr.spans.filter((s) => s.kind !== "local");
  const activeStage = stages.findLast((s) => s.kind === stage);
  const stageIndex = stage === null ? -1 : WORK_STAGES.indexOf(stage);
  const localWork = localWorkSpan(row, stage, now);
  const locals = pr.spans.filter((s) => s.kind === "local");
  const projEnd = forecast.segments.at(-1)?.end ?? null;
  const shipped = pr.state === "merged" && !forecast.segments.length ? shippedNote(row) : null;
  const tailEnd = projEnd ?? (pr.state === "open" ? now : null);
  const wait = railWait(pr, now);
  // A stage still in progress is one pill to its expected end: solid so far, dithered for the rest. That covers a run
  // that is going (checks, queue, build, deploy) and a queue entry waiting for its build, whose rest is the queue.
  const live = stages.find((s) => !s.end);
  const first = forecast.segments[0];
  const restEnd = first && first.end > now ? first.end : null;
  const liveContinues = live !== undefined && restEnd !== null && first.kind === live.kind;
  const waitContinues = wait !== null && restEnd !== null && first.kind === "queue";
  const restWidth = restEnd !== null ? scale.x(restEnd) - scale.x(now) : 0;
  // When the rest is the whole forecast, its length is already the "live in" text after the globe.
  const parts = projectionParts(forecast.segments);
  const restLabel = restEnd !== null && parts.length > 1 ? fit(partLabels(first, true), restWidth - 12) : null;
  // The pill owns its whole length, so it has one hover and one click; the dashed steps after it start where it ends.
  const projFrom = (liveContinues || waitContinues) && restEnd !== null ? restEnd : now;
  const stageBars = (localWork ? [localWork.span, ...stages] : stages).map((span) => {
    const style = spanStyle(span, scale, now);
    const local = span === localWork?.span ? localWork : null;
    const pill = local ? stage === "running" : !span.end && liveContinues;
    const eta = local?.eta ?? null;
    // Local work is drawn up to now; its estimate stays in the tooltip.
    const doneWidth = local ? Math.max(0, scale.x(now) - style.left) : style.width;
    const width = local ? Math.max(style.width, doneWidth) : style.width + (pill ? restWidth : 0);
    return { span, style: { ...style, width }, local, pill, eta, doneWidth };
  });
  const waitDone = wait ? Math.max(3, scale.x(now) - scale.x(wait.start)) : 0;
  const waitBar = wait ? { left: scale.x(wait.start), width: waitDone + (waitContinues ? restWidth : 0) } : null;
  const gaps = gapStates(pr, now, status, row.sessions).map((gap) => ({ ...gap, left: scale.x(gap.start), width: scale.x(gap.end) - scale.x(gap.start) }));
  const projected = projEnd !== null && projEnd > projFrom ? parts.flatMap((part, index) =>
    index === 0 && (liveContinues || waitContinues) ? [] : [{
      part, index, left: scale.x(part.start), width: Math.max(3, scale.x(part.end) - scale.x(part.start)),
    }],
  ) : [];

  const localRuns = pr.local?.runs ?? [];
  const codexBars = localRuns.map((run, i) => {
    const running = run.end === null;
    const latest = i === localRuns.length - 1;
    const start = ms(run.start);
    const end = run.end ? ms(run.end) : now;
    const eta = running && latest ? localRunEta(pr.local?.run ?? null, now) : null;
    const left = scale.x(start);
    const doneWidth = Math.max(running ? 10 : 3, scale.x(end) - left);
    // A running round's dithered part is only as long as its "working N" label needs; the estimate stays in the tooltip.
    const worked = running ? t("track.workedNamed", { name: agentName("codex", run.model), d: formatSpan(end - start) }) : null;
    const width = worked ? Math.max(doneWidth, labelRoom(worked) + 12) : doneWidth;
    return { run, start, duration: end - start, running, latest, eta, left, width, doneWidth };
  });

  // Where the live work pills end: the agent's "working N" pill grows past now, and the next-step text goes after it.
  const workedPill = (start: number, end: number, name: string, width: number) => Math.max(width, labelRoom(t("track.workedNamed", { name, d: formatSpan(end - start) })) + 12);
  const liveRight = Math.max(
    -Infinity,
    ...gaps.filter((g) => g.tool && pr.state === "open" && g.end >= now && projEnd === null).map((g) => g.left + workedPill(g.start, g.end, agentName(g.tool!, g.session?.model), g.width)),
    // On a PR row Codex rounds are drawn only up to the PR's opening, so a running one there draws nothing past now.
    ...(pr.branchOnly ? codexBars.filter((b) => b.running).map((b) => b.left + b.width) : []),
  );
  const nextText = status.next ?? (agentOnBranch(row.sessions, pr.branchKey, pr.local) ? t("next.agentWorking") : null);

  return (
    <div className={`track${history ? " history" : ""}`} style={{ width: scale.width }}>
      {!pr.branchOnly && (
        <Hint
          content={<StatusTip row={row} />}
          className={`bar bar-${pr.state}`}
          data-stage-fill={stage === "opened" ? stageIndex : undefined}
          style={{ left: barLeft, width: Math.max(4, scale.x(end) - barLeft) }}
        />
      )}
      {gaps.map(({ start, end, label, why, kind, tool, session, left, width }) => {
        // The open gap is the state the PR is in now: it says how long it has lasted and ends in the status icon, like a forecast does.
        const live = pr.state === "open" && end >= now && projEnd === null;
        const dur = formatSpan(end - start);
        // An agent's work reads like a Codex round: its name and length, and while it works, how long so far.
        const name = tool ? agentName(tool, session?.model) : null;
        // A working agent always shows how long it has worked, as a running Codex round does: the pill grows past now to hold it.
        const worked = name && live ? t("track.workedNamed", { name, d: dur }) : null;
        const full = worked && name ? workedPill(start, end, name, width) : width;
        const fitted = worked
          ? worked
          : name
            ? fit([`${name} ${dur}`, dur], width)
            : fit(live ? [t("track.soFarNamed", { name: label, d: dur }), label] : [label], width);
        const facts: [string, string][] = [[t("track.started"), `${formatDay(start)} ${formatClock(start)}`], [t("tip.took"), formatDuration(end - start)]];
        if (session?.model) facts.unshift([t("tip.model"), session.model]);
        const tip = session
          ? <Tip title={session.title} state={live ? t("status.agentWorking") : label} facts={facts} />
          : <Tip title={label} lead={why} facts={[[t("tip.took"), dur]]} />;
        return (
          <Fragment key={start}>
            <Hint
              content={tip}
              className={kind === "agent" ? `seg agent-span${live ? " seg-pill" : ""}` : `seg seg-gap${kind ? ` seg-gap-${kind}` : ""}`}
              style={{ left, width: full, zIndex: 0, transition: "none", "--branch-hue": branchHue(pr.branchKey) } as CSSProperties}
              tabIndex={0}
              aria-label={label}
            >
              {name && live ? <ProgressPill doneWidth={width} doneLabel={fitted} restLabel={null} hasRest={full > width} /> : fitted && (name ? <span className="seg-label num">{fitted}</span> : <span className="seg-label" style={{ fontWeight: 500 }}>{fitted}</span>)}
            </Hint>
            {live && (tool ? (
              <Hint content={tip} className="proj-end live" style={{ left: left + full, "--end-tone": toolTone(tool, session?.model) } as CSSProperties}>
                <ToolIcon tool={tool} model={session?.model} size={12} />
              </Hint>
            ) : (
              <Hint content={<StatusTip row={row} />} className="proj-end live" style={{ left: left + width, "--end-tone": rowTone(row) } as CSSProperties}>
                <RowStatusIcon row={row} size={12} />
              </Hint>
            ))}
          </Fragment>
        );
      })}
      {codexBars.flatMap((bar) => {
        // Before the PR opened the rail has no PR state, so the earlier local work shows here; from then on the PR's own state does.
        const limit = pr.branchOnly ? bar.left + bar.width : Math.min(bar.left + bar.width, scale.x(ms(pr.createdAt)));
        return limit - bar.left >= 3 ? [{ ...bar, width: limit - bar.left, doneWidth: Math.min(bar.doneWidth, limit - bar.left) }] : [];
      }).map(({ run, start, duration, running, latest, eta, left, width, doneWidth }) => {
        const dur = formatSpan(duration);
        const name = agentName("codex", run.model);
        const label = running ? t("track.workedNamed", { name, d: dur }) : fit([`${name} ${dur}`, dur], width);
        const model = [run.model, run.effort].filter(Boolean).join(" · ");
        const facts: [string, string][] = [
          [t("track.started"), `${formatDay(start)} ${formatClock(start)}`],
          [t("tip.took"), formatDuration(duration)],
        ];
        if (model) facts.unshift([t("tip.model"), model]);
        if (eta !== null) facts.push([t("track.expectedEnd"), formatClock(eta)]);
        return (
          <Fragment key={`codex-${run.start}-${run.task}-${left}`}>
          <Hint
            data-stage-fill={pr.branchOnly && latest && stage !== null ? stageIndex : undefined}
            content={<Tip title={run.task} state={runLabel(run.state, run.model)} facts={facts} />}
            className={`seg agent-span${running ? " seg-pill" : ""}${run.state === "failed" || run.state === "ended" ? " agent-span-dim" : ""}`}
            style={{ left, width, "--branch-hue": branchHue(pr.branchKey) } as CSSProperties}
            tabIndex={0}
            aria-label={`${run.task} · ${runLabel(run.state, run.model)}`}
          >
            {running ? <ProgressPill doneWidth={Math.min(doneWidth, width)} doneLabel={label} restLabel={null} hasRest={width > doneWidth} /> : label && <span className="seg-label num">{label}</span>}
          </Hint>
          {running && (
            <Hint content={<Tip title={run.task} state={runLabel(run.state, run.model)} facts={facts} />} className="proj-end live" style={{ left: left + width, "--end-tone": toolTone("codex", run.model) } as CSSProperties}>
              <ToolIcon tool="codex" model={run.model} size={12} />
            </Hint>
          )}
          </Fragment>
        );
      })}
      {stageBars.map(({ span: s, style, local, pill, eta, doneWidth }) => {
                const remaining = local ? null : restLabel;
        const facts: [string, string][] = [];
        if (local?.elapsed != null) facts.push([t("tip.took"), formatDuration(local.elapsed)]);
        if (eta !== null) facts.push([t("track.expectedEnd"), formatClock(eta)]);
        // In a pill the elapsed label may use the whole pill, less the room its remaining-time label takes at the end.
        const localLive = local !== null && pill;
        // A running stage's label sits in its solid part: the dithered rest is the forecast, and its end icon covers the last 10px.
        const room = pill && !local ? Math.min(doneWidth, style.width - labelRoom(remaining) - 10) : style.width - (pill ? labelRoom(remaining) : 0) - (localLive ? 12 : 0);
        const label = fit(local && !pill ? [s.label] : localLive ? [t("track.soFarNamed", { name: s.label, d: formatSpan(now - ms(s.start)) }), ...labels(s, pr, now)] : labels(s, pr, now), room);
        const openable = Boolean(s.lanes?.length);
        return (
          <Fragment key={local ? "local-work" : `${s.kind}-${s.start}`}>
          <Hint
            data-stage-fill={(local && stage !== null) || s === activeStage ? stageIndex : undefined}
            content={local ? <Tip title={pr.local?.run?.task || pr.title} state={s.label} facts={facts} /> :
              pill ? <ForecastTip forecast={forecast} pr={pr} snap={snap} now={now} /> : <SpanTip span={s} pr={pr} snap={snap} now={now} />}
            className={`seg seg-${s.outcome}${s.handed ? " seg-handed" : ""}${pill ? " seg-pill" : ""}${openable ? " openable" : ""}${!s.end && forecast.overdueBy ? " running-long" : ""}`}
            style={pill ? { ...style, "--pill-fill": style.backgroundColor, backgroundColor: "transparent" } as CSSProperties : style}
            onClick={
              openable
                ? (e: MouseEvent<HTMLDivElement>) => {
                    e.stopPropagation();
                    onOpenRun(pr.key, s.start);
                  }
                : undefined
            }
          >
            {pill ? <ProgressPill doneWidth={doneWidth} doneLabel={label} restLabel={remaining} hasRest={!local} /> : label && <span className="seg-label num">{label}</span>}
          </Hint>
          {localLive && (
            <Hint content={<StatusTip row={row} />} className="proj-end live" style={{ left: style.left + style.width, "--end-tone": rowTone(row) } as CSSProperties}>
              <RowStatusIcon row={row} size={12} />
            </Hint>
          )}
          </Fragment>
        );
      })}

      {wait && waitBar && (
        <Hint
          data-stage-fill={stage === "queue" && !activeStage ? stageIndex : undefined}
                    content={<StatusTip row={row} />}
          className={`seg seg-wait${wait.held ? " seg-held" : ""}${waitContinues ? " seg-pill" : ""}`}
          style={
            waitContinues
              ? ({ ...waitBar, "--pill-fill": "var(--stage-wait)", color: STAGE_INK.queue } as CSSProperties)
              : waitBar
          }
        >
          {waitContinues ? (
            <ProgressPill doneWidth={waitDone} doneLabel={fit(wait.labels, waitBar.width - labelRoom(restLabel))} restLabel={restLabel} />
          ) : (
            fit(wait.labels, waitDone) && <span className="seg-label num">{fit(wait.labels, waitDone)}</span>
          )}
        </Hint>
      )}

      {forecast.segments.length > 0 && projEnd !== null && (
        <>
          {/* Only the steps after the pill: when the pill is the whole forecast, there is nothing here to hover. */}
          {projEnd > projFrom && (
            <Hint
              content={<ForecastTip forecast={forecast} pr={pr} snap={snap} now={now} />}
              className="projection"
              style={{ left: scale.x(projFrom), width: Math.max(6, scale.x(projEnd) - scale.x(projFrom)) }}
            >
              {projected.map(({ part: f, index, left, width }) => {
                                // A lone part's length is the "live in" figure right after it; only a split needs its parts named.
                const label = parts.length > 1 ? fit(partLabels(f, index === 0), width) : null;
                return (
                  <span
                    key={f.kind}
                    className={`proj-part${f.overdue ? " overdue" : ""}`}
                                        style={{ left: left - scale.x(projFrom), width, color: STAGE_INK[f.kind] }}
                  >
                    {label && <span className="proj-label">{label}</span>}
                  </span>
                );
              })}
            </Hint>
          )}
          <Hint
            content={<ForecastTip forecast={forecast} pr={pr} snap={snap} now={now} />}
            className={`proj-end${forecast.landsAt ? " live" : ""}`}
            style={{ left: scale.x(projEnd) }}
          >
            {forecast.landsAt ? pipelineOf(pr.repo).deployAfterMerge ? <Globe02Icon size={12} /> : <GitMergeIcon size={12} /> : <CheckmarkCircle02Icon size={12} />}
          </Hint>
        </>
      )}
      {!history && nextText && tailEnd !== null && (
        <Hint
          content={<StatusTip row={row} />}
          className={`rail-next tone-${status.tone}`}
          style={{ left: Math.max(scale.x(tailEnd) + NEXT_GAP_PX + (projEnd !== null ? 10 : 0), liveRight + 10 + NEXT_GAP_PX) }}
        >
          <RowStatusIcon row={row} size={14} />
          {nextText}
        </Hint>
      )}

      {pr.markers.flatMap((m) =>
        BAR_MARKERS.has(m.kind)
          ? [<Hint key={`${m.kind}-${m.at}`} content={<MarkerTip marker={m} pr={pr} />} className={`marker marker-${m.kind}`} style={{ left: scale.x(ms(m.at)) }}>{m.kind === "opened" && <GitPullRequestIcon size={12} />}</Hint>]
          : [],
      )}

      {!history &&
        (() => {
          // The agent line is marked with the agent's own logo where it starts, so it reads as "this agent worked here".
          const first = row.sessions
            .flatMap((s) => (s.branchActivity[pr.branchKey] ?? []).map((b) => ({ s, b, at: ms(b[0]) })))
            .sort((a, b) => a.at - b.at)[0];
          return first ? (
            <Hint content={<ActivityTip session={first.s} burst={first.b} pr={pr} />} className="agent-mark" style={{ left: scale.x(first.at) }}>
              <ToolIcon tool={first.s.tool} model={first.s.model} size={12} />
            </Hint>
          ) : null;
        })()}
      {shipped && (
        <Hint content={<ShippedNoteTip />} className="shipped-note num" style={{ left: scale.x(end) + NEXT_GAP_PX }}>
          {shipped}
        </Hint>
      )}
      {!history &&
        row.sessions.flatMap((s) =>
          (s.branchActivity[pr.branchKey] ?? []).map((b, i, list) => {
            const left = scale.x(ms(b[0]));
            // The latest stretch of an agent still on this branch runs to now, as its work on the rail does.
            const liveHere = workingOn(s, pr.branchKey) && i === list.length - 1;
            return (
              <Hint
                key={`${s.id}-${b[0]}`}
                content={<ActivityTip session={s} burst={b} pr={pr} />}
                className={`activity${liveHere ? " activity-live" : ""}`}
                style={{ left, width: Math.max(3, scale.x(liveHere ? now : ms(b[1])) - left), "--agent": agentColor(agentFamily(s)) } as CSSProperties}
              />
            );
          }),
        )}
      {!history &&
        locals.map((s) => {
          const left = scale.x(ms(s.start));
          return (
            <Hint
              key={`l-${s.start}`}
              content={<SpanTip span={s} pr={pr} snap={snap} now={now} />}
              className={`local-run${s.outcome === "failure" ? " failed" : ""}`}
              style={{ left, width: Math.max(3, scale.x(ms(s.end!)) - left) }}
            />
          );
        })}
      {!history &&
        pr.markers.flatMap((m) =>
          LOCAL_MARKERS.has(m.kind) && !m.ok && (m.durationMs ?? 0) <= LONG_LOCAL_MS
            ? [<Hint key={`lm-${m.kind}-${m.at}`} content={<MarkerTip marker={m} pr={pr} />} className="tick" style={{ left: scale.x(ms(m.at)) }} />]
            : [],
        )}
    </div>
  );
});
