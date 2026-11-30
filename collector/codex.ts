import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { CodexRunState, Session } from "../src/model.ts";
import { english, textRef } from "../src/lib/i18n.ts";
import { TRAIN_REPO, branchKey } from "../src/lib/pipeline.ts";
import type { RepoMap } from "./local.ts";

const run = promisify(execFile);
/** Codex runs on this Mac and on the build nodes, as the dispatcher's own read-only status reports them. */
const CODEX_LOCAL = join(homedir(), ".claude/tools/codex-local.py");
/** The dispatcher's name for the train repository, for runs whose worktree is on another machine and resolves to nothing here. */
const TRAIN_TASK_KEY = process.env.INFLIGHT_TRAIN_TASK_KEY ?? TRAIN_REPO.split("/").at(-1);
const READ_EVERY_MS = 60_000;
const TIMEOUT_MS = 45_000;
const ETA_WINDOW_MS = 7 * 24 * 60 * 60_000;
const ETA_MIN_RUNS = 5;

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
}

export interface CodexRunView {
  run: CodexRun;
  worktree: string | null;
  state: CodexRunState;
  end: number;
  etaSeconds?: number;
}

let runs: CodexRun[] | null = null;
let readAt = 0;
let error: string | null = null;
let reading: Promise<void> | null = null;

function refresh(): void {
  if (reading || Date.now() - readAt < READ_EVERY_MS) return;
  reading = run("/usr/bin/python3", [CODEX_LOCAL, "status", "--json"], { timeout: TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 })
    .then(({ stdout }) => {
      runs = (JSON.parse(stdout) as { runs: CodexRun[] }).runs;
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
  if (r.state === "running" && r.host && (r.host_state !== "ok" || r.host_fresh !== true)) return "unknown";
  // A node run's worktree lives on the node; this Mac may never have had it.
  if (!r.host && path && !existsSync(path)) return "gone";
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

export function historicalRunState(run: CodexRun): "none" | "ended" | "failed" {
  if (run.state === "done" || run.state === "setup") return "none";
  return run.state === "running" ? "ended" : "failed";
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
    const etaSeconds = state === "running" ? etaForRunning(input, run.model, run.effort, now, (now - start) / 1000) : null;
    return [{ run, worktree, state, end, ...(etaSeconds === null ? {} : { etaSeconds }) }];
  });
}

/**
 * Median total length of a run that has lasted `elapsedS`, under a log-normal fitted to the narrowest pool of recent
 * finished runs with enough of them: same model and effort, then same model, then every run.
 */
export function etaForRunning(finishedRuns: CodexRun[], model: string | null, effort: string | null, now: number, elapsedS = 0): number | null {
  const recent = finishedRuns.flatMap((r) => {
    const start = Date.parse(r.started);
    return (r.state === "done" || r.state === "failed") && start >= now - ETA_WINDOW_MS && start <= now &&
      r.elapsed_s !== null && Number.isFinite(r.elapsed_s) && r.elapsed_s > 0 ? [{ model: r.model, effort: r.effort, s: r.elapsed_s }] : [];
  });
  const pools = [(r: { model: string | null; effort: string | null }) => r.model === model && r.effort === effort, (r: { model: string | null }) => r.model === model, () => true];
  for (const inPool of pools) {
    const logs = recent.filter(inPool).map((r) => Math.log(r.s));
    const n = logs.length;
    if (n < ETA_MIN_RUNS) continue;
    const mu = logs.reduce((a, b) => a + b, 0) / n;
    const sigma = Math.sqrt(logs.reduce((a, b) => a + (b - mu) ** 2, 0) / (n - 1));
    if (sigma === 0) return Math.exp(mu) > elapsedS ? Math.exp(mu) : null;
    return Math.exp(mu + sigma * conditionalMedianZ(elapsedS > 0 ? (Math.log(elapsedS) - mu) / sigma : -Infinity));
  }
  return null;
}

/** Standard-normal z whose upper tail is half the upper tail at `zt`: the median given survival past `zt`. */
function conditionalMedianZ(zt: number): number {
  const target = upperTail(zt) / 2;
  if (target === 0) return zt + Math.LN2 / zt;
  let lo = Math.max(zt, -40);
  let hi = lo + 1;
  while (upperTail(hi) > target) hi += 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (upperTail(mid) > target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** P(Z > z) through Numerical Recipes' erfcc, whose fractional error stays below 1.2e-7 far into the tail. */
function upperTail(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.5 * x);
  const r = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 +
    t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return z >= 0 ? r / 2 : 1 - r / 2;
}

export async function readCodexRuns(sinceMs: number): Promise<{ views: CodexRunView[]; error: string | null }> {
  refresh();
  // Without a first read every run would be missing from the scan, and the board would show no local work until the next one.
  if (runs === null && reading) await reading;
  return {
    views: codexRunViews(runs ?? [], sinceMs, Date.now()),
    error: error ?? (runs === null ? "no Codex status read yet" : null),
  };
}

/** The repository a run works in: its worktree's here, else the train repository when the dispatcher names it. */
export function runRepo(r: CodexRun, map: RepoMap): string | undefined {
  return (r.wt ? map.locate(r.wt)?.repo : undefined) ?? (TRAIN_TASK_KEY && r.repo === TRAIN_TASK_KEY && TRAIN_REPO ? TRAIN_REPO : undefined);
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
      state: state === "running" || state === "ended" || state === "unknown" ? state : state === "gone" || state === "superseded" ? "ended" : "idle",
      runState: state,
      model: [r.model, r.effort].filter(Boolean).join(" ") || null,
      start: span[0],
      end: span[1],
      activity: [span],
      branchActivity: branch ? { [branch]: [span] } : {},
      lastWords: said ? { text: said.length > MESSAGE_CHARS ? `${said.slice(0, MESSAGE_CHARS)}…` : said, at: r.updated ?? span[1] } : null,
      recent: [],
      activity_state: state === "running" ? (r.last_kind === "reasoning" ? "talking" : "tool") : null,
      costUsd: null,
      tokens: null,
      contextPct: null,
    };
  });
}
