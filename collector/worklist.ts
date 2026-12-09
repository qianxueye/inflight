// The worklist: one verdict for every local branch with commits that are on no origin ref, and for every open draft PR.
import { createHash } from "node:crypto";
import type { AgentCommand } from "../src/model.ts";
import { pool } from "./github.ts";
import { commandsIn, copiesOf, git, prHeadBelow, type Checkout } from "./local.ts";

/** Readers treat a worklist file older than this as stale. Plain configuration. */
export const WORKLIST_STALE_MS = 15 * 60_000;

/** Ref facts are read this many at a time. Plain configuration. */
const REF_READS = 4;

export type BranchVerdict = "in-use" | "in-main" | "stale-copy" | "carried" | "split" | "unique" | "unknown";

/** An open PR as GitHub reports it. */
export interface OpenPr {
  number: number;
  title: string;
  branch: string;
  draft: boolean;
  mergeable: string;
  updatedAt: string;
  unresolvedThreads: number;
}

type Copies = NonNullable<Awaited<ReturnType<typeof copiesOf>>>;

export interface BranchRow {
  repo: string;
  checkout: string;
  branch: string;
  verdict: BranchVerdict;
  /** What the verdict would be without an agent or dirty files on the worktree; equals `verdict` otherwise. */
  underlying: BranchVerdict;
  worktree: string | null;
  /**
   * The PR the branch's work is for: the number its name carries (`tmp/att-N-…`, `land/N`, `att-N`), else the open PR
   * its newest dispatch named, else the open PR whose head it builds on.
   */
  pr: number | null;
  /** Commits on the ref that no origin ref has. */
  unpushed: number;
  /** Commits on the ref that origin's default branch does not have. */
  aheadMain: number | null;
  /** The ref's non-merge commits beyond main, and how many of them have an equal patch nowhere. */
  commits: number | null;
  unmatched: number | null;
  /** Branches that hold every commit not in main: the origin copy for a stale-copy, open PR heads for carried. */
  carriers: Array<{ branch: string; pr: number | null }>;
  newestCommitAt: string;
  ageHours: number;
  dirtyFiles: number | null;
  agentCommands: number;
}

export interface DraftRow {
  repo: string;
  number: number;
  title: string;
  branch: string;
  verdict: string;
  waitsOn: number | null;
  /** The ruling behind a deferred-theme verdict. */
  ruling: string | null;
  updatedAt: string;
  ageHours: number;
}

/** A PR that waits on a ruling, not on code. */
export interface DeferredTheme {
  repo: string;
  pr: number;
  ruling: string;
}

const NAME_PR = [/^(?:tmp\/)?att-(\d+)(?:-|$)/, /^land\/(\d+)(?:-|$)/];

/** The PR number a branch name carries, for the names agents and the train give. */
export function prOfBranchName(branch: string): number | null {
  for (const pattern of NAME_PR) {
    const m = pattern.exec(branch);
    if (m) return Number(m[1]);
  }
  return null;
}

/** One verdict from the facts; git failures stay "unknown", never in-main, carried or stale-copy. */
export function branchVerdict(f: { inUse: boolean; own: string; ahead: number | null; copies: Copies | null; openPrsKnown: boolean }): BranchVerdict {
  if (f.inUse) return "in-use";
  if (f.ahead === 0) return "in-main";
  if (!f.copies) return "unknown";
  if (f.copies.allInMain) return "in-main";
  if (f.copies.carriers.includes(f.own)) return "stale-copy";
  if (f.copies.carriers.length) return "carried";
  // Without the open PR list a commit may only look unmatched.
  if (!f.openPrsKnown) return "unknown";
  return f.copies.unmatched > 0 ? "unique" : "split";
}

interface RefFacts {
  /** Null when git could not count. */
  unpushed: number | null;
  ahead: number | null;
  copies: Copies | null;
  buildsOn: string | null;
}

/** Patch facts per own tip, main tip and the tips of the open PR heads and the own origin copy: read again only when one moves. */
const patchCache = new Map<string, { signature: string; ahead: number | null; copies: Copies | null; buildsOn: string | null }>();

async function refFacts(path: string, master: string | null, branch: string, open: string[], signature: string): Promise<RefFacts> {
  const ref = `refs/heads/${branch}`;
  const unpushed = await git(path, ["rev-list", "--count", ref, "--not", "--remotes=origin"]);
  if (unpushed.code !== 0) return { unpushed: null, ahead: null, copies: null, buildsOn: null };
  const count = Number(unpushed.out);
  if (count === 0 || !master) return { unpushed: count, ahead: null, copies: null, buildsOn: null };
  const key = `${path}\0${ref}`;
  const hit = patchCache.get(key);
  if (hit?.signature === signature) return { unpushed: count, ahead: hit.ahead, copies: hit.copies, buildsOn: hit.buildsOn };
  const [ahead, copies, buildsOn] = await Promise.all([
    git(path, ["rev-list", "--count", `${master}..${ref}`]),
    copiesOf(path, master, [...new Set([...open.filter((b) => b !== branch), branch])], ref),
    prHeadBelow(path, master, ref, open, branch),
  ]);
  const found = { signature, ahead: ahead.code === 0 ? Number(ahead.out) : null, copies, buildsOn };
  patchCache.set(key, found);
  return { unpushed: count, ahead: found.ahead, copies, buildsOn };
}

export interface BranchRowInput {
  checkouts: Checkout[];
  running: Map<string, AgentCommand[]>;
  /** The open PRs by repo; a repo missing from it has an unknown list. */
  openPrs: Map<string, OpenPr[]>;
  /** The PR each branch's newest dispatch named, from the event spool. */
  dispatched: Map<string, number>;
  now: number;
}

