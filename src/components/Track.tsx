import { memo, type CSSProperties, type MouseEvent } from "react";
import type { ForecastSegment, Row } from "../lib/derive.ts";
import { failedLanes } from "../lib/derive.ts";
import { gapStates, railEnd, railWait } from "../lib/gap-states.ts";
import { useSnapshot } from "../lib/context.ts";
import { branchHue, localRunEta, localWorkSpan, RUN_LABEL, WORK_STAGES, type WorkStage } from "../lib/local-work.ts";
import { HANDED_LABEL, STAGE_FILL, STAGE_INK, stageLabel } from "../lib/stage.ts";
import { formatClock, formatDay, formatDuration, formatSpan, ms, type Scale } from "../lib/time.ts";
import { workingOn } from "../lib/tools.ts";
import { agentColor, agentFamily } from "../lib/agents.ts";
import type { Marker, Pr, PrKey, Span } from "../model.ts";
import { Hint } from "./Text.tsx";
import { ProgressPill } from "./ProgressPill.tsx";
import { ShippedNoteTip, StatusTip } from "./RowTips.tsx";
import { ActivityTip, ForecastTip, MarkerTip, SpanTip, Tip } from "./Tips.tsx";
import { CheckmarkCircle02Icon, GitMergeIcon, Globe02Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import { pipelineOf, prRef } from "../lib/pipeline.ts";
import { ToolIcon } from "./icons.tsx";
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

/** What the end of each dashed part is: the first part counts from now, the later ones from where the previous ends. */
/**
 * What each dashed part is. The first counts from now ("8分钟后合并"); a later one names the work it is, with its
 * length ("构建 + 部署 25分钟"), so the parts add up to the live time after them instead of reading as a second
 * live time.
 */
const PART_NAME: Partial<Record<ForecastSegment["kind"], { now: (d: string) => string; then: string }>> = {
  checks: { now: (d) => `${d}后完成`, then: "检查" },
  queue: { now: (d) => `${d}后合并`, then: "队列" },
  deploy: { now: (d) => `${d}后上线`, then: "构建 + 部署" },
};

function partLabels(f: ForecastSegment, first: boolean): string[] {
  const dur = formatSpan(f.end - f.start);
  const name = PART_NAME[f.kind];
  if (!name) return [dur];
  return first ? [name.now(dur), dur] : [`${name.then} ${dur}`, `+${dur}`];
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
    return [...(lane ? [`${lane} 失败 · ${dur}`, lane] : []), `失败 · ${dur}`, "失败"];
  }
  if (s.handed) return [HANDED_LABEL[s.handed], ""];
  if (s.outcome === "cancelled") return ["已取消", ""];
  if (s.kind === "checks" && s.outcome === "success") return [`检查通过 ${dur}`, `通过 ${dur}`, dur];
  // A running stage's length is time spent so far; the dashes after it are the time still to go.
  if (!s.end) return [`${name} · 已用 ${dur}`, `已用 ${dur}`, dur];
  if (s.behindPr !== undefined) return [`${name}，排在 ${prRef(pr.repo, s.behindPr)} 之后 · ${dur}`, `${name} ${dur}`, dur];
  return [`${name} ${dur}`, dur];
}

