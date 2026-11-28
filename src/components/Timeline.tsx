import { Disclosure } from "@heroui/react";
import { Globe02Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import { memo, type RefObject, useState } from "react";
import type { Deploy, Group, Row } from "../lib/derive.ts";
import { formatClock, formatDay, HOUR, type Scale, tickStep } from "../lib/time.ts";
import { StatusIcon, ToolIcon } from "./icons.tsx";
import { Hint } from "./Text.tsx";
import { DeployTip, Tip } from "./Tips.tsx";
import { RowLabel } from "./RowLabel.tsx";
import { Track } from "./Track.tsx";
import "./Timeline.css";

interface Props {
  groups: Group[];
  deploys: Deploy[];
  scale: Scale;
  now: number;
  selected: number | null;
  showState: boolean;
  onSelect: (pr: number) => void;
  onOpenRun: (pr: number, spanStart: string) => void;
  scrollRef: RefObject<HTMLDivElement | null>;
  /** The data is out of date; the board dims so it never passes for live. */
  stale: boolean;
}

function Axis({ scale, now, deploys }: { scale: Scale; now: number; deploys: Deploy[] }) {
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
      {deploys.map((d) => (
        <Hint
          key={d.at}
          content={<DeployTip deploy={d} />}
          className="deploy-mark"
          aria-label={`Deploy at ${formatClock(d.at)}`}
          style={{ left: scale.x(d.at) }}
          onClick={() => window.open(d.url, "_blank", "noreferrer")}
        >
          <Globe02Icon size={12} />
        </Hint>
      ))}
      <div className="now-label num" style={{ left: scale.x(now) }}>
        {formatClock(now)}
      </div>
    </div>
  );
}

function Grid({ scale, now, deploys }: { scale: Scale; now: number; deploys: Deploy[] }) {
  const step = Math.max(HOUR, tickStep(scale.pxPerMin));
  const lines: number[] = [];
  for (let t = Math.ceil(scale.start / step) * step; t <= scale.end; t += step) lines.push(t);
  return (
    <div className="grid" style={{ width: scale.width }}>
      {lines.map((t) => (
        <div key={t} className={`gridline${new Date(t).getHours() === 0 ? " midnight" : ""}`} style={{ left: scale.x(t) }} />
      ))}
      {deploys.map((d) => (
        <div key={d.at} className="deploy-line" style={{ left: scale.x(d.at) }} />
      ))}
      <div className="future" style={{ left: scale.x(now) }} />
      <div className="now-line" style={{ left: scale.x(now) }} />
    </div>
  );
}

function SectionTitle({ group }: { group: Group }) {
  return (
    <span className="section-title">
      <Disclosure.Indicator className="chev" />
      <span className={`section-icon tone-${group.tone}`}>
        {group.session ? <ToolIcon tool={group.session.tool} size={18} /> : <StatusIcon kind={group.icon} size={15} />}
      </span>
      <Hint content={<Tip title={group.title} lead={group.explain} />} disabled={!group.explain} className="section-name">
        {group.title}
      </Hint>
      <span className="section-count num">{group.rows.length}</span>
      {group.summary && (
        <Hint
          content={<Tip title={group.summary} lead={group.summaryExplain} />}
          disabled={!group.summaryExplain}
          className={`section-summary${group.session?.state === "running" ? " tone-live" : ""}`}
        >
          {group.summary}
        </Hint>
      )}
    </span>
  );
}

interface RowProps {
  row: Row;
  history: boolean;
  selected: boolean;
  showState: boolean;
  stackAbove: boolean;
  stackBelow: boolean;
  scale: Scale;
  now: number;
  onSelect: (pr: number) => void;
  onOpenRun: (pr: number, spanStart: string) => void;
}

const BoardRow = memo(function BoardRow({ row, history, selected, showState, stackAbove, stackBelow, scale, now, onSelect, onOpenRun }: RowProps) {
  return (
    <div
      data-pr={row.pr.number}
      className={`row${selected ? " selected" : ""}`}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      onClick={() => onSelect(row.pr.number)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        onSelect(row.pr.number);
      }}
    >
      <div className="gutter">
        <RowLabel row={row} history={history} showState={showState} stackAbove={stackAbove} stackBelow={stackBelow} />
      </div>
      <Track row={row} scale={scale} now={now} history={history} onOpenRun={onOpenRun} />
    </div>
  );
});

const sameStack = (a: Row | undefined, b: Row | undefined) => Boolean(a?.stack && b?.stack && a.stack.root === b.stack.root);

export const Timeline = memo(function Timeline({ groups, deploys, scale, now, selected, showState, onSelect, onOpenRun, scrollRef, stale }: Props) {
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
    <main className={`board${stale ? " stale" : ""}`}>
      <div className="scroller" ref={scrollRef}>
        <div className="canvas" style={{ width: `calc(var(--gutter) + ${scale.width}px)` }}>
          <div className="axis-row">
            <div className="corner" />
            <Axis scale={scale} now={now} deploys={deploys} />
          </div>
          <div className="body">
            {groups.map((g) => {
              const collapsed = isCollapsed(g);
              return (
                <Disclosure
                  key={g.key}
                  className={`section${g.history ? " history" : ""}${collapsed ? " collapsed" : ""}`}
                  isExpanded={!collapsed}
                  onExpandedChange={() => toggle(g.key)}
                >
                  <Disclosure.Heading className="section-heading">
                    <Disclosure.Trigger className="section-head">
                      <SectionTitle group={g} />
                    </Disclosure.Trigger>
                  </Disclosure.Heading>
                  <Disclosure.Content>
                    <Disclosure.Body className="section-body">
                      {/* Each section draws its own lines, so none runs through a heading or the gap between sections. */}
                      <Grid scale={scale} now={now} deploys={deploys} />
                  {g.rows.map((row, i) => (
                      <BoardRow
                        key={row.pr.number}
                        row={row}
                        history={g.history}
                        selected={selected === row.pr.number}
                        showState={showState}
                        stackAbove={sameStack(g.rows[i - 1], row)}
                        stackBelow={sameStack(row, g.rows[i + 1])}
                        scale={scale}
                        now={now}
                        onSelect={onSelect}
                        onOpenRun={onOpenRun}
                      />
                    ))}
                    </Disclosure.Body>
                  </Disclosure.Content>
                </Disclosure>
              );
            })}
          </div>
        </div>
      </div>
    </main>
  );
});