/** A row for every ref in refs/heads of each checkout that has commits on no origin ref. */
export async function branchRows(input: BranchRowInput): Promise<BranchRow[]> {
  const rows: BranchRow[] = [];
  const live = new Set<string>();
  for (const c of input.checkouts) {
    const list = await git(c.path, ["for-each-ref", "refs/heads", "--format=%(refname:lstrip=2)%09%(committerdate:unix)"]);
    if (list.code !== 0) continue;
    const master = c.defaultBranch ? `origin/${c.defaultBranch}` : null;
    const tips = await Promise.all([
      git(c.path, ["for-each-ref", "refs/heads", "refs/remotes/origin", "--format=%(refname) %(objectname)"]),
      ...(master ? [git(c.path, ["rev-parse", "--verify", "--quiet", master])] : []),
    ]);
    const prs = input.openPrs.get(c.repo) ?? null;
    const open = (prs ?? []).map((p) => p.branch);
    const prOf = new Map((prs ?? []).map((p) => [p.branch, p.number]));
    const tipOf = new Map(tips[0].out.split("\n").map((l) => l.split(" ") as [string, string]));
    const shared = JSON.stringify([tips[1]?.out, open.map((b) => tipOf.get(`refs/remotes/origin/${b}`))]);
    const worktreeOf = new Map(c.worktrees.flatMap((w) => (w.branch ? [[w.branch, w.path] as const] : [])));
    const refs = list.out.split("\n").flatMap((line) => {
      const [branch, at] = line.split("\t");
      return branch ? [{ branch, at: Number(at) }] : [];
    });
    const built = await pool(refs, REF_READS, async ({ branch, at }) => {
      live.add(`${c.path}\0refs/heads/${branch}`);
      const own = JSON.stringify([tipOf.get(`refs/heads/${branch}`), tipOf.get(`refs/remotes/origin/${branch}`)]);
      const facts = await refFacts(c.path, master, branch, open, createHash("sha1").update(`${shared}${own}`).digest("hex"));
      if (facts.unpushed === 0) return null;
      const worktree = worktreeOf.get(branch) ?? null;
      const dirty = worktree ? await git(worktree, ["status", "--porcelain"]) : null;
      const dirtyFiles = dirty ? (dirty.code === 0 ? (dirty.out ? dirty.out.split("\n").length : 0) : null) : null;
      const commands = worktree ? commandsIn(worktree, input.running).length : 0;
      const verdictInput = { own: branch, ahead: facts.ahead, copies: facts.copies, openPrsKnown: prs !== null };
      const underlying = branchVerdict({ ...verdictInput, inUse: false });
      const carriers = (facts.copies?.carriers ?? []).map((b) => ({ branch: b, pr: prOf.get(b) ?? null }));
      const row: BranchRow = {
        repo: c.repo,
        checkout: c.path,
        branch,
        verdict: facts.unpushed === null ? "unknown" : branchVerdict({ ...verdictInput, inUse: (dirtyFiles ?? 0) > 0 || commands > 0 }),
        underlying: facts.unpushed === null ? "unknown" : underlying,
        worktree,
        pr: prOfBranchName(branch) ?? prs?.find((p) => p.number === input.dispatched.get(branch))?.number ?? (facts.buildsOn ? prOf.get(facts.buildsOn) : null) ?? null,
        unpushed: facts.unpushed ?? 0,
        aheadMain: facts.ahead,
        commits: facts.copies?.commits ?? null,
        unmatched: facts.copies?.unmatched ?? null,
        carriers: underlying === "in-main" ? [] : carriers,
        newestCommitAt: new Date(at * 1000).toISOString(),
        ageHours: Math.max(0, Math.round((input.now - at * 1000) / 3_600_000)),
        dirtyFiles,
        agentCommands: commands,
      };
      return row;
    });
    for (const row of built) if (row) rows.push(row);
  }
  for (const key of patchCache.keys()) if (!live.has(key)) patchCache.delete(key);
  return rows;
}

/** "wait #N" marks in the queue record, by the PR that waits. Only the `#N` form names a PR. */
export function queueWaits(body: string): { waits: Map<number, number>; other: number[] } {
  const waits = new Map<number, number>();
  const other: number[] = [];
  for (const line of body.split("\n")) {
    const m = /^\s*[\w.]+\.\s+\[wait ([^\]]*)\]\s*\{[^}]*\bpr=#(\d+)/.exec(line);
    if (!m) continue;
    const on = /^#(\d+)$/.exec(m[1].trim());
    if (on) waits.set(Number(m[2]), Number(on[1]));
    else other.push(Number(m[2]));
  }
  return { waits, other };
}

/** A draft PR's verdict: the first that applies of conflict, threads, waits, deferred-theme, idle. */
export function draftRows(repo: string, prs: OpenPr[], waits: Map<number, number>, deferred: DeferredTheme[], now: number): DraftRow[] {
  return prs.filter((p) => p.draft).map((p) => {
    const theme = deferred.find((d) => d.repo === repo && d.pr === p.number);
    const waitsOn = waits.get(p.number) ?? null;
    const verdict = p.mergeable === "CONFLICTING" ? "conflict"
      : p.unresolvedThreads > 0 ? "threads"
      : waitsOn !== null ? `waits #${waitsOn}`
      : theme ? "deferred-theme"
      : "idle";
    return {
      repo,
      number: p.number,
      title: p.title,
      branch: p.branch,
      verdict,
      waitsOn,
      ruling: theme?.ruling ?? null,
      updatedAt: p.updatedAt,
      ageHours: Math.max(0, Math.round((now - Date.parse(p.updatedAt)) / 3_600_000)),
    };
  });
}