/** For a landed PR: how long the queue held it and how long master took to put it live. */
function shippedNote(row: Row): string | null {
  const { pr } = row;
  const queue = pr.spans.filter((s) => s.kind === "queue" && s.outcome === "success").at(-1);
  const deploy = pr.spans.filter((s) => s.kind === "deploy" && s.outcome === "success").at(-1);
  const parts = [
    queue?.end ? `队列 ${formatDuration(ms(queue.end) - ms(queue.start))}` : null,
    deploy?.end && pr.mergedAt ? `合并后 ${formatDuration(ms(deploy.end) - ms(pr.mergedAt))} 上线` : null,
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

type RailInterval = { left: number; width: number };

// Clip only the shared intervals so a bar keeps one tooltip, label and progress fill.
function railClip({ left, width }: RailInterval, others: RailInterval[], half: "top" | "bottom"): string | undefined {
  const overlaps = others
    .map((other) => ({ start: Math.max(0, other.left - left), end: Math.min(width, other.left + other.width - left) }))
    .filter(({ start, end }) => start < end)
    .sort((a, b) => a.start - b.start);
  if (!overlaps.length) return undefined;

  const edge = half === "top" ? "0%" : "100%";
  const full = half === "top" ? "100%" : "0%";
  const points = [`0 ${edge}`, `0 ${full}`];
  let { start, end } = overlaps[0];
  for (const next of overlaps.slice(1)) {
    if (next.start > end) {
      points.push(`${start}px ${full}`, `${start}px 50%`, `${end}px 50%`, `${end}px ${full}`);
      start = next.start;
    }
    end = Math.max(end, next.end);
  }
  points.push(`${start}px ${full}`, `${start}px 50%`, `${end}px 50%`, `${end}px ${full}`, `100% ${full}`, `100% ${edge}`);
  return `polygon(${points.join(", ")})`;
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
    const doneWidth = eta === null ? style.width : Math.max(0, scale.x(now) - style.left);
    const width = eta === null ? style.width + (pill && !local ? restWidth : 0) : scale.x(eta) - style.left;
    return { span, style: { ...style, width }, local, pill, eta, doneWidth };
  });
  const waitDone = wait ? Math.max(3, scale.x(now) - scale.x(wait.start)) : 0;
  const waitBar = wait ? { left: scale.x(wait.start), width: waitDone + (waitContinues ? restWidth : 0) } : null;
  const gaps = gapStates(pr, now, status).map((gap) => ({ ...gap, left: scale.x(gap.start), width: scale.x(gap.end) - scale.x(gap.start) }));
  const projected = projEnd !== null && projEnd > projFrom ? parts.flatMap((part, index) =>
    index === 0 && (liveContinues || waitContinues) ? [] : [{
      part, index, left: scale.x(part.start), width: Math.max(3, scale.x(part.end) - scale.x(part.start)),
    }],
  ) : [];
  const prBars = pr.branchOnly ? [] : [...stageBars.map(({ style }) => style), ...gaps, ...projected];
  if (!pr.branchOnly && waitBar) prBars.push(waitBar);

  const localRuns = pr.local?.runs ?? [];
  const codexBars = localRuns.map((run, i) => {
    const running = run.end === null;
    const latest = i === localRuns.length - 1;
    const start = ms(run.start);
    const end = run.end ? ms(run.end) : now;
    const eta = running && latest ? localRunEta(pr.local?.run ?? null, now) : null;
    const left = scale.x(start);
    const width = Math.max(running ? 10 : 3, scale.x(eta ?? end) - left);
    const doneWidth = eta === null ? width : Math.max(0, scale.x(now) - left);
    return { run, start, duration: end - start, running, latest, eta, left, width, doneWidth };
  });
  const waitClip = waitBar && !pr.branchOnly ? railClip(waitBar, codexBars, "top") : undefined;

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
      {gaps.map(({ start, end, label, why, left, width }) => {
        const fitted = fit([label], width);
        const clipPath = railClip({ left, width }, codexBars, "top");
        return (
          <Hint
            key={start}
            content={<Tip title={label} lead={why} facts={[["用时", formatSpan(end - start)]]} />}
            className="seg seg-gap"
            data-rail-half={clipPath && "top"}
            style={{ left, width, clipPath, zIndex: 0, transition: "none" }}
            tabIndex={0}
            aria-label={label}
          >
            {fitted && <span className="seg-label" style={{ fontWeight: 500 }}>{fitted}</span>}
          </Hint>
        );
      })}
      {codexBars.map(({ run, start, duration, running, latest, eta, left, width, doneWidth }) => {
        const clipPath = railClip({ left, width }, prBars, "bottom");
        const dur = formatSpan(duration);
        const label = fit([`Codex ${dur}`, dur], width);
        const model = [run.model, run.effort].filter(Boolean).join(" · ");
        const facts: [string, string][] = [
          ["开始", `${formatDay(start)} ${formatClock(start)}`],
          ["用时", formatDuration(duration)],
        ];
        if (model) facts.unshift(["模型", model]);
        if (eta !== null) facts.push(["预计结束", formatClock(eta)]);
        return (
          <Hint
            key={`codex-${run.start}-${run.task}`}
            data-stage-fill={pr.branchOnly && latest && stage !== null ? stageIndex : undefined}
            data-rail-half={clipPath && "bottom"}
            content={<Tip title={run.task} state={RUN_LABEL[run.state]} facts={facts} />}
            className={`seg codex-span${running ? " seg-pill" : ""}${run.state === "failed" || run.state === "ended" ? " codex-span-dim" : ""}`}
            style={{ left, width, clipPath, "--branch-hue": branchHue(pr.branchKey) } as CSSProperties}
            tabIndex={0}
            aria-label={`${run.task} · ${RUN_LABEL[run.state]}`}
          >
            {running ? <ProgressPill doneWidth={doneWidth} doneLabel={label} restLabel={null} hasRest={eta !== null} /> : label && <span className="seg-label num">{label}</span>}
          </Hint>
        );
      })}
      {stageBars.map(({ span: s, style, local, pill, eta, doneWidth }) => {
        const clipPath = pr.branchOnly ? undefined : railClip(style, codexBars, "top");
        const remaining = local ? null : restLabel;
        const facts: [string, string][] = [];
        if (local?.elapsed != null) facts.push(["用时", formatDuration(local.elapsed)]);
        if (eta !== null) facts.push(["预计结束", formatClock(eta)]);
        // In a pill the elapsed label may use the whole pill, less the room its remaining-time label takes at the end.
        const label = fit(local && !pill ? [s.label] : labels(s, pr, now), style.width - (pill ? labelRoom(remaining) : 0));
        const openable = Boolean(s.lanes?.length);
        return (
          <Hint
            key={local ? "local-work" : `${s.kind}-${s.start}`}
            data-stage-fill={(local && stage !== null) || s === activeStage ? stageIndex : undefined}
            data-rail-half={clipPath && "top"}
            content={local ? <Tip title={pr.local?.run?.task || pr.title} state={s.label} facts={facts} /> :
              pill ? <ForecastTip forecast={forecast} pr={pr} snap={snap} now={now} /> : <SpanTip span={s} pr={pr} snap={snap} now={now} />}
            className={`seg seg-${s.outcome}${s.handed ? " seg-handed" : ""}${pill ? " seg-pill" : ""}${openable ? " openable" : ""}${!s.end && forecast.overdueBy ? " running-long" : ""}`}
            style={pill ? { ...style, clipPath, "--pill-fill": style.backgroundColor, backgroundColor: "transparent" } as CSSProperties : { ...style, clipPath }}
            onClick={
              openable
                ? (e: MouseEvent<HTMLDivElement>) => {
                    e.stopPropagation();
                    onOpenRun(pr.key, s.start);
                  }
                : undefined
            }
          >
            {pill ? <ProgressPill doneWidth={doneWidth} doneLabel={label} restLabel={remaining} hasRest={!local || eta !== null} /> : label && <span className="seg-label num">{label}</span>}
          </Hint>
        );
      })}

      {wait && waitBar && (
        <Hint
          data-stage-fill={stage === "queue" && !activeStage ? stageIndex : undefined}
          data-rail-half={waitClip && "top"}
          content={<StatusTip row={row} />}
          className={`seg seg-wait${wait.held ? " seg-held" : ""}${waitContinues ? " seg-pill" : ""}`}
          style={
            waitContinues
              ? ({ ...waitBar, clipPath: waitClip, "--pill-fill": "var(--stage-wait)", color: STAGE_INK.queue } as CSSProperties)
              : { ...waitBar, clipPath: waitClip }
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
                const clipPath = pr.branchOnly ? undefined : railClip({ left, width }, codexBars, "top");
                // A lone part's length is the "live in" figure right after it; only a split needs its parts named.
                const label = parts.length > 1 ? fit(partLabels(f, index === 0), width) : null;
                return (
                  <span
                    key={f.kind}
                    className={`proj-part${f.overdue ? " overdue" : ""}`}
                    data-rail-half={clipPath && "top"}
                    style={{ left: left - scale.x(projFrom), width, clipPath, color: STAGE_INK[f.kind] }}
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
      {!history && status.next && tailEnd !== null && (
        <Hint
          content={<StatusTip row={row} />}
          className={`rail-next tone-${status.tone}`}
          style={{ left: scale.x(tailEnd) + NEXT_GAP_PX + (projEnd !== null ? 10 : 0) }}
        >
          {status.next}
        </Hint>
      )}

      {pr.markers.flatMap((m) =>
        BAR_MARKERS.has(m.kind)
          ? [<Hint key={`${m.kind}-${m.at}`} content={<MarkerTip marker={m} pr={pr} />} className={`marker marker-${m.kind}`} style={{ left: scale.x(ms(m.at)) }} />]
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
              <ToolIcon tool={first.s.tool} size={12} />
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
          (s.branchActivity[pr.branchKey] ?? []).map((b) => {
            const left = scale.x(ms(b[0]));
            return (
              <Hint
                key={`${s.id}-${b[0]}`}
                content={<ActivityTip session={s} burst={b} pr={pr} />}
                className={`activity${workingOn(s, pr.branchKey) && b[1] === s.end ? " activity-live" : ""}`}
                style={{ left, width: Math.max(3, scale.x(ms(b[1])) - left), "--agent": agentColor(agentFamily(s)) } as CSSProperties}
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
