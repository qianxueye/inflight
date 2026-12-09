/** A PR across repositories: "<repo id>#<number>"; a branch row is "<repo id>@<branch>". */
export type PrKey = string;
/** A branch across repositories: "<repo id>:<branch>". */
export type BranchKey = string;

export type Outcome = "success" | "failure" | "cancelled" | "running" | "queued";

export type StageKind = "local" | "checks" | "ready" | "queue" | "verify" | "deploy";

export type Tool = "conductor" | "claude-code" | "opencode" | "antigravity" | "bb" | "codex";

export interface Lane {
  name: string;
  start: string;
  end: string | null;
  outcome: Outcome;
  url: string;
}

/** Collector text as a catalog key and parameters; the plain field beside it keeps the English. */
export interface TextRef {
  code: string;
  params?: Record<string, string | number | null>;
}

export interface Span {
  kind: StageKind;
  start: string;
  end: string | null;
  outcome: Outcome;
  label: string;
  url?: string;
  lanes?: Lane[];
  /** Merge-queue span only: the PR, in the same repository, whose group commit this run was built on. */
  behindPr?: number;
  /** The job history and job graph this run is estimated from: one per repository and workflow. */
  history?: string;
  /** The head commit a CI run tested. */
  sha?: string;
  /** Jobs this run skipped (nx affected, event conditions); they will never run, so they are not "left". */
  skipped?: string[];
  /** The Actions run and attempt this span draws. */
  runId?: number;
  attempt?: number;
  /** The merge train cancelled this run on purpose: a batch was active, or the PR is held. It is not a failure. */
  handed?: "batch active" | "held";
  text?: TextRef;
}

export type MarkerKind =
  | "opened"
  | "commit"
  | "push"
  | "gate"
  | "enqueued"
  | "ejected"
  | "merged"
  | "deployed";

export interface Marker {
  kind: MarkerKind;
  at: string;
  label: string;
  ok: boolean;
  /** Local commands: how long the command (hooks included) ran. */
  durationMs?: number;
  text?: TextRef;
}

export interface Session {
  id: string;
  tool: Tool;
  title: string;
  folder: string;
  titleText?: TextRef;
  folderText?: TextRef;
  branch: BranchKey | null;
  state: "running" | "idle" | "waiting" | "ended" | "unknown";
  runState?: CodexRunState;
  model: string | null;
  start: string;
  end: string;
  /** Contiguous bursts of agent activity (gaps over 10 minutes split them). */
  activity: Array<[string, string]>;
  /** The same bursts, split by the branch the session was on at the time. */
  branchActivity: Record<BranchKey, Array<[string, string]>>;
  url?: string;
  /** The last thing the agent said in the chat, and when. */
  lastWords: { text: string; at: string } | null;
  /** The last few messages each way, oldest first. */
  recent: Array<{ role: "user" | "agent"; text: string; at: string }>;
  /** What the agent is doing at the end of its transcript: talking, mid-tool, or waiting for a reply. */
  activity_state: "talking" | "tool" | "waiting" | null;
  costUsd: number | null;
  tokens: number | null;
  /** Share of the model's context window in use; near 100 means it is about to compact. */
  contextPct: number | null;
}

/** The PR's branch on this machine, against what CI and master have seen. */
/** A command an agent started that is still running, such as a test stack booting. */
export interface AgentCommand {
  command: string;
  startedAt: string;
}

export type CodexRunState = "running" | "ended" | "unknown" | "awaiting" | "committed" | "none" | "failed" | "gone" | "output-not-in-worktree" | "superseded" | "stopped";

export interface LocalRun {
  task: string;
  model: string | null;
  effort: string | null;
  start: string;
  end: string | null;
  state: CodexRunState;
  /** For a stopped run: the later run that took its place. */
  supersededBy?: string;
}

/** Where a local HEAD commit is: in the default branch, in an open PR's branch, on another remote branch, or only here. */
export type Published = { where: "main" } | { where: "pr"; pr: number } | { where: "pushed"; branches: string[] } | { where: "local" };

/** Work a dispatcher reported to the event spool, joined with what the Mac's scans saw. */
export interface RegisteredWork {
  id: string;
  kind: "codex" | "llm" | "claude-session" | "subagent" | "workflow";
  title: string | null;
  /** The dispatching session or role. */
  parent: string | null;
  startedAt: string | null;
  endedAt: string | null;
  outcome: "open" | "finished" | "stopped" | "refused";
  /** "unregistered": a scan saw it with no start event; "lost": a start nothing confirms. */
  flag: "unregistered" | "lost" | null;
}

