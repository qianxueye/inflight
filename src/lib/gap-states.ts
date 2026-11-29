import type { Pr, Span } from "../model.ts";
import { HOLD_REASONS, type Status } from "./derive.ts";
import { t } from "./i18n.ts";
import { formatSpan, ms } from "./time.ts";

const GAP_MERGE_DISTANCE_MS = 90_000;

type GapState = { start: number; end: number; label: string; why: string };
type Neighbor = Pick<Span, "kind" | "outcome" | "handed"> | { kind: "codex" | "wait" };
type Gap = { start: number; end: number; prev?: Neighbor; next?: Neighbor };

function heldWait(pr: Pr, now: number): { start: number; labels: string[]; held: true } | null {
  const train = pr.train;
  const held = train?.state === "dropped" || (train?.state === "excluded" && HOLD_REASONS.has(train.reason));
  if (!held) return null;
  const onHead = pr.spans.filter((s) => s.end && (!s.sha || s.sha === pr.headSha));
  const lastEnd = onHead.length ? Math.max(...onHead.map((s) => ms(s.end!))) : 0;
  const start = Math.max(lastEnd, train.state === "dropped" ? ms(train.since) : 0) || ms(pr.markers.at(-1)?.at ?? pr.createdAt);
  if (start >= now) return null;
  const dur = formatSpan(now - start);
  const what = train.state === "dropped" ? t("status.held.dropped") : t("status.held.notQueued");
  return { start, labels: [`${what} · ${t("gap.waited", { d: dur })}`, t("gap.waited", { d: dur }), dur], held: true };
}

function queueWait(pr: Pr, now: number): { start: number; labels: string[]; held?: true } | null {
  // The merge train's queue: from when this head joined it, until a batch takes it.
  if (pr.train?.state === "queued") {
    const start = ms(pr.train.since);
    if (start >= now) return null;
    const dur = formatSpan(now - start);
    return { start, labels: [t("gap.nextBatch", { d: dur }), t("gap.queued", { d: dur }), dur] };
  }
  if (!pr.queue || pr.spans.some((s) => s.kind === "queue" && s.end === null)) return null;
  const joined = pr.markers.findLast((m) => m.kind === "enqueued");
  const lastRun = pr.spans.findLast((s) => s.kind === "queue" && s.end !== null);
  const start = Math.max(joined ? ms(joined.at) : 0, lastRun?.outcome === "success" && lastRun.end ? ms(lastRun.end) : 0);
  if (!start || start >= now) return null;
  const dur = formatSpan(now - start);
  const labels =
    pr.queue.state === "QUEUED"
      ? [t("gap.waitingSlot", { d: dur }), t("gap.waiting", { d: dur }), dur]
      : [t("gap.builtWaiting", { d: dur }), t("gap.waiting", { d: dur }), dur];
  return { start, labels };
}

export function railWait(pr: Pr, now: number) {
  return queueWait(pr, now) ?? heldWait(pr, now);
}

export function railEnd(pr: Pr, now: number): number {
  if (pr.state === "open") return now;
  return Math.max(ms(pr.mergedAt ?? pr.createdAt), ...pr.spans.map((span) => span.end ? ms(span.end) : now));
}

function describeGap({ prev, next }: Gap, unresolvedThreads: number): Pick<GapState, "label" | "why"> {
  if (!prev) return { label: t("gap.waitChecks"), why: t("gap.why.opened") };
  if (prev.kind === "checks" && prev.outcome === "failure") {
    return { label: t("gap.waitFix"), why: t("gap.why.checksFailed") };
  }
  if (prev.kind === "ready" || (prev.kind === "checks" && prev.outcome === "success")) {
    return unresolvedThreads > 0
      ? { label: t("gap.waitReview"), why: t("gap.why.reviewOpen", { n: unresolvedThreads }) }
      : { label: t("gap.waitMerge"), why: t("gap.why.checksPassed") };
  }
  if (prev.kind === "codex") {
    return next?.kind === "checks"
      ? { label: t("gap.waitChecks"), why: t("gap.why.codexThenChecks") }
      : { label: t("gap.waitPush"), why: t("gap.why.codexEnded") };
  }
  if (prev.kind === "queue" || ("handed" in prev && prev.handed)) {
    return { label: t("gap.waitRequeue"), why: t(prev.handed ? "gap.why.queueCancelled" : "gap.why.queueEnded") };
  }
  return { label: t("gap.waitNext"), why: t("gap.why.activityEnded") };
}

