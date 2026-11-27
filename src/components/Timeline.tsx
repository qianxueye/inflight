import { ChevronRight } from "lucide-react";
import { type RefObject, useState } from "react";
import { GROUP_TITLES, type GroupKey, type Row } from "../lib/derive.ts";
import { formatClock, formatDay, HOUR, type Scale, tickStep } from "../lib/time.ts";
import type { OnHover } from "./hover.ts";
import { RowLabel } from "./RowLabel.tsx";
import { Track } from "./Track.tsx";
import "./Timeline.css";

const COLLAPSED_BY_DEFAULT: GroupKey[] = ["quiet"];

interface Props {
  groups: Map<GroupKey, Row[]>;
  scale: Scale;
  now: number;
  selected: number | null;
  onSelect: (pr: number) => void;
  onHover: OnHover;
  scrollRef: RefObject<HTMLDivElement | null>;
}

function Axis({ scale, now }: { scale: Scale; now: number }) {
  const step = tickStep(scale.pxPerMin);
  const first = Math.ceil(scale.start / step) * step;
  const ticks: number[] = [];
  for (let t = first; t <= scale.end; t += step) ticks.push(t);
  return (
    <div className="axis" style={{ width: scale.width }}>
      {ticks.map((t) => {
        const midnight = new Date(t).getHours() === 0 && new Date(t).getMinutes() === 0;
        const onHour = t % HOUR === 0;
        return (
          <div key={t} className={`tick-label num${onHour ? " hour" : ""}`} style={{ left: scale.x(t) }}>
            {midnight ? <span className="day">{formatDay(t)}</span> : formatClock(t)}
          </div>
        );
      })}
      <div className="now-label num" style={{ left: scale.x(now) }}>
        {formatClock(now)}
      </div>
    </div>
  );
}

function Grid({ scale, now }: { scale: Scale; now: number }) {
  const first = Math.ceil(scale.start / HOUR) * HOUR;
  const lines: number[] = [];
  for (let t = first; t <= scale.end; t += HOUR) lines.push(t);
  return (
    <div className="grid" style={{ width: scale.width }}>
      {lines.map((t) => (
        <div key={t} className={`gridline${new Date(t).getHours() === 0 ? " midnight" : ""}`} style={{ left: scale.x(t) }} />
      ))}
      <div className="future" style={{ left: scale.x(now) }} />
      <div className="now-line" style={{ left: scale.x(now) }} />
    </div>
  );
}

export function Timeline({ groups, scale, now, selected, onSelect, onHover, scrollRef }: Props) {
  const [collapsed, setCollapsed] = useState<Set<GroupKey>>(new Set(COLLAPSED_BY_DEFAULT));
  const toggle = (k: GroupKey) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  return (
    <div className="scroller" ref={scrollRef}>
      <div className="canvas" style={{ width: `calc(var(--gutter) + ${scale.width}px)` }}>
        <div className="axis-row">
          <div className="corner" />
          <Axis scale={scale} now={now} />
        </div>
        <div className="body">
          <Grid scale={scale} now={now} />
          {[...groups].map(([key, rows]) => {
            const isCollapsed = collapsed.has(key);
            return (
              <div key={key} className={`group group-${key}`}>
                <button type="button" className="group-head" onClick={() => toggle(key)}>
                  <span className="group-title">
                    <ChevronRight size={12} className={`chev${isCollapsed ? "" : " open"}`} />
                    {GROUP_TITLES[key]}
                    <span className="group-count num">{rows.length}</span>
                  </span>
                </button>
                {!isCollapsed &&
                  rows.map((row) => (
                    <div
                      key={row.pr.number}
                      data-pr={row.pr.number}
                      className={`row${selected === row.pr.number ? " selected" : ""}`}
                      onClick={() => onSelect(row.pr.number)}
                    >
                      <div className="gutter">
                        <RowLabel row={row} selected={selected === row.pr.number} />
                      </div>
                      <Track row={row} scale={scale} now={now} onHover={onHover} />
                    </div>
                  ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
