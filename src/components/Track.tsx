import type { CSSProperties } from "react";
import type { Marker, Span } from "../model.ts";
import type { Row } from "../lib/derive.ts";
import { STAGE_FILL, STAGE_INK, STAGE_LABEL } from "../lib/stage.ts";
import { formatClock, formatDuration, ms, type Scale } from "../lib/time.ts";
import { workingOn } from "../lib/tools.ts";
import type { OnHover } from "./hover.ts";
import "./Track.css";

const LABEL_CHAR_PX = 6.4;
const LABEL_PAD_PX = 18;
/** The longest label that fits the segment, or none. */
function fit(candidates: string[], width: number): string | null {
  return candidates.find((c) => c.length * LABEL_CHAR_PX + LABEL_PAD_PX <= width) ?? null;
}

function labels(s: Span, now: number): string[] {
  const dur = formatDuration((s.end ? ms(s.end) : now) - ms(s.start));
  const name = STAGE_LABEL[s.kind];
  if (s.outcome === "failure") {
    const lane = s.lanes?.find((l) => l.outcome === "failure")?.name.split(" / ").at(-1);
    return [...(lane ? [`${name} failed in ${lane} · ${dur}`] : []), `${name} failed · ${dur}`, "failed"];
  }
  if (s.behindPr !== undefined) return [`${name} behind #${s.behindPr} · ${dur}`, `${name} ${dur}`, dur];
  return [`${name} ${dur}`, dur];
}

const BAR_MARKERS = new Set<Marker["kind"]>(["opened", "enqueued", "ejected", "merged", "deployed"]);
const LOCAL_MARKERS = new Set<Marker["kind"]>(["commit", "gate"]);
/** Local runs shorter than this are drawn only when they failed; long ones get a bar. */
const LONG_LOCAL_MS = 60_000;

interface Props {
  row: Row;
  scale: Scale;
  now: number;
  onHover: OnHover;
  history: boolean;
}

function extent(row: Row, now: number): [number, number] {
  const { pr } = row;
  const starts = [ms(pr.createdAt), ...pr.spans.map((s) => ms(s.start))];
  const ends = pr.spans.map((s) => (s.end ? ms(s.end) : now));
  const open = pr.state === "open";
  const end = open ? now : Math.max(...ends, ms(pr.mergedAt ?? pr.createdAt));
  return [Math.min(...starts), end];
}

function spanStyle(span: Span, scale: Scale, now: number): CSSProperties {
  const left = scale.x(ms(span.start));
  const right = scale.x(span.end ? ms(span.end) : now);
  const failed = span.outcome === "failure";
  return {
    left,
    width: Math.max(2, right - left),
    background: failed ? "var(--stage-failure)" : STAGE_FILL[span.kind],
    color: failed ? "var(--danger)" : STAGE_INK[span.kind],
  };
}

export function Track({ row, scale, now, onHover, history }: Props) {
  const { pr, forecast } = row;
  const [start, end] = extent(row, now);
  const barLeft = scale.x(start);
  const barWidth = Math.max(4, scale.x(end) - barLeft);
  const stages = pr.spans.filter((s) => s.kind !== "local");
  const locals = pr.spans.filter((s) => s.kind === "local");
  const tailEnd = forecast.segments.at(-1)?.end;
  const leave = () => onHover(null);

  return (
    <div className={`track${history ? " history" : ""}`} style={{ width: scale.width }}>
      <div className={`bar bar-${pr.state}`} style={{ left: barLeft, width: barWidth }} />
      {stages.map((s) => {
        const style = spanStyle(s, scale, now);
        const label = fit(labels(s, now), style.width as number);
        return (
          <div
            key={`${s.kind}-${s.start}`}
            className={`seg seg-${s.outcome}${s.end ? "" : " seg-live"}`}
            style={style}
            onMouseMove={(e) => onHover({ type: "span", span: s, pr }, e)}
            onMouseLeave={leave}
          >
            {label && <span className="seg-label num">{label}</span>}
          </div>
        );
      })}

      {forecast.segments.map((f) => {
        const left = scale.x(f.start);
        return (
          <div
            key={`f-${f.kind}`}
            className={`seg-forecast${f.overdue ? " overdue" : ""}`}
            style={{ left, width: Math.max(4, scale.x(f.end) - left), color: STAGE_INK[f.kind] }}
            onMouseMove={(e) => onHover({ type: "forecast", segment: f, pr }, e)}
            onMouseLeave={leave}
          />
        );
      })}
      {tailEnd !== undefined && forecast.landsAt && (
        <div className="eta num" style={{ left: scale.x(tailEnd) + 8 }}>
          live ~{formatClock(forecast.landsAt)}
        </div>
      )}

      {pr.markers
        .filter((m) => BAR_MARKERS.has(m.kind))
        .map((m) => (
          <div
            key={`${m.kind}-${m.at}`}
            className={`marker marker-${m.kind}`}
            style={{ left: scale.x(ms(m.at)) }}
            onMouseMove={(e) => onHover({ type: "marker", marker: m }, e)}
            onMouseLeave={leave}
          />
        ))}

      {!history &&
        row.sessions.flatMap((s) =>
        (s.branchActivity[pr.branch] ?? []).map((b) => {
          const left = scale.x(ms(b[0]));
          return (
            <div
              key={`${s.id}-${b[0]}`}
              className={`activity${workingOn(s, pr.branch) && b[1] === s.end ? " activity-live" : ""}`}
              style={{ left, width: Math.max(3, scale.x(ms(b[1])) - left) }}
              onMouseMove={(e) => onHover({ type: "activity", session: s, burst: b }, e)}
              onMouseLeave={leave}
            />
          );
        }),
      )}
      {locals.map((s) => {
        const left = scale.x(ms(s.start));
        return (
          <div
            key={`l-${s.start}`}
            className={`local-run${s.outcome === "failure" ? " failed" : ""}`}
            style={{ left, width: Math.max(3, scale.x(ms(s.end!)) - left) }}
            onMouseMove={(e) => onHover({ type: "span", span: s, pr }, e)}
            onMouseLeave={leave}
          />
        );
      })}
      {pr.markers
        .filter((m) => LOCAL_MARKERS.has(m.kind) && !m.ok && (m.durationMs ?? 0) <= LONG_LOCAL_MS)
        .map((m) => (
          <div
            key={`lm-${m.kind}-${m.at}`}
            className={`tick tick-${m.kind}${m.ok ? "" : " failed"}`}
            style={{ left: scale.x(ms(m.at)) }}
            onMouseMove={(e) => onHover({ type: "marker", marker: m }, e)}
            onMouseLeave={leave}
          />
        ))}
    </div>
  );
}
