export type Outcome = "success" | "failure" | "cancelled" | "running" | "queued";

export type StageKind = "local" | "checks" | "ready" | "queue" | "verify" | "deploy";

export type Tool = "conductor" | "claude-code" | "opencode" | "bb";

export interface Lane {
  name: string;
  start: string;
  end: string | null;
  outcome: Outcome;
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

export interface Snapshot {
  generatedAt: string;
  windowStart: string;
  repo: string;
  prs: Pr[];
  sessions: Session[];
  /** Median seconds per stage over the last seven days of green runs. */
  medians: StageMedians;
  p90: StageMedians;
}
