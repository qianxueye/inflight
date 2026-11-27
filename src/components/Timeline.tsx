import { ArrowRight01Icon } from "@theexperiencecompany/gaia-icons/stroke-rounded";
import { type RefObject, useState } from "react";
import { type Group, lastSpanOf } from "../lib/derive.ts";
import { formatClock, formatDay, HOUR, ms, type Scale, tickStep } from "../lib/time.ts";
import type { OnHover } from "./hover.ts";
import { ToolIcon } from "./icons.tsx";
import { Legend } from "./Legend.tsx";
import { RowLabel } from "./RowLabel.tsx";
import { Track } from "./Track.tsx";
import "./Timeline.css";

interface Props {
  groups: Group[];
  scale: Scale;
  now: number;
  selected: number | null;
  showAgent: boolean;
  onSelect: (pr: number) => void;
  onHover: OnHover;
  scrollRef: RefObject<HTMLDivElement | null>;
}

function Axis({ scale, now }: { scale: Scale; now: number }) {
  const step = tickStep(scale.pxPerMin);
  const ticks: number[] = [];
  for (let t = Math.ceil(scale.start / step) * step; t <= scale.end; t += step) ticks.push(t);
  return (
    <div className="axis" style={{ width: scale.width }}>
      {ticks.map((t) => {
        const d = new Date(t);
        const midnight = d.getHours() === 0 && d.getMinutes() === 0;
        return (
          <div key={t} className={`tick-label num${t % HOUR === 0 ? " hour" : ""}`} style={{ left: scale.x(t) }}>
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
  const step = Math.max(HOUR, tickStep(scale.pxPerMin));
  const lines: number[] = [];
  for (let t = Math.ceil(scale.start / step) * step; t <= scale.end; t += step) lines.push(t);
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

function latestLive(group: Group): number | null {
  const ends = group.rows.map((r) => lastSpanOf(r.pr, ["deploy"])).filter((d) => d?.outcome === "success" && d.end);
  return ends.length ? Math.max(...ends.map((d) => ms(d!.end!))) : null;
}

function GroupTitle({ group, collapsed }: { group: Group; collapsed: boolean }) {
  const s = group.session;
  const lastLive = group.history && collapsed ? latestLive(group) : null;
  return (
    <span className="group-title">
      <ArrowRight01Icon size={14} strokeWidth={2.2} className={`chev${collapsed ? "" : " open"}`} />
      {s && <ToolIcon tool={s.tool} size={16} />}
      <span className={`group-name tone-${group.tone === "muted" || group.tone === "neutral" ? "plain" : group.tone}`}>{group.title}</span>
      <span className="group-count num">{group.rows.length}</span>
      {s && (
        <span className={`group-meta${s.state === "running" ? " live" : ""}`}>
          {s.state === "running" ? "working now" : `idle since ${formatClock(ms(s.end))}`}
        </span>
      )}
      {lastLive && <span className="group-meta num">latest live {formatClock(lastLive)}</span>}
    </span>
  );
}

export function Timeline({ groups, scale, now, selected, showAgent, onSelect, onHover, scrollRef }: Props) {
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  const isCollapsed = (g: Group) => g.history !== toggled.has(g.key);
  const toggle = (key: string) =>
    setToggled((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return (
    <main className="board">
      <div className="scroller" ref={scrollRef}>
        <div className="canvas" style={{ width: `calc(var(--gutter) + ${scale.width}px)` }}>
          <div className="axis-row">
            <div className="corner">
              <Legend />
            </div>
            <Axis scale={scale} now={now} />
          </div>
          <div className="body">
            <Grid scale={scale} now={now} />
            {groups.map((g) => {
              const collapsed = isCollapsed(g);
              return (
                <section key={g.key} className={`group${g.history ? " history" : ""}`}>
                  <button type="button" className="group-head" onClick={() => toggle(g.key)} aria-expanded={!collapsed}>
                    <GroupTitle group={g} collapsed={collapsed} />
                  </button>
                  {!collapsed &&
                    g.rows.map((row) => (
                      <div
                        key={row.pr.number}
                        data-pr={row.pr.number}
                        className={`row${selected === row.pr.number ? " selected" : ""}`}
                        onClick={() => onSelect(row.pr.number)}
                      >
                        <div className="gutter">
                          <RowLabel row={row} history={g.history} showAgent={showAgent} />
                        </div>
                        <Track row={row} scale={scale} now={now} onHover={onHover} history={g.history} />
                      </div>
                    ))}
                </section>
              );
            })}
          </div>
        </div>
      </div>
    </main>
  );
}