export interface LocalBranch {
  /** The repository as the checkout's origin names it. */
  repo: string;
  branch: string;
  /** origin/HEAD of the checkout; null when git could not tell. */
  defaultBranch: string | null;
  worktree: string;
  /**
   * Agent commands running in this worktree now. A background agent's transcript goes quiet while a long command runs
   * and its parent session reads idle, so a live process is the one sign that it is still working.
   */
  agentCommands: AgentCommand[];
  /** Commits on this machine CI has not seen; null when the branch was never pushed. */
  unpushed: number | null;
  /**
   * Where HEAD's commit is beyond this machine, read from git, so work pushed under another branch name is not taken
   * for unpushed. Null or absent when git could not tell.
   */
  published?: Published | null;
  /** When some of the branch's own commits have an equal patch in main or an open PR: how many have one nowhere. */
  onlyHere?: number | null;
  /** The PR the event spool's newest dispatch on this branch named; absent from uploaders older than it. */
  dispatchedFor?: number | null;
  /** The open PR branch whose head is in this branch's history and not in main, the nearest when several are. */
  buildsOn?: string | null;
  /** Null when git could not tell. */
  uncommitted: number | null;
  lastCommitAt: string | null;
  /** The co-author the newest commit names, such as the model that made it; null when it names none. */
  lastCommitBy?: string | null;
  run: { state: CodexRunState; task: string; since: string; etaSeconds?: number; supersededBy?: string; /** When a stopped run was stopped. */ endedAt?: string } | null;
  runs?: LocalRun[];
  behindMaster: number | null;
  /** Commits on the branch that main does not have; null when git could not tell. */
  aheadMain: number | null;
  /** Files that would conflict merging into origin/master; empty when it merges cleanly. */
  conflicts: string[];
  mergeChecked: boolean;
}

export type NeedsYou = "ready-to-merge" | "failed-unattended" | "review-threads" | "train-hold";

export type ReviewLevel = "P0" | "P1" | "P2" | "P3";

/** The train's reading of one PR head's remote review. */
export interface BoardReview {
  verdict: "findings" | "clean" | "none";
  /** Findings posted in the review of this head, answered or not; null when the train did not count them. */
  counts: Record<ReviewLevel, number> | null;
  /** When the head first passed the train's review side; null before. */
  passedAt: string | null;
}

/** board-state.json, version 1, as the train publishes it (collector/train.ts). */
export interface BoardState {
  at: string;
  prs: Array<{ pr: number; head: string; review: BoardReview }>;
  /** Gate runs the train cancelled itself. */
  cancelledRuns: Array<{ run: number; attempt: number; at: string; why: "batch active" | "held" }>;
}

/** Why board-state.json is not in use: no file, unreadable or the wrong version, or not rewritten for `minutes`. */
export type BoardIssue = { kind: "missing" } | { kind: "unreadable"; detail: string } | { kind: "stale"; minutes: number };

/** The repository's merge train, as its own files report it (collector/train.ts). */
export interface TrainState {
  readAt: string;
  /** PAUSED exists: no new batch starts. Saved state from before reads as not paused until the next upload. */
  paused?: boolean;
  /** queue/<n>-<h7>: when each PR head joined the queue. */
  queued: Array<{ pr: number; head: string; at: string }>;
  /** excluded.tsv: the last round's reason per PR head. */
  excluded: Array<{ pr: number; head: string; reason: string }>;
  /** dropped/<n>-<h7>: the batch that dropped the head, and why. */
  dropped: Array<{ pr: number; head: string; batch: string; reason: string; at: string }>;
  /** Batches opened in the log's tail: the batch PR and the members it opened with. */
  batches: Array<{ id: string; pr: number; members: number[] }>;
  longestWait: string | null;
  error: string | null;
  /** Null when the file is not in use; `boardIssue` says why. Absent in state from an uploader that does not read it. */
  board?: BoardState | null;
  boardIssue?: BoardIssue | null;
}

/** A v* release: its release.yml run (build, push, sign) and the image it published. */
export interface Release {
  tag: string;
  sha: string;
  runId: number;
  url: string;
  outcome: Outcome;
  start: string;
  end: string | null;
  createdAt: string;
  /** Commits it added since the previous release; null when not read (made before the window) or unreadable. */
  commits: string[] | null;
  digest: string | null;
  imageCreatedAt: string | null;
  sizeBytes: number | null;
}

export interface ImageVersion {
  digest: string;
  tags: string[];
  createdAt: string;
}

