import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import type { LocalBranch } from "../src/model.ts";

const run = promisify(execFile);
const MASTER = "origin/master";

async function git(cwd: string, args: string[]): Promise<{ out: string; code: number }> {
  try {
    const { stdout } = await run("git", ["-C", cwd, ...args], { maxBuffer: 16 * 1024 * 1024 });
    return { out: stdout.trim(), code: 0 };
  } catch (e) {
    const err = e as { stdout?: string; code?: number };
    // merge-tree exits 1 when the merge has conflicts; its output is still the answer.
    if (typeof err.code === "number") return { out: (err.stdout ?? "").trim(), code: err.code };
    throw e;
  }
}

/** Every worktree of the repo, keyed by the branch it has checked out. */
export async function worktreesByBranch(repoRoot: string): Promise<Map<string, string>> {
  const { out } = await git(repoRoot, ["worktree", "list", "--porcelain"]);
  const map = new Map<string, string>();
  let path = "";
  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
    if (line.startsWith("branch refs/heads/") && existsSync(path)) map.set(line.slice("branch refs/heads/".length), path);
  }
  return map;
}

/** What the branch looks like on this machine compared with what CI and master have seen. */
export async function localBranch(path: string, branch: string): Promise<LocalBranch> {
  const upstream = `origin/${branch}`;
  const hasUpstream = (await git(path, ["rev-parse", "--verify", "--quiet", upstream])).code === 0;
  const [ahead, dirty, behind, merge] = await Promise.all([
    hasUpstream ? git(path, ["rev-list", "--count", `${upstream}..HEAD`]) : Promise.resolve({ out: "", code: 1 }),
    git(path, ["status", "--porcelain"]),
    git(path, ["rev-list", "--count", `HEAD..${MASTER}`]),
    git(path, ["merge-tree", "--write-tree", "--name-only", "--no-messages", MASTER, "HEAD"]),
  ]);
  // merge-tree prints the tree id first, then one conflicted path per line.
  const conflicts = merge.code === 1 ? merge.out.split("\n").slice(1).filter(Boolean) : [];
  return {
    worktree: path,
    unpushed: hasUpstream ? Number(ahead.out) : null,
    uncommitted: dirty.out ? dirty.out.split("\n").length : 0,
    behindMaster: Number(behind.out) || 0,
    conflicts,
    mergeChecked: merge.code === 0 || merge.code === 1,
  };
}
