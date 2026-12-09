import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorDetail } from "../../../collector/auth.ts";
import { applyCloudEvent, CLOUD_LEASE_MS, cloudSession, parseCloudEvent, withCloud, type CloudRecord } from "../../../collector/cloud.ts";
import { assemble, releaseStatus, type GithubData, type LocalData } from "../../../collector/assemble.ts";
import { codexRunViews, codexSessions, etaForRunning, type CodexRun } from "../../../collector/codex.ts";
import { ofCurrentAttempt, type GhRun, type GqlPr } from "../../../collector/github.ts";
import { cachedJobs } from "../../../collector/github-state.ts";
import { localBranch, nodeBranch, standIn, type RepoMap } from "../../../collector/local.ts";
import { addReport, clearReports, parseReport, REPORT_GRACE_MS, takeReports, withReports } from "../../../collector/reported.ts";
import { collectClaudeSessions, windowStart } from "../../../collector/sessions.ts";
import { buildRows } from "../../../src/lib/derive.ts";
import { prStateLabel } from "../../../src/lib/explain.ts";
import { gapStates } from "../../../src/lib/gap-states.ts";
import { setLocale } from "../../../src/lib/i18n.ts";
import { branchTag, localChip, localChipPlace } from "../../../src/lib/local-work.ts";
import { branchKey } from "../../../src/lib/pipeline.ts";
import { localize } from "../../../src/lib/snapshot-text.ts";
import { formatDuration } from "../../../src/lib/time.ts";
import type { LocalBranch, Published, Release, Session, Span } from "../../../src/model.ts";

const temp = mkdtempSync(join(tmpdir(), "inflight-run-state-"));
const repo = "acme/engine";
const branch = "task";
const key = branchKey(repo, branch);
const started = "2026-11-29T11:30:00.000Z";
const since = Date.parse("2026-11-28T05:42:00Z");
const now = Date.parse("2026-11-29T11:43:00Z");
const wt = { path: join(temp, "task"), repo, branch, defaultBranch: "main" };
const map: RepoMap = {
  byBranch: new Map([[key, wt]]),
  locate: (path) => path === wt.path ? wt : null,
  named: (name) => name === branch ? [key] : [],
  checkouts: [],
};

function git(path: string, args: string[], at = "2026-11-29T11:00:00Z"): string {
  return execFileSync("git", ["--no-optional-locks", "-C", path, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
      GIT_AUTHOR_DATE: at,
      GIT_COMMITTER_DATE: at,
    },
  }).trim();
}

let base: string;
function run(patch: Partial<CodexRun> = {}): CodexRun {
  return {
    repo: "inflight", task: "sample-task", state: "done", host: null, pid: null, base, branch,
    wt: wt.path, started, elapsed_s: 60, changed_files: null, model: "model", effort: "medium", ...patch,
  };
}

const views = (...runs: CodexRun[]) => codexRunViews(runs, since, now);
const scan = (...runs: CodexRun[]) => localBranch(wt, new Map(), views(...runs));

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  passed++;
  console.log(`PASS ${name}`);
}

const stats = { checks: 0, queue: 0, verify: 0, deploy: 0 };
let uploadedWork: LocalData["work"];

function snapshot(lb: LocalBranch, ...gql: GqlPr[]) {
  const at = new Date(now).toISOString();
  const gh: GithubData = {
    sinceMs: since, gql, runs: [], jobsByRun: {}, stats: { medians: stats, p90: stats }, workflows: {}, runErrors: {},
    fetchedAt: at, registry: { builds: {}, live: [], readAt: at }, releases: [], releaseError: null, readErrors: {},
  };
  const local: LocalData = {
    collectedAt: at, sessions: [], branchesBySession: {}, prsBySession: {}, localEvents: [],
    branches: { [key]: lb }, train: null, owner: null, demo: null, images: null, work: uploadedWork,
  };
  return assemble(gh, local, null, null);
}

function pullRequest(state: GqlPr["state"]): GqlPr {
  const old = "2026-11-20T11:00:00.000Z";
  return {
    number: 1, updatedAt: old, repository: { nameWithOwner: repo, defaultBranchRef: { name: "main" } },
    title: "Test PR", url: "https://github.com/acme/engine/pull/1", state, isDraft: false,
    createdAt: state === "OPEN" ? started : old, mergedAt: state === "MERGED" ? old : null,
    headRefName: branch, baseRefName: "main", additions: 1, deletions: 0, changedFiles: 1,
    mergeStateStatus: "CLEAN", mergeCommit: null, statusCheckRollup: state === "OPEN" ? { state: "PENDING" } : null,
    mergeQueueEntry: null, reviewThreads: { nodes: [] }, timelineItems: { nodes: [] },
  };
}

