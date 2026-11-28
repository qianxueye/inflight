import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import type { AgentCommand, LocalBranch } from "../src/model.ts";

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

/** What the branch looks like on this machine compared with what CI and master have seen. */
export async function localBranch(path: string, branch: string, running: Map<string, AgentCommand[]>): Promise<LocalBranch> {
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
    agentCommands: commandsIn(path, running),
    unpushed: hasUpstream ? Number(ahead.out) : null,
    uncommitted: dirty.out ? dirty.out.split("\n").length : 0,
    behindMaster: Number(behind.out) || 0,
    conflicts,
    mergeChecked: merge.code === 0 || merge.code === 1,
  };
}