/** What `docker ps` on the Demo host printed at the last read; an error means the read failed. */
export interface DemoState {
  readAt: string;
  containers: Array<{ image: string; name: string; status: string; createdAt: string | null }>;
  error: string | null;
}

/** Which release holds a merged PR's merge commit. */
export type ReleaseStatus = { state: "in"; tag: string; outcome: Outcome; url: string } | { state: "none" } | { state: "unknown"; why: string; whyText?: TextRef };
/** Whether the Demo host runs a release that holds the PR: "behind" when it runs an older one. */
export type DemoStatus = { state: "running"; tag: string; since: string | null } | { state: "behind"; tag: string } | { state: "unknown"; why: string; whyText?: TextRef };

/** One line of the Owner's decision ledger. */
export interface OwnerItem {
  id: string;
  asked: string;
  item: string;
  question: string;
}

/** The Owner's ledger: questions open, confirmations asked for, and later steps that are his. */
/** One open Wheelhouse docket, and the agent it was opened for when it is an agent's. */
export interface WheelhouseDocket {
  id: string;
  status: "todo" | "in_progress" | "done" | "dropped";
  title: string;
  agent: { app: string | null; cwd: string; pane: string | null } | null;
}

/** What the Mac's Wheelhouse hub says: open dockets, what needs the Owner, unread messages. */
export interface WheelhouseState {
  readAt: string;
  /** The Wheelhouse web app on the tailnet. */
  url: string | null;
  dockets: WheelhouseDocket[];
  attention: string[];
  unread: number;
  error: string | null;
}

export interface OwnerDecisions {
  readAt: string;
  open: OwnerItem[];
  confirm: OwnerItem[];
  later: number;
  error: string | null;
}

/** Where the merge train has a PR's current head; "none" when it has no record of that head yet. */
export type TrainStatus =
  | { state: "queued"; since: string; paused: boolean }
  | { state: "batch"; batchPr: number; batchId: string; paused: boolean }
  | { state: "excluded"; reason: string }
  | { state: "dropped"; batch: string; reason: string; since: string }
  | { state: "none" }
  | { state: "unknown"; why: string };

/** A committed local round folded into the PR that carries its work. */
export interface FoldedRun {
  task: string;
  branch: string;
  lastCommitAt: string | null;
}

export interface Pr {
  key: PrKey;
  rowKey: BranchKey | PrKey;
  /** owner/name as GitHub spells it. */
  repo: string;
  /** Shown and linked only; `key` is the identity. */
  number: number;
  branchKey: BranchKey;
  defaultBranch: string;
  title: string;
  titleText?: TextRef;
  url: string;
  branch: string;
  base: string;
  state: "open" | "merged" | "closed";
  isDraft: boolean;
  createdAt: string;
  mergedAt: string | null;
  additions: number;
  deletions: number;
  changedFiles: number;
  stackParent: PrKey | null;
  stackChildren: PrKey[];
  mergeState: string;
  unresolvedThreads: number;
  queue: { position: number; state: string; etaSeconds: number | null } | null;
  spans: Span[];
  markers: Marker[];
  sessionIds: string[];
  needsYou: NeedsYou[];
  /** Open non-batch PRs only. */
  train: TrainStatus | null;
  /** The train's reading of the current head's remote review; null when board-state.json has no entry for this head. */
  trainReview: BoardReview | null;
  /** A merge-train batch PR: the numbers of the PRs it opened with, in the same repository. */
  batchMembers: number[] | null;
  /** GitHub's combined check state for the head; null when it has none. */
  checksRollup: string | null;
  /** Some Actions run read for the current head; without one, the rollup is what says how its checks went. */
  headRunsRead: boolean;
  headSha: string | null;
  /** A worktree branch with agent work and no PR yet: no number, no link, nothing on GitHub. */
  branchOnly: boolean;
  /** Merged PRs only. */
  release: ReleaseStatus | null;
  demo: DemoStatus | null;
  /** Present when an agent worktree on this machine has the branch checked out. */
  local: LocalBranch | null;
  /** Local rounds on other branches whose committed work this open PR's branch already carries; their rows fold in here. */
  foldedRuns?: FoldedRun[];
  /** The master run that shipped this PR, and the other PRs it shipped with. */
  shippedBy: { runId: number; sha: string; url: string; withPrs: PrKey[]; outcome: Outcome } | null;
}

export interface StageMedians {
  checks: number;
  queue: number;
  verify: number;
  deploy: number;
}

