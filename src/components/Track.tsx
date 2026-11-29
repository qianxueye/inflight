import { memo, type CSSProperties, type MouseEvent } from "react";
import type { ForecastSegment, Row } from "../lib/derive.ts";
import { failedLanes } from "../lib/derive.ts";
import { useSnapshot } from "../lib/context.ts";
import { STAGE_FILL, STAGE_INK, STAGE_LABEL } from "../lib/stage.ts";
import { formatDuration, ms, type Scale } from "../lib/time.ts";
import { workingOn } from "../lib/tools.ts";
import type { Marker, Pr, Span } from "../model.ts";
import { Hint } from "./Text.tsx";
import { ProgressPill } from "./ProgressPill.tsx";
import { ShippedNoteTip, StatusTip } from "./RowTips.tsx";
import { ActivityTip, ForecastTip, MarkerTip, SpanTip } from "./Tips.tsx";
import { CheckmarkCircle02Icon, Globe02Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import { ToolIcon } from "./icons.tsx";
import "./Track.css";

const LABEL_CHAR_PX = 6.8;
const LABEL_PAD_PX = 20;
const BAR_MARKERS = new Set<Marker["kind"]>(["opened", "enqueued", "ejected", "merged", "deployed"]);
const LOCAL_MARKERS = new Set<Marker["kind"]>(["commit", "gate"]);
/** Local runs shorter than this are drawn only when they failed; long ones get a bar. */
const LONG_LOCAL_MS = 60_000;
const NEXT_GAP_PX = 10;

interface Props {
  row: Row;
  scale: Scale;
  now: number;
  history: boolean;
  onOpenRun: (pr: number, spanStart: string) => void;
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
 * What each dashed part is. The first counts from now ("merges in 8m"); a later one names the work it is, with its
 * length ("build + deploy 25m"), so the parts add up to the "live in" time after them instead of reading as a second
 * live time.
 */
const PART_NAME: Partial<Record<ForecastSegment["kind"], { now: string; then: string }>> = {
  checks: { now: "done in", then: "checks" },
  queue: { now: "merges in", then: "queue" },
  deploy: { now: "live in", then: "build + deploy" },
};

function partLabels(f: ForecastSegment, first: boolean): string[] {
  const dur = formatDuration(f.end - f.start);
  const name = PART_NAME[f.kind];
  if (!name) return [dur];
  return first ? [`${name.now} ${dur}`, dur] : [`${name.then} ${dur}`, `+${dur}`];
}

/** An entry in the merge queue with no run building it: from when it joined, or its last green queue run, to now. */
function queueWait(pr: Pr, now: number): { start: number; labels: string[] } | null {
  if (!pr.queue || pr.spans.some((s) => s.kind === "queue" && s.end === null)) return null;
  const joined = pr.markers.findLast((m) => m.kind === "enqueued");
  const lastRun = pr.spans.findLast((s) => s.kind === "queue" && s.end !== null);
  const start = Math.max(joined ? ms(joined.at) : 0, lastRun?.outcome === "success" && lastRun.end ? ms(lastRun.end) : 0);
  if (!start || start >= now) return null;
  const dur = formatDuration(now - start);
  const labels =
    pr.queue.state === "QUEUED"
      ? [`waiting for a build slot · ${dur}`, `waiting · ${dur}`, dur]
      : [`built green, waiting to merge · ${dur}`, `waiting · ${dur}`, dur];
  return { start, labels };
}

/** The width a label takes, the same measure fit() uses. */
const labelRoom = (label: string | null): number => (label ? label.length * LABEL_CHAR_PX + LABEL_PAD_PX : 0);

/** The longest label that fits the segment, or none. */
function fit(candidates: string[], width: number): string | null {
  return candidates.find((c) => c.length * LABEL_CHAR_PX + LABEL_PAD_PX <= width) ?? null;
}

function labels(s: Span, now: number): string[] {
  const dur = formatDuration((s.end ? ms(s.end) : now) - ms(s.start));
  const name = STAGE_LABEL[s.kind];
  if (s.outcome === "failure") {
    const lane = failedLanes(s)[0];
    return [...(lane ? [`${lane} failed · ${dur}`, lane] : []), `failed · ${dur}`, "failed"];
  }
  if (s.outcome === "cancelled") return ["replaced by a newer push", "replaced", ""];
  if (s.kind === "checks" && s.outcome === "success") return [`Checks passed ${dur}`, `passed ${dur}`, dur];
  // A running stage's length is time spent so far; the dashes after it are the time still to go.
  if (!s.end) return [`${name} · ${dur} so far`, `${dur} so far`, dur];
  if (s.behindPr !== undefined) return [`${name} behind #${s.behindPr} · ${dur}`, `${name} ${dur}`, dur];
  return [`${name} ${dur}`, dur];
}

/** For a landed PR: how long the queue held it and how long master took to put it live. */
function shippedNote(row: Row): string | null {
  const { pr } = row;
  const queue = pr.spans.filter((s) => s.kind === "queue" && s.outcome === "success").at(-1);
  const deploy = pr.spans.filter((s) => s.kind === "deploy" && s.outcome === "success").at(-1);
  const parts = [
    queue?.end ? `queue ${formatDuration(ms(queue.end) - ms(queue.start))}` : null,
    deploy?.end && pr.mergedAt ? `live ${formatDuration(ms(deploy.end) - ms(pr.mergedAt))} after merge` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

function extent(row: Row, now: number): [number, number] {
  const { pr } = row;
  const starts = [ms(pr.createdAt), ...pr.spans.map((s) => ms(s.start))];
  const ends = pr.spans.map((s) => (s.end ? ms(s.end) : now));
  const end = pr.state === "open" ? now : Math.max(...ends, ms(pr.mergedAt ?? pr.createdAt));
  return [Math.min(...starts), end];
}

function spanStyle(span: Span, scale: Scale, now: number): CSSProperties & { width: number } {
  const left = scale.x(ms(span.start));
  const right = scale.x(span.end ? ms(span.end) : now);
  const failed = span.outcome === "failure";
  return {
    left,
    width: Math.max(3, right - left),
    backgroundColor: failed ? "var(--stage-failure)" : STAGE_FILL[span.kind],
    color: failed ? "var(--danger)" : STAGE_INK[span.kind],
  };
}

export const Track = memo(function Track({ row, scale, now, history, onOpenRun }: Props) {
  const { pr, forecast, status } = row;
  const snap = useSnapshot();
  const [start, end] = extent(row, now);
  const barLeft = scale.x(start);
  const stages = pr.spans.filter((s) => s.kind !== "local");
  const locals = pr.spans.filter((s) => s.kind === "local");
  const projEnd = forecast.segments.at(-1)?.end ?? null;
  const shipped = pr.state === "merged" && !forecast.segments.length ? shippedNote(row) : null;
  const tailEnd = projEnd ?? (pr.state === "open" ? now : null);
  const wait = queueWait(pr, now);
  // A stage still in progress is one pill to its expected end: solid so far, dithered for the rest. That covers a run
  // that is going (checks, queue, build, deploy) and a queue entry waiting for its build, whose rest is the queue.
  const live = stages.find((s) => !s.end);
  const first = forecast.segments[0];
  const restEnd = first && first.end > now ? first.end : null;
  const liveContinues = live !== undefined && restEnd !== null && first.kind === live.kind;
  const waitContinues = wait !== null && restEnd !== null && first.kind === "queue";
  const restWidth = restEnd !== null ? scale.x(restEnd) - scale.x(now) : 0;
  // When the rest is the whole forecast, its length is already the "live in" text after the globe.
  const restLabel = restEnd !== null && projectionParts(forecast.segments).length > 1 ? fit(partLabels(first, true), restWidth - 12) : null;
  const waitDone = wait ? scale.x(now) - scale.x(wait.start) : 0;
  // The pill owns its whole length, so it has one hover and one click; the dashed steps after it start where it ends.
  const projFrom = (liveContinues || waitContinues) && restEnd !== null ? restEnd : now;

  return (
    <div className={`track${history ? " history" : ""}`} style={{ width: scale.width }}>
      <div className={`bar bar-${pr.state}`} style={{ left: barLeft, width: Math.max(4, scale.x(end) - barLeft) }} />
      {stages.map((s) => {
        const style = spanStyle(s, scale, now);
        const pill = !s.end && liveContinues;
        // In a pill the elapsed label may use the whole pill, less the room its remaining-time label takes at the end.
        const label = fit(labels(s, now), pill ? style.width + restWidth - labelRoom(restLabel) : style.width);
        const openable = Boolean(s.lanes?.length);
        return (
          <Hint
            key={`${s.kind}-${s.start}`}
            content={pill ? <ForecastTip forecast={forecast} pr={pr} snap={snap} now={now} /> : <SpanTip span={s} snap={snap} now={now} />}
            className={`seg seg-${s.outcome}${pill ? " seg-pill" : ""}${openable ? " openable" : ""}${!s.end && forecast.overdueBy ? " running-long" : ""}`}
            style={pill ? { ...style, width: style.width + restWidth, "--pill-fill": style.backgroundColor, backgroundColor: "transparent" } as CSSProperties : style}
            onClick={
              openable
                ? (e: MouseEvent<HTMLDivElement>) => {
                    e.stopPropagation();
                    onOpenRun(pr.number, s.start);
                  }
                : undefined
            }
          >
            {pill ? <ProgressPill doneWidth={style.width} doneLabel={label} restLabel={restLabel} /> : label && <span className="seg-label num">{label}</span>}
          </Hint>
        );
      })}

      {wait && (
        <Hint
          content={<StatusTip row={row} />}
          className={`seg seg-wait${waitContinues ? " seg-pill" : ""}`}
          style={
            waitContinues
              ? ({ left: scale.x(wait.start), width: Math.max(3, waitDone) + restWidth, "--pill-fill": "var(--stage-wait)", color: STAGE_INK.queue } as CSSProperties)
              : { left: scale.x(wait.start), width: Math.max(3, waitDone) }
          }
        >
          {waitContinues ? (
            <ProgressPill doneWidth={Math.max(3, waitDone)} doneLabel={fit(wait.labels, Math.max(3, waitDone) + restWidth - labelRoom(restLabel))} restLabel={restLabel} />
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
              {projectionParts(forecast.segments).map((f, i, parts) => {
                // The first part is already drawn as the rest of the stage's pill.
                if (i === 0 && (liveContinues || waitContinues)) return null;
                const width = Math.max(3, scale.x(f.end) - scale.x(f.start));
                // A lone part's length is the "live in" figure right after it; only a split needs its parts named.
                const label = parts.length > 1 ? fit(partLabels(f, i === 0), width) : null;
                return (
                  <span
                    key={f.kind}
                    className={`proj-part${f.overdue ? " overdue" : ""}`}
                    style={{ left: scale.x(f.start) - scale.x(projFrom), width, color: STAGE_INK[f.kind] }}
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
            {forecast.landsAt ? <Globe02Icon size={12} /> : <CheckmarkCircle02Icon size={12} />}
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
          ? [<Hint key={`${m.kind}-${m.at}`} content={<MarkerTip marker={m} />} className={`marker marker-${m.kind}`} style={{ left: scale.x(ms(m.at)) }} />]
          : [],
      )}

      {!history &&
        (() => {
          // The agent line is marked with the agent's own logo where it starts, so it reads as "this agent worked here".
          const first = row.sessions
            .flatMap((s) => (s.branchActivity[pr.branch] ?? []).map((b) => ({ s, b, at: ms(b[0]) })))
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
          (s.branchActivity[pr.branch] ?? []).map((b) => {
            const left = scale.x(ms(b[0]));
            return (
              <Hint
                key={`${s.id}-${b[0]}`}
                content={<ActivityTip session={s} burst={b} pr={pr} />}
                className={`activity${workingOn(s, pr.branch) && b[1] === s.end ? " activity-live" : ""}`}
                style={{ left, width: Math.max(3, scale.x(ms(b[1])) - left) }}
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
              content={<SpanTip span={s} snap={snap} now={now} />}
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