const LOCAL_TAIL: Record<string, () => Pick<GapState, "label" | "why">> = {
  committed: () => ({ label: t("gap.local.committed"), why: t("gap.local.committedWhy") }),
  none: () => ({ label: t("gap.local.none"), why: t("gap.local.noneWhy") }),
  failed: () => ({ label: t("gap.local.failed"), why: t("gap.local.failedWhy") }),
  ended: () => ({ label: t("gap.local.ended"), why: t("gap.local.endedWhy") }),
};

function localGaps(pr: Pr, now: number): GapState[] {
  const all = pr.local?.runs ?? [];
  const gaps: GapState[] = [];
  for (const [i, run] of all.entries()) {
    if (!run.end) continue;
    const next = all[i + 1];
    const start = ms(run.end!);
    const end = next ? ms(next.start) : now;
    if (end - start < GAP_MERGE_DISTANCE_MS) continue;
    const tail = next ? { label: t("gap.local.nextRound"), why: t("gap.why.codexEnded") } : LOCAL_TAIL[run.state]?.();
    if (tail) gaps.push({ start, end, ...tail });
  }
  return gaps;
}

export function gapStates(pr: Pr, now: number, status?: Pick<Status, "kind" | "text" | "fact">): GapState[] {
  if (pr.branchOnly) return localGaps(pr, now);
  const created = ms(pr.createdAt);
  const end = railEnd(pr, now);
  const wait = railWait(pr, now);
  const activity: Array<{ start: number; end: number; neighbor: Neighbor }> = [
    ...pr.spans.map((span) => ({ start: ms(span.start), end: span.end ? ms(span.end) : now, neighbor: span })),
    ...(pr.local?.runs ?? []).map((run) => ({ start: ms(run.start), end: run.end ? ms(run.end) : now, neighbor: { kind: "codex" } as const })),
  ];
  if (wait) activity.push({ start: wait.start, end: now, neighbor: { kind: "wait" } });
  activity.sort((a, b) => a.start - b.start);

  const gaps: Gap[] = [];
  // Brief activity can join neighboring gaps; its own pill still sits above the gap.
  function addGap(gap: Gap) {
    const last = gaps.at(-1);
    if (last && gap.start - last.end < GAP_MERGE_DISTANCE_MS) {
      last.end = gap.end;
      last.next = gap.next;
    } else {
      gaps.push(gap);
    }
  }

  let coveredUntil = created;
  let prev: Neighbor | undefined;
  for (const item of activity) {
    if (item.start >= end) break;
    if (item.end <= created || item.end <= item.start) continue;
    if (item.start > coveredUntil) addGap({ start: coveredUntil, end: item.start, prev, next: item.neighbor });
    if (item.end >= coveredUntil) {
      coveredUntil = item.end;
      prev = item.neighbor;
    }
  }
  if (coveredUntil < end) addGap({ start: coveredUntil, end, prev });

  return gaps.map((gap) => {
    const live = pr.state === "open" && gap.end === now;
    const { label, why } = describeGap(gap, live ? pr.unresolvedThreads : 0);
    if (live && status && (status.kind === "held" || status.kind === "threads" || status.kind === "failed" || status.kind === "ejected")) {
      return { start: gap.start, end: gap.end, label: status.text, why: status.fact ?? why };
    }
    return { start: gap.start, end: gap.end, label, why };
  });
}
