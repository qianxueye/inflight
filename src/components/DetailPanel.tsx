import { Button } from "@heroui/react";
import { ArrowUpRight01Icon, Cancel01Icon, Github01Icon, Layers01Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { Row } from "../lib/derive.ts";
import { failedLanes } from "../lib/derive.ts";
import { MEDIAN_OF, STAGE_INK } from "../lib/stage.ts";
import { formatClock, formatDuration, formatEta, ms } from "../lib/time.ts";
import { TOOL_NAME } from "../lib/tools.ts";
import type { Snapshot, Span } from "../model.ts";
import { PrStateIcon, StatusIcon, ToolIcon } from "./icons.tsx";
import { PrLink, Truncate } from "./Text.tsx";
import "./DetailPanel.css";

interface Props {
  row: Row;
  snap: Snapshot;
  now: number;
  onClose: () => void;
  onOpenRun: (pr: number, spanStart: string) => void;
}

function StageBar({ span, snap, now, longest }: { span: Span; snap: Snapshot; now: number; longest: number }) {
  const key = MEDIAN_OF[span.kind];
  const took = (span.end ? ms(span.end) : now) - ms(span.start);
  const usual = key ? snap.medians[key] * 1000 : null;
  const color = span.outcome === "failure" ? "var(--danger)" : STAGE_INK[span.kind];
  return (
    <span className="stage-bar">
      <span className="stage-fill" style={{ width: `${Math.max(2, (took / longest) * 100)}%`, background: color }} />
      {usual && <span className="stage-usual" style={{ left: `${Math.min(100, (usual / longest) * 100)}%` }} title={`usually ${formatDuration(usual)}`} />}
    </span>
  );
}

function versusUsual(span: Span, snap: Snapshot, now: number): string | null {
  const key = MEDIAN_OF[span.kind];
  if (!key || span.outcome === "cancelled" || span.outcome === "failure") return null;
  const diff = (span.end ? ms(span.end) : now) - ms(span.start) - snap.medians[key] * 1000;
  if (Math.abs(diff) < 60_000) return "as usual";
  return diff > 0 ? `${formatDuration(diff)} slower` : `${formatDuration(-diff)} faster`;
}

export function DetailPanel({ row, snap, now, onClose, onOpenRun }: Props) {
  const { pr, sessions, status, forecast, stack } = row;
  const path = pr.spans.filter((s) => s.kind !== "local");
  const longest = Math.max(...path.map((s) => (s.end ? ms(s.end) : now) - ms(s.start)), 1);
  const local = pr.markers.filter((m) => m.kind === "commit" || m.kind === "gate");
  const commits = local.filter((m) => m.kind === "commit").length;
  const hookTime = local.filter((m) => m.kind === "commit").reduce((a, m) => a + (m.durationMs ?? 0), 0);
  const conductor = sessions.find((s) => s.url);
  return (
    <aside className="panel" aria-label={`PR ${pr.number}`}>
      <header className="panel-head">
        <div className="panel-sticky">
        <div className="panel-meta">
          <PrStateIcon pr={pr} />
          <PrLink n={pr.number} className="panel-number" />
          <Truncate text={pr.branch} className="panel-branch" />
          <Button size="sm" variant="ghost" isIconOnly aria-label="Close" onPress={onClose}>
            <Cancel01Icon size={16} />
          </Button>
        </div>
        <h2>{pr.title}</h2>
        <div className={`callout tone-${status.tone}`}>
          <StatusIcon kind={status.kind} />
          <span className="callout-text">
            <span className="callout-main">
              {status.text}
              {status.fact && <span className="callout-fact"> · {status.fact}</span>}
            </span>
            {status.next && !status.fact?.includes(status.next) && <span className="callout-next">Next: {status.next}</span>}
          </span>
        </div>
        </div>
        <div className="panel-links">
          <a href={pr.url} target="_blank" rel="noreferrer">
            <Github01Icon size={15} /> GitHub <ArrowUpRight01Icon size={12} />
          </a>
          {conductor && (
            <a href={conductor.url}>
              <ToolIcon tool={conductor.tool} size={15} /> {TOOL_NAME[conductor.tool]} <ArrowUpRight01Icon size={12} />
            </a>
          )}
          <span className="diffstat num">
            <span className="tone-live">+{pr.additions}</span> <span className="tone-danger">-{pr.deletions}</span> · {pr.changedFiles} files
          </span>
        </div>
      </header>

      <section>
        <h3>Path to production</h3>
        <ol className="path">
          {[...forecast.segments].reverse().map((f) => (
            <li key={`f-${f.kind}`} className="forecast">
              <div className="path-item">
                <span className="path-dot hollow" style={{ borderColor: STAGE_INK[f.kind] }} />
                <span className="path-main">
                  <span className="path-line">
                    <span className="path-label muted">{f.kind === "verify" ? "Master build" : f.kind === "deploy" ? "Live" : f.kind === "queue" ? "Merges" : "Checks finish"}</span>
                    <span className="path-time num">{formatEta(f.end, now)}</span>
                  </span>
                </span>
              </div>
            </li>
          ))}
          {[...path].reverse().map((s) => {
            const lanes = failedLanes(s);
            const openable = Boolean(s.lanes?.length);
            const body = (
              <>
                <span className="path-dot" style={{ background: s.outcome === "failure" ? "var(--danger)" : STAGE_INK[s.kind] }} />
                <span className="path-main">
                  <span className="path-line">
                    <span className={`path-label${s.outcome === "cancelled" ? " muted" : ""}`}>{s.label}</span>
                    <span className="path-time num">
                      {formatClock(ms(s.start))} · {formatDuration((s.end ? ms(s.end) : now) - ms(s.start))}
                    </span>
                  </span>
                  <StageBar span={s} snap={snap} now={now} longest={longest} />
                  <span className="path-sub">
                    {s.outcome === "failure" && <span className="tone-danger">failed in {lanes.slice(0, 3).join(", ") || "the run"}</span>}
                    {s.outcome === "cancelled" && <span>replaced by a newer push</span>}
                    {s.outcome === "running" && <span>{s.kind === "ready" ? "checks passed, not in the queue yet" : "running now"}</span>}
                    {s.behindPr !== undefined && (
                      <span>
                        behind <PrLink n={s.behindPr} />
                      </span>
                    )}
                    {versusUsual(s, snap, now) && <span>{versusUsual(s, snap, now)}</span>}
                    {openable && <span className="path-open">view run graph</span>}
                  </span>
                </span>
              </>
            );
            return (
              <li key={`${s.kind}-${s.start}`}>
                {openable ? (
                  <button type="button" className="path-item" onClick={() => onOpenRun(pr.number, s.start)}>
                    {body}
                  </button>
                ) : (
                  <div className="path-item">{body}</div>
                )}
              </li>
            );
          })}
        </ol>
      </section>

      <section>
        <h3>Context</h3>
        <dl className="facts">
          {sessions.map((s) => (
            <div key={s.id} className="fact-row">
              <dt>Agent</dt>
              <dd>
                <span className="fact-agent">
                  <ToolIcon tool={s.tool} size={16} />
                  <Truncate text={s.title} />
                </span>
                <span className="pnl-fact-sub num">
                  {s.folder} · {s.model ?? "model unknown"} · {s.state === "running" ? "working now" : `last active ${formatClock(ms(s.end))}`}
                </span>
              </dd>
            </div>
          ))}
          {sessions.length === 0 && (
            <div className="fact-row">
              <dt>Agent</dt>
              <dd className="muted">none on this machine</dd>
            </div>
          )}
          {stack && (
            <div className="fact-row">
              <dt>Stack</dt>
              <dd>
                <Layers01Icon size={14} /> {stack.depth + 1} of {stack.size}
                {pr.stackParent !== null && (
                  <>
                    , on <PrLink n={pr.stackParent} />
                  </>
                )}
                {pr.stackChildren.map((c) => (
                  <span key={c}>
                    , under <PrLink n={c} />
                  </span>
                ))}
              </dd>
            </div>
          )}
          {pr.shippedBy && pr.shippedBy.withPrs.length > 0 && (
            <div className="fact-row">
              <dt>Deployed with</dt>
              <dd>
                {pr.shippedBy.withPrs.map((n, i) => (
                  <span key={n}>
                    {i > 0 && ", "}
                    <PrLink n={n} />
                  </span>
                ))}
              </dd>
            </div>
          )}
          {local.length > 0 && (
            <div className="fact-row">
              <dt>Local</dt>
              <dd>
                {commits} {commits === 1 ? "commit" : "commits"}, {formatDuration(hookTime)} in hooks
                <ul className="local-list">
                  {local.map((m) => (
                    <li key={`${m.kind}-${m.at}`} className={m.ok ? "" : "tone-danger"}>
                      <span>{m.label}</span>
                      <span className="num">
                        {formatClock(ms(m.at))} · {formatDuration(m.durationMs ?? 0)}
                      </span>
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          )}
        </dl>
      </section>
    </aside>
  );
}
