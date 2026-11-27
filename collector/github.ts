import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const MAX_BUFFER = 256 * 1024 * 1024;

export async function ghJson<T>(args: string[]): Promise<T> {
  const { stdout } = await run("gh", args, { maxBuffer: MAX_BUFFER });
  return JSON.parse(stdout) as T;
}

export async function pool<I, O>(items: I[], size: number, fn: (item: I) => Promise<O>): Promise<O[]> {
  const out: O[] = new Array(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

export interface GhRun {
  id: number;
  event: string;
  head_branch: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
  created_at: string;
  run_started_at: string;
  updated_at: string;
  html_url: string;
  run_attempt: number;
}

export interface GhJob {
  name: string;
  html_url: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
}

export async function listCiRuns(repo: string, since: string, extra = ""): Promise<GhRun[]> {
  const pages = await ghJson<Array<{ workflow_runs: GhRun[] }>>([
    "api",
    "--paginate",
    "--slurp",
    `repos/${repo}/actions/workflows/ci.yml/runs?per_page=100&created=>=${since}${extra}`,
  ]);
  return pages.flatMap((p) => p.workflow_runs);
}

export async function listJobs(repo: string, runId: number): Promise<GhJob[]> {
  const pages = await ghJson<Array<{ jobs: GhJob[] }>>([
    "api",
    "--paginate",
    "--slurp",
    `repos/${repo}/actions/runs/${runId}/jobs?per_page=100`,
  ]);
  return pages.flatMap((p) => p.jobs);
}

export interface GqlPr {
  number: number;
  title: string;
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  isDraft: boolean;
  createdAt: string;
  mergedAt: string | null;
  headRefName: string;
  baseRefName: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  mergeStateStatus: string;
  mergeCommit: { oid: string } | null;
  statusCheckRollup: { state: string } | null;
  mergeQueueEntry: { position: number; state: string; estimatedTimeToMerge: number | null } | null;
  reviewThreads: { nodes: Array<{ isResolved: boolean; isOutdated: boolean }> };
  timelineItems: {
    nodes: Array<{ __typename: string; createdAt: string; reason?: string }>;
  };
}

const PR_FIELDS = `
  number title url state isDraft createdAt mergedAt headRefName baseRefName
  additions deletions changedFiles mergeStateStatus
  mergeCommit { oid }
  statusCheckRollup { state }
  mergeQueueEntry { position state estimatedTimeToMerge }
  reviewThreads(first: 100) { nodes { isResolved isOutdated } }
  timelineItems(last: 60, itemTypes: [ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT, MERGED_EVENT]) {
    nodes {
      __typename
      ... on AddedToMergeQueueEvent { createdAt }
      ... on RemovedFromMergeQueueEvent { createdAt reason }
      ... on MergedEvent { createdAt }
    }
  }`;

export async function fetchPrs(repo: string, numbers: number[]): Promise<GqlPr[]> {
  const [owner, name] = repo.split("/");
  const chunks: number[][] = [];
  for (let i = 0; i < numbers.length; i += 10) chunks.push(numbers.slice(i, i + 10));
  const results = await pool(chunks, 3, async (chunk) => {
    const body = chunk.map((n) => `pr${n}: pullRequest(number: ${n}) { ${PR_FIELDS} }`).join("\n");
    const query = `query { repository(owner: "${owner}", name: "${name}") { ${body} } }`;
    const res = await ghJson<{ data: { repository: Record<string, GqlPr> } }>([
      "api",
      "graphql",
      "-f",
      `query=${query}`,
    ]);
    return Object.values(res.data.repository);
  });
  return results.flat();
}

export async function listPrNumbers(repo: string, sinceDate: string): Promise<number[]> {
  const fields = ["--json", "number", "--jq", ".[].number", "--limit", "200", "--repo", repo];
  const touched = await run("gh", ["pr", "list", "--state", "all", "--search", `updated:>=${sinceDate}`, ...fields]);
  const open = await run("gh", ["pr", "list", "--state", "open", ...fields]);
  const all = `${touched.stdout}\n${open.stdout}`.split("\n").filter(Boolean).map(Number);
  return [...new Set(all)].sort((a, b) => b - a);
}
