// Writes the worklist file each collection cycle from the local git state, the Mac's gh login and the queue record.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { AgentCommand } from "../src/model.ts";
import { TRAIN_REPO } from "../src/lib/pipeline.ts";
import { agentCommands, repoMap } from "./local.ts";
import { dispatchedPrs, REPO_ROOT, registeredWork, WORKSPACE } from "./local-state.ts";
import { branchRows, draftRows, queueWaits, WORKLIST_STALE_MS, type DeferredTheme, type OpenPr } from "./worklist.ts";

const run = promisify(execFile);
const FILE = process.env.INFLIGHT_WORKLIST ?? join(homedir(), ".local/state/inflight/worklist.json");
const QUEUE_TASK = process.env.INFLIGHT_QUEUE_TASK;
const RECORDS = join(homedir(), ".claude/tools/records.py");
/** How long the open PR list and the queue record are reused. Plain configuration. */
const PRS_TTL_MS = 2 * 60_000;
const QUEUE_TTL_MS = 10 * 60_000;
const TIMEOUT_MS = 30_000;
const PR_PAGE = 50;
const deferred = JSON.parse(readFileSync(new URL("./worklist-deferred.json", import.meta.url), "utf8")) as DeferredTheme[];

const QUERY = `query($owner:String!,$name:String!,$after:String){repository(owner:$owner,name:$name){pullRequests(states:OPEN,first:${PR_PAGE},after:$after){pageInfo{hasNextPage endCursor}nodes{number title isDraft mergeable headRefName updatedAt reviewThreads(first:100){nodes{isResolved}}}}}}`;

interface Page {
  data: { repository: { pullRequests: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Array<{
    number: number; title: string; isDraft: boolean; mergeable: string; headRefName: string; updatedAt: string; reviewThreads: { nodes: Array<{ isResolved: boolean }> };
  }> } } };
}

async function readOpenPrs(repo: string): Promise<OpenPr[]> {
  const [owner, name] = repo.split("/");
  const out: OpenPr[] = [];
  let after: string | null = null;
  for (;;) {
    const args = ["api", "graphql", "-f", `query=${QUERY}`, "-F", `owner=${owner}`, "-F", `name=${name}`, ...(after ? ["-F", `after=${after}`] : [])];
    const page = JSON.parse((await run("gh", args, { timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 })).stdout) as Page;
    const prs = page.data.repository.pullRequests;
    for (const n of prs.nodes)
      out.push({ number: n.number, title: n.title, branch: n.headRefName, draft: n.isDraft, mergeable: n.mergeable, updatedAt: n.updatedAt, unresolvedThreads: n.reviewThreads.nodes.filter((t) => !t.isResolved).length });
    if (!prs.pageInfo.hasNextPage) return out;
    after = prs.pageInfo.endCursor;
  }
}

const prCache = new Map<string, { at: number; prs: OpenPr[] }>();
const prErrors = new Map<string, string>();

/** The repo's open PRs; a failed read keeps the last list and reports the error, and is null only when none was ever read. */
async function openPrs(repo: string): Promise<OpenPr[] | null> {
  const hit = prCache.get(repo);
  if (hit && Date.now() - hit.at < PRS_TTL_MS) return hit.prs;
  try {
    const prs = await readOpenPrs(repo);
    prCache.set(repo, { at: Date.now(), prs });
    prErrors.delete(repo);
    return prs;
  } catch (e) {
    prErrors.set(repo, String(e).slice(0, 300));
    return hit?.prs ?? null;
  }
}

let queue = { at: 0, waits: new Map<number, number>(), other: [] as number[], error: null as string | null };

async function readQueue(): Promise<void> {
  if (!QUEUE_TASK || Date.now() - queue.at < QUEUE_TTL_MS) return;
  try {
    const { stdout } = await run("/usr/bin/python3", [RECORDS, "get", QUEUE_TASK], { env: { ...process.env, RECORDS_ACTOR: "inflight" }, timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
    queue = { at: Date.now(), ...queueWaits((JSON.parse(stdout) as { data?: { body?: string } }).data?.body ?? ""), error: null };
  } catch (e) {
    queue = { ...queue, at: Date.now(), error: String(e).slice(0, 300) };
  }
}

let writing = false;

/** Builds and atomically writes the worklist; a pass still running when the next cycle starts is not doubled. */
export async function writeWorklist(): Promise<void> {
  if (writing) return;
  writing = true;
  try {
    const now = Date.now();
    const [map, running] = await Promise.all([repoMap(WORKSPACE, [REPO_ROOT]), agentCommands().catch(() => new Map<string, AgentCommand[]>()), readQueue()]);
    const repos = [...new Set(map.checkouts.map((c) => c.repo))];
    const lists = new Map<string, OpenPr[]>();
    for (const repo of repos) {
      const prs = await openPrs(repo);
      if (prs) lists.set(repo, prs);
    }
    const branches = await branchRows({ checkouts: map.checkouts, running, openPrs: lists, dispatched: dispatchedPrs(), now });
    const drafts = [...lists].flatMap(([repo, prs]) => draftRows(repo, prs, repo.toLowerCase() === TRAIN_REPO.toLowerCase() ? queue.waits : new Map(), deferred, now));
    const work = registeredWork(now);
    const doc = {
      generated_at: new Date(now).toISOString(),
      stale_after_ms: WORKLIST_STALE_MS,
      branches,
      work,
      drafts,
      open_prs_unavailable: repos.filter((r) => !lists.has(r)),
      errors: { open_prs: Object.fromEntries(prErrors), queue: queue.error },
      queue_other_wait_prs: queue.other,
    };
    mkdirSync(dirname(FILE), { recursive: true });
    const tmp = `${FILE}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(doc, null, 1)}\n`);
    renameSync(tmp, FILE);
  } finally {
    writing = false;
  }
}
