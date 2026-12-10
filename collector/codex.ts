import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { CodexRunState, Session } from "../src/model.ts";
import { english, textRef } from "../src/lib/i18n.ts";
import { TRAIN_REPO, branchKey } from "../src/lib/pipeline.ts";
import type { RepoMap } from "./local.ts";
import { logNormalEta } from "./eta.ts";
import { takeReports, withReports } from "./reported.ts";

const run = promisify(execFile);
/** Codex runs on this Mac and on the build nodes, as the dispatcher's own read-only status reports them. */
const CODEX_LOCAL = join(homedir(), ".claude/tools/codex-local.py");
/** The dispatcher's name for the train repository, for runs whose worktree is on another machine and resolves to nothing here. */
const TRAIN_TASK_KEY = process.env.INFLIGHT_TRAIN_TASK_KEY ?? TRAIN_REPO.split("/").at(-1);
const READ_EVERY_MS = 60_000;
const TIMEOUT_MS = 45_000;
const ETA_WINDOW_MS = 7 * 24 * 60 * 60_000;

export interface CodexRun {
  repo: string;
  task: string;
  state: string;
  host: string | null;
  host_state?: string;
  host_fresh?: boolean;
  /** The run's folder on its node. */
  remote_dir?: string | null;
  pid: number | null;
  base: string | null;
  branch: string | null;
  wt: string | null;
  started: string;
  elapsed_s: number | null;
  changed_files: number | null;
  updated?: string | null;
  model: string | null;
  effort: string | null;
  last_kind?: string | null;
  last_agent_message?: string | null;
  /** The run's last items, oldest first; absent from an older dispatcher. */
  recent?: Array<{ kind: "agent" | "command"; text: string; at?: string }>;
  /** Set on a run its dispatcher reported, until a status read confirms it. */
  reported?: boolean;
}

export interface CodexRunView {
  run: CodexRun;
  worktree: string | null;
  state: CodexRunState;
  end: number;
  etaSeconds?: number;
  /** For a stopped run: the task of the later run that took its place. */
  supersededBy?: string;
}

let runs: CodexRun[] | null = null;
let readAt = 0;
/** When the status the last read returned was generated; a report after it is newer than anything in `runs`. */
let generatedAt = 0;
let error: string | null = null;
let reading: Promise<void> | null = null;

function refresh(): void {
  if (reading || Date.now() - readAt < READ_EVERY_MS) return;
  const readStarted = Date.now();
  reading = run("/usr/bin/python3", [CODEX_LOCAL, "status", "--json"], { timeout: TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 })
    .then(({ stdout }) => {
      const status = JSON.parse(stdout) as { runs: CodexRun[]; generated_at?: string };
      runs = status.runs;
      generatedAt = Date.parse(status.generated_at ?? "") || readStarted;
      error = null;
    })
    .catch((e: unknown) => {
      error = String(e).slice(0, 300);
    })
    .finally(() => {
      readAt = Date.now();
      reading = null;
    });
}

const MESSAGE_CHARS = 700;

export function worktreePath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function observedState(r: CodexRun, path: string | null): CodexRunState {
  // A run stopped on purpose stays stopped, whether or not its worktree is still there.
  if (r.state === "stopped") return "stopped";
  if (r.state === "running" && r.host && (r.host_state !== "ok" || r.host_fresh !== true)) return "unknown";
  // A node run's worktree lives on the node; this Mac may never have had it.
  // A reported start may come before its launcher has made the worktree.
  if (!r.host && path && !existsSync(path) && !(r.reported && r.state === "running")) return "gone";
  if (r.state !== "running") return historicalRunState(r);
  if (r.host) return "running";
  if (r.pid === null || !Number.isInteger(r.pid) || r.pid <= 0) return "ended";
  try {
    process.kill(r.pid, 0);
    return "running";
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM" ? "running" : "ended";
  }
}

export function historicalRunState(run: CodexRun): "none" | "ended" | "failed" | "stopped" {
  if (run.state === "done" || run.state === "setup") return "none";
  if (run.state === "stopped") return "stopped";
  return run.state === "running" ? "ended" : "failed";
}

/** The first later run that replaced a stopped one: its task named `<task>-b` or `<task>-r<N>`, or it works the same branch. */
function successorOf(run: CodexRun, all: CodexRun[]): string | undefined {
  const start = Date.parse(run.started);
  const stem = new RegExp(`^${run.task.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-(?:b|r\\d+)$`);
  return all
    .filter((o) => o !== run && Date.parse(o.started) > start && (stem.test(o.task) || (run.branch !== null && o.branch === run.branch)))
    .sort((a, b) => Date.parse(a.started) - Date.parse(b.started))[0]?.task;
}

