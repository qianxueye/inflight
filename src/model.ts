export type Outcome = "success" | "failure" | "cancelled" | "running" | "queued";

export type StageKind = "local" | "checks" | "ready" | "queue" | "verify" | "deploy";

export type Tool = "conductor" | "claude-code" | "opencode" | "bb";

export interface Lane {
  name: string;
  start: string;
  end: string | null;
  outcome: Outcome;
  url: string;
}

export interface Span {
  kind: StageKind;
  start: string;
  end: string | null;
  outcome: Outcome;
  label: string;
  url?: string;
  lanes?: Lane[];
  /** Merge-queue span only: the PR whose group commit this run was built on. */
  behindPr?: number;
  /** Jobs this run skipped (nx affected, event conditions); they will never run, so they are not "left". */
  skipped?: string[];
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
}

export interface Session {
  id: string;
  tool: Tool;
  title: string;
  folder: string;
  branch: string | null;
  state: "running" | "idle" | "waiting";
  model: string | null;
  start: string;
  end: string;
  /** Contiguous bursts of agent activity (gaps over 10 minutes split them). */
  activity: Array<[string, string]>;
  /** The same bursts, split by the branch the session was on at the time. */
  branchActivity: Record<string, Array<[string, string]>>;
  url?: string;
}

export type NeedsYou = "ready-to-merge" | "failed-unattended" | "review-threads";

export interface Pr {
  number: number;
  title: string;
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
  stackParent: number | null;
  stackChildren: number[];
  mergeState: string;
  unresolvedThreads: number;
  queue: { position: number; state: string; etaSeconds: number | null } | null;
  spans: Span[];
  markers: Marker[];
  sessionIds: string[];
  needsYou: NeedsYou[];
  /** The master run that shipped this PR, and the other PRs it shipped with. */
  shippedBy: { runId: number; url: string; withPrs: number[]; outcome: Outcome } | null;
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
  repo: string;
  prs: Pr[];
  sessions: Session[];
  /** Median seconds per stage over the last seven days of green runs. */
  medians: StageMedians;
  p90: StageMedians;
  workflow: WorkflowJob[];
  /** Typical (70th percentile) seconds per job, keyed "stage:job name", from the window's successful runs. */
  jobMedians: Record<string, number>;
  /** Multiplier on estimated time left that made last window's estimates unbiased, per stage. */
  etaFactor: { checks: number; queue: number };
  /** Seconds nine in ten calibrated estimates landed within. */
  etaBand: { checks: number; queue: number };
}
