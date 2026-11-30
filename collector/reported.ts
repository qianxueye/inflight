// Runs that dispatch scripts report when they start and end, shown before the next Codex status read has them.
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, watch } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CodexRun } from "./codex.ts";

/** One JSON file per event, written to a temp name and renamed in; the README's "Run reports" has the format. */
export const EVENTS_DIR = process.env.INFLIGHT_EVENTS_DIR ?? join(homedir(), ".cache/inflight/events");
/** A report no status read confirms within this long is dropped, and the poll's view stands. Plain configuration. */
export const REPORT_GRACE_MS = 10 * 60_000;
/** Reports held at once; a runaway reporter cannot grow the upload past this. Plain configuration. */
const MAX_REPORTS = 200;
const TEXT_MAX = 400;

export interface RunReport {
  kind: "start" | "end";
  at: number;
  run: CodexRun;
}

const reports = new Map<string, RunReport>();
const keyOf = (r: { repo: string; task: string }) => `${r.repo}\n${r.task}`;

const text = (v: unknown): string | null => (typeof v === "string" && v.length <= TEXT_MAX ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** A report from an event file's JSON, or null when any field has the wrong type. */
export function parseReport(raw: unknown): RunReport | null {
  if (!raw || typeof raw !== "object") return null;
  const e = raw as Record<string, unknown>;
  const r = e.run as Record<string, unknown> | undefined;
  const at = Date.parse(text(e.at) ?? "");
  if ((e.kind !== "start" && e.kind !== "end") || !Number.isFinite(at) || !r || typeof r !== "object") return null;
  const repo = text(r.repo);
  const task = text(r.task);
  const state = text(r.state);
  const started = text(r.started);
  if (!repo || !task || !state || !started || !Number.isFinite(Date.parse(started))) return null;
  const run: CodexRun = {
    repo, task, state, started,
    host: text(r.host), pid: num(r.pid), base: text(r.base), branch: text(r.branch), wt: text(r.wt),
    elapsed_s: num(r.elapsed_s), changed_files: num(r.changed_files), model: text(r.model), effort: text(r.effort),
    remote_dir: text(r.remote_dir), updated: text(r.updated), reported: true,
    ...(r.host ? { host_state: "ok", host_fresh: true } : {}),
  };
  return { kind: e.kind, at, run };
}

/** Folds one report in: a later report replaces an earlier one, and an end is never undone by its own start. */
export function addReport(report: RunReport): void {
  const key = keyOf(report.run);
  const held = reports.get(key);
  if (held && (held.at > report.at || (held.kind === "end" && report.kind === "start"))) return;
  if (!held && reports.size >= MAX_REPORTS) return;
  reports.set(key, report);
}

/** Reads and removes every event file; a file that does not parse is removed too, so it is not read again. */
export function takeReports(dir = EVENTS_DIR): void {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".json"));
  } catch {
    return;
  }
  for (const name of names.sort()) {
    const path = join(dir, name);
    try {
      const report = parseReport(JSON.parse(readFileSync(path, "utf8")));
      if (report) addReport(report);
    } catch {
      // Unreadable or not JSON: dropped below like a malformed report.
    }
    try {
      unlinkSync(path);
    } catch {
      // Another reader took it.
    }
  }
}

/**
 * The polled runs with reports laid over them. A report gives way once a status read taken after it shows the
 * run in the same or a later state, or once it is older than the grace period.
 */
export function withReports(polled: CodexRun[], readAt: number, now: number): CodexRun[] {
  const byKey = new Map(polled.map((r) => [keyOf(r), r]));
  for (const [key, report] of reports) {
    const seen = byKey.get(key);
    const live = seen && seen.state === "running" && (!seen.host || seen.host_fresh === true);
    const finished = seen && seen.state !== "running" && seen.state !== "setup";
    const confirmed = seen && readAt >= report.at && (report.kind === "start" ? live || finished : finished);
    if (confirmed || now - report.at > REPORT_GRACE_MS) {
      reports.delete(key);
      continue;
    }
    // A report leaves out what the dispatcher does not know yet; the poll's values stand for those.
    const known = Object.fromEntries(Object.entries(report.run).filter(([, v]) => v !== null)) as Partial<CodexRun>;
    byKey.set(key, { ...report.run, ...seen, ...known });
  }
  return [...byKey.values()];
}

export function clearReports(): void {
  reports.clear();
}

/** Calls `wake` when an event file lands, so the uploader runs at once rather than at its next tick. */
export function watchReports(wake: () => void, dir = EVENTS_DIR): void {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Removing a file it has read also fires the watcher; only a file still there is news.
    watch(dir, (_event, name) => {
      if (name?.endsWith(".json") && existsSync(join(dir, name))) wake();
    }).on("error", () => {});
  } catch {
    // Without a watcher the files are still read on every tick.
  }
}
