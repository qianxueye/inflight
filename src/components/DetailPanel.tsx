import { ArrowUpRight01Icon, Cancel01Icon, Github01Icon } from "@theexperiencecompany/gaia-icons/stroke-rounded";
import type { Snapshot, Span } from "../model.ts";
import type { Row } from "../lib/derive.ts";
import { MEDIAN_OF, STAGE_INK } from "../lib/stage.ts";
import { TOOL_NAME } from "../lib/tools.ts";
import { PrStateIcon, StatusIcon, ToolIcon } from "./icons.tsx";
import { formatClock, formatDuration, ms } from "../lib/time.ts";
import "./DetailPanel.css";

interface Props {
  row: Row;
  snap: Snapshot;
  now: number;
  onClose: () => void;
  onJump: (pr: number) => void;
}

function vsUsual(span: Span, snap: Snapshot, now: number): string | null {
  const key = MEDIAN_OF[span.kind];
  if (!key) return null;
  const took = (span.end ? ms(span.end) : now) - ms(span.start);
  const usual = snap.medians[key] * 1000;
  const diff = took - usual;
  if (Math.abs(diff) < 60_000) return "usual";
  return diff > 0 ? `${formatDuration(diff)} slower than usual` : `${formatDuration(-diff)} faster than usual`;
}

function PrLink({ n, onJump }: { n: number; onJump: (pr: number) => void }) {
  return (
    <button type="button" className="pr-link mono" onClick={() => onJump(n)}>
      #{n}
    </button>
  );
}

