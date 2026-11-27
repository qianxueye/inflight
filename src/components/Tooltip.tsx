import type { Lane, StageMedians } from "../model.ts";
import { MEDIAN_OF, OUTCOME_LABEL, STAGE_INK, STAGE_LABEL } from "../lib/stage.ts";
import { type HoverState, useHover } from "../lib/hover.ts";
import { formatClock, formatDuration, ms } from "../lib/time.ts";
import { TOOL_NAME } from "../lib/tools.ts";
import "./Tooltip.css";

const MAX_LANES = 9;

interface Props {
  now: number;
  medians: StageMedians;
  p90: StageMedians;
}

function Lanes({ lanes, now }: { lanes: Lane[]; now: number }) {
  const ranked = [...lanes]
    .map((l) => ({ ...l, dur: (l.end ? ms(l.end) : now) - ms(l.start) }))
    .sort((a, b) => Number(b.outcome === "failure") - Number(a.outcome === "failure") || b.dur - a.dur)
    .slice(0, MAX_LANES);
  if (!ranked.length) return null;
  const longest = Math.max(...ranked.map((l) => l.dur));
  return (
    <div className="tt-lanes">
      {ranked.map((l) => (
        <div className="tt-lane" key={l.name}>
          <span className={`tt-lane-name${l.outcome === "failure" ? " tone-danger" : ""}`}>{l.name}</span>
          <span className="tt-lane-track">
            <span
              className={`tt-lane-bar o-${l.outcome}`}
              style={{ width: `${Math.max(4, (l.dur / longest) * 100)}%` }}
            />
          </span>
          <span className="tt-lane-dur num">{formatDuration(l.dur)}</span>
        </div>
      ))}
      {lanes.length > MAX_LANES && <div className="tt-more">{lanes.length - MAX_LANES} more jobs</div>}
    </div>
  );
}

function Body({ hover, now, medians, p90 }: Props & { hover: HoverState }) {
  const t = hover.target;
  if (t.type === "text") return <div className="tt-text">{t.text}</div>;
  if (t.type === "deploy")
    return (
      <>
        <div className="tt-head">
          <span className="tone-live">Deployed to production</span>
        </div>
        <div className="tt-row num">
          {formatClock(t.at)} · {t.prs.map((n) => `#${n}`).join(", ")}
        </div>
      </>
    );
  if (t.type === "span") {
    const s = t.span;
    const end = s.end ? ms(s.end) : now;
    const key = MEDIAN_OF[s.kind];
    return (
      <>
        <div className="tt-head">
          <span style={{ color: s.outcome === "failure" ? "var(--danger)" : STAGE_INK[s.kind] }}>{s.label}</span>
          <span className="tt-outcome">{OUTCOME_LABEL[s.outcome]}</span>
        </div>
        <div className="tt-row num">
          {formatClock(ms(s.start))} to {s.end ? formatClock(end) : "now"} · {formatDuration(end - ms(s.start))}
        </div>
        {key && (
          <div className="tt-row tt-dim num">
            usually {formatDuration(medians[key] * 1000)}, slow is {formatDuration(p90[key] * 1000)}
          </div>
        )}
        {s.behindPr !== undefined && <div className="tt-row tt-dim">built on top of #{s.behindPr}'s queue entry</div>}
        {s.lanes && <Lanes lanes={s.lanes} now={now} />}
      </>
    );
  }
  if (t.type === "forecast") {
    const f = t.segment;
    return (
      <>
        <div className="tt-head">
          <span style={{ color: f.overdue ? "var(--danger)" : STAGE_INK[f.kind] }}>{STAGE_LABEL[f.kind]}, expected</span>
        </div>
        <div className="tt-row num">
          until ~{formatClock(f.end)} · {formatDuration(f.end - f.start)} left
        </div>
        <div className="tt-row tt-dim">
          {f.overdue ? "already slower than 9 in 10 recent runs" : "from the median of the last 7 days"}
        </div>
      </>
    );
  }
  if (t.type === "marker") {
    const m = t.marker;
    return (
      <>
        <div className="tt-head">
          <span className={m.ok ? "" : "tone-danger"}>{m.label}</span>
        </div>
        <div className="tt-row num">
          {formatClock(ms(m.at))}
          {m.durationMs !== undefined && ` · took ${formatDuration(m.durationMs)}`}
          {!m.ok && " · failed"}
        </div>
      </>
    );
  }
  const { session, burst } = t;
  return (
    <>
      <div className="tt-head">
        <span>{session.title}</span>
      </div>
      <div className="tt-row">
        {TOOL_NAME[session.tool]} · {session.folder}
        {session.model && ` · ${session.model}`}
      </div>
      <div className="tt-row tt-dim num">
        working {formatClock(ms(burst[0]))} to {formatClock(ms(burst[1]))} · {formatDuration(ms(burst[1]) - ms(burst[0]))}
      </div>
    </>
  );
}

export function Tooltip(props: Props) {
  const hover = useHover();
  if (!hover) return null;
  const { x, y } = hover;
  const flip = x > window.innerWidth - 380;
  return (
    <div className="tooltip" style={{ left: flip ? x - 16 : x + 16, top: y + 18, transform: flip ? "translateX(-100%)" : undefined }}>
      <Body {...props} hover={hover} />
    </div>
  );
}
