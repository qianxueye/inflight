import { execFileSync } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { BranchKey, MarkerKind, PrKey, Session, TextRef, Tool } from "../src/model.ts";
import { TRAIN_REPO, branchKey, prKey } from "../src/lib/pipeline.ts";
import { english, textRef } from "../src/lib/i18n.ts";
import type { RepoMap } from "./local.ts";

const HOME = homedir();
const CLAUDE_PROJECTS = join(HOME, ".claude/projects");
const CLAUDE_DESKTOP_SESSIONS = join(HOME, "Library/Application Support/Claude/claude-code-sessions");
const CONDUCTOR_DB = join(HOME, "Library/Application Support/com.conductor.app/conductor.db");
const OPENCODE_DB = join(HOME, ".local/share/opencode/opencode.db");
const ANTIGRAVITY_DIR = join(HOME, ".gemini/antigravity");
const ACTIVITY_GAP_MS = 10 * 60 * 1000;

/** A command an agent ran locally that matters to a PR's path to master. */
export interface LocalEvent {
  sessionId: string;
  branch: BranchKey | null;
  kind: Extract<MarkerKind, "commit" | "push" | "gate">;
  at: string;
  durationMs: number;
  ok: boolean;
  label: string;
  text?: TextRef;
}

export interface SessionData {
  sessions: Session[];
  /** Every branch each session was on while it worked, for linking to PRs. */
  branchesBySession: Map<string, Set<BranchKey>>;
  /** Conductor's own workspace-to-PR links. */
  prsBySession: Map<string, Set<PrKey>>;
  localEvents: LocalEvent[];
}

const GATE_PATTERNS: Array<[RegExp, string]> = [
  [/mise (?:run )?ci:local(?:\s+--only[ =](\S+))?/, "ci:local"],
  [/mise (?:run )?test:one/, "test:one"],
  [/mise (?:run )?mutation:one/, "mutation:one"],
  [/mise (?:run )?(?:lint:py|lint|type-check|ratchets)\b/, "lint"],
  [/mise (?:run )?pre-commit\b/, "pre-commit"],
];

const COMMIT = textRef("snap.commit");
const UNTITLED = textRef("snap.untitled");
/** A session's title, or the coded "Untitled" when it has none. */
const titled = (title: unknown): { title: string; titleText?: TextRef } => (title === null || title === undefined ? { title: english(UNTITLED), titleText: UNTITLED } : { title: String(title) });
const PUSH = textRef("snap.push");

function classify(command: string): { kind: LocalEvent["kind"]; label: string; text?: TextRef } | null {
  if (/\bgit commit\b/.test(command)) return { kind: "commit", label: english(COMMIT), text: COMMIT };
  if (/\bgit push\b/.test(command)) return { kind: "push", label: english(PUSH), text: PUSH };
  for (const [re, name] of GATE_PATTERNS) {
    const m = command.match(re);
    if (m) return { kind: "gate", label: m[1] ? `${name} ${m[1]}` : name };
  }
  return null;
}

/**
 * A branch as a transcript met it, before its repository is known: "g" where git named it in the folder the agent was in,
 * "c" where a command named it, with the folder the command reached (or none) and the agent's own folder.
 */
type BranchRef = string;
const gitRef = (cwd: string, branch: string): BranchRef => ["g", cwd, cwd, branch].join("\t");
const commandRef = (dir: string, cwd: string, branch: string): BranchRef => ["c", dir, cwd, branch].join("\t");

/**
 * The branch keys a reference stands for. Git's own name belongs to the folder's repository only; a command's falls back
 * to the agent's folder, then every repository with a worktree on that branch, then the train repository, the coordinator's main repository.
 */
function qualify(ref: BranchRef, map: RepoMap): BranchKey[] {
  const [kind, dir, cwd, branch] = ref.split("\t");
  const repo = map.locate(dir)?.repo ?? (kind === "c" ? map.locate(cwd)?.repo : undefined);
  if (repo) return [branchKey(repo, branch)];
  if (kind === "g") return [];
  const named = map.named(branch);
  return named.length || !TRAIN_REPO ? named : [branchKey(TRAIN_REPO, branch)];
}

function bursts(times: number[]): Array<[string, string]> {
  const sorted = times.toSorted((a, b) => a - b);
  const out: Array<[string, string]> = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (const t of sorted.slice(1)) {
    if (t - prev > ACTIVITY_GAP_MS) {
      out.push([new Date(start).toISOString(), new Date(prev).toISOString()]);
      start = t;
    }
    prev = t;
  }
  if (start !== undefined) out.push([new Date(start).toISOString(), new Date(prev).toISOString()]);
  return out;
}

interface ConductorSession {
  id: string;
  costUsd: number | null;
  tokens: number | null;
  contextPct: number | null;
  title: string;
  claudeSessionId: string | null;
  status: string;
  model: string | null;
  workspaceId: string;
  folder: string;
  branch: string | null;
  prs: number[];
}

