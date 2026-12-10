import { execFile, spawn } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { promisify } from "node:util";
import type { AgentCommand, BranchKey, CodexRunState, LocalBranch, Published } from "../src/model.ts";
import { branchKey, WATCHED_OWNERS } from "../src/lib/pipeline.ts";
import { historicalRunState, type CodexRun, type CodexRunView } from "./codex.ts";
import { pool } from "./github.ts";

const run = promisify(execFile);

export async function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<{ out: string; code: number }> {
  try {
    // Agents commit in these worktrees while this runs; an optional index refresh could collide with their index.lock.
    const { stdout } = await run("git", ["--no-optional-locks", "-C", cwd, ...args], { env, maxBuffer: 16 * 1024 * 1024 });
    return { out: stdout.trim(), code: 0 };
  } catch (e) {
    const err = e as { stdout?: string; code?: number };
    // merge-tree exits 1 when the merge has conflicts; its output is still the answer.
    if (typeof err.code === "number") return { out: (err.stdout ?? "").trim(), code: err.code };
    throw e;
  }
}

async function checkMerge(path: string, base: string): Promise<{ out: string; code: number }> {
  const objects = await git(path, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]);
  if (objects.code !== 0) return objects;
  // Merge simulation writes objects. Keep them outside the worktree's repository.
  const scratch = await mkdtemp(join(tmpdir(), "inflight-merge-"));
  try {
    return await git(path, ["merge-tree", "--write-tree", "--name-only", "--no-messages", base, "HEAD"], {
      ...process.env,
      GIT_OBJECT_DIRECTORY: scratch,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: [JSON.stringify(objects.out), process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES].filter(Boolean).join(delimiter),
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Every worktree of a checkout with the branch it has checked out; a detached one has no branch. */
async function worktreesOf(checkout: string): Promise<Array<{ path: string; branch: string | null }>> {
  const { out } = await git(checkout, ["worktree", "list", "--porcelain"]);
  const list: Array<{ path: string; branch: string | null }> = [];
  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) list.push({ path: line.slice("worktree ".length), branch: null });
    if (line.startsWith("branch refs/heads/") && list.length) list.at(-1)!.branch = line.slice("branch refs/heads/".length);
  }
  return list.filter((w) => existsSync(w.path));
}

/** owner/name of a GitHub remote, over https or ssh, when its owner is watched. */
export function watchedRepo(url: string): string | null {
  const m = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!m || !WATCHED_OWNERS.some((o) => o.login === m[1].toLowerCase())) return null;
  return `${m[1]}/${m[2]}`;
}

export interface Worktree {
  path: string;
  /** The repository as the checkout's origin names it. */
  repo: string;
  branch: string | null;
  defaultBranch: string | null;
}

/** The watched checkouts in the workspace and all their worktrees: which repository a path belongs to, and where a branch is. */
export interface RepoMap {
  /** Worktrees with a branch, by branch key; of two clones with the same branch, the first by folder name wins. */
  byBranch: Map<BranchKey, Worktree>;
  /** The worktree a path is in, by the longest root that holds it; else a folder named after a checkout, for one since removed. */
  locate(path: string): Worktree | null;
  /** Worktree branch keys of every repository with a branch of this name. */
  named(branch: string): BranchKey[];
  /** Every watched checkout with all its worktrees, whether or not a branch is checked out in them. */
  checkouts: Checkout[];
}

export interface Checkout {
  path: string;
  repo: string;
  defaultBranch: string | null;
  worktrees: Array<{ path: string; branch: string | null }>;
}

/** Paths as git and the transcripts print them differ in /tmp versus /private/tmp; both spellings are tried. */
function spellings(path: string): string[] {
  const out = [path.replace(/\/+$/, "")];
  try {
    out.push(realpathSync(path));
  } catch {
    if (path.startsWith("/tmp/")) out.push(`/private${path}`);
  }
  return [...new Set(out)];
}

