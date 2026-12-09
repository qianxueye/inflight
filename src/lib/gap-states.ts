import type { CodexRunState, Pr, Published, Session, Span, Tool } from "../model.ts";
import { type CommitPlace, publishedTail } from "./local-work.ts";
import { HOLD_REASONS, type Status } from "./derive.ts";
import { t } from "./i18n.ts";
import { agentName, toolName } from "./tools.ts";
import { formatSpan, ms } from "./time.ts";

const GAP_MERGE_DISTANCE_MS = 90_000;

type GapState = { start: number; end: number; label: string; why: string; kind?: CommitPlace | "checks" | "queue" | "agent"; tool?: Tool; session?: Session };
type Neighbor = Pick<Span, "kind" | "outcome" | "handed"> | { kind: "wait" };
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

/** A gap with a kind waits on automation (checks starting, the train taking it back); one without waits on a person or agent. */
function describeGap({ prev }: Gap, unresolvedThreads: number): Pick<GapState, "label" | "why" | "kind"> {
  if (!prev) return { label: t("gap.waitChecks"), why: t("gap.why.opened"), kind: "checks" };
  if (prev.kind === "checks" && prev.outcome === "failure") {
    return { label: t("gap.waitFix"), why: t("gap.why.checksFailed") };
  }
  if (prev.kind === "ready" || (prev.kind === "checks" && prev.outcome === "success")) {
    return unresolvedThreads > 0
      ? { label: t("gap.waitReview"), why: t("gap.why.reviewOpen", { n: unresolvedThreads }) }
      : { label: t("gap.waitMerge"), why: t("gap.why.checksPassed") };
  }
  if (prev.kind === "queue" || ("handed" in prev && prev.handed)) {
    return { label: t("gap.waitRequeue"), why: t(prev.handed ? "gap.why.queueCancelled" : "gap.why.queueEnded"), kind: "queue" };
  }
  return { label: t("gap.waitNext"), why: t("gap.why.activityEnded") };
}

/** What the rail shows after a branch's last finished round, for every state a last round can end in. */
type Tail = Pick<GapState, "label" | "why" | "kind">;
/** `name` is the agent that ran the round; `by` is who the newest commit names, when it names anyone. */
const LOCAL_TAIL: Record<Exclude<CodexRunState, "running" | "superseded">, (p: { name: string; by: string | null; published?: Published | null }) => Tail> = {
  awaiting: ({ name }) => ({ label: t("gap.local.awaiting"), why: t("gap.local.awaitingWhy", { name }) }),
  committed: ({ by, published }) =>
    publishedTail(published) ?? { label: t("gap.local.committed", { by }), why: t("gap.local.committedWhy", { by }), kind: "committed" },
  none: ({ name }) => ({ label: t("gap.local.none"), why: t("gap.local.noneWhy", { name }) }),
  failed: ({ name }) => ({ label: t("gap.local.failed"), why: t("gap.local.failedWhy", { name }) }),
  stopped: ({ name }) => ({ label: t("gap.local.stopped"), why: t("gap.local.stoppedWhy", { name }) }),
  ended: () => ({ label: t("gap.local.ended"), why: t("gap.local.endedWhy") }),
  unknown: () => ({ label: t("gap.local.unknown"), why: t("gap.local.unknownWhy") }),
  gone: () => ({ label: t("gap.local.gone"), why: t("gap.local.goneWhy") }),
  "output-not-in-worktree": ({ name }) => ({ label: t("gap.local.noOutput"), why: t("gap.local.noOutputWhy", { name }) }),
};

type Burst = { start: number; end: number; tool: Tool; session: Session };

/**
 * Agent activity on the branch, overlaps joined; a joined stretch keeps the session that started it.
 * A session still running on the branch works up to now, as a running Codex round does.
 */
function agentBursts(sessions: Session[], branch: string, now: number): Burst[] {
  const all = sessions
    .flatMap((s) => (s.branchActivity[branch] ?? []).map(([a, b], i, list) => ({
      start: ms(a),
      // Its latest stretch here: the lines since may name no path, such as a long command's output.
      end: s.state === "running" && s.branch === branch && i === list.length - 1 ? now : Math.min(ms(b), now),
      tool: s.tool,
      session: s,
    })))
    .sort((a, b) => a.start - b.start);
  const joined: Burst[] = [];
  for (const b of all) {
    const last = joined.at(-1);
    if (last && b.start <= last.end) last.end = Math.max(last.end, b.end);
    else joined.push({ ...b });
  }
  return joined;
}