function readConductor(file: string | null): Map<string, ConductorSession> {
  if (!file || !existsSync(file)) return new Map();
  const db = new DatabaseSync(file, { readOnly: true });
  const links = new Map<string, number[]>();
  for (const row of db
    .prepare("select workspace_id, number from workspace_pull_requests where unlinked_at is null")
    .all() as Array<{ workspace_id: string; number: number }>) {
    links.set(row.workspace_id, [...(links.get(row.workspace_id) ?? []), row.number]);
  }
  const rows = db
    .prepare(
      `select s.id, s.title, s.claude_session_id, s.status, s.model, s.estimated_cost_usd, s.total_tokens,
              s.context_used_percent, w.id as workspace_id,
              w.directory_name, w.branch
         from sessions s join workspaces w on w.id = s.workspace_id`,
    )
    .all() as Array<Record<string, string | number | null>>;
  db.close();
  const byClaudeId = new Map<string, ConductorSession>();
  for (const r of rows) {
    if (!r.claude_session_id) continue;
    byClaudeId.set(r.claude_session_id as string, {
      id: r.id as string,
      costUsd: r.estimated_cost_usd as number | null,
      tokens: r.total_tokens as number | null,
      contextPct: r.context_used_percent as number | null,
      title: r.title as string,
      claudeSessionId: r.claude_session_id as string,
      status: r.status as string,
      model: r.model as string | null,
      workspaceId: r.workspace_id as string,
      folder: r.directory_name as string,
      branch: r.branch as string | null,
      prs: links.get(r.workspace_id as string) ?? [],
    });
  }
  return byClaudeId;
}

interface DesktopSession {
  cliSessionId: string;
  cwd: string;
  originCwd?: string;
  title?: string;
  createdAt: number;
  lastActivityAt: number;
}

const desktopCache = new Map<string, { modified: number; session: DesktopSession }>();