/** One job as ci.yml declares it, enough to draw a run as its real dependency graph. */
export interface WorkflowJob {
  id: string;
  /** The name a run shows for it, before any matrix or reusable-workflow suffix. */
  label: string;
  /** Every prefix a run's job name can start with to belong to this job. */
  bases: string[];
  needs: string[];
  /** Runs only on some events or refs (master-only, PR-only), so absence is not "pending". */
  gated: boolean;
  reusable: boolean;
}

export interface Snapshot {
  generatedAt: string;
  windowStart: string;
  prs: Pr[];
  sessions: Session[];
  /** The train repository's median seconds per stage over the last seven days of green runs. */
  medians: StageMedians;
  p90: StageMedians;
  /** Job graphs by a span's `history`. */
  workflows: Record<string, WorkflowJob[]>;
  /** By a span's `history`: seconds each green job took in the window, keyed "stage:job name", shortest first. */
  jobDurations: Record<string, Record<string, number[]>>;
  /** By a span's `history`: multiplier on estimated time left that made last window's estimates unbiased, per stage. */
  etaFactor: Record<string, { checks: number; queue: number }>;
  /** By a span's `history`: seconds nine in ten calibrated estimates landed within. */
  etaBand: Record<string, { checks: number; queue: number }>;
  /** When each source last reported, so the board can say when it is behind. */
  sources: { githubAt: string; localAt: string; githubError: string | null };
  /** The board's own estimates from the last day, scored against what happened. */
  accuracy: Accuracy;
  registry: Registry;
  /** Null until the Mac uploader has read them. */
  owner: OwnerDecisions | null;
  /** Registered work from the Mac's event spool; null until an uploader that reads it has posted. */
  work: RegisteredWork[] | null;
  /** Null until an uploader that reads Wheelhouse has posted, or when this Mac has none. */
  wheelhouse: WheelhouseState | null;
  train: { readAt: string; paused: boolean; longestWait: string | null; error: string | null; boardIssue: BoardIssue | null } | null;
  demo: { readAt: string; error: string | null; errorText?: TextRef } | null;
  releaseError: string | null;
}

/** How far the estimates the board showed were from what happened; positive bias means things landed later than shown. */
export interface AccuracyScore {
  estimates: number;
  prs: number;
  medianAbsSec: number;
  p90AbsSec: number;
  biasSec: number;
}

export interface Accuracy {
  /** "Live in" times, scored when the PR went live. */
  live: AccuracyScore | null;
  /** When a PR's checks would finish, scored when they passed. */
  checks: AccuracyScore | null;
}

/** One step of a GitHub refresh, as the server reports it while it runs. */
export interface RefreshStep {
  name: string;
  /** A count or note: "42 PRs", "31 of 40 runs". */
  detail: string | null;
  text?: TextRef;
  detailText?: TextRef;
  start: string;
  end: string | null;
  /** Answered from the server's cache, without asking GitHub. */
  cached: boolean;
  failed: boolean;
}

export type RefreshTrigger = "startup" | "poll" | "webhook" | "button";

/** The latest GitHub refresh, running or finished. */
export interface RefreshState {
  trigger: RefreshTrigger;
  startedAt: string;
  endedAt: string | null;
  error: string | null;
  steps: RefreshStep[];
}

/** The production images, named the way the board shows them. */
export type ImageKind = "api" | "voice" | "discord" | "slack" | "telegram" | "whatsapp" | "imessage" | "grafana";

/** One image a master commit built, as the registry holds it. */
export interface ImageBuild {
  repo: string;
  kind: ImageKind;
  label: string;
  tag: string;
  digest: string;
  createdAt: string | null;
  sizeBytes: number | null;
  platforms: string[];
  /** Production runs this image now, by its health endpoint's commit where it has one, else the registry's :latest. */
  live: boolean;
}

/**
 * What production runs for one image. "health" is the service itself reporting the commit it runs; "registry" is the
 * image :latest names, which the deploy moves only once it succeeds, so it lags a deploy in progress.
 */
export interface LiveImage {
  repo: string;
  kind: ImageKind;
  label: string;
  source: "health" | "registry" | "demo";
  /** The commit it runs, as the health endpoint reports it; null where it has none. */
  commit: string | null;
  /** The health endpoint's own word ("online", "ok"), or why it could not be read. */
  status: string | null;
  healthy: boolean | null;
  /** The release tag it was built as, when that build is in the window. */
  tag: string | null;
}

export interface Registry {
  /** Images each master commit built, keyed by the commit's full sha. */
  builds: Record<string, ImageBuild[]>;
  live: LiveImage[];
  readAt: string;
}
