import type { ReactNode } from "react";
import { flowOf, type FlowNode } from "../lib/flow.ts";
import { t } from "../lib/i18n.ts";
import { formatDuration } from "../lib/time.ts";
import type { Snapshot, Span } from "../model.ts";

const PROGRESS_SHOWN = 6;
const DONE_SHOWN = 3;

/** One job group in a progress list: its name, and its time against its usual where that means something. */
function progressLine(node: FlowNode, right: string, tone?: string): ReactNode {
  return (
    <div key={node.id} className="tip-job">
      <span className={`tip-job-name${tone ? ` ${tone}` : ""}`}>{node.label}</span>
      <span className="num tip-job-time tip-dim">{right}</span>
    </div>
  );
}

const capped = (lines: ReactNode[], total: number): ReactNode[] =>
  total > lines.length ? [...lines, <div key="more" className="tip-more">{t("stats.more", { n: total - lines.length })}</div>] : lines;

/**
 * Where a run stands, group by group, the same in every tooltip that shows progress: what is running against its
 * usual time, what comes next, what failed, and the slowest of what is done.
 */
export function runProgressSections(span: Span, snap: Snapshot, now: number): Array<{ title: string; body: ReactNode }> {
  const flow = flowOf(span, snap, now);
  const by = (statuses: string[]) => {
    const wanted = new Set(statuses);
    return flow.nodes.filter((n) => wanted.has(n.status));
  };
  const usual = (n: FlowNode) => (n.usual !== null ? t("sheet.usually", { d: formatDuration(n.usual * 1000) }) : "");
  const running = by(["running"]).toSorted((a, b) => (a.start ?? now) - (b.start ?? now));
  const queued = by(["queued"]).toSorted((a, b) => (a.start ?? now) - (b.start ?? now));
  const next = by(["pending"]).toSorted((a, b) => a.layer - b.layer);
  const failed = by(["failure"]);
  const done = by(["success", "cancelled"]).toSorted((a, b) => (b.end ?? 0) - (b.start ?? 0) - ((a.end ?? 0) - (a.start ?? 0)));
  const sections: Array<{ title: string; body: ReactNode }> = [];
  if (failed.length)
    sections.push({ title: t("progress.failed", { n: failed.length }), body: failed.map((n) => progressLine(n, t("outcome.failure"), "tone-danger")) });
  if (running.length)
    sections.push({
      title: t("progress.running", { n: running.length }),
      body: capped(
        running.slice(0, PROGRESS_SHOWN).map((n) => {
          const took = now - (n.start ?? now);
          const slow = n.usual !== null && took > n.usual * 1000;
          return progressLine(n, `${formatDuration(took)}${n.usual !== null ? `${t("join.list")}${usual(n)}` : ""}`, slow ? "tone-attention" : undefined);
        }),
        running.length,
      ),
    });
  if (queued.length)
    sections.push({
      title: t("progress.queued", { n: queued.length }),
      body: capped(queued.slice(0, PROGRESS_SHOWN).map((n) => progressLine(n, t("status.queuedFor", { d: formatDuration(now - (n.start ?? now)) }), "tone-attention")), queued.length),
    });
  if (next.length)
    sections.push({
      title: t("progress.next", { n: next.length }),
      body: capped(next.slice(0, PROGRESS_SHOWN).map((n) => progressLine(n, usual(n))), next.length),
    });
  if (done.length)
    sections.push({
      title: t("progress.done", { n: done.length }),
      body: capped(
        done.slice(0, DONE_SHOWN).map((n) => progressLine(n, n.end && n.start ? formatDuration(n.end - n.start) : t("progress.doneOne"))),
        done.length,
      ),
    });
  return sections;
}
