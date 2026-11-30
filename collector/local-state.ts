import { dirname } from "node:path";
import type { LocalData } from "./assemble.ts";
import { codexSessions, readCodexRuns, runRepo, worktreePath, type CodexRunView } from "./codex.ts";
import { demoState } from "./demo.ts";
import { imageState } from "./images.ts";
import { pool } from "./github.ts";
import type { BranchKey, LocalBranch } from "../src/model.ts";
import { branchKey, TRAIN_REPO } from "../src/lib/pipeline.ts";
import { agentCommands, commandsIn, localBranch, nodeBranch, repoMap } from "./local.ts";
import { collectSessions } from "./sessions.ts";
import { ownerDecisions } from "./owner.ts";
import { wheelhouseState } from "./wheelhouse.ts";
import { trainState } from "./train.ts";

// Git refresh interval for running and awaiting worktrees.
const ACTIVE_TTL_MS = 30_000;
// Git refresh interval for other candidate worktrees.
const CANDIDATE_TTL_MS = 5 * 60_000;
const candidateCache = new Map<string, { at: number; signature: string; state: LocalBranch }>();

/** The checkout whose worktrees the agents use. */
const root = process.env.INFLIGHT_REPO_ROOT;
if (!root) throw new Error("INFLIGHT_REPO_ROOT is not set: the checkout whose worktrees the agents use");
export const REPO_ROOT = root;
/** Folder whose direct children are the watched checkouts. */
export const WORKSPACE = process.env.INFLIGHT_WORKSPACE ?? dirname(REPO_ROOT);

/** Sessions and git state for run worktrees and branches with open PRs. */
export async function collectLocal(sinceMs: number, branches: BranchKey[] | null): Promise<LocalData> {
  const codex = await readCodexRuns(sinceMs);
  const [map, running] = await Promise.all([repoMap(WORKSPACE, [REPO_ROOT]), agentCommands()]);
  const sessions = await collectSessions(sinceMs, map, WORKSPACE);
  const wanted = new Map((branches ?? []).flatMap((key) => {
    const wt = map.byBranch.get(key);
    return wt ? [[worktreePath(wt.path), wt] as const] : [];
  }));
  const byWorktree = new Map<string, CodexRunView[]>();
  for (const view of codex.views) {
    const path = view.worktree;
    if (!path || view.state === "gone") continue;
    const wt = wanted.get(path) ?? map.locate(path);
    if (!wt?.branch || worktreePath(wt.path) !== path || (view.run.branch && view.run.branch !== wt.branch)) continue;
    wanted.set(path, wt);
    const views = byWorktree.get(path);
    if (views) views.push(view);
    else byWorktree.set(path, [view]);
  }
  for (const path of candidateCache.keys()) if (!wanted.has(path)) candidateCache.delete(path);
  const states = await pool([...wanted], 4, async ([path, wt]) => {
    const views = byWorktree.get(path) ?? [];
    const signature = JSON.stringify([wt.branch, wt.defaultBranch, views.map(({ run, state, end, etaSeconds }) =>
      [run.task, run.started, run.state, run.model, run.effort, state, state === "running" ? null : end, run.base, run.changed_files, run.host, etaSeconds])]);
    const hit = candidateCache.get(path);
    const ttl = views[0]?.state === "running" || hit?.state.run?.state === "awaiting" ? ACTIVE_TTL_MS : CANDIDATE_TTL_MS;
    if (hit?.signature === signature && Date.now() - hit.at < ttl)
      return [path, { ...hit.state, agentCommands: commandsIn(wt.path, running) }] as const;
    const state = await localBranch({ ...wt, branch: wt.branch! }, running, views);
    candidateCache.set(path, { at: Date.now(), signature, state });
    return [path, state] as const;
  });
  const byPath = new Map(states);
  const byBranch = new Map<BranchKey, LocalBranch>();
  for (const [, state] of states) {
    const key = branchKey(state.repo, state.branch);
    const prior = byBranch.get(key);
    if (!prior || (state.run && (!prior.run || state.run.since > prior.run.since))) byBranch.set(key, state);
  }
  const nodeOnly = new Map<BranchKey, { repo: string; branch: string; views: CodexRunView[] }>();
  for (const view of codex.views) {
    const repo = runRepo(view.run, map);
    if (!view.run.host || !repo || !view.run.branch || (view.worktree && byWorktree.has(view.worktree))) continue;
    const key = branchKey(repo, view.run.branch);
    if (byBranch.has(key)) continue;
    const entry = nodeOnly.get(key) ?? { repo, branch: view.run.branch, views: [] };
    entry.views.push(view);
    nodeOnly.set(key, entry);
  }
  for (const [key, { repo, branch, views }] of nodeOnly) byBranch.set(key, nodeBranch(repo, branch, views));
  const views = codex.views.map((view) => {
    const path = view.worktree;
    const localRun = path && byWorktree.get(path)?.[0] === view ? byPath.get(path)?.run : null;
    if (view.state === "superseded") return view;
    return localRun ? { ...view, state: localRun.state } : view;
  });
  for (const s of codexSessions(views, map)) {
    sessions.sessions.push(s);
    sessions.branchesBySession.set(s.id, new Set(s.branch ? [s.branch] : []));
  }
  return {
    collectedAt: new Date().toISOString(),
    sessions: sessions.sessions,
    branchesBySession: Object.fromEntries([...sessions.branchesBySession].map(([id, set]) => [id, [...set]])),
    prsBySession: Object.fromEntries([...sessions.prsBySession].map(([id, set]) => [id, [...set]])),
    localEvents: sessions.localEvents,
    branches: Object.fromEntries(byBranch),
    train: TRAIN_REPO ? trainState() : null,
    owner: ownerDecisions(),
    demo: demoState(),
    codexError: codex.error,
    images: imageState(),
    wheelhouse: wheelhouseState(),
  };
}
