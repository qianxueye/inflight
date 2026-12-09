// The event spool: every dispatcher appends one JSON line when work starts, ends or changes hands; the collector reads it.
import { closeSync, existsSync, mkdirSync, openSync, readSync, statSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isPiModel } from "../src/lib/agents.ts";

export const SPOOL_FILE = process.env.INFLIGHT_SPOOL ?? join(homedir(), ".local/state/inflight/events.jsonl");
/** A started task that no scan and no end event confirms after this long is reported lost. Plain configuration. */
export const LOST_GRACE_MS = 10 * 60_000;
/** One line is at most this long, so a single append stays atomic. */
const LINE_MAX = 4000;
const TEXT_MAX = 200;

/** The text a dispatcher puts in the title of a stop event for a refused launch. */
const REFUSED = "launch refused";

export const EVENTS = ["start", "finish", "handoff", "collect", "stop"] as const;
export const KINDS = ["codex", "llm", "claude-session", "subagent", "workflow"] as const;
export type SpoolEventName = (typeof EVENTS)[number];
export type SpoolKind = (typeof KINDS)[number];

export interface SpoolEvent {
  at: string;
  event: SpoolEventName;
  kind: SpoolKind;
  id: string;
  parent: string | null;
  host: string | null;
  model: string | null;
  effort: string | null;
  title: string | null;
  pr: number | null;
  branch: string | null;
}

const text = (v: unknown): string | null => (typeof v === "string" && v ? v.replace(/\s+/g, " ").slice(0, TEXT_MAX) : null);

/** An event from one spool line, or null when it is not a well-formed event. */
export function parseSpoolLine(line: string): SpoolEvent | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const e = raw as Record<string, unknown>;
  const id = text(e.id);
  const at = text(e.at);
  if (!id || !at || !Number.isFinite(Date.parse(at))) return null;
  if (!EVENTS.includes(e.event as SpoolEventName) || !KINDS.includes(e.kind as SpoolKind)) return null;
  return {
    at, event: e.event as SpoolEventName, kind: e.kind as SpoolKind, id,
    parent: text(e.parent), host: text(e.host), model: text(e.model), effort: text(e.effort), title: text(e.title),
    pr: typeof e.pr === "number" && Number.isInteger(e.pr) ? e.pr : null, branch: text(e.branch),
  };
}

/** Appends one event with a single O_APPEND write, so concurrent writers never interleave. */
export function appendEvent(event: Partial<SpoolEvent> & Pick<SpoolEvent, "event" | "kind" | "id">, file = SPOOL_FILE): void {
  const line = `${JSON.stringify({ at: new Date().toISOString(), parent: null, host: null, model: null, effort: null, title: null, pr: null, branch: null, ...event })}\n`;
  if (Buffer.byteLength(line) > LINE_MAX) throw new Error("spool event too long");
  mkdirSync(dirname(file), { recursive: true });
  const fd = openSync(file, "a", 0o600);
  try {
    writeSync(fd, line);
  } finally {
    closeSync(fd);
  }
}

export interface Task {
  id: string;
  kind: SpoolKind;
  parent: string | null;
  host: string | null;
  model: string | null;
  effort: string | null;
  title: string | null;
  pr: number | null;
  branch: string | null;
  startedAt: string | null;
  endedAt: string | null;
  /** The last event seen for the task. */
  last: SpoolEventName;
  /** How it ended: a finish says nothing of the exit status, a stop is on purpose, a refused launch never ran. */
  outcome: "open" | "finished" | "stopped" | "refused";
  owner: string | null;
}

/** Reads the spool's new complete lines on each call, folding them into tasks by id. */
export class SpoolReader {
  tasks = new Map<string, Task>();
  private offset = 0;
  private rest = "";
  private file: string;
  constructor(file = SPOOL_FILE) {
    this.file = file;
  }

  read(): void {
    if (!existsSync(this.file)) return;
    const size = statSync(this.file).size;
    if (size < this.offset) {
      this.offset = 0;
      this.rest = "";
      this.tasks.clear();
    }
    if (size === this.offset) return;
    const fd = openSync(this.file, "r");
    try {
      const buf = Buffer.alloc(size - this.offset);
      const n = readSync(fd, buf, 0, buf.length, this.offset);
      this.offset += n;
      const lines = (this.rest + buf.subarray(0, n).toString("utf8")).split("\n");
      this.rest = lines.pop() ?? "";
      for (const line of lines) {
        const ev = parseSpoolLine(line);
        if (ev) this.fold(ev);
      }
    } finally {
      closeSync(fd);
    }
  }