export function codexRunViews(input: CodexRun[], sinceMs: number, now: number): CodexRunView[] {
  const ordered = input
    .map((run) => ({ run, start: Date.parse(run.started), worktree: run.wt ? worktreePath(run.wt) : null }))
    .filter(({ start }) => Number.isFinite(start))
    .sort((a, b) => b.start - a.start);
  const seen = new Set<string>();
  return ordered.flatMap(({ run, start, worktree }) => {
    const state = worktree && seen.has(worktree) ? "superseded" : observedState(run, worktree);
    if (worktree) seen.add(worktree);
    const end = state === "running" ? now : Math.max(start + (run.elapsed_s ?? 0) * 1000, Date.parse(run.updated ?? "") || start);
    if (end < sinceMs) return [];
    const supersededBy = run.state === "stopped" ? successorOf(run, input) : undefined;
    const etaSeconds = state === "running" ? etaForRunning(input, run.model, run.effort, now, (now - start) / 1000) : null;
    return [{ run, worktree, state, end, ...(etaSeconds === null ? {} : { etaSeconds }), ...(supersededBy ? { supersededBy } : {}) }];
  });
}

/**
 * Expected total length of a run that has lasted `elapsedS`, from the narrowest pool of recent finished runs with
 * enough of them: same model and effort, then same model, then every run.
 */
export function etaForRunning(finishedRuns: CodexRun[], model: string | null, effort: string | null, now: number, elapsedS = 0): number | null {
  const recent = finishedRuns.flatMap((r) => {
    const start = Date.parse(r.started);
    return (r.state === "done" || r.state === "failed") && start >= now - ETA_WINDOW_MS && start <= now &&
      r.elapsed_s !== null && Number.isFinite(r.elapsed_s) && r.elapsed_s > 0 ? [{ model: r.model, effort: r.effort, s: r.elapsed_s }] : [];
  });
  return logNormalEta(recent, [(r) => r.model === model && r.effort === effort, (r) => r.model === model, () => true], elapsedS);
}

export async function readCodexRuns(sinceMs: number): Promise<{ views: CodexRunView[]; error: string | null }> {
  refresh();
  // Without a first read every run would be missing from the scan, and the board would show no local work until the next one.
  if (runs === null && reading) await reading;
  takeReports();
  const now = Date.now();
  return {
    views: codexRunViews(withReports(runs ?? [], generatedAt, now), sinceMs, now),
    error: error ?? (runs === null ? "no Codex status read yet" : null),
  };
}

/** The repository a run works in: its worktree's here, else the train repository when the dispatcher names it. */
export function runRepo(r: CodexRun, map: RepoMap): string | undefined {
  return (r.wt ? map.locate(r.wt)?.repo : undefined) ?? (TRAIN_TASK_KEY && r.repo === TRAIN_TASK_KEY && TRAIN_REPO ? TRAIN_REPO : undefined);
}

/** A run's recent items as agent lines; items carry no time, so each sits a millisecond before the next, which the card's list key needs. */
function recentLines(r: CodexRun, fallbackAt: string): Session["recent"] {
  const items = (r.recent ?? []).filter((item) => item.text.trim());
  return items.map((item, i) => {
    const text = item.kind === "command" ? `$ ${item.text}` : item.text;
    const at = new Date(Date.parse(item.at ?? r.updated ?? fallbackAt) - (items.length - 1 - i)).toISOString();
    return { role: "agent", text: text.length > MESSAGE_CHARS ? `${text.slice(0, MESSAGE_CHARS)}…` : text, at };
  });
}

export function codexSessions(views: CodexRunView[], map: RepoMap): Session[] {
  return views.map(({ run: r, state, end }): Session => {
    const repo = runRepo(r, map);
    const branch = repo && r.branch ? branchKey(repo, r.branch) : null;
    const span: [string, string] = [new Date(r.started).toISOString(), new Date(end).toISOString()];
    const said = r.last_agent_message?.trim();
    const title = r.state === "failed" ? textRef("snap.codexFailed", { task: r.task }) : null;
    const folder = r.host ? null : textRef("snap.thisMac", { wt: r.wt ? basename(r.wt) : null });
    return {
      id: `codex:${r.task}`,
      tool: "codex",
      title: title ? english(title) : r.task,
      folder: folder ? english(folder) : [r.host, r.wt ? basename(r.wt) : null].filter(Boolean).join(" · "),
      ...(title && { titleText: title }),
      ...(folder && { folderText: folder }),
      branch,
      state: state === "running" || state === "ended" || state === "unknown" ? state : state === "gone" || state === "superseded" || state === "stopped" ? "ended" : "idle",
      runState: state,
      model: [r.model, r.effort].filter(Boolean).join(" ") || null,
      start: span[0],
      end: span[1],
      activity: [span],
      branchActivity: branch ? { [branch]: [span] } : {},
      lastWords: said ? { text: said.length > MESSAGE_CHARS ? `${said.slice(0, MESSAGE_CHARS)}…` : said, at: r.updated ?? span[1] } : null,
      recent: recentLines(r, span[1]),
      activity_state: state === "running" ? (r.last_kind === "reasoning" ? "talking" : "tool") : null,
      costUsd: null,
      tokens: null,
      contextPct: null,
    };
  });
}
