import { existsSync, openSync, readdirSync, readFileSync, readSync, statSync, closeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { BoardIssue, BoardState, ReviewLevel, TrainState } from "../src/model.ts";

/** The repository's own merge train; only these of its files are read, never written. */
const TRAIN_DIR = process.env.INFLIGHT_TRAIN_DIR ?? join(homedir(), ".claude/tools/merge-train");
/** Queue and drop records older than this belong to heads long gone; the board's window is 30 hours. */
const KEEP_MS = 7 * 86400_000;
/** The log's tail holds every batch the board's window can show. */
const LOG_TAIL_BYTES = 512 * 1024;
const READ_EVERY_MS = 60_000;
/** board-state.json older than this is not used; plain configuration. */
const BOARD_MAX_AGE_MS = 10 * 60_000;

const ENTRY = /^(\d+)-([0-9a-f]{7,40})$/;
const OPENED = /^\S+ batch (\d{8}-\d{4}): PR #(\d+) opened with ((?:#\d+\s*)+)/;

function tail(path: string, bytes: number): string {
  const size = statSync(path).size;
  const fd = openSync(path, "r");
  try {
    const length = Math.min(size, bytes);
    const buf = Buffer.alloc(length);
    readSync(fd, buf, 0, length, size - length);
    return buf.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function entries(dir: string, since: number): Array<{ pr: number; head: string; at: number; path: string }> {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const m = ENTRY.exec(name);
    if (!m) return [];
    const path = join(dir, name);
    const at = statSync(path).mtimeMs;
    return at >= since ? [{ pr: Number(m[1]), head: m[2], at, path }] : [];
  });
}

const LEVELS: ReviewLevel[] = ["P0", "P1", "P2", "P3"];
const isTime = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));

/** Version 1 of the train's board-state.json; anything else throws. */
function parseBoard(text: string): BoardState {
  const j = JSON.parse(text) as Record<string, unknown>;
  if (j.version !== 1 || !isTime(j.at) || !Array.isArray(j.prs) || !Array.isArray(j.train_cancelled_runs)) throw new Error("board-state.json is not version 1");
  const prs = j.prs.flatMap((e: Record<string, any>) => {
    const r = e?.review;
    if (!Number.isInteger(e?.pr) || typeof e?.head !== "string" || !["findings", "clean", "none"].includes(r?.verdict)) return [];
    const counts = r.counts && LEVELS.every((l) => Number.isInteger(r.counts[l])) ? (Object.fromEntries(LEVELS.map((l) => [l, r.counts[l]])) as Record<ReviewLevel, number>) : null;
    return [{ pr: e.pr as number, head: e.head as string, review: { verdict: r.verdict, counts, passedAt: isTime(e.review_passed_at) ? e.review_passed_at : null } }];
  });
  const cancelledRuns = j.train_cancelled_runs.flatMap((c: Record<string, any>) =>
    Number.isInteger(c?.run) && Number.isInteger(c?.attempt) && isTime(c?.at) && (c?.why === "batch active" || c?.why === "held") ? [{ run: c.run, attempt: c.attempt, at: c.at, why: c.why }] : [],
  );
  return { at: j.at, prs, cancelledRuns };
}

function readBoard(): { board: BoardState | null; boardIssue: BoardIssue | null } {
  const file = join(TRAIN_DIR, "board-state.json");
  if (!existsSync(file)) return { board: null, boardIssue: { kind: "missing" } };
  let board: BoardState;
  try {
    board = parseBoard(readFileSync(file, "utf8"));
  } catch (e) {
    return { board: null, boardIssue: { kind: "unreadable", detail: e instanceof Error ? e.message : String(e) } };
  }
  const age = Date.now() - Date.parse(board.at);
  return age > BOARD_MAX_AGE_MS ? { board: null, boardIssue: { kind: "stale", minutes: Math.floor(age / 60_000) } } : { board, boardIssue: null };
}

function read(): TrainState {
  const since = Date.now() - KEEP_MS;
  const queued = entries(join(TRAIN_DIR, "queue"), since).map((e) => ({ pr: e.pr, head: e.head, at: new Date(e.at).toISOString() }));
  const dropped = entries(join(TRAIN_DIR, "dropped"), since).map((e) => {
    const [batch = "", ...rest] = (readFileSync(e.path, "utf8").split("\n")[0] ?? "").split("\t");
    return { pr: e.pr, head: e.head, batch, reason: rest.join("\t"), at: new Date(e.at).toISOString() };
  });
  const excludedFile = join(TRAIN_DIR, "excluded.tsv");
  const excluded = existsSync(excludedFile)
    ? readFileSync(excludedFile, "utf8")
        .split("\n")
        .flatMap((line) => {
          const [pr, head, ...reason] = line.split("\t");
          return /^\d+$/.test(pr ?? "") && head ? [{ pr: Number(pr), head, reason: reason.join("\t") }] : [];
        })
    : [];
  const batches: TrainState["batches"] = [];
  const logFile = join(TRAIN_DIR, "merge-train.log");
  if (existsSync(logFile))
    for (const line of tail(logFile, LOG_TAIL_BYTES).split("\n")) {
      const m = OPENED.exec(line);
      if (m) batches.push({ id: m[1], pr: Number(m[2]), members: [...m[3].matchAll(/#(\d+)/g)].map((x) => Number(x[1])) });
    }
  const waitFile = join(TRAIN_DIR, "wait.longest");
  const longestWait = existsSync(waitFile) ? readFileSync(waitFile, "utf8").trim() || null : null;
  // Only whether PAUSED exists; its content is never read.
  const paused = existsSync(join(TRAIN_DIR, "PAUSED"));
  return { readAt: new Date().toISOString(), paused, queued, excluded, dropped, batches, longestWait, error: null, ...readBoard() };
}

let cached: TrainState | null = null;

/** The train's queue, exclusions, drops and batches; a read that fails reports why instead of an empty train. */
export function trainState(): TrainState {
  if (cached && Date.now() - Date.parse(cached.readAt) < READ_EVERY_MS) return cached;
  try {
    cached = read();
  } catch (e) {
    cached = { readAt: new Date().toISOString(), paused: false, queued: [], excluded: [], dropped: [], batches: [], longestWait: null, error: String(e), board: null, boardIssue: null };
  }
  return cached;
}
