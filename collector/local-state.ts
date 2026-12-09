import { dirname } from "node:path";
import type { LocalData } from "./assemble.ts";
import { codexSessions, readCodexRuns, runRepo, worktreePath, type CodexRunView } from "./codex.ts";
import { demoState } from "./demo.ts";
import { imageState } from "./images.ts";
import { pool } from "./github.ts";
import type { BranchKey, LocalBranch } from "../src/model.ts";
import { branchKey, branchOfKey, repoId, TRAIN_REPO } from "../src/lib/pipeline.ts";
import { agentCommands, commandsIn, localBranch, nodeBranch, repoMap, standIn } from "./local.ts";
import { collectSessions } from "./sessions.ts";
import { ownerDecisions } from "./owner.ts";
import { wheelhouseState } from "./wheelhouse.ts";
import { joinWork, prsByBranch, scanIdentity, SpoolReader, type Scanned, type WorkRow } from "./spool.ts";
import { trainState } from "./train.ts";

// Git refresh interval for running and awaiting worktrees.
const ACTIVE_TTL_MS = 30_000;
// Git refresh interval for other candidate worktrees.
const CANDIDATE_TTL_MS = 5 * 60_000;
const candidateCache = new Map<string, { at: number; signature: string; state: LocalBranch }>();
// How long one upload waits for a worktree's git read, and how many reads run at once across uploads (plain
// configuration): under load git can take minutes, and starting more reads only slows the disk further.
const READ_WAIT_MS = 15_000;
const MAX_READS = 4;
const reading = new Map<string, Promise<LocalBranch>>();

/** The checkout whose worktrees the agents use. */
const root = process.env.INFLIGHT_REPO_ROOT;
if (!root) throw new Error("INFLIGHT_REPO_ROOT is not set: the checkout whose worktrees the agents use");
export const REPO_ROOT = root;
/** Folder whose direct children are the watched checkouts. */
export const WORKSPACE = process.env.INFLIGHT_WORKSPACE ?? dirname(REPO_ROOT);

/** The Codex runs and Claude Code sessions the last collection saw, for joining with the event spool. */
export const lastScan = new Map<string, Scanned>();

/** Finished work stays listed this long. Plain configuration. */
const WORK_KEEP_MS = 24 * 3600_000;
const spool = new SpoolReader();

/** The spool's tasks joined with the last scan: open or recently ended, with the unregistered and lost flags. */
export function registeredWork(now: number): WorkRow[] {
  spool.read();
  const first = Math.min(...[...spool.tasks.values()].map((t) => Date.parse(t.startedAt ?? "")).filter(Number.isFinite));
  return joinWork(spool.tasks.values(), lastScan, now, Number.isFinite(first) ? first : null)
    // A handoff for a run nothing started or scanned is no work; an open task older than the keep time has lost its end event.
    .filter((w) => (w.startedAt || w.endedAt || w.seenByScan) && now - Date.parse(w.endedAt ?? w.startedAt ?? new Date(now).toISOString()) < WORK_KEEP_MS);
}

/** The PR each branch's newest dispatch named, from every task in the spool, ended long ago or not. */
export function dispatchedPrs(): Map<string, number> {
  spool.read();
  return prsByBranch(spool.tasks.values());
}

/** Sessions and git state for run worktrees and branches with open PRs. */
export async function collectLocal(sinceMs: number, branches: BranchKey[] | null): Promise<LocalData> {
  const codex = await readCodexRuns(sinceMs);
  const [map, running] = await Promise.all([repoMap(WORKSPACE, [REPO_ROOT]), agentCommands()]);
  const sessions = await collectSessions(sinceMs, map, WORKSPACE);
  const wanted = new Map((branches ?? []).flatMap((key) => {
    const wt = map.byBranch.get(key);
    return wt ? [[worktreePath(wt.path), wt] as const] : [];
  }));
  // A branch an agent is working on now gets its git state too, so it shows even with no PR and no Codex round.
  for (const s of sessions.sessions) {
    const wt = s.state === "running" && s.branch ? map.byBranch.get(s.branch) : undefined;
    if (wt?.branch && wt.branch !== (wt.defaultBranch ?? "main")) wanted.set(worktreePath(wt.path), wt);
  }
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
    const open = (branches ?? []).filter((k) => k.startsWith(`${repoId(wt.repo)}:`)).map(branchOfKey);
    const signature = JSON.stringify([wt.branch, wt.defaultBranch, open, views.map(({ run, state, end, etaSeconds }) =>
      [run.task, run.started, run.state, run.model, run.effort, state, state === "running" ? null : end, run.base, run.changed_files, run.host, etaSeconds])]);
    const hit = candidateCache.get(path);
    const ttl = views[0]?.state === "running" || hit?.state.run?.state === "awaiting" ? ACTIVE_TTL_MS : CANDIDATE_TTL_MS;
    if (hit?.signature === signature && Date.now() - hit.at < ttl)
      return [path, { ...hit.state, agentCommands: commandsIn(wt.path, running) }] as const;
    let read = reading.get(path);
    if (!read && reading.size < MAX_READS) {
      read = localBranch({ ...wt, branch: wt.branch! }, running, views, open)
        .then((state) => {
          candidateCache.set(path, { at: Date.now(), signature, state });
          return state;
        })
        .finally(() => reading.delete(path));
      read.catch(() => {}); // a read that outlives its upload has no one waiting on it
      reading.set(path, read);
    }
    // Git is slow under load: a worktree read before stands in at once with today's runs, and its new read lands for
    // the next upload; only a worktree never read is waited for.
    if (hit) return [path, { ...standIn(hit.state, views), agentCommands: commandsIn(wt.path, running) }] as const;
    const state = read ? await Promise.race([read, new Promise<null>((r) => setTimeout(() => r(null), READ_WAIT_MS))]) : null;
    return state ? ([path, state] as const) : null;
  }).then((all) => all.filter((x) => x !== null));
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
  // Set after the cached git reads, so a dispatch reported since the last read counts at once; node-only branches have no git to read.
  const dispatched = dispatchedPrs();
  for (const [key, lb] of byBranch) byBranch.set(key, { ...lb, dispatchedFor: dispatched.get(lb.branch) ?? null });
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
  lastScan.clear();
  for (const s of sessions.sessions) {
    const who = scanIdentity(s.tool, s.id, s.model);
    if (who) lastScan.set(who.id, { kind: who.kind, start: s.start });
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
    work: registeredWork(Date.now()).map(({ id, kind, title, parent, startedAt, endedAt, outcome, flag }) => ({ id, kind, title, parent, startedAt, endedAt, outcome, flag })),
    demo: demoState(),
    codexError: codex.error,
    images: imageState(),
    wheelhouse: wheelhouseState(),
  };
}