  private fold(ev: SpoolEvent): void {
    const key = `${ev.kind}\0${ev.id}`;
    const t = this.tasks.get(key) ?? { id: ev.id, kind: ev.kind, parent: null, host: null, model: null, effort: null, title: null, pr: null, branch: null, startedAt: null, endedAt: null, last: ev.event, outcome: "open", owner: null };
    for (const f of ["parent", "host", "model", "effort", "title", "pr", "branch"] as const) if (ev[f] !== null) (t[f] as unknown) = ev[f];
    if (ev.event === "start") t.startedAt ??= ev.at;
    if (ev.event === "finish" || ev.event === "stop") t.endedAt = ev.at;
    if (ev.event === "finish") t.outcome = "finished";
    if (ev.event === "stop") t.outcome = ev.title?.includes(REFUSED) ? "refused" : "stopped";
    if (ev.event === "handoff") t.owner = ev.parent;
    t.last = ev.event;
    this.tasks.set(key, t);
  }
}

/** The PR named by the newest task that names both a branch and a PR, by branch: a fold round names the PR it is for. */
export function prsByBranch(tasks: Iterable<Task>): Map<string, number> {
  const newest = new Map<string, { at: string; pr: number }>();
  for (const t of tasks) {
    const at = t.startedAt ?? t.endedAt ?? "";
    if (!t.branch || t.pr === null) continue;
    const prior = newest.get(t.branch);
    if (!prior || at > prior.at) newest.set(t.branch, { at, pr: t.pr });
  }
  return new Map([...newest].map(([branch, { pr }]) => [branch, pr]));
}

export interface WorkRow extends Task {
  /** "unregistered" a scan saw with no start event; "lost" a start nothing confirms after the grace period. */
  flag: "unregistered" | "lost" | null;
  seenByScan: boolean;
}

/** Kinds the passive scans can see; the others are never called lost, because a scan could not confirm them. */
const SCANNED: SpoolKind[] = ["codex", "llm", "claude-session", "subagent"];

/**
 * The kind and id a scanned session is registered under: a Codex dispatcher run that pi drives is `llm`; a subagent
 * transcript is `<session>/agent-<id>`, and its start event names `<id>`.
 */
export function scanIdentity(tool: string, id: string, model?: string | null): { kind: SpoolKind; id: string } | null {
  if (tool === "codex") return { kind: isPiModel(model) ? "llm" : "codex", id };
  if (tool !== "claude-code") return null;
  const sub = /\/agent-([^/]+)$/.exec(id);
  return sub ? { kind: "subagent", id: sub[1] } : { kind: "claude-session", id };
}

export interface Scanned {
  kind: SpoolKind;
  /** ISO time the scan says the work began. */
  start: string;
}

/**
 * Registered tasks joined with what the scans saw, by id; scanned work without a start event is added when it began
 * after `since`, the time emitters went live, so work from before any emitter existed is not called unregistered.
 */
export function joinWork(tasks: Iterable<Task>, scans: Map<string, Scanned>, now: number, since: number | null): WorkRow[] {
  const rows: WorkRow[] = [];
  const registered = new Set<string>();
  for (const t of tasks) {
    registered.add(`${t.kind}\0${t.id}`);
    const seen = scans.get(t.id)?.kind === t.kind;
    const open = t.endedAt === null;
    const lost = open && !seen && SCANNED.includes(t.kind) && t.startedAt !== null && now - Date.parse(t.startedAt) > LOST_GRACE_MS;
    rows.push({ ...t, flag: lost ? "lost" : null, seenByScan: seen });
  }
  for (const [id, { kind, start }] of scans) {
    if (registered.has(`${kind}\0${id}`) || since === null || Date.parse(start) < since) continue;
    rows.push({ id, kind, parent: null, host: null, model: null, effort: null, title: null, pr: null, branch: null, startedAt: start, endedAt: null, last: "start", outcome: "open", owner: null, flag: "unregistered", seenByScan: true });
  }
  return rows;
}
