import { ArrowDown01Icon, Globe02Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import { memo, type RefObject, useLayoutEffect, useRef, useState } from "react";
import type { Deploy, Group, Row } from "../lib/derive.ts";
import { WORK_STAGES, workStage } from "../lib/local-work.ts";
import type { PrKey } from "../model.ts";
import { t } from "../lib/i18n.ts";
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
  selected: PrKey | null;
  showState: boolean;
  /** Rows sit under their agent's section, so the row need not name the agent. */
  agentGrouped: boolean;
  onSelect: (pr: PrKey) => void;
  onOpenRun: (pr: PrKey, spanStart: string) => void;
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
          aria-label={t("timeline.deployAt", { at: formatClock(d.at) })}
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

/** Behind the rows: now, the time still to come, and the day boundary. The axis carries the hours and deploys. */
function Grid({ scale, now }: { scale: Scale; now: number }) {
  const midnights: number[] = [];
  const first = new Date(scale.start);
  first.setHours(24, 0, 0, 0);
  for (let t = first.getTime(); t <= scale.end; t += 24 * HOUR) midnights.push(t);
  return (
    <div className="grid" style={{ width: scale.width }}>
      {midnights.map((t) => (
        <div key={t} className="gridline midnight" style={{ left: scale.x(t) }} />
      ))}
      <div className="future" style={{ left: scale.x(now) }} />
      <div className="now-line" style={{ left: scale.x(now) }} />
    </div>
  );
}

function SectionTitle({ group }: { group: Group }) {
  return (
    <span className="section-title">
      <span className={`section-icon tone-${group.tone}`}>
        {group.session ? <ToolIcon tool={group.session.tool} model={group.session.model} size={18} /> : <StatusIcon kind={group.icon} size={15} />}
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
      {/* Icon and title read from the left edge; the fold control sits at the column's right end, out of their way. */}
      <ArrowDown01Icon className="chev" size={16} aria-hidden="true" />
    </span>
  );
}

interface RowProps {
  row: Row;
  history: boolean;
  hidden: boolean;
  selected: boolean;
  showState: boolean;
  /** Rows sit under their agent's section, so the row need not name the agent. */
  agentGrouped: boolean;
  stackAbove: boolean;
  stackBelow: boolean;
  scale: Scale;
  now: number;
  onSelect: (pr: PrKey) => void;
  onOpenRun: (pr: PrKey, spanStart: string) => void;
}

const rowId = (key: string) => `timeline-row-${encodeURIComponent(key)}`;

const BoardRow = memo(function BoardRow({ row, history, hidden, selected, showState, agentGrouped, stackAbove, stackBelow, scale, now, onSelect, onOpenRun }: RowProps) {
  const { pr } = row;
  const stage = workStage(row);
  return (
    <div
      id={rowId(pr.rowKey)}
      data-pr={pr.rowKey}
      data-local={pr.branchOnly ? "" : undefined}
      data-stage={stage === null ? -1 : WORK_STAGES.indexOf(stage)}
      className={`row${history ? " row-history" : ""}${selected ? " selected" : ""}`}
      hidden={hidden}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      onClick={() => onSelect(pr.rowKey)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
        e.preventDefault();
        onSelect(pr.rowKey);
      }}
    >
      <div className="gutter">
        <RowLabel row={row} history={history} showState={showState} agentGrouped={agentGrouped} stackAbove={stackAbove} stackBelow={stackBelow} />
      </div>
      <Track row={row} stage={stage} scale={scale} now={now} history={history} onOpenRun={onOpenRun} />
    </div>
  );
});

const sameStack = (a: Row | undefined, b: Row | undefined) => Boolean(a?.stack && b?.stack && a.stack.root === b.stack.root);

interface RowPosition {
  top: number | null;
  local: boolean;
  stage: number;
}

function advanceRows(body: HTMLDivElement, previous: Map<string, RowPosition>): Map<string, RowPosition> {
  const positions = new Map<string, RowPosition>();
  const rows = [...body.querySelectorAll<HTMLDivElement>(":scope > [data-pr]")].map((node) => {
    const key = node.dataset.pr!;
    const next = { top: node.hidden ? null : node.offsetTop, local: node.hasAttribute("data-local"), stage: Number(node.dataset.stage) };
    positions.set(key, next);
    const old = previous.get(key);
    const joined = old?.local === true && !next.local;
    return { node, old, next, joined, advanced: old !== undefined && next.stage > old.stage };
  });
  if (!rows.some((r) => r.joined || r.advanced) || matchMedia("(prefers-reduced-motion: reduce)").matches) return positions;

  const motions = new Map<HTMLElement, { transform?: string; opacity?: string }>();
  for (const { node, old, next, joined, advanced } of rows) {
    if (!old || old.top === null || next.top === null) continue;
    if (old.top !== next.top) {
      const transform = getComputedStyle(node).transform;
      const offset = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
      motions.set(node, { transform: `translateY(${old.top - next.top + offset}px)` });
    }
    if (joined) motions.set(node, { ...motions.get(node), opacity: "0.55" });
    if (advanced) {
      for (const fill of node.querySelectorAll<HTMLElement>("[data-stage-fill]")) {
        if (Number(fill.dataset.stageFill) > old.stage) motions.set(fill, { transform: "scaleX(0.15)" });
      }
    }
  }
  if (!motions.size) return positions;

  // Commit the inverted positions before transitioning to the new layout.
  for (const [node, style] of motions) {
    node.dataset.motion = "prepare";
    Object.assign(node.style, style);
  }
  body.getBoundingClientRect();
  for (const [node, style] of motions) {
    node.dataset.motion = "play";
    for (const property of Object.keys(style)) node.style.removeProperty(property);
  }
  return positions;
}

export const Timeline = memo(function Timeline({ groups, deploys, scale, now, selected, showState, agentGrouped, onSelect, onOpenRun, scrollRef, stale }: Props) {
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  const bodyRef = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, RowPosition>());
  useLayoutEffect(() => {
    if (bodyRef.current) positions.current = advanceRows(bodyRef.current, positions.current);
  }, [groups, toggled]);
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
          <div className="body" ref={bodyRef}>
            <Grid scale={scale} now={now} />
            {groups.flatMap((g) => {
              const collapsed = isCollapsed(g);
              // Rows share a parent so a group change preserves their DOM identity.
              return [
                <h2 key={`section:${g.key}`} className="section-heading">
                  <button
                    type="button"
                    className="section-head"
                    aria-expanded={!collapsed}
                    aria-controls={g.rows.map((r) => rowId(r.pr.rowKey)).join(" ") || undefined}
                    onClick={() => toggle(g.key)}
                  >
                    <SectionTitle group={g} />
                  </button>
                </h2>,
                ...g.rows.map((row, i) => (
                  <BoardRow
                    key={row.pr.rowKey}
                    row={row}
                    history={g.history}
                    hidden={collapsed}
                    selected={selected === row.pr.rowKey}
                    showState={showState}
                    agentGrouped={agentGrouped}
                    stackAbove={sameStack(g.rows[i - 1], row)}
                    stackBelow={sameStack(row, g.rows[i + 1])}
                    scale={scale}
                    now={now}
                    onSelect={onSelect}
                    onOpenRun={onOpenRun}
                  />
                )),
              ];
            })}
          </div>
        </div>
      </div>
    </main>
  );
});