export function DetailPanel({ row, snap, now, onClose, onJump }: Props) {
  const { pr, sessions, status, forecast } = row;
  const path = pr.spans.filter((s) => s.kind !== "local");
  const local = pr.markers.filter((m) => m.kind === "commit" || m.kind === "gate");
  const commits = local.filter((m) => m.kind === "commit").length;
  const hookTime = local.filter((m) => m.kind === "commit").reduce((a, m) => a + (m.durationMs ?? 0), 0);
  return (
    <aside className="panel">
      <header className="panel-head">
        <div className="panel-meta">
          <PrStateIcon pr={pr} />
          <span className="num">#{pr.number}</span>
          <span className="mono branch">{pr.branch}</span>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <Cancel01Icon size={16} strokeWidth={2} />
          </button>
        </div>
        <h2>{pr.title}</h2>
        <div className={`panel-status tone-${status.tone}`}>
          <StatusIcon kind={status.kind} />
          <span>{status.text}</span>
          {status.detail && <span className="panel-detail">· {status.detail}</span>}
        </div>
        <div className="panel-links">
          <a href={pr.url} target="_blank" rel="noreferrer">
            <Github01Icon size={15} strokeWidth={1.9} /> GitHub <ArrowUpRight01Icon size={13} strokeWidth={2} />
          </a>
          {sessions
            .filter((s) => s.url)
            .slice(0, 1)
            .map((s) => (
              <a key={s.id} href={s.url}>
                <ToolIcon tool={s.tool} /> Open in {TOOL_NAME[s.tool]} <ArrowUpRight01Icon size={13} strokeWidth={2} />
              </a>
            ))}
          <span className="diffstat num">
            <span className="tone-live">+{pr.additions}</span> <span className="tone-danger">-{pr.deletions}</span> ·{" "}
            {pr.changedFiles} files
          </span>
        </div>
      </header>

      <section>
        <h3>Path to production</h3>
        <ol className="path">
          {path.map((s) => {
            const end = s.end ? ms(s.end) : now;
            const failedLanes = (s.lanes ?? []).filter((l) => l.outcome === "failure").map((l) => l.name);
            const note = vsUsual(s, snap, now);
            return (
              <li key={`${s.kind}-${s.start}`} className={`o-${s.outcome}`}>
                <span className="path-dot" style={{ background: s.outcome === "failure" ? "var(--danger)" : STAGE_INK[s.kind] }} />
                <div className="path-main">
                  <div className="path-line">
                    {s.url ? (
                      <a href={s.url} target="_blank" rel="noreferrer">
                        {s.label}
                      </a>
                    ) : (
                      <span>{s.label}</span>
                    )}
                    <span className="num path-time">
                      {formatClock(ms(s.start))} · {formatDuration(end - ms(s.start))}
                    </span>
                  </div>
                  <div className="path-sub">
                    {s.outcome === "failure" && failedLanes.length > 0 && (
                      <span className="tone-danger">failed in {failedLanes.slice(0, 3).join(", ")}</span>
                    )}
                    {s.outcome === "cancelled" && <span>cancelled by a newer push</span>}
                    {s.outcome === "running" && <span>{s.kind === "ready" ? "waiting for you to queue it" : "running now"}</span>}
                    {s.behindPr !== undefined && (
                      <span>
                        behind <PrLink n={s.behindPr} onJump={onJump} /> in the queue
                      </span>
                    )}
                    {note && s.outcome !== "cancelled" && <span>{note}</span>}
                  </div>
                </div>
              </li>
            );
          })}
          {forecast.segments.map((f) => (
            <li key={`f-${f.kind}`} className="forecast">
              <span className="path-dot hollow" style={{ borderColor: STAGE_INK[f.kind] }} />
              <div className="path-main">
                <div className="path-line">
                  <span>{f.kind === "verify" ? "Master build" : f.kind === "deploy" ? "Deploy" : "Finishes"}</span>
                  <span className="num path-time">~{formatClock(f.end)}</span>
                </div>
              </div>
            </li>
          ))}
        </ol>
        {pr.shippedBy && pr.shippedBy.withPrs.length > 0 && (
          <p className="panel-note">
            Shipped in one deploy with{" "}
            {pr.shippedBy.withPrs.map((n, i) => (
              <span key={n}>
                {i > 0 && ", "}
                <PrLink n={n} onJump={onJump} />
              </span>
            ))}
            .
          </p>
        )}
        {(pr.stackParent !== null || pr.stackChildren.length > 0) && (
          <p className="panel-note">
            Stack:{" "}
            {pr.stackParent !== null && (
              <>
                on top of <PrLink n={pr.stackParent} onJump={onJump} />
              </>
            )}
            {pr.stackParent !== null && pr.stackChildren.length > 0 && ", "}
            {pr.stackChildren.length > 0 && (
              <>
                under{" "}
                {pr.stackChildren.map((n) => (
                  <PrLink key={n} n={n} onJump={onJump} />
                ))}
              </>
            )}
          </p>
        )}
      </section>

      <section>
        <h3>Agents</h3>
        {sessions.length === 0 && <p className="panel-empty">No local session worked on this branch in the window.</p>}
        {sessions.map((s) => {
          const active = (s.branchActivity[pr.branch] ?? []).reduce((a, [b, e]) => a + ms(e) - ms(b), 0);
          return (
            <div key={s.id} className="panel-agent">
              <div className="panel-agent-line">
                <ToolIcon tool={s.tool} size={16} />
                <span className="panel-agent-title">{s.title}</span>
              </div>
              <div className="panel-agent-sub num">
                {TOOL_NAME[s.tool]} · {s.folder} · on {s.branch ?? "no branch"}
                {s.model && ` · ${s.model}`}
                <br />
                {s.state === "running" ? "working now" : `last active ${formatClock(ms(s.end))}`} · {formatDuration(active)} active on this PR
              </div>
            </div>
          );
        })}
      </section>

      {local.length > 0 && (
        <section>
          <h3>
            On the agent's machine
            <span className="h3-aside num">
              {commits} {commits === 1 ? "commit" : "commits"} · {formatDuration(hookTime)} in hooks
            </span>
          </h3>
          <ul className="local-list">
            {local.map((m) => (
              <li key={`${m.kind}-${m.at}`}>
                <span className={m.ok ? "" : "tone-danger"}>{m.label}</span>
                <span className="num">
                  {formatClock(ms(m.at))} · {formatDuration(m.durationMs ?? 0)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}