/** A wait on the rail, less the stretches an agent was working on the branch: those read as that agent's work. */
function lessAgentWork(start: number, end: number, waiting: Pick<GapState, "label" | "why" | "kind">, bursts: Burst[]): GapState[] {
  const out: GapState[] = [];
  const push = (gap: GapState) => gap.end - gap.start >= GAP_MERGE_DISTANCE_MS && out.push(gap);
  let cursor = start;
  for (const b of bursts) {
    if (b.end <= cursor || b.start >= end) continue;
    const from = Math.max(b.start, cursor);
    const to = Math.min(b.end, end);
    push({ start: cursor, end: from, ...waiting });
    push({ start: from, end: to, label: t("gap.local.agentWorked", { name: agentName(b.tool, b.session.model) }), why: t("gap.why.agentWorked"), kind: "agent", tool: b.tool, session: b.session });
    cursor = to;
  }
  push({ start: cursor, end, ...waiting });
  return out;
}

function localGaps(pr: Pr, now: number, sessions: Session[]): GapState[] {
  const all = pr.local?.runs ?? [];
  const bursts = agentBursts(sessions, pr.branchKey, now);
  const gaps: GapState[] = [];
  // No Codex round: the card is its agents' work and the waits between, from the first of it to now.
  if (!all.length && bursts.length) {
    return lessAgentWork(bursts[0].start, now, { label: t("gap.waitNext"), why: t("gap.why.activityEnded") }, bursts);
  }
  const by = pr.local?.lastCommitBy ?? null;
  for (const [i, run] of all.entries()) {
    if (!run.end) continue;
    // Local rounds are Codex dispatcher runs; pi drives the ones on other providers' models.
    const name = toolName("codex", run.model);
    const next = all[i + 1];
    const start = ms(run.end!);
    const end = next ? ms(next.start) : now;
    if (end - start < GAP_MERGE_DISTANCE_MS) continue;
    if (next) {
      gaps.push(...lessAgentWork(start, end, { label: t("gap.local.nextRound"), why: t("gap.why.roundEnded", { name }) }, bursts));
      continue;
    }
    if (run.state === "running" || run.state === "superseded") continue;
    // Committed after the round ended: until that commit its changes were still waiting to be collected.
    const commitAt = pr.local?.lastCommitAt ? ms(pr.local.lastCommitAt) : null;
    const split = run.state === "committed" && commitAt !== null && commitAt > start && commitAt < end ? commitAt : null;
    if (split !== null) gaps.push(...lessAgentWork(start, split, LOCAL_TAIL.awaiting({ name, by }), bursts));
    gaps.push(...lessAgentWork(split ?? start, end, LOCAL_TAIL[run.state]({ name, by, published: pr.local?.published }), bursts));
  }
  return gaps;
}

export function gapStates(pr: Pr, now: number, status?: Pick<Status, "kind" | "text" | "fact">, sessions: Session[] = []): GapState[] {
  if (pr.branchOnly) return localGaps(pr, now, sessions);
  const created = ms(pr.createdAt);
  const end = railEnd(pr, now);
  const wait = railWait(pr, now);
  const activity: Array<{ start: number; end: number; neighbor: Neighbor }> = [
    ...pr.spans.map((span) => ({ start: ms(span.start), end: span.end ? ms(span.end) : now, neighbor: span })),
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

  // An agent working on the branch now reads as its own pill at the end of the rail, as on a branch row.
  const working = pr.state === "open" ? agentBursts(sessions, pr.branchKey, now).findLast((b) => b.end >= now) : undefined;
  return gaps.flatMap((gap): GapState[] => {
    const live = pr.state === "open" && gap.end === now;
    const { label, why, kind } = describeGap(gap, live ? pr.unresolvedThreads : 0);
    const waiting: GapState = live && status && (status.kind === "held" || status.kind === "threads" || status.kind === "failed" || status.kind === "ejected")
      ? { start: gap.start, end: gap.end, label: status.text, why: status.fact ?? why }
      : kind ? { start: gap.start, end: gap.end, label, why, kind } : { start: gap.start, end: gap.end, label, why };
    if (!live || !working || working.start >= gap.end) return [waiting];
    const from = Math.max(gap.start, working.start);
    const agent: GapState = {
      start: from, end: gap.end, label: t("gap.local.agentWorked", { name: agentName(working.tool, working.session.model) }),
      why: t("gap.why.agentWorked"), kind: "agent", tool: working.tool, session: working.session,
    };
    return from - gap.start >= GAP_MERGE_DISTANCE_MS ? [{ ...waiting, end: from }, agent] : [agent];
  });
}
