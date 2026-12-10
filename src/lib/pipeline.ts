import type { BranchKey, PrKey } from "../model.ts";

declare const __INFLIGHT_TRAIN_REPO__: string;
export const DEMO_TRAIN_REPO = "acme/engine";

const runtime = globalThis as typeof globalThis & {
  process?: { env: Record<string, string | undefined> };
  location?: { search: string };
};
const env = runtime.process?.env;

/** The repository with the merge train, releases and the Demo host. */
export const TRAIN_REPO = typeof __INFLIGHT_TRAIN_REPO__ === "undefined"
  ? env?.INFLIGHT_TRAIN_REPO?.trim() ?? ""
  : new URLSearchParams(runtime.location?.search).has("demo") ? DEMO_TRAIN_REPO : __INFLIGHT_TRAIN_REPO__;

/** GitHub owners whose PRs are on the board, as search qualifiers. */
const orgs = (env?.INFLIGHT_ORGS ?? "")
  .split(",").map((org) => org.trim().toLowerCase()).filter(Boolean);
const trainOwner = TRAIN_REPO.split("/")[0].toLowerCase();
export const WATCHED_OWNERS = [
  ...(trainOwner && !orgs.includes(trainOwner) ? [{ login: trainOwner, qualifier: `user:${trainOwner}` }] : []),
  ...[...new Set(orgs)].map((login) => ({ login, qualifier: `org:${login}` })),
];
/** The workflow whose runs are the train repository's checks. */
export const CI_WORKFLOW_FILE = "gate-verification.yml";

/** A batch's full gate: a push to its `batch/` branch now, a pull_request run on the batch PR before that. */
export const isBatchGateRun = (r: { event: string; head_branch: string }, batchPrefix: string): boolean =>
  r.head_branch.startsWith(batchPrefix) && (r.event === "push" || r.event === "pull_request");

/** The stages one repository's path to production really has; absent stages are never drawn or forecast. */
export interface Pipeline {
  /** A default-branch build and deploy after each merge. Off: no push trigger; the train repository deploys go by version tag. */
  deployAfterMerge: boolean;
  /** A green PR waits for a person to queue it. Off: the merge train picks PRs up, or nothing queues at all. */
  readyNeedsPerson: boolean;
  /** The repository's own merge train batches PRs; its files say where each PR head is. */
  mergeTrain: boolean;
  /** v* releases and the Demo host that runs them. */
  releases: boolean;
  /** One usual time for a whole PR-check run. Off: draft, quick and full runs differ too much; each job keeps its own history. */
  checksRunUsual: boolean;
  /** Seven-day stage medians are read for this repository. */
  stageStats: boolean;
  /** Head branches of the train's batch PRs, which merge their member PRs. */
  batchPrefix: string | null;
  /** Jobs that only report the other jobs' verdict; they never say where a run broke. */
  gateJobs: string[];
}

const TRAIN_PIPELINE: Pipeline = {
  deployAfterMerge: false,
  readyNeedsPerson: false,
  mergeTrain: true,
  releases: true,
  checksRunUsual: false,
  stageStats: true,
  batchPrefix: "batch/",
  gateJobs: ["gate result", "draft quick result"],
};

const PLAIN_PIPELINE: Pipeline = {
  deployAfterMerge: false,
  readyNeedsPerson: false,
  mergeTrain: false,
  releases: false,
  checksRunUsual: false,
  stageStats: false,
  batchPrefix: null,
  gateJobs: ["quality-gate"],
};

/** The one spelling every key uses: GitHub names compare without case, and local remotes spell owners their own way. */
export const repoId = (repo: string): string => repo.toLowerCase();
export const isTrainRepo = (repo: string): boolean => TRAIN_REPO !== "" && repoId(repo) === repoId(TRAIN_REPO);
export const pipelineOf = (repo: string): Pipeline => (isTrainRepo(repo) ? TRAIN_PIPELINE : PLAIN_PIPELINE);
/** Wording that covers the whole board, where the train repository's pipeline is the one that names the train and the Demo. */
export const BOARD_PIPELINE = pipelineOf(TRAIN_REPO);

export const prKey = (repo: string, number: number): PrKey => `${repoId(repo)}#${number}`;
export const branchKey = (repo: string, branch: string): BranchKey => `${repoId(repo)}:${branch}`;
export const branchRowKey = (repo: string, branch: string): PrKey => `${repoId(repo)}@${branch}`;
/** The branch name in a key; repository names never contain a colon. */
export const branchOfKey = (key: BranchKey): string => key.slice(key.indexOf(":") + 1);
export const repoShort = (repo: string): string => repo.split("/").at(-1) ?? repo;
/** How a PR is named in text: "#12" in the train repository, "web#12" elsewhere. */
export const prRef = (repo: string, number: number): string => (isTrainRepo(repo) ? `#${number}` : `${repoShort(repo)}#${number}`);
export const prUrl = (repo: string, number: number): string => `https://github.com/${repo}/pull/${number}`;
/** Which job history and job graph a run is estimated from: all of the train repository's runs share one, elsewhere one per workflow. */
export const historyKey = (repo: string, workflowPath: string): string => (isTrainRepo(repo) ? repoId(repo) : `${repoId(repo)}|${workflowPath}`);
