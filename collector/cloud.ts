// Claude Code sessions in Anthropic's cloud, as their hooks report them; they have no transcript on any machine we read.
import type { BranchKey, Session } from "../src/model.ts";
import { english, textRef } from "../src/lib/i18n.ts";
import { branchKey } from "../src/lib/pipeline.ts";
import type { LocalData } from "./assemble.ts";

/** A working session that has sent nothing for this long may have been paused or reclaimed. Plain configuration. */
export const CLOUD_LEASE_MS = 30 * 60_000;
/** Gaps longer than this split activity into bursts, as for transcripts. Plain configuration. */
const BURST_GAP_MS = 10 * 60_000;
/** Sessions held at once; a leaked key cannot grow the board past this. Plain configuration. */
const MAX_SESSIONS = 300;
export const CLOUD_BODY_MAX = 8 * 1024;

export const CLOUD_EVENTS = ["session-start", "prompt", "tool", "stop", "subagent-start", "subagent-stop", "session-end"] as const;
export type CloudEventName = (typeof CLOUD_EVENTS)[number];

export interface CloudEvent {
  event: CloudEventName;
  session: string;
  agent: string | null;
  agentType: string | null;
  repo: string;
  branch: string | null;
  model: string | null;
}

export interface CloudRecord {
  id: string;
  repo: string;
  branch: string | null;
  model: string | null;
  title: string | null;
  state: "running" | "idle" | "ended";
  start: string;
  last: string;
  activity: Array<[string, string]>;
  branchActivity: Record<BranchKey, Array<[string, string]>>;
}

const ID = /^[A-Za-z0-9_.-]{1,128}$/;
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const short = (v: unknown, max: number): string | null => (typeof v === "string" && v.length > 0 && v.length <= max && !/\p{Cc}/u.test(v) ? v : null);

/** An event from a hook's JSON body, or null when a field has the wrong shape or the repository's owner is not watched. */
export function parseCloudEvent(raw: unknown, watchedOwner: (owner: string) => boolean): CloudEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const e = raw as Record<string, unknown>;
  const event = CLOUD_EVENTS.find((n) => n === e.event);
  const session = typeof e.session === "string" && ID.test(e.session) ? e.session : null;
  const repo = typeof e.repo === "string" && REPO.test(e.repo) ? e.repo : null;
  const agent = e.agent === undefined || e.agent === null ? null : typeof e.agent === "string" && ID.test(e.agent) ? e.agent : undefined;
  if (!event || !session || !repo || agent === undefined || !watchedOwner(repo.split("/")[0])) return null;
  if ((event === "subagent-start" || event === "subagent-stop") && !agent) return null;
  return { event, session, agent, agentType: short(e.agentType, 80), repo, branch: short(e.branch, 200), model: short(e.model, 80) };
}

function touch(spans: Array<[string, string]>, at: string): Array<[string, string]> {
  const last = spans.at(-1);
  if (last && Date.parse(at) - Date.parse(last[1]) <= BURST_GAP_MS) return [...spans.slice(0, -1), [last[0], at]];
  return [...spans, [at, at]];
}

/** Folds one event into the held records; the time is the server's, never the sender's. */
export function applyCloudEvent(records: Map<string, CloudRecord>, e: CloudEvent, now: number): void {
  const at = new Date(now).toISOString();
  const id = e.agent ? `cloud:${e.session}/${e.agent}` : `cloud:${e.session}`;
  const held = records.get(id);
  if (!held && records.size >= MAX_SESSIONS) return;
  const branch = e.branch ?? held?.branch ?? null;
  const key = branch ? branchKey(e.repo, branch) : null;
  const working = e.event === "prompt" || e.event === "tool" || e.event === "subagent-start";
  const state = e.event === "session-end" || e.event === "subagent-stop" ? "ended" : working ? "running" : e.event === "stop" ? "idle" : held?.state ?? "idle";
  records.set(id, {
    id,
    repo: e.repo,
    branch,
    model: e.model ?? held?.model ?? null,
    title: e.agentType ?? held?.title ?? null,
    state,
    start: held?.start ?? at,
    last: at,
    activity: touch(held?.activity ?? [], at),
    branchActivity: key ? { ...held?.branchActivity, [key]: touch(held?.branchActivity[key] ?? [], at) } : held?.branchActivity ?? {},
  });
}

/** Records the board no longer shows: last heard before the window. */
export function pruneCloud(records: Map<string, CloudRecord>, sinceMs: number): void {
  for (const [id, r] of records) if (Date.parse(r.last) < sinceMs) records.delete(id);
}

export function cloudSession(r: CloudRecord, now: number): Session {
  const silent = now - Date.parse(r.last) > CLOUD_LEASE_MS;
  const state = r.state === "running" && silent ? "unknown" : r.state;
  const titleText = r.title ? null : textRef("snap.cloudSession");
  return {
    id: r.id,
    tool: "claude-code",
    title: r.title ?? english(titleText!),
    ...(titleText && { titleText }),
    folder: r.repo.split("/")[1],
    branch: r.branch ? branchKey(r.repo, r.branch) : null,
    state,
    model: r.model,
    start: r.start,
    end: state === "running" ? new Date(now).toISOString() : r.last,
    activity: r.activity,
    branchActivity: r.branchActivity,
    lastWords: null,
    recent: [],
    activity_state: state === "running" ? "tool" : state === "idle" ? "waiting" : null,
    costUsd: null,
    tokens: null,
    contextPct: null,
  };
}

/** The uploaded data with cloud sessions added; uploaded ids never start with `cloud:`, so neither side can alter the other. */
export function withCloud(local: LocalData, records: Map<string, CloudRecord>, now: number): LocalData {
  if (records.size === 0) return local;
  const sessions = [...records.values()].map((r) => cloudSession(r, now));
  const uploaded = local.sessions.filter((s) => !s.id.startsWith("cloud:"));
  return {
    ...local,
    sessions: [...uploaded, ...sessions],
    branchesBySession: { ...local.branchesBySession, ...Object.fromEntries(sessions.map((s) => [s.id, Object.keys(s.branchActivity) as BranchKey[]])) },
  };
}