try {
  git(temp, ["init", "-q", "--initial-branch=main"]);
  git(temp, ["commit", "-q", "--allow-empty", "-m", "base"]);
  base = git(temp, ["rev-parse", "HEAD"]);
  git(temp, ["update-ref", "refs/remotes/origin/main", base]);
  git(temp, ["update-ref", "refs/remotes/origin/task", base]);
  git(temp, ["switch", "-q", "-c", "integration"]);
  writeFileSync(join(temp, "merge.txt"), "merge input\n");
  git(temp, ["add", "merge.txt"]);
  git(temp, ["commit", "-q", "-m", "merge input"]);
  git(temp, ["switch", "-q", "main"]);
  git(temp, ["worktree", "add", "-q", "-b", branch, wt.path]);
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;

  await check("branch tags use the final segment without issue prefixes", () => {
    strictEqual(branchTag("fix/25343-held-crossing-baseline"), "held-cro");
    strictEqual(branchTag("feat/exit-attempts-report"), "exit-att");
    strictEqual(branchTag("3899-per-symbol-open-read"), "per-symb");
    strictEqual(branchTag("demo/1967"), "1967");
    strictEqual(branchTag("fix/42_UPPERCASE"), "uppercas");
    strictEqual(branchTag("fix/42-"), "42-");
  });
  await check("local live PID is running", async () => {
    strictEqual((await scan(run({ state: "running", pid: process.pid }))).run?.state, "running");
  });
  await check("local dead PID is ended", async () => {
    strictEqual((await scan(run({ state: "running", pid: dead }))).run?.state, "ended");
  });
  await check("fresh node is running with a dead local PID", async () => {
    strictEqual((await scan(run({ state: "running", host: "node", host_state: "ok", host_fresh: true, pid: dead }))).run?.state, "running");
  });
  await check("stale node is unknown with a live local PID", async () => {
    const r = run({ state: "running", host: "node", host_state: "ok", host_fresh: false, pid: process.pid });
    const local = await scan(r);
    strictEqual(local.run?.state, "unknown");
    strictEqual(codexSessions(views(r), map)[0].state, "unknown");
    strictEqual(snapshot(local).prs.length, 0);
  });
  await check("a run's recent items become agent lines, commands prefixed with $", () => {
    const r = run({ recent: [{ kind: "agent", text: "reading the diff" }, { kind: "command", text: "pnpm test", at: "2026-11-02T06:01:00Z" }] });
    const s = codexSessions(views(r), map)[0];
    deepStrictEqual(s.recent.map((m) => [m.role, m.text]), [["agent", "reading the diff"], ["agent", "$ pnpm test"]]);
    strictEqual(s.recent[1].at, "2026-11-02T06:01:00.000Z");
    strictEqual(new Set(s.recent.map((m) => m.at)).size, 2, "each line has its own time, the list key");
    deepStrictEqual(codexSessions(views(run({})), map)[0].recent, []);
  });
  await check("missing worktree is gone and remains in the agent list", () => {
    const result = views(run({ wt: join(temp, "missing") }));
    strictEqual(result[0].state, "gone");
    strictEqual(codexSessions(result, map)[0].runState, "gone");
  });
  await check("a node run with no worktree on this Mac is still running", () => {
    const r = run({ state: "running", host: "node", host_state: "ok", host_fresh: true, wt: join(temp, "missing") });
    strictEqual(views(r)[0].state, "running");
  });
  await check("a branch only a node knows gets its rounds and unknown git facts", () => {
    const node = { host: "node", host_state: "ok", host_fresh: true, wt: join(temp, "missing"), remote_dir: "/runs/task" } as const;
    const earlier = run({ ...node, task: "earlier", started: "2026-11-29T11:20:00.000Z", state: "done" });
    const live = nodeBranch("owner/repo", "feature", views(run({ ...node, state: "running" }), earlier));
    deepStrictEqual([live.run?.state, live.runs?.length, live.unpushed, live.uncommitted, live.worktree], ["running", 2, null, null, "node:/runs/task"]);
    strictEqual(nodeBranch("owner/repo", "feature", views({ ...earlier, task: "done" })).run?.state, "unknown");
  });
  await check("the older run of a worktree is superseded", () => {
    const result = views(run({ task: "old", started: "2026-11-29T11:20:00.000Z", state: "failed" }), run());
    strictEqual(result[0].run.task, "sample-task");
    strictEqual(result[1].run.task, "old");
    strictEqual(result[1].state, "superseded");
  });
  await check("two runs stay on the branch and follow it onto the PR", async () => {
    const local = await scan(
      run({ task: "current", state: "running", pid: process.pid, model: "gpt-6.2-sol", effort: "medium" }),
      run({ task: "earlier", started: "2026-11-29T11:20:00Z", state: "failed", elapsed_s: 120, model: "gpt-6.2-astra", effort: "high" }),
    );
    const expected = [
      { task: "earlier", model: "gpt-6.2-astra", effort: "high", start: "2026-11-29T11:20:00.000Z", end: "2026-11-29T11:22:00.000Z", state: "failed" },
      { task: "current", model: "gpt-6.2-sol", effort: "medium", start: "2026-11-29T11:30:00.000Z", end: null, state: "running" },
    ];
    deepStrictEqual(snapshot(local).prs[0].local?.runs, expected);
    deepStrictEqual(snapshot(local, pullRequest("OPEN")).prs[0].local?.runs, expected);
  });
  await check("run history keeps the last twelve rounds and gives retired runs an end", async () => {
    const local = await scan(...Array.from({ length: 13 }, (_, i) =>
      run({ task: `round-${i}`, started: new Date(Date.parse(started) - i * 60_000).toISOString(), state: i === 11 ? "running" : "done" })));
    strictEqual(local.runs?.length, 12);
    deepStrictEqual(local.runs?.[0], {
      task: "round-11", model: "model", effort: "medium", start: "2026-11-29T11:19:00.000Z", end: "2026-11-29T11:20:00.000Z", state: "ended",
    });
    deepStrictEqual(local.runs?.at(-1), {
      task: "round-0", model: "model", effort: "medium", start: "2026-11-29T11:30:00.000Z", end: "2026-11-29T11:31:00.000Z", state: "none",
    });
  });

  await check("done, clean and no commit gives no local card", async () => {
    const local = await scan(run());
    strictEqual(local.run?.state, "none");
    strictEqual(snapshot(local).prs.length, 0);
  });
  await check("node changes absent from this worktree give no local card", async () => {
    const local = await scan(run({ host: "node", changed_files: 2 }));
    strictEqual(local.run?.state, "output-not-in-worktree");
    strictEqual(snapshot(local).prs.length, 0);
  });

  const file = join(wt.path, "tracked.txt");
  writeFileSync(file, "new work\n");
  const awaiting = await scan(run());
  await check("dirty tree with no commit is awaiting and named by the run", () => {
    strictEqual(awaiting.run?.state, "awaiting");
    strictEqual(snapshot(awaiting).prs[0].title, "sample-task");
  });
  await check("awaiting gives no Owner action", () => {
    deepStrictEqual(snapshot(awaiting).prs[0].needsYou, []);
    deepStrictEqual(snapshot(awaiting, pullRequest("OPEN")).prs[0].needsYou, []);
  });
  unlinkSync(file);
  git(wt.path, ["merge", "-q", "--no-commit", "--no-ff", "integration"]);
  await check("staged merge with no matching run is named merging main locally, in the reader's language", async () => {
    const local = await scan();
    strictEqual(local.run, null);
    strictEqual(local.uncommitted, 1);
    setLocale("zh-CN");
    const snap = snapshot(local);
    strictEqual(snap.prs[0].title, "Merge main locally");
    strictEqual(localize(snap).prs[0].title, "本地合并 main");
    setLocale("en");
    strictEqual(localize(snap).prs[0].title, "Merge main locally");
  });

  git(wt.path, ["commit", "-q", "-m", "run output", "-m", "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"], started);
  const committed = await scan(run());
  await check("commit at run start is committed and has an ISO timestamp", () => {
    strictEqual(committed.run?.state, "committed");
    strictEqual(committed.lastCommitAt, "2026-11-29T11:30:00.000Z");
    strictEqual(committed.lastCommitBy, "Claude Sonnet 5.5");
    strictEqual(committed.unpushed, 2);
  });
  await check("simulating a divergent merge leaves the repository object store unchanged", async () => {
    git(temp, ["switch", "-q", "-c", "upstream", "main"]);
    writeFileSync(join(temp, "upstream.txt"), "upstream work\n");
    git(temp, ["add", "upstream.txt"]);
    git(temp, ["commit", "-q", "-m", "upstream work"]);
    git(temp, ["update-ref", "refs/remotes/origin/upstream", "HEAD"]);
    const objects = () => new Set(readdirSync(join(temp, ".git", "objects"), { encoding: "utf8", recursive: true }));
    const before = objects();
    const local = await localBranch({ ...wt, defaultBranch: "upstream" }, new Map());
    strictEqual(local.mergeChecked, true);
    deepStrictEqual(local.conflicts, []);
    deepStrictEqual(objects(), before);
  });
  await check("base as a branch name limits the range", async () => {
    strictEqual((await scan(run({ base: "main", started: "2026-11-29T11:29:00.000Z" }))).run?.state, "committed");
    strictEqual((await scan(run({ base: "task" }))).run?.state, "committed");
    strictEqual((await scan(run({ base: "task", started: "2026-11-29T11:31:00.000Z" }))).run?.state, "none");
    strictEqual((await scan(run({ base: "origin/main" }))).run?.state, "committed");
  });
  await check("unresolvable base falls back to recent commits", async () => {
    strictEqual((await scan(run({ base: "missing-base" }))).run?.state, "committed");
    strictEqual((await scan(run({ base: "missing-base", started: "2026-11-29T11:31:00.000Z" }))).run?.state, "none");
  });
  await check("the latest failed run gets a local card", async () => {
    const local = await scan(run({ state: "failed" }));
    strictEqual(local.run?.state, "failed");
    strictEqual(snapshot(local).prs[0].title, "sample-task");
  });

  await check("a run stopped on purpose is stopped, not failed, and shows no idle time", async () => {
    const local = await scan(run({ state: "stopped" }));
    strictEqual(local.run?.state, "stopped");
    const r = buildRows(snapshot(local), now)[0];
    deepStrictEqual([r.status.text, r.status.fact, r.status.tone], ["run stopped", null, "muted"]);
  });
  await check("registered work in the upload reaches the snapshot; an older uploader leaves it unknown", async () => {
    const lb = await scan(run());
    strictEqual(snapshot(lb).work, null);
    uploadedWork = [{ id: "a1", kind: "subagent", title: "fix", parent: "S1", startedAt: started, endedAt: null, outcome: "open", flag: null }];
    try {
      deepStrictEqual(snapshot(lb).work, uploadedWork);
    } finally {
      uploadedWork = undefined;
    }
  });
  await check("a stopped run's bar ends at its stop time, not at the time of the read", () => {
    const stoppedRun = run({ state: "stopped", started: "2026-11-29T11:30:00Z", elapsed_s: 120, updated: "2026-11-29T11:32:00Z", wt: join(temp, "e") });
    const [view] = codexRunViews([stoppedRun], 0, now + 6 * 3600_000);
    strictEqual(view.end, Date.parse("2026-11-29T11:32:00Z"));
  });
  await check("a stopped run leaves the board after the grace period when replaced or without work, and stays while it holds work", async () => {
    const base = await scan(run({ state: "stopped" }));
    const withRun = (endedAt: string, extra: Partial<LocalBranch> = {}, supersededBy?: string): LocalBranch =>
      ({ ...base, ...extra, run: { ...base.run!, endedAt, ...(supersededBy ? { supersededBy } : {}) } });
    const old = new Date(now - 2 * 3600_000).toISOString();
    const rows = (lb: LocalBranch) => snapshot(lb).prs.filter((p) => p.branchOnly).length;
    strictEqual(rows(withRun(new Date(now - 60_000).toISOString())), 1, "inside the grace period");
    strictEqual(rows(withRun(old, { unpushed: 0, uncommitted: 0 }, "sample-task-b")), 0, "replaced");
    strictEqual(rows(withRun(old, { unpushed: 0, uncommitted: 0 })), 0, "no work left");
    strictEqual(rows(withRun(old, { unpushed: 2 })), 1, "unpushed commits keep it");
  });
  await check("a stopped run names the later run that replaced it, by task stem or by branch", () => {
    const at = (m: number) => `2026-11-29T11:${String(m).padStart(2, "0")}:00.000Z`;
    const stopped = run({ task: "4369-land-main", state: "stopped", branch: "fix/a-m", wt: join(temp, "a"), started: at(30) });
    const byStem = run({ task: "4369-land-main-b", state: "done", branch: "fix/a-mb", wt: join(temp, "b"), started: at(36) });
    const byBranch = run({ task: "land-4303-fix3", state: "stopped", branch: "land/4303", wt: join(temp, "c"), started: at(10) });
    const later = run({ task: "land-4303-main", state: "done", branch: "land/4303", wt: join(temp, "d"), started: at(40) });
    const views = codexRunViews([stopped, byStem, byBranch, later], 0, now);
    strictEqual(views.find((v) => v.run === stopped)?.supersededBy, "4369-land-main-b");
    strictEqual(views.find((v) => v.run === byBranch)?.supersededBy, "land-4303-main");
    strictEqual(views.find((v) => v.run === byStem)?.supersededBy, undefined);
  });

  await check("a committed round git finds in an open PR folds into that PR's row, and one in main has no row", async () => {
    const head = git(wt.path, ["rev-parse", "HEAD"]);
    const row = (lb: LocalBranch, ...gql: GqlPr[]) => buildRows(snapshot(lb, ...gql), now).find((r) => r.pr.branchOnly)!;
    deepStrictEqual(committed.published, { where: "local" });
    strictEqual(row(committed).status.text, "Committed locally");
    git(temp, ["update-ref", "refs/remotes/origin/stack", head]);
    try {
      const pushed = await scan(run());
      deepStrictEqual(pushed.published, { where: "pushed", branches: ["stack"] });
      strictEqual(gapStates(row(pushed).pr, now).at(-1)?.label, "Pushed to stack, no open PR");
      const inPr = snapshot(pushed, { ...pullRequest("OPEN"), number: 7, headRefName: "stack" }).prs;
      strictEqual(inPr.some((p) => p.branchOnly), false);
      deepStrictEqual(inPr.find((p) => p.number === 7)?.foldedRuns, [{ task: "sample-task", branch, lastCommitAt: pushed.lastCommitAt }]);
      strictEqual(localChip(inPr.find((p) => p.number === 7)!), null);
      git(temp, ["update-ref", "refs/remotes/origin/main", head]);
      const inMain = await scan(run());
      deepStrictEqual(inMain.published, { where: "main" });
      strictEqual(snapshot(inMain).prs.length, 0);
    } finally {
      git(temp, ["update-ref", "refs/remotes/origin/main", base]);
      git(temp, ["update-ref", "-d", "refs/remotes/origin/stack"]);
    }
  });
  await check("a round cherry-picked onto an open PR's branch folds into that PR by patch, though no branch holds its commit", async () => {
    const own = git(wt.path, ["log", "--no-merges", "--format=%H", "origin/main..HEAD"]);
    git(temp, ["switch", "-q", "-c", "carrier", "main"]);
    git(temp, ["cherry-pick", own]);
    git(temp, ["update-ref", "refs/remotes/origin/carrier", "HEAD"]);
    git(temp, ["switch", "-q", "main"]);
    try {
      const picked = await localBranch(wt, new Map(), views(run()), ["carrier"]);
      deepStrictEqual(picked.published, { where: "pushed", branches: ["carrier"] });
      const prs = snapshot(picked, { ...pullRequest("OPEN"), number: 9, headRefName: "carrier" }).prs;
      strictEqual(prs.some((p) => p.branchOnly), false);
      strictEqual(prs.find((p) => p.number === 9)?.foldedRuns?.[0].task, "sample-task");
    } finally {
      git(temp, ["update-ref", "-d", "refs/remotes/origin/carrier"]);
      git(temp, ["branch", "-q", "-D", "carrier"]);
    }
  });
  const placed = (published: Published) => {
    const r = buildRows(snapshot({ ...committed, published }), now).find((x) => x.pr.branchOnly)!;
    return { state: r.status.text, tone: r.status.tone, barClass: `seg-gap-${gapStates(r.pr, now).at(-1)?.kind}` };
  };
  await check("work pushed with no PR: neutral pushed badge and bar", () => {
    deepStrictEqual(placed({ where: "pushed", branches: ["stack"] }), { state: "Pushed", tone: "neutral", barClass: "seg-gap-pushed" });
  });
  await check("work only on this machine keeps the committed badge and bar", () => {
    deepStrictEqual(placed({ where: "local" }), { state: "Committed locally", tone: "committed", barClass: "seg-gap-committed" });
  });
  await check("a branch row names its worktree and states its running round as a PR row states its stage", () => {
    const r = buildRows(snapshot({ ...committed, run: { state: "running", task: "sample-task", since: started } }), now).find((x) => x.pr.branchOnly)!;
    deepStrictEqual([r.status.text, r.status.tone], ["Codex running", "live"]);
    strictEqual(prStateLabel(r.pr), `Worktree on this Mac, no open PR: ${wt.path}`);
  });
  await check("a PR row whose own branch carries the commit shows no place badge", () => {
    const pr = snapshot({ ...committed, unpushed: 0, published: { where: "pushed", branches: [branch] } }, pullRequest("OPEN")).prs[0];
    strictEqual(pr.branchOnly, false);
    strictEqual(localChip(pr), null);
    strictEqual(localChipPlace(pr), null);
  });
  await check("merged or closed PR's branch with no unpushed commits drops the local card", () => {
    const local = { ...committed, unpushed: 0, aheadMain: 5 };
    strictEqual(snapshot(local, pullRequest("MERGED")).prs.length, 0);
    strictEqual(snapshot(local, pullRequest("CLOSED")).prs.length, 0);
  });
  await check("merged PR's branch with two unpushed commits keeps the local card", () => {
    const result = snapshot(committed, pullRequest("MERGED"));
    strictEqual(result.prs.length, 1);
    strictEqual(result.prs[0].branchOnly, true);
    strictEqual(result.prs[0].local?.unpushed, 2);
  });
  await check("open PR with local work stays in checks", () => {
    const result = snapshot({ ...awaiting, unpushed: 3 }, pullRequest("OPEN"));
    strictEqual(buildRows(result, now)[0].status.kind, "checks");
    strictEqual(result.prs[0].branchOnly, false);
    strictEqual(result.prs[0].local?.unpushed, 3);
    strictEqual(result.prs[0].local?.run?.state, "awaiting");
  });
  await check("local and PR rows share one stable identity", () => {
    const before = snapshot(awaiting);
    const after = snapshot(awaiting, pullRequest("OPEN"));
    strictEqual(before.prs.length, 1);
    strictEqual(after.prs.length, 1);
    strictEqual(before.prs[0].rowKey, "acme/engine:task");
    strictEqual(after.prs[0].rowKey, "acme/engine:task");
  });

  const iso = (time: number) => new Date(time).toISOString();
  const gapPr = { ...snapshot(committed, pullRequest("OPEN")).prs[0], createdAt: iso(600_000), spans: [], local: null };
  const span = (kind: Span["kind"], start: number, end: number | null, outcome: Span["outcome"] = "success"): Span =>
    ({ kind, start: iso(start), end: end === null ? null : iso(end), outcome, label: kind });
  const codex = { task: "round", model: null, effort: null, start: iso(600_000), end: iso(720_000), state: "failed" } as const;
  const withCodex = { ...gapPr, local: { ...committed, runs: [codex] } };
  const green = span("checks", 600_000, 720_000);

  setLocale("zh-CN");
  await check("a branch without a PR fills the time after its last round with the branch state", () => {
    const done = { ...codex, state: "committed" } as const;
    deepStrictEqual(gapStates({ ...gapPr, branchOnly: true, local: { ...committed, runs: [done], lastCommitBy: null } }, 960_000), [
      { start: 720_000, end: 960_000, label: "已提交，等待推送或开 PR", why: "已提交，分支还没有 PR", kind: "committed" },
    ]);
  });
  await check("a commit made after the round waits to be collected until then, and names its co-author", () => {
    const done = { ...codex, state: "committed" } as const;
    const local = { ...committed, runs: [done], lastCommitAt: iso(840_000), lastCommitBy: "Claude Sonnet 5.5" };
    deepStrictEqual(gapStates({ ...gapPr, branchOnly: true, local }, 960_000), [
      { start: 720_000, end: 840_000, label: "等待收取改动", why: "Codex 已结束，工作树里有未提交的改动" },
      { start: 840_000, end: 960_000, label: "Claude Sonnet 5.5 已提交，等待推送或开 PR", why: "Claude Sonnet 5.5 已提交，分支还没有 PR", kind: "committed" },
    ]);
  });
  await check("a branch only agents worked on is their work and the waits between, to now", () => {
    const claude = { tool: "claude-code", branchActivity: { [gapPr.branchKey]: [[iso(600_000), iso(700_000)], [iso(800_000), iso(900_000)]] } } as unknown as Session;
    const gaps = gapStates({ ...gapPr, branchOnly: true, local: { ...committed, run: null, runs: [] } }, 960_000, undefined, [claude]);
    deepStrictEqual(gaps.map((g) => [g.start, g.end, g.kind ?? "wait"]), [[600_000, 700_000, "agent"], [700_000, 800_000, "wait"], [800_000, 900_000, "agent"]]);
  });
  await check("a last round whose changes wait to be collected keeps the rail running to now", () => {
    const awaiting = { ...codex, state: "awaiting" } as const;
    deepStrictEqual(gapStates({ ...gapPr, branchOnly: true, local: { ...committed, runs: [awaiting] } }, 960_000), [
      { start: 720_000, end: 960_000, label: "等待收取改动", why: "Codex 已结束，工作树里有未提交的改动" },
    ]);
  });
  await check("an agent working between rounds replaces that stretch of the wait", () => {
    const first = { ...codex, start: iso(600_000), end: iso(660_000), state: "committed" } as const;
    const second = { ...codex, start: iso(1_200_000), end: null, state: "running" } as const;
    const claude = { tool: "claude-code", branchActivity: { [gapPr.branchKey]: [[iso(780_000), iso(960_000)]] } } as unknown as Session;
    deepStrictEqual(gapStates({ ...gapPr, branchOnly: true, local: { ...committed, runs: [first, second] } }, 1_300_000, undefined, [claude]), [
      { start: 660_000, end: 780_000, label: "等待下一轮", why: "上一轮 Codex 已结束" },
      { start: 780_000, end: 960_000, label: "Claude 工作", why: "这段时间有 agent 在这个分支上工作", kind: "agent", tool: "claude-code", session: claude },
      { start: 960_000, end: 1_200_000, label: "等待下一轮", why: "上一轮 Codex 已结束" },
    ]);
  });
  await check("an agent still working on the branch works up to now, as a running Codex round does", () => {
    const done = { ...codex, state: "committed" } as const;
    const claude = { tool: "claude-code", state: "running", branch: gapPr.branchKey, end: iso(940_000), branchActivity: { [gapPr.branchKey]: [[iso(780_000), iso(900_000)]] } } as unknown as Session;
    const gaps = gapStates({ ...gapPr, branchOnly: true, local: { ...committed, runs: [done], lastCommitBy: null } }, 960_000, undefined, [claude]);
    deepStrictEqual(gaps.at(-1) && [gaps.at(-1)!.start, gaps.at(-1)!.end, gaps.at(-1)!.kind], [780_000, 960_000, "agent"]);
  });
  await check("a branch whose last Codex round committed reads as committed locally", () => {
    const result = snapshot({ ...committed, runs: [{ ...codex, state: "committed" }] });
    strictEqual(buildRows(result, now)[0].status.kind, "committed");
  });
  await check("the PR opens before checks start", () => {
    deepStrictEqual(gapStates({ ...gapPr, spans: [span("checks", 720_000, null, "running")] }, 960_000), [
      { start: 600_000, end: 720_000, label: "等待检查启动", why: "PR 已创建", kind: "checks" },
    ]);
  });
  await check("failed checks leave a repair gap", () => {
    deepStrictEqual(gapStates({ ...gapPr, spans: [span("checks", 600_000, 720_000, "failure")] }, 960_000), [
      { start: 720_000, end: 960_000, label: "等待修复", why: "上一轮检查失败" },
    ]);
  });
  await check("green checks leave a merge gap", () => {
    deepStrictEqual(gapStates({ ...gapPr, spans: [green] }, 960_000), [
      { start: 720_000, end: 960_000, label: "等待合并", why: "检查已通过" },
    ]);
  });
  await check("unresolved review threads affect a live gap after ready", () => {
    deepStrictEqual(gapStates({ ...gapPr, unresolvedThreads: 2, spans: [span("ready", 600_000, 720_000)] }, 960_000), [
      { start: 720_000, end: 960_000, label: "等待处理评审意见", why: "检查已通过，仍有 2 条评审意见待处理" },
    ]);
  });
  await check("a Codex round does not break the PR's gap state", () => {
    deepStrictEqual(gapStates({ ...withCodex, spans: [span("checks", 840_000, null, "running")] }, 960_000), [
      { start: 600_000, end: 840_000, label: "等待检查启动", why: "PR 已创建", kind: "checks" },
    ]);
  });
  await check("queue runs and train-cancelled checks leave a requeue gap", () => {
    deepStrictEqual(gapStates({ ...gapPr, spans: [span("queue", 600_000, 720_000)] }, 960_000), [
      { start: 720_000, end: 960_000, label: "等待重新入队", why: "上一段合并队列活动已结束", kind: "queue" },
    ]);
    for (const handed of ["batch active", "held"] as const) {
      const cancelled = { ...span("checks", 600_000, 720_000, "cancelled"), handed };
      deepStrictEqual(gapStates({ ...gapPr, spans: [cancelled] }, 960_000), [
        { start: 720_000, end: 960_000, label: "等待重新入队", why: "合并队列取消了上一轮运行", kind: "queue" },
      ]);
    }
  });
  await check("overlapping spans use the last end and cover verify and deploy on the merged rail", () => {
    const spans = [span("deploy", 1_080_000, 1_200_000), span("verify", 600_000, 840_000), span("queue", 650_000, 800_000)];
    deepStrictEqual(gapStates({ ...gapPr, state: "merged", mergedAt: iso(800_000), spans }, 1_500_000), [
      { start: 840_000, end: 1_080_000, label: "等待下一步", why: "上一段活动已结束" },
    ]);
  });
  await check("queue and held pills cover time through now", () => {
    const trains = [
      { state: "queued", since: iso(900_000), paused: false },
      { state: "dropped", since: iso(900_000), batch: "batch", reason: "dropped" },
    ] as const;
    for (const train of trains) {
      deepStrictEqual(gapStates({ ...gapPr, train, spans: [green], unresolvedThreads: 2 }, 960_000), [
        { start: 720_000, end: 900_000, label: "等待合并", why: "检查已通过" },
      ]);
    }
  });
  await check("neighboring gaps merge across less than 90 seconds of coverage", () => {
    const spans = [green, span("local", 840_000, 929_999), span("local", 1_050_000, 1_140_000)];
    deepStrictEqual(gapStates({ ...gapPr, spans }, 1_260_000), [
      { start: 720_000, end: 1_050_000, label: "等待合并", why: "检查已通过" },
      { start: 1_140_000, end: 1_260_000, label: "等待下一步", why: "上一段活动已结束" },
    ]);
  });
  await check("the live gap uses the row status and historical gaps keep their own labels", () => {
    const pr = { ...gapPr, spans: [span("checks", 720_000, 840_000, "failure")] };
    const statuses = [
      { kind: "held", text: "不进合并队列", fact: "合并冲突" },
      { kind: "threads", text: "评审中", fact: "2 条未解决讨论" },
      { kind: "failed", text: "检查失败", fact: "见运行记录" },
      { kind: "ejected", text: "被移出队列", fact: "见运行记录" },
    ] as const;
    for (const status of statuses) {
      deepStrictEqual(gapStates(pr, 960_000, status), [
        { start: 600_000, end: 720_000, label: "等待检查启动", why: "PR 已创建", kind: "checks" },
        { start: 840_000, end: 960_000, label: status.text, why: status.fact },
      ]);
    }
  });

  await check("a PR whose first release failed is shipped by the next release that did not fail", () => {
    const merged = { ...pullRequest("MERGED"), mergeCommit: { oid: "m" } } as GqlPr;
    const release = (tag: string, createdAt: string, outcome: Release["outcome"], commits: string[]): Release => ({
      tag, sha: tag, runId: 1, url: tag, outcome, start: createdAt, end: createdAt, createdAt, commits, digest: null, imageCreatedAt: null, sizeBytes: null,
    });
    const failed = release("v1", "2026-11-21T00:00:00Z", "failure", ["m"]);
    const later = [release("v2", "2026-11-22T00:00:00Z", "failure", []), release("v3", "2026-11-23T00:00:00Z", "success", [])];
    deepStrictEqual(releaseStatus(merged, [...later, failed], null), { state: "in", tag: "v3", outcome: "success", url: "v3" });
    deepStrictEqual(releaseStatus(merged, [failed], null), { state: "in", tag: "v1", outcome: "failure", url: "v1" });
  });
  await check("a rerun of a named workflow keeps its attempt in the reader's language", () => {
    const at = new Date(now).toISOString();
    const rerun = {
      id: 7, repo, path: ".github/workflows/ci.yml", name: "CI", event: "pull_request", head_branch: branch, head_sha: "abc1234def",
      status: "completed", conclusion: "success", created_at: started, run_started_at: started, updated_at: started, html_url: "", run_attempt: 2,
    };
    const gh: GithubData = {
      sinceMs: since, gql: [pullRequest("OPEN")], runs: [rerun], jobsByRun: {}, stats: { medians: stats, p90: stats }, workflows: {}, runErrors: {},
      fetchedAt: at, registry: { builds: {}, live: [], readAt: at }, releases: [], releaseError: null, readErrors: {},
    };
    const local: LocalData = { collectedAt: at, sessions: [], branchesBySession: {}, prsBySession: {}, localEvents: [], branches: {}, train: null, owner: null, demo: null, images: null };
    const snap = assemble(gh, local, null, null);
    strictEqual(snap.prs[0].spans[0].label, "CI (attempt 2)");
    strictEqual(localize(snap).prs[0].spans[0].label, "CI（第 2 次尝试）");
  });

  setLocale("en");
  await check("English gaps and durations", () => {
    deepStrictEqual(gapStates({ ...gapPr, spans: [span("checks", 600_000, 720_000, "failure")] }, 960_000), [
      { start: 720_000, end: 960_000, label: "Waiting for a fix", why: "the last checks failed" },
    ]);
    deepStrictEqual(gapStates({ ...gapPr, unresolvedThreads: 1, spans: [span("ready", 600_000, 720_000)] }, 960_000), [
      { start: 720_000, end: 960_000, label: "Waiting on review comments", why: "checks passed; 1 review comment still open" },
    ]);
    strictEqual(formatDuration(3_900_000), "1h 05m");
    strictEqual(formatDuration(50 * 3_600_000), "2d 2h");
  });
  await check("a PR the train dropped says an agent is fixing it while one works on the branch", async () => {
    const snap = snapshot(await scan(run({ state: "running", pid: process.pid })), pullRequest("OPEN"));
    snap.prs[0].train = { state: "dropped", since: snap.prs[0].createdAt, batch: "batch", reason: "dropped" };
    strictEqual(buildRows(snap, now)[0].status.next, "agent fixing");
  });
  await check("a PR kept out of the merge queue says an agent is fixing it while one works on the branch", async () => {
    const snap = snapshot(await scan(run({ state: "running", pid: process.pid })), pullRequest("OPEN"));
    snap.prs[0].train = { state: "excluded", reason: "unresolved review threads: 1" };
    strictEqual(buildRows(snap, now)[0].status.next, "agent fixing");
  });
  await check("English status of an open PR whose checks are pending", async () => {
    const rows = buildRows(snapshot(await scan(run({ state: "running", pid: process.pid })), pullRequest("OPEN")), now);
    strictEqual(rows[0].status.text, "Checks running");
  });

  const runs = [5, 20, 10, 10, 10].map((elapsed_s) => run({ elapsed_s }));
  const near = (got: number | null | undefined, want: number) => ok(got != null && Math.abs(got - want) < 1e-6, `${got} is not ${want}`);
  await check("four matching runs fall back to the model's runs, then to every run", () => {
    const others = [run({ effort: "high", elapsed_s: 10 }), run({ model: "other" }), run({ state: "running" }), run({ started: "2026-11-21T11:00:00.000Z" })];
    near(etaForRunning([...runs.slice(0, 4), ...others], "model", "medium", now), 10);
    near(etaForRunning([...runs.slice(0, 4), run({ model: "other", elapsed_s: 10 })], "unseen", null, now), 10);
    strictEqual(etaForRunning(runs.slice(0, 4), "model", "medium", now), null);
  });
  await check("a run past every finished length still ends later, and later the longer it has run", () => {
    const at25 = etaForRunning(runs, "model", "medium", now, 25) ?? 0;
    const at50 = etaForRunning(runs, "model", "medium", now, 50) ?? 0;
    ok(at25 > 25 && at50 > 50 && at50 - 50 > at25 - 25, `${at25} ${at50}`);
  });
  await check("five matching historical runs give their log-normal median", () => {
    near(etaForRunning(runs, "model", "medium", now), 10);
    near(etaForRunning([...runs.slice(0, 4), run({ state: "failed", elapsed_s: 10 })], "model", "medium", now), 10);
  });
  await check("only a running branch with enough history carries an ETA into the snapshot", async () => {
    const live = run({ state: "running", pid: process.pid, started: new Date(now - 1_000).toISOString() });
    const history = runs.map((r) => ({ ...r, started: "2026-11-24T11:00:00Z" }));
    const withEta = await scan(live, ...history);
    const withoutEta = await scan(live, ...history.slice(1));
    strictEqual(snapshot(withEta).prs[0].local?.run?.etaSeconds, 10);
    strictEqual(snapshot(withoutEta).prs[0].local?.run?.etaSeconds, undefined);
  });

  const projectsDir = join(temp, "projects");
  const project = join(projectsDir, "workspace");
  const desktopDir = join(temp, "desktop");
  const desktop = join(desktopDir, "account", "workspace");
  mkdirSync(project, { recursive: true });
  mkdirSync(desktop, { recursive: true });
  const sources = { workspace: temp, projectsDir, desktopDir, conductorDb: null };
  const transcript = join(project, "recreated.jsonl");
  const turn = JSON.stringify({ type: "user", cwd: temp, gitBranch: "HEAD", timestamp: started, message: { content: "Check the board" } });
  writeFileSync(transcript, turn + "\n");
  utimesSync(transcript, new Date(since - 1000), new Date(since - 1000));
  for (const id of ["recreated", "missing-before-read", "tombstoned"]) {
    writeFileSync(join(desktop, `local_${id}.json`), JSON.stringify({
      cliSessionId: id, cwd: temp, title: "Board session", createdAt: Date.parse(started), lastActivityAt: Date.parse(started),
    }));
  }
  writeFileSync(join(project, "tombstoned.jsonl"), turn + "\n");
  writeFileSync(join(desktop, "deleted_tombstoned"), String(Date.parse(started) + 1000));
  const subagents = join(project, "recreated", "subagents");
  mkdirSync(subagents, { recursive: true });
  writeFileSync(join(subagents, "agent-a1.jsonl"), JSON.stringify({
    type: "assistant", isSidechain: true, cwd: temp, gitBranch: "HEAD", timestamp: started,
    message: { model: "claude-sonnet-5-5", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: `W="${wt.path}"; cd "$W" && git status` } }] },
  }) + "\n");
  writeFileSync(join(subagents, "agent-a1.meta.json"), JSON.stringify({ description: "Fix the stop path" }));
  const waitingAt = new Date(Date.now() - 5 * 60_000).toISOString();
  writeFileSync(join(project, "waiting.jsonl"), JSON.stringify({
    type: "assistant", cwd: wt.path, gitBranch: branch, timestamp: waitingAt,
    message: { content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "pytest -q" } }] },
  }) + "\n");
  const first = await collectClaudeSessions(since, map, sources);
  await check("a session waiting five minutes on a long command is still running", () => {
    strictEqual(first.sessions.find((session) => session.id === "waiting")?.state, "running");
  });
  await check("a subagent that worked in a worktree is an agent of its own on that branch", () => {
    const s = first.sessions.find((session) => session.id === "recreated/agent-a1");
    deepStrictEqual([s?.title, s?.model, Object.keys(s?.branchActivity ?? {}), s?.branch], ["Fix the stop path", "claude-sonnet-5-5", [key], key]);
    deepStrictEqual(first.sessions.find((session) => session.id === "recreated")?.branchActivity, {});
  });
  await check("recreated Desktop session with an 11:30Z turn appears", () => {
    const s = first.sessions.find((session) => session.id === "recreated");
    strictEqual(s?.title, "Board session");
    strictEqual(s?.end, "2026-11-29T11:30:00.000Z");
  });
  await check("Desktop tombstone ends a retained transcript", () => {
    strictEqual(first.sessions.find((s) => s.id === "tombstoned")?.state, "ended");
  });
  await check("missing transcript before the first reading is ended via Desktop metadata", () => {
    strictEqual(first.sessions.find((s) => s.id === "missing-before-read")?.state, "ended");
  });
  unlinkSync(transcript);
  await check("deleting a previously read transcript ends its session", async () => {
    const next = await collectClaudeSessions(since, map, sources);
    strictEqual(next.sessions.find((s) => s.id === "recreated")?.state, "ended");
  });
  await check("a large transcript's first read starts at a line just before the window", () => {
    const line = (at: string) => JSON.stringify({ type: "user", timestamp: at, message: { content: "x".repeat(900) } });
    const old = Array.from({ length: 4000 }, () => line("2026-11-27T00:00:00.000Z")).join("\n") + "\n";
    const file = join(temp, "long.jsonl");
    writeFileSync(file, old + Array.from({ length: 1000 }, () => line(started)).join("\n") + "\n");
    const fd = openSync(file, "r");
    const start = windowStart(fd, statSync(file).size, since);
    closeSync(fd);
    ok(start > 0 && start <= old.length && old[start - 1] === "\n", `${start} of ${old.length}`);
  });
  const report = (kind: "start" | "end", at: number, patch: Record<string, unknown> = {}) => {
    const parsed = parseReport({ kind, at: new Date(at).toISOString(), run: { repo: "atc", task: "node-task", state: kind === "start" ? "running" : "done", started, host: "node-1", branch, wt: join(temp, "absent"), ...patch } });
    ok(parsed);
    addReport(parsed);
  };
  const reportedViews = (polled: CodexRun[], readAt: number, at = now) => codexRunViews(withReports(polled, readAt, at), since, at);
  await check("a reported start shows as running before any status read has the run", () => {
    clearReports();
    report("start", now - 5_000);
    deepStrictEqual(reportedViews([], 0).map((v) => [v.run.task, v.state]), [["node-task", "running"]]);
  });
  await check("a reported local start whose launcher has not made the worktree yet still shows as running", () => {
    clearReports();
    report("start", now - 5_000, { host: null, pid: process.pid });
    strictEqual(reportedViews([], 0)[0]?.state, "running");
  });
  await check("a reported end beats a status read taken before it that still says running", () => {
    clearReports();
    report("end", now - 5_000, { elapsed_s: 600 });
    const polled = run({ repo: "atc", task: "node-task", state: "running", host: "node-1", host_state: "ok", host_fresh: true });
    deepStrictEqual(reportedViews([polled], now - 60_000).map((v) => v.state), ["none"]);
  });
  await check("a status read taken after a reported start replaces it, with one run per task", () => {
    clearReports();
    report("start", now - 60_000);
    const polled = run({ repo: "atc", task: "node-task", state: "running", host: "node-1", host_state: "ok", host_fresh: true, last_agent_message: "polled" });
    const merged = withReports([polled], now - 5_000, now);
    deepStrictEqual(merged, [polled]);
  });
  await check("a reported start no status read confirms is dropped after the grace period", () => {
    clearReports();
    report("start", now - REPORT_GRACE_MS - 1_000);
    deepStrictEqual(reportedViews([], 0), []);
  });
  await check("event files are read once, and a malformed one is removed without a report", () => {
    clearReports();
    const dir = join(temp, "events");
    mkdirSync(dir);
    writeFileSync(join(dir, "a.json"), JSON.stringify({ kind: "start", at: new Date(now).toISOString(), run: { repo: "atc", task: "filed", state: "running", started } }));
    writeFileSync(join(dir, "b.json"), "{\"kind\":\"start\",\"run\":{}}");
    takeReports(dir);
    deepStrictEqual(readdirSync(dir), []);
    deepStrictEqual(withReports([], 0, now).map((r) => r.task), ["filed"]);
    clearReports();
  });
  await check("a worktree's earlier read standing in for a pending one shows the new run, not the last run's state", async () => {
    const earlier = await scan(run({ task: "r5", state: "done" }));
    const prior = { ...earlier, run: { state: "committed" as const, task: "r5", since: started } };
    const next = views(run({ task: "r6", state: "running", host: "node-1", host_state: "ok", host_fresh: true, started: "2026-11-29T11:40:00.000Z" }), run({ task: "r5", state: "done" }));
    deepStrictEqual([standIn(prior, next).run?.task, standIn(prior, next).run?.state], ["r6", "running"]);
    strictEqual(standIn(prior, views(run({ task: "r5", state: "done" }))).run?.state, "committed");
    strictEqual(standIn(prior, views(run({ task: "r7", state: "done" }))).run?.state, "unknown");
  });
  const watched = (owner: string) => owner.toLowerCase() === "acme";
  const cloudEvent = (event: string, extra: Record<string, unknown> = {}) => parseCloudEvent({ event, session: "cs-1", repo, branch, ...extra }, watched);
  await check("a cloud event for a repository whose owner is not watched is refused", () => {
    strictEqual(parseCloudEvent({ event: "prompt", session: "cs-1", repo: "stranger/x", branch }, watched), null);
    strictEqual(parseCloudEvent({ event: "prompt", session: "../etc", repo, branch }, watched), null);
    ok(cloudEvent("prompt"));
  });
  await check("a working cloud session that goes silent past its lease shows as unknown", () => {
    const records = new Map<string, CloudRecord>();
    applyCloudEvent(records, cloudEvent("prompt")!, now);
    strictEqual(cloudSession(records.get("cloud:cs-1")!, now + 60_000).state, "running");
    strictEqual(cloudSession(records.get("cloud:cs-1")!, now + CLOUD_LEASE_MS + 1).state, "unknown");
    applyCloudEvent(records, cloudEvent("stop")!, now + 120_000);
    strictEqual(cloudSession(records.get("cloud:cs-1")!, now + CLOUD_LEASE_MS * 2).state, "idle");
  });
  await check("uploads and cloud events cannot alter each other's sessions", () => {
    const records = new Map<string, CloudRecord>();
    applyCloudEvent(records, cloudEvent("prompt")!, now);
    const mine = { ...run(), id: "local-1" } as unknown as LocalData["sessions"][number];
    const forged = { ...mine, id: "cloud:cs-1", title: "forged" };
    const local: LocalData = { collectedAt: started, sessions: [mine, forged], branchesBySession: { "local-1": [key] }, prsBySession: {}, localEvents: [], branches: {}, train: null, owner: null, demo: null, images: null };
    const merged = withCloud(local, records, now);
    deepStrictEqual(merged.sessions.map((s) => [s.id, s.title]), [["local-1", mine.title], ["cloud:cs-1", "Cloud session"]]);
    deepStrictEqual(merged.branchesBySession["local-1"], [key]);
  });
  await check("a cloud session on a PR's branch is on that PR's row", () => {
    const records = new Map<string, CloudRecord>();
    applyCloudEvent(records, cloudEvent("prompt")!, now);
    const at = new Date(now).toISOString();
    const gh: GithubData = {
      sinceMs: since, gql: [pullRequest("OPEN")], runs: [], jobsByRun: {}, stats: { medians: stats, p90: stats }, workflows: {}, runErrors: {},
      fetchedAt: at, registry: { builds: {}, live: [], readAt: at }, releases: [], releaseError: null, readErrors: {},
    };
    const local: LocalData = { collectedAt: at, sessions: [], branchesBySession: {}, prsBySession: {}, localEvents: [], branches: {}, train: null, owner: null, demo: null, images: null };
    const row = assemble(gh, withCloud(local, records, now), null, null).prs.find((p) => p.number === 1);
    deepStrictEqual(row?.sessionIds, ["cloud:cs-1"]);
  });
  await check("a fold round on its own branch shows on the PR its dispatch named or whose head it builds on", () => {
    const at = new Date(now).toISOString();
    const fold = branchKey(repo, "fix/x-r1");
    const host = { ...pullRequest("OPEN"), number: 7, headRefName: "feat/x" };
    const gh: GithubData = {
      sinceMs: since, gql: [host], runs: [], jobsByRun: {}, stats: { medians: stats, p90: stats }, workflows: {}, runErrors: {},
      fetchedAt: at, registry: { builds: {}, live: [], readAt: at }, releases: [], releaseError: null, readErrors: {},
    };
    const codex = { ...run(), id: "codex:x-r1", tool: "codex", state: "running", branch: fold, branchActivity: { [fold]: [[started, at]] } } as unknown as Session;
    const round = (patch: Partial<LocalBranch>, own: Record<string, LocalBranch> = {}) => assemble(gh, {
      collectedAt: at, sessions: [codex], branchesBySession: { [codex.id]: [fold] }, prsBySession: {}, localEvents: [],
      branches: { ...own, [fold]: { ...committed, branch: "fix/x-r1", run: { state: "running", task: "x-r1", since: started }, ...patch } },
      train: null, owner: null, demo: null, images: null,
    }, null, null);
    // With the PR's own branch here too, the newer round's place is its own branch's, not the PR head's.
    const pushed = { ...committed, branch: "feat/x", unpushed: 0, published: { where: "pushed" as const, branches: ["feat/x"] }, run: { state: "committed" as const, task: "x", since: "2026-11-29T09:00:00.000Z" } };
    const mixed = round({ buildsOn: "feat/x", published: { where: "local" }, run: { state: "committed", task: "x-r1", since: started } }, { [branchKey(repo, "feat/x")]: pushed }).prs.find((p) => p.number === 7)!;
    deepStrictEqual([mixed.local?.branch, localChipPlace(mixed), mixed.local?.runs?.length], ["fix/x-r1", "committed", 2]);
    for (const [why, patch] of [["dispatch", { dispatchedFor: 7 }], ["head", { buildsOn: "feat/x" }]] as const) {
      const snap = round(patch);
      const row = snap.prs.find((p) => p.number === 7)!;
      strictEqual(snap.prs.some((p) => p.branchOnly), false, `${why}: no row of its own`);
      deepStrictEqual([row.local?.branch, row.local?.run?.state, row.sessionIds], ["fix/x-r1", "running", [codex.id]], why);
      deepStrictEqual(Object.keys(snap.sessions[0].branchActivity), [branchKey(repo, "feat/x")], `${why}: its agent line is on the PR's rail`);
    }
    strictEqual(round({ dispatchedFor: 8 }).prs.find((p) => p.branchOnly)?.branch, "fix/x-r1", "a PR that is not open keeps the round on its own row");
  });
  await check("a proxy's HTML error page shows as its title, a JSON error body as it is", () => {
    const page = "<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body><center><h1>502 Bad Gateway</h1></center></body></html>";
    strictEqual(errorDetail(page, 300), "Bad Gateway");
    strictEqual(errorDetail('{"message":"Bad credentials"}', 300), '{"message":"Bad credentials"}');
  });
  await check("a rerun keeps its run id but is read again, and jobs from before it never seed the cache", async () => {
    const job = (at: string) => ({ name: "A", html_url: `https://x/${at}`, status: "completed", conclusion: "success", started_at: at, completed_at: at });
    const first = { id: 7, repo, run_attempt: 1, status: "completed", run_started_at: "2026-11-30T18:51:40Z" } as GhRun;
    const rerun = { ...first, run_attempt: 2, run_started_at: "2026-11-30T20:09:14Z" };
    const reads: number[] = [];
    const read = async () => (reads.push(reads.length), reads.length === 1 ? [job("2026-11-30T18:52:00Z")] : [job("2026-11-30T20:10:00Z")]);
    const cache = { jobs: new Map() };
    await cachedJobs(cache, first, read);
    await cachedJobs(cache, first, read);
    deepStrictEqual((await cachedJobs(cache, rerun, read)).map((j) => j.started_at), ["2026-11-30T20:10:00Z"]);
    strictEqual(reads.length, 2);
    strictEqual(ofCurrentAttempt([job("2026-11-30T18:52:00Z")], rerun), false);
  });
  console.log(`${passed} checks passed`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
