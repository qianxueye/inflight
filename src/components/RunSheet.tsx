import {
  AlertCircleIcon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  Loading03Icon,
  MinusSignCircleIcon,
} from "@theexperiencecompany/gaia-icons/solid-rounded";
import { useMemo } from "react";
import { buildFlow, type FlowNode, type NodeStatus } from "../lib/flow.ts";
import { setHover } from "../lib/hover.ts";
import { formatClock, formatDuration, ms } from "../lib/time.ts";
import type { Pr, Snapshot, Span } from "../model.ts";
import { PrLink, Truncate } from "./Text.tsx";
import "./RunSheet.css";

const NODE_W = 228;
const NODE_H = 64;
const GAP_X = 64;
const GAP_Y = 14;
const PAD = 24;

interface Props {
  pr: Pr;
  span: Span;
  snap: Snapshot;
  now: number;
  onClose: () => void;
}

function NodeIcon({ status }: { status: NodeStatus }) {
  if (status === "success") return <CheckmarkCircle02Icon size={15} className="tone-live" />;
  if (status === "failure") return <AlertCircleIcon size={15} className="tone-danger" />;
  if (status === "running") return <Loading03Icon size={15} className="spin tone-queue" />;
  if (status === "queued") return <Clock01Icon size={15} className="tone-muted" />;
  return <MinusSignCircleIcon size={15} className="tone-muted" />;
}

function nodeDuration(n: FlowNode, now: number): number | null {
  if (n.start === null) return null;
  return (n.end ?? now) - n.start;
}

function Node({ n, now, x, y, upstreamFailed }: { n: FlowNode; now: number; x: number; y: number; upstreamFailed: string[] }) {
  const took = nodeDuration(n, now);
  const usual = n.usual !== null ? n.usual * 1000 : null;
  const scaleMax = Math.max(took ?? 0, usual ?? 0, 1);
  const slow = took !== null && usual !== null && took > usual * 1.25 && usual > 30_000;
  // A job that failed only because a job it waits on failed says so, instead of naming itself.
  const ownFailures = n.failed.map((j) => j.name.replace(`${n.label} / `, "").replace(`${n.label} `, "")).filter((name) => name !== n.label);
  const failedNames = ownFailures.length ? ownFailures : upstreamFailed;
  const sub =
    n.status === "pending"
      ? "not started"
      : n.failed.length
        ? ownFailures.length || !upstreamFailed.length
          ? failedNames.length
            ? `failed: ${failedNames.join(", ")}`
            : "failed here"
          : `failed because ${upstreamFailed.join(", ")} failed`
        : n.jobs.length > 1
          ? `${n.jobs.length} jobs`
          : usual
            ? `usually ${formatDuration(usual)}`
            : "";
  return (
    <div
      className={`node s-${n.status}${n.critical ? " critical" : ""}`}
      style={{ left: x, top: y, width: NODE_W, height: NODE_H }}
      onMouseMove={(e) => setHover({ type: "text", text: [n.label, ...n.jobs.map((j) => `${j.name}  ${j.outcome}`)].join("\n") }, e)}
      onMouseLeave={() => setHover(null)}
    >
      <div className="node-top">
        <NodeIcon status={n.status} />
        <Truncate text={n.label} className="node-name" />
        {took !== null && <span className={`node-time num${slow ? " tone-danger" : ""}`}>{formatDuration(took)}</span>}
      </div>
      <div className="node-sub">
        <Truncate text={sub} className={n.failed.length ? "tone-danger" : ""} />
        {slow && usual && <span className="num tone-danger">{(took! / usual).toFixed(1)}×</span>}
      </div>
      {took !== null && (
        <span className="node-bar">
          <span className="node-fill" style={{ width: `${(took / scaleMax) * 100}%` }} />
          {usual && <span className="node-usual" style={{ left: `${(usual / scaleMax) * 100}%` }} />}
        </span>
      )}
    </div>
  );
}

export function RunSheet({ pr, span, snap, now, onClose }: Props) {
  const flow = useMemo(() => buildFlow(span, snap.workflow, snap.jobMedians, now), [span, snap, now]);
  const pos = new Map(flow.nodes.map((n) => [n.id, { x: PAD + n.layer * (NODE_W + GAP_X), y: PAD + n.order * (NODE_H + GAP_Y) }]));
  const width = PAD * 2 + flow.layers * NODE_W + (flow.layers - 1) * GAP_X;
  const height = PAD * 2 + Math.max(...flow.nodes.map((n) => n.order + 1)) * (NODE_H + GAP_Y);
  const failedAncestors = (id: string): string[] => {
    const seen = new Set<string>();
    const stack = flow.edges.filter((e) => e.to === id).map((e) => e.from);
    while (stack.length) {
      const p = stack.pop()!;
      if (seen.has(p)) continue;
      seen.add(p);
      stack.push(...flow.edges.filter((e) => e.to === p).map((e) => e.from));
    }
    return flow.nodes.filter((x) => seen.has(x.id) && x.status === "failure").map((x) => x.label);
  };
  const wall = (span.end ? ms(span.end) : now) - ms(span.start);
  const hold = flow.holdingUp;
  return (
    <section className="sheet" aria-label="Run graph">
      <header className="sheet-head">
        <div className="sheet-title">
          <PrLink n={pr.number} className="sheet-pr" />
          <span className="sheet-name">{span.label}</span>
          <span className={`sheet-outcome o-${span.outcome}`}>{span.outcome === "running" ? "running" : span.outcome}</span>
        </div>
        <div className="sheet-facts num">
          <span>
            {formatClock(ms(span.start))}, {formatDuration(wall)} {span.end ? "wall clock" : "so far"}
          </span>
          <span>
            {flow.ran === flow.total ? `${flow.ran} jobs` : `${flow.ran} of ${flow.total} jobs so far`}
          </span>
          {hold && (
            <span>
              {span.end ? "slowest" : "waiting on"} <b>{hold.label}</b>
              {nodeDuration(hold, now) !== null && ` at ${formatDuration(nodeDuration(hold, now)!)}`}
            </span>
          )}
          <span className="sheet-key">
            <i className="key-critical" /> the chain that set the run's length
          </span>
        </div>
        <div className="sheet-actions">
          {span.url && (
            <a className="ctl link" href={span.url} target="_blank" rel="noreferrer">
              Open on GitHub <ArrowUpRight01Icon size={12} />
            </a>
          )}
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close run graph">
            <Cancel01Icon size={16} />
          </button>
        </div>
      </header>
      <div className="sheet-body">
        <div className="graph" style={{ width, height }}>
          <svg className="edges" width={width} height={height} aria-hidden="true">
            {flow.edges.map((e) => {
              const a = pos.get(e.from)!;
              const b = pos.get(e.to)!;
              const x1 = a.x + NODE_W;
              const y1 = a.y + NODE_H / 2;
              const x2 = b.x;
              const y2 = b.y + NODE_H / 2;
              const mid = (x1 + x2) / 2;
              return (
                <path
                  key={`${e.from}-${e.to}`}
                  className={e.critical ? "critical" : ""}
                  d={`M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`}
                />
              );
            })}
          </svg>
          {flow.nodes.map((n) => (
            <Node key={n.id} n={n} now={now} x={pos.get(n.id)!.x} y={pos.get(n.id)!.y} upstreamFailed={failedAncestors(n.id)} />
          ))}
        </div>
      </div>
    </section>
  );
}