async function defaultBranchOf(checkout: string): Promise<string | null> {
  const head = await git(checkout, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (head.code === 0 && head.out.startsWith("origin/")) return head.out.slice("origin/".length);
  for (const b of ["main", "master"]) if ((await git(checkout, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${b}`])).code === 0) return b;
  return null;
}

/** Worktrees change when agents add or remove one; a minute old is fresh enough. Plain configuration. */
const REPO_MAP_TTL_MS = 60_000;
let repoMapCache: { at: number; key: string; value: RepoMap } | null = null;

/** Direct children of `workspace` whose origin is a watched owner's, plus `extra`; read at most once a minute. */
export async function repoMap(workspace: string, extra: string[]): Promise<RepoMap> {
  const cacheKey = [workspace, ...extra].join("\n");
  if (repoMapCache && repoMapCache.key === cacheKey && Date.now() - repoMapCache.at < REPO_MAP_TTL_MS) return repoMapCache.value;
  const children = existsSync(workspace) ? readdirSync(workspace, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? [join(workspace, d.name)] : [])) : [];
  const candidates = [...new Set([...extra, ...children.sort()])].filter((p) => existsSync(join(p, ".git")));
  const checkouts = await pool(candidates, 8, async (path) => {
    const origin = await git(path, ["remote", "get-url", "origin"]);
    const repo = origin.code === 0 ? watchedRepo(origin.out) : null;
    if (!repo) return null;
    const [defaultBranch, worktrees] = await Promise.all([defaultBranchOf(path), worktreesOf(path)]);
    return { path, repo, defaultBranch, worktrees };
  });
  const byBranch = new Map<BranchKey, Worktree>();
  const roots: Array<{ root: string; wt: Worktree }> = [];
  const names: Array<{ name: string; wt: Worktree }> = [];
  for (const c of checkouts) {
    if (!c) continue;
    names.push({ name: basename(c.path), wt: { path: c.path, repo: c.repo, branch: null, defaultBranch: c.defaultBranch } });
    for (const w of c.worktrees) {
      const wt: Worktree = { path: w.path, repo: c.repo, branch: w.branch, defaultBranch: c.defaultBranch };
      for (const root of spellings(w.path)) if (!roots.some((r) => r.root === root)) roots.push({ root, wt });
      if (w.branch && !byBranch.has(branchKey(c.repo, w.branch))) byBranch.set(branchKey(c.repo, w.branch), wt);
    }
  }
  roots.sort((a, b) => b.root.length - a.root.length);
  names.sort((a, b) => b.name.length - a.name.length);
  const locate = (path: string): Worktree | null => {
    if (!path) return null;
    for (const p of spellings(path)) {
      const hit = roots.find((r) => p === r.root || p.startsWith(`${r.root}/`));
      if (hit) return hit.wt;
    }
    const segs = path.split("/");
    const named = names.find((n) => segs.includes(n.name)) ?? names.find((n) => segs.some((s) => s.startsWith(`${n.name}-`) || s.startsWith(`${n.name}.`)));
    return named?.wt ?? null;
  };
  const named = (branch: string) => [...byBranch].flatMap(([key, wt]) => (wt.branch === branch ? [key] : []));
  const value: RepoMap = { byBranch, locate, named, checkouts: checkouts.flatMap((c) => (c ? [c] : [])) };
  repoMapCache = { at: Date.now(), key: cacheKey, value };
  return value;
}

/** Claude Code runs every command through a shell that sources its snapshot; the path marks a command an agent started. */
const AGENT_SHELL = "/.claude/shell-snapshots/";
/** The command the agent asked for, without the wrapper Claude Code puts around it. */
const AGENT_EVAL = /eval '(.*?)' < \/dev\/null/s;
const COMMAND_CHARS = 200;
/** Full paths: launchd starts the uploader with a PATH that has neither /usr/sbin nor much else. */
const LSOF = "/usr/sbin/lsof";
const PS = "/bin/ps";

/** Agent-started commands running now, by the directory each runs in. */
export async function agentCommands(): Promise<Map<string, AgentCommand[]>> {
  const out = new Map<string, AgentCommand[]>();
  // lsof exits 1 when a listed process has nothing to report; its output is still the answer.
  const lsof = await run(LSOF, ["-a", "-d", "cwd", "-c", "zsh", "-c", "bash", "-Fpn"], { maxBuffer: 16 * 1024 * 1024 }).catch(
    (e: { stdout?: string; code?: number }) => {
      if (e.code === 1 && typeof e.stdout === "string") return { stdout: e.stdout };
      throw e;
    },
  );
  const cwdOf = new Map<string, string>();
  let pid = "";
  for (const line of lsof.stdout.split("\n")) {
    if (line.startsWith("p")) pid = line.slice(1);
    if (line.startsWith("n") && pid) cwdOf.set(pid, line.slice(1));
  }
  if (!cwdOf.size) return out;
  const { stdout } = await run(PS, ["-o", "pid=,lstart=,command=", "-p", [...cwdOf.keys()].join(",")], { maxBuffer: 16 * 1024 * 1024 });
  for (const line of stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(\w{3} \w{3}\s+\d+ [\d:]+ \d{4})\s+(.*)$/.exec(line);
    if (!m || !m[3].includes(AGENT_SHELL)) continue;
    const cwd = cwdOf.get(m[1])!;
    const command = (AGENT_EVAL.exec(m[3])?.[1] ?? m[3]).replace(/\s+/g, " ").slice(0, COMMAND_CHARS);
    const startedAt = new Date(m[2]).toISOString();
    const list = out.get(cwd) ?? [];
    // The wrapper shell and the subshell it forks both match; one command is listed once.
    if (!list.some((c) => c.command === command && c.startedAt === startedAt)) list.push({ command, startedAt });
    out.set(cwd, list);
  }
  return out;
}

/** Commands running in this worktree or a directory inside it. */
export function commandsIn(worktree: string, running: Map<string, AgentCommand[]>): AgentCommand[] {
  return [...running].flatMap(([cwd, list]) => (cwd === worktree || cwd.startsWith(`${worktree}/`) ? list : []));
}

async function commitsSinceRun(path: string, run: CodexRun): Promise<boolean | null> {
  const base = run.base ? await git(path, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${run.base}^{commit}`]) : null;
  const head = base?.code === 0 ? await git(path, ["rev-parse", "HEAD"]) : null;
  // A base naming the branch itself now points at the new tip, so an empty range proves nothing.
  const range = base?.code === 0 && base.out !== head?.out ? [`${base.out}..HEAD`] : ["-20", "HEAD"];
  const commits = await git(path, ["log", "--format=%ct", ...range, "--"]);
  const since = Date.parse(run.started);
  return commits.code === 0 ? commits.out.split("\n").some((timestamp) => timestamp !== "" && Number(timestamp) * 1000 >= since) : null;
}

/** Remote branches listed at most for one commit; enough to find the PR that carries it. Plain configuration. */
const MAX_CONTAINING = 50;

/** Where a ref's commit (HEAD by default) already is: inside the default branch, inside some remote branches, or only on this machine. */
async function publishedHead(path: string, master: string | null, ref = "HEAD"): Promise<Published | null> {
  if (!master) return null;
  const inMain = await git(path, ["merge-base", "--is-ancestor", ref, master]);
  if (inMain.code === 0) return { where: "main" };
  if (inMain.code !== 1) return null;
  const refs = await git(path, ["for-each-ref", "--contains", ref, "--format=%(refname:short)", "refs/remotes/origin/"]);
  if (refs.code !== 0) return null;
  const branches = refs.out.split("\n").filter((r) => r.startsWith("origin/") && r !== "origin/HEAD").map((r) => r.slice("origin/".length));
  return branches.length ? { where: "pushed", branches: branches.slice(0, MAX_CONTAINING) } : { where: "local" };
}

/**
 * The open PR branch whose origin tip is in `ref`'s history and not in main: a fold round branched from a PR's head
 * builds on it. Of several, the one nearest `ref`; null when none is, when two are equally near, or when git failed.
 */
export async function prHeadBelow(path: string, master: string, ref: string, openBranches: string[], own: string): Promise<string | null> {
  const open = new Set(openBranches.filter((b) => b !== own));
  if (!open.size) return null;
  const merged = await git(path, ["for-each-ref", "--merged", ref, "--no-merged", master, "--format=%(refname:lstrip=3)%09%(objectname)", "refs/remotes/origin/"]);
  if (merged.code !== 0) return null;
  const tips = merged.out.split("\n").flatMap((line) => {
    const [branch, oid] = line.split("\t");
    return branch && oid && open.has(branch) ? [{ branch, oid }] : [];
  });
  if (tips.length <= 1) return tips[0]?.branch ?? null;
  const near = await Promise.all(tips.map(async (tip) => ({ ...tip, count: await git(path, ["rev-list", "--count", `${tip.oid}..${ref}`]) })));
  if (near.some((n) => n.count.code !== 0)) return null;
  const sorted = near.map((n) => ({ branch: n.branch, count: Number(n.count.out) })).sort((a, b) => a.count - b.count);
  return sorted[0].count < sorted[1].count ? sorted[0].branch : null;
}

/** Each non-merge commit's `git patch-id --stable` over a range, by commit; null when git failed. */
export async function patchIds(path: string, range: string): Promise<Map<string, string> | null> {
  const log = spawn("git", ["--no-optional-locks", "-C", path, "log", "--no-merges", "-p", "--format=commit %H", range, "--"], { stdio: ["ignore", "pipe", "ignore"] });
  const ids = spawn("git", ["-C", path, "patch-id", "--stable"], { stdio: ["pipe", "pipe", "ignore"] });
  log.stdout.pipe(ids.stdin);
  let out = "";
  ids.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
  const exit = (p: ReturnType<typeof spawn>) => new Promise<number | null>((r) => p.on("error", () => r(-1)).on("close", (code) => r(code)));
  const [a, b] = await Promise.all([exit(log), exit(ids)]);
  if (a !== 0 || b !== 0) return null;
  return new Map(out.split("\n").flatMap((line) => {
    const [id, commit] = line.split(" ");
    return id && commit ? [[commit, id] as const] : [];
  }));
}

/** Patch ids of an open PR branch's commits beyond main, by the branch tip: a tip rarely moves and a big PR takes seconds. */
const tipPatches = new Map<string, Promise<Set<string> | null>>();
const TIP_PATCHES_KEPT = 300;

async function branchPatches(path: string, master: string, branch: string): Promise<Set<string> | null> {
  const tip = await git(path, ["rev-parse", "--verify", "--quiet", "--end-of-options", `origin/${branch}^{commit}`]);
  if (tip.code !== 0) return null;
  let read = tipPatches.get(tip.out);
  if (!read) {
    read = patchIds(path, `${master}..${tip.out}`).then((ids) => (ids ? new Set(ids.values()) : null));
    tipPatches.set(tip.out, read);
    if (tipPatches.size > TIP_PATCHES_KEPT) tipPatches.delete(tipPatches.keys().next().value!);
  }
  return read;
}

/**
 * A ref's (HEAD by default) own commits matched by patch content: whether main has an equal patch for each, which open PR branches carry
 * all the rest, and how many have an equal patch nowhere. A cherry-picked commit is the same work under another id.
 */
export async function copiesOf(path: string, master: string, openBranches: string[], ref = "HEAD"): Promise<{ commits: number; unmatched: number; allInMain: boolean; carriers: string[] } | null> {
  const own = await patchIds(path, `${master}..${ref}`);
  if (!own?.size) return null;
  const cherry = await git(path, ["cherry", master, ref]);
  if (cherry.code !== 0) return null;
  const inMain = new Set(cherry.out.split("\n").flatMap((l) => (l.startsWith("- ") ? [l.slice(2)] : [])));
  const sets = await pool(openBranches, 4, async (b) => [b, await branchPatches(path, master, b)] as const);
  let unmatched = 0;
  let carriers = sets.flatMap(([b, s]) => (s ? [b] : []));
  for (const [commit, id] of own) {
    if (inMain.has(commit)) continue;
    const holders = sets.flatMap(([b, s]) => (s?.has(id) ? [b] : []));
    if (!holders.length) unmatched++;
    carriers = carriers.filter((b) => holders.includes(b));
  }
  const allInMain = [...own.keys()].every((c) => inMain.has(c));
  return { commits: own.size, unmatched, allInMain, carriers: allInMain ? [] : carriers };
}

/** What the branch looks like compared with what CI and the default branch have seen, with its newest runs first as input. */
export async function localBranch(wt: Worktree & { branch: string }, running: Map<string, AgentCommand[]>, views: CodexRunView[] = [], openBranches: string[] = []): Promise<LocalBranch> {
  const { path, branch } = wt;
  const latest = views[0];
  const upstream = `origin/${branch}`;
  // Without a known default branch nothing can be compared with it: every count is unknown, never zero.
  const MASTER = wt.defaultBranch ? `origin/${wt.defaultBranch}` : null;
  const unknown = Promise.resolve({ out: "", code: 128 });
  const hasUpstream = (await git(path, ["rev-parse", "--verify", "--quiet", upstream])).code === 0;
  const [ahead, dirty, behind, merge, own, head, committed, published, buildsOn] = await Promise.all([
    hasUpstream ? git(path, ["rev-list", "--count", `${upstream}..HEAD`]) : Promise.resolve({ out: "", code: 1 }),
    git(path, ["status", "--porcelain"]),
    MASTER ? git(path, ["rev-list", "--count", `HEAD..${MASTER}`]) : unknown,
    MASTER ? checkMerge(path, MASTER) : unknown,
    MASTER ? git(path, ["rev-list", "--count", `${MASTER}..HEAD`]) : unknown,
    git(path, ["log", "-1", "--format=%ct%n%(trailers:key=Co-Authored-By,valueonly)", "HEAD", "--"]),
    latest?.state === "none" && latest.run.state === "done" ? commitsSinceRun(path, latest.run) : null,
    publishedHead(path, MASTER),
    MASTER ? prHeadBelow(path, MASTER, "HEAD", openBranches, branch) : null,
  ]);
  // merge-tree prints the tree id first, then one conflicted path per line.
  const conflicts = merge.code === 1 ? merge.out.split("\n").slice(1).filter(Boolean) : [];
  const uncommitted = dirty.code !== 0 ? null : dirty.out ? dirty.out.split("\n").length : 0;
  let state = latest?.state === "superseded" ? historicalRunState(latest.run) : latest?.state;
  if (committed === true) state = "committed";
  if (latest?.state === "none" && latest.run.state === "done" && committed !== true) {
    if (committed === null || uncommitted === null) state = "unknown";
    else if (uncommitted > 0) state = "awaiting";
    else if (latest.run.host && (latest.run.changed_files ?? 0) > 0) state = "output-not-in-worktree";
  }
  if (latest?.worktree && !existsSync(path)) state = "gone";
  // Work that reached main or a PR as a cherry-pick has other commit ids: matched by patch, it is as much there.
  let where = published;
  let onlyHere: number | null = null;
  if (MASTER && state === "committed" && (published?.where === "local" || published?.where === "pushed")) {
    const copies = await copiesOf(path, MASTER, openBranches.filter((b) => b !== branch));
    if (copies?.allInMain) where = { where: "main" };
    else if (copies?.carriers.length) where = { where: "pushed", branches: copies.carriers };
    else if (copies && copies.unmatched < copies.commits) onlyHere = copies.unmatched;
  }
  return {
    repo: wt.repo,
    branch,
    defaultBranch: wt.defaultBranch,
    worktree: path,
    agentCommands: commandsIn(path, running),
    unpushed: ahead.code === 0 ? Number(ahead.out) : null,
    published: where,
    onlyHere,
    buildsOn,
    uncommitted,
    lastCommitAt: head.code === 0 && head.out ? new Date(Number(head.out.split("\n")[0]) * 1000).toISOString() : null,
    lastCommitBy: head.code === 0 ? head.out.split("\n")[1]?.replace(/<[^>]*>/, "").trim() || null : null,
    ...runFields(views, state),
    behindMaster: behind.code !== 0 ? null : Number(behind.out),
    aheadMain: own.code !== 0 ? null : Number(own.out),
    conflicts,
    mergeChecked: merge.code === 0 || merge.code === 1,
  };
}

/** A branch only a node's Codex runs know: this Mac has no worktree for it, so every git fact is unknown. */
export function nodeBranch(repo: string, branch: string, views: CodexRunView[]): LocalBranch {
  const latest = views[0];
  const state = latest.state === "superseded" ? historicalRunState(latest.run) : latest.state === "none" ? "unknown" : latest.state;
  return {
    repo,
    branch,
    defaultBranch: null,
    worktree: [latest.run.host, latest.run.remote_dir ?? latest.run.wt].filter(Boolean).join(":"),
    agentCommands: [],
    unpushed: null,
    uncommitted: null,
    lastCommitAt: null,
    ...runFields(views, state),
    behindMaster: null,
    aheadMain: null,
    conflicts: [],
    mergeChecked: false,
  };
}

/**
 * A worktree's last git read with its runs taken from the current views, standing in while a newer read is pending;
 * a finished run's git-derived state is known only for the run that read saw.
 */
export function standIn(prior: LocalBranch, views: CodexRunView[]): LocalBranch {
  const latest = views[0];
  const state = !latest ? undefined
    : latest.state === "superseded" ? historicalRunState(latest.run)
    : latest.state !== "none" ? latest.state
    : prior.run?.task === latest.run.task && prior.run.since === new Date(latest.run.started).toISOString() ? prior.run.state
    : "unknown";
  return { ...prior, ...runFields(views, state) };
}

function runFields(views: CodexRunView[], state: CodexRunState | undefined): Pick<LocalBranch, "run" | "runs"> {
  const latest = views[0];
  return {
    run: latest && state ? {
      state,
      task: latest.run.task,
      since: new Date(latest.run.started).toISOString(),
      ...(state === "running" && latest.etaSeconds !== undefined ? { etaSeconds: latest.etaSeconds } : {}),
      ...(state === "stopped" ? { endedAt: new Date(latest.end).toISOString(), ...(latest.supersededBy ? { supersededBy: latest.supersededBy } : {}) } : {}),
    } : null,
    runs: views.slice(0, 12).map((view, i) => {
      const runState = i === 0 && state ? state : historicalRunState(view.run);
      return {
        task: view.run.task,
        model: view.run.model || null,
        effort: view.run.effort || null,
        start: new Date(view.run.started).toISOString(),
        end: runState === "running" ? null : new Date(view.end).toISOString(),
        state: runState,
        ...(runState === "stopped" && view.supersededBy ? { supersededBy: view.supersededBy } : {}),
      };
    }).reverse(),
  };
}