function directoryEntries(root: string) {
  try {
    return readdirSync(root, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

const directories = (root: string) => directoryEntries(root).flatMap((d) => d.isDirectory() ? [join(root, d.name)] : []);

function readDesktop(root: string): { sessions: Map<string, DesktopSession>; deleted: Map<string, number> } {
  const sessions = new Map<string, DesktopSession>();
  const deleted = new Map<string, number>();
  for (const dir of directories(root).flatMap(directories)) {
    for (const entry of directoryEntries(dir)) {
      if (!entry.isFile()) continue;
      const { name } = entry;
      const file = join(dir, name);
      try {
        if (name.startsWith("deleted_")) {
          const at = Number(readFileSync(file, "utf8")) || statSync(file).mtimeMs;
          const id = name.slice("deleted_".length);
          if (at > (deleted.get(id) ?? 0)) deleted.set(id, at);
        } else if (name.startsWith("local_") && name.endsWith(".json")) {
          const modified = statSync(file).mtimeMs;
          const cached = desktopCache.get(file);
          const raw = cached?.modified === modified ? cached.session : JSON.parse(readFileSync(file, "utf8")) as DesktopSession;
          if (!raw) continue;
          const { cliSessionId, cwd, originCwd, title, createdAt, lastActivityAt } = raw;
          const s = { cliSessionId, cwd, originCwd, title, createdAt, lastActivityAt };
          if (typeof s.cliSessionId !== "string" || typeof s.cwd !== "string" || !Number.isFinite(s.lastActivityAt)) continue;
          desktopCache.set(file, { modified, session: s });
          if (s.lastActivityAt > (sessions.get(s.cliSessionId)?.lastActivityAt ?? 0)) sessions.set(s.cliSessionId, s);
        }
      } catch (e) {
        if (!(e instanceof SyntaxError) && (e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
    }
  }
  return { sessions, deleted };
}

interface TranscriptRead {
  cwd: string;
  title: string | null;
  firstPrompt: string | null;
  times: number[];
  timesByBranch: Map<BranchRef, number[]>;
  branches: Set<BranchRef>;
  /** Paths its commands reached with `git -C` or `cd`, and files it edited. */
  paths: Set<string>;
  /** When it worked at each of those paths: a coordinator at the workspace root works a branch through its worktree. */
  timesByPath: Map<string, number[]>;
  lastBranch: BranchRef | null;
  events: LocalEvent[];
  lastWords: { text: string; at: string } | null;
  midTool: boolean;
  recent: Array<{ role: "user" | "agent"; text: string; at: string }>;
  /** The model of its newest reply. */
  model: string | null;
}

/** Branches a command creates or pushes: agents open side worktrees and push branches they never check out here. */
const BRANCH_IN_COMMAND = [
  /git\s+(?:worktree\s+add|checkout|switch)\b[^\n;&|]*?\s-[bBcC]\s+([^\s;&|'"]+)/g,
  /gh\s+pr\s+create\b[^\n;&|]*?--head[= ]([^\s;&|'"]+)/g,
  /git\s+push\s+(?:-u\s+|--set-upstream\s+|-f\s+|--force-with-lease\s+)*origin\s+(?:HEAD:)?([^\s;&|'"]+)/g,
];

/** Coordinator sessions sit at the workspace root and reach a worktree by path: `git -C <wt>` or `cd <wt>`. */
const PATH_IN_COMMAND = /(?:git\s+-C|\bcd)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|'"]+))/g;

function branchesIn(command: string): string[] {
  return BRANCH_IN_COMMAND.flatMap((re) => [...command.matchAll(re)].map((m) => m[1].replace(/^refs\/heads\//, "")));
}

/** Shell variables a command sets, so `W="…"; cd "$W"` reaches the worktree it names. */
const ASSIGNMENT = /(?:^|[\s;&|(])([A-Za-z_][A-Za-z0-9_]*)=(?:"([^"]*)"|'([^']*)'|([^\s;&|'"]*))/g;

function pathsIn(command: string): string[] {
  const vars = new Map([...command.matchAll(ASSIGNMENT)].map((m) => [m[1], m[2] ?? m[3] ?? m[4] ?? ""] as const));
  const expand = (p: string) => p.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (all, name: string) => vars.get(name) ?? all);
  return [...command.matchAll(PATH_IN_COMMAND)].map((m) => expand(m[1] ?? m[2] ?? m[3]).replace(/\/+$/, ""));
}

/** How much conversation the panel shows, and how long one message may run before it is cut. */
const RECENT_MESSAGES = 12;
const MESSAGE_CHARS = 700;

/** What a person or the agent actually said: typed text, never tool output, harness reminders or command wrappers. */
function spokenText(type: unknown, content: unknown): string[] {
  const texts =
    typeof content === "string"
      ? [content]
      : Array.isArray(content)
        ? (content as Array<Record<string, unknown>>).flatMap((b) => (b.type === "text" && typeof b.text === "string" ? [b.text] : []))
        : [];
  return type === "user" || type === "assistant" ? texts.flatMap((t) => {
        const trimmed = t.trim();
        return trimmed && !trimmed.startsWith("<") ? [trimmed] : [];
      }) : [];
}

/** Tools that change a file: the file's worktree is a branch the agent worked on. */
const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

/** Appends in place: a long session touches the same path thousands of times, and copying each time is quadratic. */
function append<K>(map: Map<K, number[]>, key: K, ts: number | number[]): void {
  const add = typeof ts === "number" ? [ts] : ts;
  const list = map.get(key);
  if (list) for (const t of add) list.push(t);
  else map.set(key, [...add]);
}

/** Bounds of many numbers without spreading them into one call's arguments, which overflows the stack. */
function latest(ts: number[]): number {
  let max = -Infinity;
  for (const t of ts) if (t > max) max = t;
  return max;
}
function earliest(ts: number[]): number {
  let min = Infinity;
  for (const t of ts) if (t < min) min = t;
  return min;
}

function workedAt(out: TranscriptRead, path: string, ts: number): void {
  out.paths.add(path);
  append(out.timesByPath, path, ts);
}

function remember(out: TranscriptRead, role: "user" | "agent", text: string, at: string): void {
  out.recent.push({ role, text: text.length > MESSAGE_CHARS ? `${text.slice(0, MESSAGE_CHARS)}…` : text, at });
  if (out.recent.length > RECENT_MESSAGES) out.recent.shift();
}

const emptyRead = (): TranscriptRead => ({
  cwd: "",
  title: null,
  firstPrompt: null,
  times: [],
  timesByBranch: new Map(),
  branches: new Set(),
  paths: new Set(),
  timesByPath: new Map(),
  lastBranch: null,
  events: [],
  lastWords: null,
  midTool: false,
  recent: [],
  model: null,
});

type Pending = Map<string, { at: string; branch: string | null; kind: LocalEvent["kind"]; label: string; text?: TextRef }>;

/** Folds lines of one transcript into `out`; `pending` carries commands still waiting for their result to the next lines. */
function readTranscript(lines: string[], sessionId: string, sinceMs: number, out: TranscriptRead, subagent: boolean, pending: Pending): void {
  for (const line of lines) {
    if (!line) continue;
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue; // a transcript being written can end mid-line
    }
    if (d.type === "ai-title" && typeof d.aiTitle === "string") out.title ??= d.aiTitle;
    if (d.type === "custom-title" && typeof d.customTitle === "string") out.title = d.customTitle;
    if (d.type !== "user" && d.type !== "assistant") continue;
    if (d.isSidechain && !subagent) continue;
    if (typeof d.cwd === "string") out.cwd = d.cwd;
    const model = d.type === "assistant" ? (d.message as { model?: unknown } | undefined)?.model : undefined;
    if (typeof model === "string" && !model.startsWith("<")) out.model = model;
    const cwd = typeof d.cwd === "string" ? d.cwd : out.cwd;
    const ts = typeof d.timestamp === "string" ? Date.parse(d.timestamp) : NaN;
    const branch = typeof d.gitBranch === "string" && d.gitBranch !== "HEAD" ? gitRef(cwd, d.gitBranch) : null;
    if (Number.isNaN(ts) || ts < sinceMs) continue;
    out.times.push(ts);
    if (branch) {
      append(out.timesByBranch, branch, ts);
      out.branches.add(branch);
      out.lastBranch = branch;
    }
    const content = (d.message as { content?: unknown } | undefined)?.content;
    for (const text of spokenText(d.type, content)) remember(out, d.type === "user" ? "user" : "agent", text, d.timestamp as string);
    if (typeof content === "string" && d.type === "user") out.firstPrompt ??= content.slice(0, 120);
    if (!Array.isArray(content)) continue;
    for (const block of content as Array<Record<string, unknown>>) {
      if (d.type === "assistant" && block.type === "text" && typeof block.text === "string" && block.text.trim())
        out.lastWords = { text: block.text.trim(), at: d.timestamp as string };
      if (d.type === "assistant") out.midTool = block.type === "tool_use";
      if (d.type === "user" && block.type === "tool_result") out.midTool = false;
      if (block.type === "tool_use" && EDIT_TOOLS.has(String(block.name))) {
        const input = block.input as { file_path?: unknown; notebook_path?: unknown } | undefined;
        const file = typeof input?.file_path === "string" ? input.file_path : typeof input?.notebook_path === "string" ? input.notebook_path : null;
        if (file) workedAt(out, file, ts);
      }
      if (block.type === "tool_use" && block.name === "Bash") {
        const command = String((block.input as { command?: string })?.command ?? "");
        const paths = pathsIn(command);
        for (const b of branchesIn(command)) {
          const ref = commandRef(paths[0] ?? "", cwd, b);
          out.branches.add(ref);
          append(out.timesByBranch, ref, ts);
        }
        for (const p of paths) workedAt(out, p, ts);
        const c = classify(command);
        if (c) pending.set(block.id as string, { at: d.timestamp as string, branch, ...c });
      }
      if (block.type === "tool_result") {
        const p = pending.get(block.tool_use_id as string);
        if (!p) continue;
        pending.delete(block.tool_use_id as string);
        out.events.push({
          sessionId,
          branch: p.branch,
          kind: p.kind,
          at: p.at,
          durationMs: ts - Date.parse(p.at),
          ok: block.is_error !== true,
          label: p.label,
          ...(p.text && { text: p.text }),
        });
      }
    }
  }
}

/** Transcripts are append-only: each is read once, then only the complete lines appended since. */
const parsed = new Map<string, { ino: number; size: number; modified: number; since: number; offset: number; read: TranscriptRead; pending: Pending }>();
const TRANSCRIPT_CHUNK_BYTES = 1024 * 1024;
// A session is running while its transcript moved in the last two minutes, or while it waits on a tool result for up
// to 15 (plain configuration): a long test or merge writes nothing, and Claude Code's Bash tool times out at 10.
const QUIET_MS = 2 * 60_000;
const MID_TOOL_MS = 15 * 60_000;
// A first read of a transcript larger than this starts where the window does (plain configuration): a long session's
// file runs to hundreds of MB, most of it older than the window, and reading it all stalls the first upload.
const SEEK_FROM_BYTES = 16 * 1024 * 1024;
const TIMESTAMP = /"timestamp":"([^"]{20,30})"/g;

/** Newest timestamp on the first whole line after `at`; null when none is in reach. */
function timeAfter(fd: number, at: number, size: number): number | null {
  const buf = Buffer.alloc(Math.min(256 * 1024, size - at));
  const text = buf.subarray(0, readSync(fd, buf, 0, buf.length, at)).toString("utf8");
  for (const line of text.split("\n").slice(1, -1)) {
    let newest: number | null = null;
    for (const m of line.matchAll(TIMESTAMP)) newest = Math.max(newest ?? -Infinity, Date.parse(m[1]));
    if (newest !== null) return newest;
  }
  return null;
}

/** Byte offset of a line boundary at or before the first line inside the window, found by bisecting on timestamps. */
export function windowStart(fd: number, size: number, sinceMs: number): number {
  let lo = 0;
  let hi = size;
  while (hi - lo > TRANSCRIPT_CHUNK_BYTES) {
    const mid = Math.floor((lo + hi) / 2);
    const t = timeAfter(fd, mid, size);
    if (t !== null && t < sinceMs) lo = mid;
    else hi = mid;
  }
  if (lo === 0) return 0;
  const buf = Buffer.alloc(Math.min(TRANSCRIPT_CHUNK_BYTES, size - lo));
  const newline = buf.subarray(0, readSync(fd, buf, 0, buf.length, lo)).indexOf(0x0a);
  return newline < 0 ? 0 : lo + newline + 1;
}

async function readFile(path: string, sessionId: string, sinceMs: number, subagent: boolean): Promise<TranscriptRead> {
  const { ino, size, mtimeMs: modified } = statSync(path);
  let state = parsed.get(path);
  if (!state || state.ino !== ino || size < state.size || (size === state.size && modified !== state.modified) || sinceMs < state.since) {
    state = { ino, size, modified, since: sinceMs, offset: 0, read: emptyRead(), pending: new Map() };
  }
  if (size > state.offset) {
    const fd = openSync(path, "r");
    try {
      if (state.offset === 0 && size > SEEK_FROM_BYTES) state.offset = windowStart(fd, size, sinceMs);
      const buf = Buffer.alloc(Math.min(size - state.offset, TRANSCRIPT_CHUNK_BYTES));
      let position = state.offset;
      let tail: Buffer = Buffer.alloc(0);
      while (position < size) {
        const count = readSync(fd, buf, 0, Math.min(buf.length, size - position), position);
        if (!count) break;
        const chunk = buf.subarray(0, count);
        const end = chunk.lastIndexOf(0x0a);
        if (end < 0) tail = Buffer.concat([tail, chunk]);
        else {
          const complete = chunk.subarray(0, end);
          const lines = tail.length ? Buffer.concat([tail, complete]) : complete;
          readTranscript(lines.toString("utf8").split("\n"), sessionId, sinceMs, state.read, subagent, state.pending);
          state.offset = position + end + 1;
          tail = Buffer.from(chunk.subarray(end + 1));
        }
        position += count;
      }
    } finally {
      closeSync(fd);
    }
  }
  state.size = size;
  state.modified = modified;
  parsed.set(path, state);
  return state.read;
}

interface SessionRead {
  main: TranscriptRead | null;
  /** Each agent the session started, read as an agent of its own. */
  subagents: Array<{ id: string; read: TranscriptRead; description: string | null }>;
}

/** A session's own transcript, and those of the agents it and its workflows started. */
async function readSession(file: string, sessionId: string, sinceMs: number): Promise<SessionRead> {
  const main = await readFile(file, sessionId, sinceMs, false);
  const subagents = join(file.replace(/\.jsonl$/, ""), "subagents");
  const workflows = join(subagents, "workflows");
  const files = [
    ...(existsSync(subagents) ? readdirSync(subagents).filter((x) => x.endsWith(".jsonl")).map((f) => join(subagents, f)) : []),
    ...(existsSync(workflows)
      ? readdirSync(workflows, { withFileTypes: true }).flatMap((d) =>
          d.isDirectory() ? readdirSync(join(workflows, d.name)).filter((x) => x.endsWith(".jsonl")).map((f) => join(workflows, d.name, f)) : [],
        )
      : []),
  ];
  const out: SessionRead = { main: main.times.length ? main : null, subagents: [] };
  for (const path of files) {
    if (statSync(path).mtimeMs < sinceMs) continue;
    const id = basename(path, ".jsonl");
    const read = await readFile(path, `${sessionId}/${id}`, sinceMs, true);
    if (read.times.length) out.subagents.push({ id, read, description: subagentDescription(path) });
  }
  return out;
}

function latestBranch(byBranch: Map<BranchKey, number[]>): BranchKey | undefined {
  let best: [BranchKey, number] | undefined;
  for (const [b, ts] of byBranch) {
    const last = latest(ts);
    if (!best || last > best[1]) best = [b, last];
  }
  return best?.[0];
}

/** The task line the session gave its agent, from the file Claude Code keeps beside the agent's transcript. */
function subagentDescription(transcript: string): string | null {
  try {
    const meta = JSON.parse(readFileSync(transcript.replace(/\.jsonl$/, ".meta.json"), "utf8")) as { description?: unknown };
    return typeof meta.description === "string" && meta.description.trim() ? meta.description.trim() : null;
  } catch {
    return null;
  }
}

function currentBranch(dir: string): string | null {
  if (!existsSync(dir)) return null;
  try {
    return execFileSync("git", ["-C", dir, "branch", "--show-current"], { encoding: "utf8" }).trim() || null;
  } catch {
    return null; // the folder is no longer a git checkout
  }
}

/** OpenCode stores the model as JSON like {"id": "..."}; anything else means no model is known. */
function modelId(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && "id" in parsed && typeof parsed.id === "string" ? parsed.id : null;
  } catch {
    return null; // a model column that is not JSON names no model
  }
}

let openCodeSkipped: true | undefined;
/** An OpenCode session updated this recently counts as working; its database records no busy flag. Plain configuration. */
const OPENCODE_RUNNING_MS = 2 * 60_000;

function readOpenCode(sinceMs: number, map: RepoMap): Session[] {
  if (!existsSync(OPENCODE_DB)) return [];
  const db = new DatabaseSync(OPENCODE_DB, { readOnly: true });
  let rows: Array<Record<string, string | number | null>>;
  try {
    rows = db
      .prepare(
        `select id, title, directory, model, time_created, time_updated, cost, tokens_input, tokens_output
           from session_v2 where time_updated >= ? and parent_id is null and time_archived is null and tokens_input > 0`,
      )
      .all(sinceMs) as Array<Record<string, string | number | null>>;
  } catch (e) {
    // Another OpenCode version keeps a different schema: its sessions are left out rather than failing every upload.
    openCodeSkipped ??= (console.warn(`[inflight push] OpenCode sessions left out: ${String(e)}`), true);
    return [];
  } finally {
    db.close();
  }
  return rows.flatMap((r) => {
    const repo = map.locate(String(r.directory))?.repo;
    if (!repo) return [];
    const branch = currentBranch(String(r.directory));
    const start = new Date(Number(r.time_created)).toISOString();
    const end = new Date(Number(r.time_updated)).toISOString();
    const model = modelId(r.model);
    return [
      {
        id: String(r.id),
        tool: "opencode" as const,
        ...titled(r.title || null),
        folder: basename(String(r.directory)),
        branch: branch ? branchKey(repo, branch) : null,
        state: Date.now() - Number(r.time_updated) < OPENCODE_RUNNING_MS ? ("running" as const) : ("idle" as const),
        model,
        start,
        end,
        activity: [[start, end]] as Array<[string, string]>,
        branchActivity: {} as Record<string, Array<[string, string]>>,
        lastWords: null,
        recent: [],
        activity_state: null,
        costUsd: Number(r.cost) || null,
        tokens: Number(r.tokens_input) + Number(r.tokens_output) || null,
        contextPct: null,
      },
    ];
  });
}

let antigravitySkipped: true | undefined;

/** The model an Antigravity conversation ran, from the flags in its newest generation record; Gemini unless they say otherwise. */
function antigravityModel(id: string): string {
  const file = join(ANTIGRAVITY_DIR, "conversations", `${id}.db`);
  if (!existsSync(file)) return "gemini (Antigravity)";
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const row = db.prepare("select data from gen_metadata order by idx desc limit 1").get() as { data?: Uint8Array } | undefined;
    const text = row?.data ? Buffer.from(row.data).toString("latin1") : "";
    if (/used_claude\W{1,4}true/.test(text)) return "claude (Antigravity)";
    if (/used_non_gemini_model\W{1,4}true/.test(text)) return "non-gemini (Antigravity)";
    return "gemini (Antigravity)";
  } finally {
    db.close();
  }
}

/** Antigravity's times read like "2026-11-28 11:58:55.851648+00:00". */
const agTime = (v: unknown): string | null => {
  const t = Date.parse(String(v ?? "").replace(" ", "T").replace(/(\.\d{3})\d+/, "$1"));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

function readAntigravity(sinceMs: number, map: RepoMap): Session[] {
  const summaries = join(ANTIGRAVITY_DIR, "conversation_summaries.db");
  if (!existsSync(summaries)) return [];
  let rows: Array<Record<string, string | number | null>>;
  try {
    const db = new DatabaseSync(summaries, { readOnly: true });
    try {
      rows = db
        .prepare("select conversation_id, title, last_modified_time, last_user_input_time, workspace_uris, status, not_fully_idle from conversation_summaries where killed = 0")
        .all() as Array<Record<string, string | number | null>>;
    } finally {
      db.close();
    }
  } catch (e) {
    // Another Antigravity version keeps a different schema: its conversations are left out rather than failing every upload.
    antigravitySkipped ??= (console.warn(`[inflight push] Antigravity conversations left out: ${String(e)}`), true);
    return [];
  }
  return rows.flatMap((r) => {
    const end = agTime(r.last_modified_time);
    if (!end || Date.parse(end) < sinceMs) return [];
    let uris: string[] = [];
    try {
      uris = JSON.parse(String(r.workspace_uris || "[]")) as string[];
    } catch {
      uris = [];
    }
    const dir = uris.map((u) => (u.startsWith("file://") ? decodeURIComponent(new URL(u).pathname) : "")).find((d) => d && map.locate(d));
    const repo = dir ? map.locate(dir)?.repo : undefined;
    if (!dir || !repo) return [];
    const id = String(r.conversation_id);
    const branch = currentBranch(dir);
    const file = join(ANTIGRAVITY_DIR, "conversations", `${id}.db`);
    const start = existsSync(file) ? statSync(file).birthtime.toISOString() : end;
    const lastInput = agTime(r.last_user_input_time) ?? start;
    const running = String(r.status) !== "CASCADE_RUN_STATUS_IDLE" || Number(r.not_fully_idle) === 1;
    return [
      {
        id,
        tool: "antigravity" as const,
        ...titled(r.title || null),
        folder: basename(dir),
        branch: branch ? branchKey(repo, branch) : null,
        state: running ? ("running" as const) : ("idle" as const),
        model: antigravityModel(id),
        start,
        end,
        activity: [[lastInput < end ? lastInput : start, end]] as Array<[string, string]>,
        branchActivity: {} as Record<string, Array<[string, string]>>,
        lastWords: null,
        recent: [],
        activity_state: null,
        costUsd: null,
        tokens: null,
        contextPct: null,
      },
    ];
  });
}

function conductorState(status: string): Session["state"] {
  if (status === "working") return "running";
  if (status === "needs_user" || status === "waiting_for_user") return "waiting";
  return "idle";
}

interface ClaudeSources {
  workspace?: string;
  projectsDir?: string;
  desktopDir?: string;
  conductorDb?: string | null;
}

interface RecentClaudeSession {
  session: Session;
  branches: Set<BranchKey>;
  prs?: Set<PrKey>;
}

const recentClaude = new Map<string, Map<string, RecentClaudeSession>>();

/** Claude sessions associated with a watched repository or launched from the board's workspace in Desktop. */
export async function collectClaudeSessions(
  sinceMs: number,
  map: RepoMap,
  { workspace, projectsDir = CLAUDE_PROJECTS, desktopDir = CLAUDE_DESKTOP_SESSIONS, conductorDb = CONDUCTOR_DB }: ClaudeSources = {},
): Promise<SessionData> {
  const ownBranch = (k: BranchKey) => {
    const wt = map.byBranch.get(k);
    return wt !== undefined && wt.branch !== (wt.defaultBranch ?? "main");
  };
  const atWorkspace = (path?: string) => Boolean(path && workspace && resolve(path) === resolve(workspace));
  const inWorkspace = (s?: DesktopSession) => atWorkspace(s?.cwd) || atWorkspace(s?.originCwd);
  const conductor = readConductor(conductorDb);
  const desktop = readDesktop(desktopDir);
  const remembered = recentClaude.get(projectsDir) ?? new Map<string, RecentClaudeSession>();
  recentClaude.set(projectsDir, remembered);
  const data: SessionData = {
    sessions: [],
    branchesBySession: new Map(),
    prsBySession: new Map(),
    localEvents: [],
  };
  const transcripts = new Map<string, { file: string; modified: number }>();
  for (const dir of directories(projectsDir)) {
    for (const entry of directoryEntries(dir)) {
      const { name } = entry;
      if (!entry.isFile() || !name.endsWith(".jsonl")) continue;
      const file = join(dir, name);
      const stat = statSync(file, { throwIfNoEntry: false });
      const id = basename(name, ".jsonl");
      if (stat?.isFile() && stat.mtimeMs > (transcripts.get(id)?.modified ?? 0)) transcripts.set(id, { file, modified: stat.mtimeMs });
    }
  }
  const keysOf = (ref: BranchRef) => qualify(ref, map);
  /** One agent's transcript as a board session; null when it never reached a branch or worktree the board shows. */
  const toSession = (t: TranscriptRead, o: { id: string; title: string | null; ended: boolean; c?: ConductorSession; metadata?: DesktopSession; subagent?: boolean }) => {
    const { id, c, metadata, ended } = o;
    const times = t.times.filter((time) => time >= sinceMs);
    if (!times.length) return null;
    const branches = new Set([...t.branches].flatMap(keysOf));
    // A path its commands reached in a worktree puts that worktree's branch among the session's.
    const reached = [...t.paths].flatMap((p) => {
      const wt = map.locate(p);
      return wt ? [wt] : [];
    });
    for (const wt of reached) if (wt.branch) branches.add(branchKey(wt.repo, wt.branch));
    const home = map.locate(t.cwd);
    if (!(home || reached.length || [...branches].some(ownBranch) || inWorkspace(metadata) || (ended && atWorkspace(t.cwd)))) return null;
    const tool: Tool = c ? "conductor" : t.cwd.includes("/.bb-plugins/") ? "bb" : "claude-code";
    const byBranch = new Map<BranchKey, number[]>();
    for (const [ref, ts] of t.timesByBranch) for (const k of keysOf(ref)) append(byBranch, k, ts);
    for (const [p, ts] of t.timesByPath) {
      const wt = map.locate(p);
      if (wt?.branch) append(byBranch, branchKey(wt.repo, wt.branch), ts);
    }
    const homeRepo = home?.repo ?? TRAIN_REPO;
    const session: Session = {
      id,
      tool,
      ...titled(o.title),
      folder: c?.folder ?? basename(t.cwd),
      // A subagent works from the workspace root through worktree paths: it is on the branch it worked on last.
      branch: (o.subagent ? latestBranch(byBranch) : undefined) ?? (t.lastBranch ? keysOf(t.lastBranch)[0] : undefined) ?? (c?.branch && homeRepo ? branchKey(homeRepo, c.branch) : null),
      state: ended ? "ended" : c ? conductorState(c.status) : Date.now() - latest(times) < (t.midTool ? MID_TOOL_MS : QUIET_MS) ? "running" : "idle",
      model: c?.model ?? t.model,
      start: new Date(earliest(times)).toISOString(),
      end: new Date(latest(times)).toISOString(),
      activity: bursts(times),
      branchActivity: Object.fromEntries([...byBranch].map(([b, ts]) => [b, bursts(ts)])),
      url: c ? `conductor://workspace?id=${c.workspaceId}&session=${c.id}` : undefined,
      lastWords: t.lastWords,
      recent: t.recent,
      activity_state: ended ? null : t.midTool ? "tool" : t.lastWords ? "talking" : null,
      costUsd: c?.costUsd ?? null,
      tokens: c?.tokens ?? null,
      contextPct: c?.contextPct ?? null,
    };
    data.sessions.push(session);
    data.branchesBySession.set(id, branches);
    const prs = c && homeRepo ? new Set(c.prs.map((n) => prKey(homeRepo, n))) : undefined;
    if (prs) data.prsBySession.set(id, prs);
    data.localEvents.push(...t.events.flatMap((e) => (e.branch ? keysOf(e.branch) : [null]).map((branch) => ({ ...e, branch, sessionId: id }))));
    return { session, branches, prs };
  };
  for (const [claudeId, { file, modified }] of transcripts) {
    const metadata = desktop.sessions.get(claudeId);
    if (modified < sinceMs && (metadata?.lastActivityAt ?? 0) < sinceMs) continue;
    let read: SessionRead;
    try {
      read = await readSession(file, claudeId, sinceMs);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      if (!existsSync(file)) transcripts.delete(claudeId);
      continue;
    }
    const deletedAt = desktop.deleted.get(claudeId);
    const ended = deletedAt !== undefined && deletedAt >= (metadata?.lastActivityAt ?? 0);
    const c = conductor.get(claudeId);
    const id = c?.id ?? claudeId;
    const t = read.main;
    const own = t && toSession(t, { id, c, metadata, ended, title: c?.title ?? metadata?.title ?? t.title ?? t.firstPrompt });
    if (own) remembered.set(claudeId, own);
    // An agent the session started is an agent of its own on the branches it reached; it ends with its session.
    for (const sub of read.subagents) toSession(sub.read, { id: `${id}/${sub.id}`, ended, title: sub.description ?? sub.read.firstPrompt, subagent: true });
  }
  const since = new Date(sinceMs).toISOString();
  for (const [id, previous] of remembered) {
    if (previous.session.end < since) remembered.delete(id);
    else if (!transcripts.has(id)) {
      data.sessions.push({ ...previous.session, state: "ended", activity_state: null });
      data.branchesBySession.set(previous.session.id, previous.branches);
      if (previous.prs) data.prsBySession.set(previous.session.id, previous.prs);
    }
  }
  for (const [id, s] of desktop.sessions) {
    if (transcripts.has(id) || remembered.has(id) || s.lastActivityAt < sinceMs) continue;
    const home = map.locate(s.cwd);
    if (!home && !inWorkspace(s)) continue;
    const end = new Date(s.lastActivityAt).toISOString();
    const branch = home?.branch ? branchKey(home.repo, home.branch) : null;
    data.sessions.push({
      id,
      tool: "claude-code",
      ...titled(s.title),
      folder: basename(s.cwd),
      branch,
      state: "ended",
      model: null,
      start: new Date(Math.max(sinceMs, Number.isFinite(s.createdAt) ? s.createdAt : s.lastActivityAt)).toISOString(),
      end,
      activity: [],
      branchActivity: {},
      activity_state: null,
      lastWords: null,
      recent: [],
      costUsd: null,
      tokens: null,
      contextPct: null,
    });
    data.branchesBySession.set(id, new Set(branch ? [branch] : []));
  }
  return data;
}

/** Local sessions associated with the board's repositories or workspace. */
export async function collectSessions(sinceMs: number, map: RepoMap, workspace?: string): Promise<SessionData> {
  const data = await collectClaudeSessions(sinceMs, map, { workspace });
  for (const s of [...readOpenCode(sinceMs, map), ...readAntigravity(sinceMs, map)]) {
    if (s.branch) s.branchActivity[s.branch] = s.activity;
    data.sessions.push(s);
    data.branchesBySession.set(s.id, new Set(s.branch ? [s.branch] : []));
  }
  return data;
}
