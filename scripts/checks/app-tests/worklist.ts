// The worklist: a verdict for every local ref with commits on no origin ref, and for every draft PR.
import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { branchRows, branchVerdict, draftRows, prOfBranchName, queueWaits, type OpenPr } from "../../../collector/worklist.ts";

const temp = mkdtempSync(join(tmpdir(), "inflight-worklist-"));
process.on("exit", () => rmSync(temp, { recursive: true, force: true }));
const main = join(temp, "main");
const inuse = join(temp, "inuse");
const repo = "acme/engine";

function git(path: string, args: string[], at = "2026-11-20T10:00:00Z"): string {
  return execFileSync("git", ["--no-optional-locks", "-C", path, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "t@example.invalid", GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
  }).trim();
}
function commit(path: string, file: string, at?: string): string {
  writeFileSync(join(path, file), `${file}\n`);
  git(path, ["add", file]);
  git(path, ["commit", "-q", "-m", `add ${file}`], at);
  return git(path, ["rev-parse", "HEAD"]);
}

execFileSync("mkdir", [main]);
git(main, ["init", "-q", "--initial-branch=main"]);
const base = commit(main, "base.txt");
const fork = (name: string) => git(main, ["switch", "-q", "-c", name, base]);
fork("done");
const a = commit(main, "a.txt");
fork("carried");
const b = commit(main, "b.txt");
fork("pr-1");
git(main, ["cherry-pick", b], "2026-11-21T01:00:00Z");
commit(main, "c.txt");
git(main, ["update-ref", "refs/remotes/origin/pr-1", "HEAD"]);
fork("stale");
const s = commit(main, "s.txt");
fork("stale-origin");
git(main, ["cherry-pick", s], "2026-11-21T02:00:00Z");
commit(main, "t.txt");
git(main, ["update-ref", "refs/remotes/origin/stale", "HEAD"]);
fork("uniq");
commit(main, "u1.txt", "2026-11-18T10:00:00Z");
commit(main, "u2.txt", "2026-11-19T10:00:00Z");
fork("pushed");
commit(main, "p.txt");
git(main, ["update-ref", "refs/remotes/origin/pushed", "HEAD"]);
fork("pr-2");
commit(main, "q.txt");
git(main, ["update-ref", "refs/remotes/origin/pr-2", "HEAD"]);
commit(main, "q3.txt");
git(main, ["update-ref", "refs/remotes/origin/pr-3", "HEAD"]);
git(main, ["switch", "-q", "-c", "fold"]);
commit(main, "r.txt");
fork("told");
commit(main, "w.txt");
git(main, ["update-ref", "refs/remotes/origin/old-pr", base]);
git(main, ["switch", "-q", "main"]);
commit(main, "m.txt");
git(main, ["cherry-pick", a]);
git(main, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
git(main, ["branch", "-q", "-D", "pr-1", "stale-origin"]);
git(main, ["worktree", "add", "-q", "-b", "inuse", inuse, base]);
commit(inuse, "v.txt");
writeFileSync(join(inuse, "dirty.txt"), "x\n");

const open = (number: number, branch: string): OpenPr => ({ number, title: branch, branch, draft: false, mergeable: "MERGEABLE", updatedAt: "2026-11-20T00:00:00Z", unresolvedThreads: 0 });
const prs: OpenPr[] = [{ ...open(1, "pr-1"), title: "carries b" }, open(2, "pr-2"), open(3, "pr-3"), open(5, "old-pr")];
const checkout = { path: main, repo, defaultBranch: "main", worktrees: [{ path: main, branch: "main" }, { path: inuse, branch: "inuse" }] };
const rows = await branchRows({ checkouts: [checkout], running: new Map(), openPrs: new Map([[repo, prs]]), dispatched: new Map([["told", 1], ["uniq", 99]]), now: Date.parse("2026-11-21T10:00:00Z") });
const by = new Map(rows.map((r) => [r.branch, r]));

strictEqual(by.get("done")?.verdict, "in-main", "a branch whose commit main holds as a cherry-pick, with no worktree");
strictEqual(by.get("carried")?.verdict, "carried");
deepStrictEqual(by.get("carried")?.carriers, [{ branch: "pr-1", pr: 1 }]);
strictEqual(by.get("stale")?.verdict, "stale-copy");
const uniq = by.get("uniq");
strictEqual(uniq?.verdict, "unique");
strictEqual(uniq?.unmatched, 2);
strictEqual(uniq?.newestCommitAt, "2026-11-19T10:00:00.000Z");
strictEqual(uniq?.ageHours, 48);
strictEqual(by.get("inuse")?.verdict, "in-use");
strictEqual(by.get("inuse")?.underlying, "unique", "in-use keeps the unmatched count visible");
strictEqual(by.get("inuse")?.worktree, inuse);
ok(!by.has("pushed") && !by.has("main"), "a ref that origin has is not listed");
console.log("PASS rows for refs with no worktree, by verdict");

strictEqual(by.get("fold")?.pr, 3, "a branch on an open PR's head is that PR's work, the nearest of a stack");
strictEqual(by.get("told")?.pr, 1, "a branch its dispatch named an open PR for is that PR's work");
strictEqual(by.get("uniq")?.pr, null, "neither a dispatch naming a PR that is not open nor a PR head main holds names a PR");
console.log("PASS a branch's PR from its dispatch or the PR head it builds on");

strictEqual(branchVerdict({ inUse: false, own: "x", ahead: 2, copies: null, openPrsKnown: true }), "unknown", "a failed git read is unknown, never in-main");
strictEqual(branchVerdict({ inUse: false, own: "x", ahead: 2, copies: { commits: 1, unmatched: 1, allInMain: false, carriers: [] }, openPrsKnown: false }), "unknown", "without the PR list nothing is called unique");
console.log("PASS unknown stays unknown");

deepStrictEqual([prOfBranchName("tmp/att-4411-fix"), prOfBranchName("land/4420"), prOfBranchName("att-7"), prOfBranchName("fix/att-9")], [4411, 4420, 7, null]);
const queue = "1. [done] {pr=#1 base=main}\n10d. [wait #3811] {pr=#4100 base=main} text\n13. [wait 25.249] {pr=#4200} text\n18. [wait #3811] {} no pr\n";
const q = queueWaits(queue);
deepStrictEqual([...q.waits], [[4100, 3811]]);
deepStrictEqual(q.other, [4200]);
const draft = (number: number, patch: Partial<OpenPr> = {}): OpenPr => ({ number, title: `pr ${number}`, branch: `b${number}`, draft: true, mergeable: "MERGEABLE", updatedAt: "2026-11-20T10:00:00Z", unresolvedThreads: 0, ...patch });
const drafts = draftRows(repo, [draft(1, { mergeable: "CONFLICTING", unresolvedThreads: 2 }), draft(2, { unresolvedThreads: 1 }), draft(4100), draft(4382), draft(5), draft(6, { draft: false })], q.waits, [{ repo, pr: 4382, ruling: "rul-x" }], Date.parse("2026-11-21T10:00:00Z"));
deepStrictEqual(drafts.map((d) => d.verdict), ["conflict", "threads", "waits #3811", "deferred-theme", "idle"]);
strictEqual(drafts[3].ruling, "rul-x");
strictEqual(drafts[4].ageHours, 24);
console.log("PASS draft verdicts");
