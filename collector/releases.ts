import type { Release } from "../src/model.ts";
import { outcome } from "./assemble.ts";
import { TRAIN_REPO as REPO } from "../src/lib/pipeline.ts";
import { allPages, getJson, type GhJob, type GhRun } from "./github.ts";
import type { ImageRead } from "./images.ts";

/** The release workflow builds, pushes and signs the image on a v* tag; its private package is read by the Mac uploader. */
const RELEASE_WORKFLOW = "release.yml";
const RUNS_READ = 20;

/** Commits a release added since the previous one never change; keyed "<prev>...<tag>". */
export type CommitCache = Map<string, string[]>;

export async function collectReleases(
  sinceMs: number,
  jobsOf: (r: GhRun) => Promise<GhJob[]>,
  commits: CommitCache,
): Promise<{ releases: Release[]; jobsByRun: Record<number, GhJob[]> }> {
  const page = await getJson<{ workflow_runs: GhRun[] }>(`repos/${REPO}/actions/workflows/${RELEASE_WORKFLOW}/runs?per_page=${RUNS_READ}`);
  const runs = page.workflow_runs.map((r) => ({ ...r, repo: REPO }));
  const ordered = runs.filter((r) => r.head_branch).sort((a, b) => a.created_at.localeCompare(b.created_at));
  const jobsByRun: Record<number, GhJob[]> = {};
  const releases: Release[] = [];
  for (const [i, r] of ordered.entries()) {
    const jobs = await jobsOf(r);
    jobsByRun[r.id] = jobs;
    const prev = ordered[i - 1];
    // Only a release made after the oldest merge shown can hold one of its PRs; older ones are never compared.
    let added: string[] | null = null;
    if (prev && Date.parse(r.created_at) >= sinceMs) {
      const key = `${prev.head_branch}...${r.head_branch}`;
      try {
        added = commits.get(key) ?? (await allPages(`repos/${REPO}/compare/${key}`, (p) => (p as { commits: Array<{ sha: string }> }).commits.map((c) => c.sha)));
        commits.set(key, added);
      } catch {
        added = null;
      }
    }
    releases.push({
      tag: r.head_branch,
      sha: r.head_sha,
      runId: r.id,
      url: r.html_url,
      outcome: outcome(r.status, r.conclusion),
      start: r.run_started_at,
      end: r.status === "completed" ? r.updated_at : null,
      createdAt: r.created_at,
      commits: added,
      digest: null,
      imageCreatedAt: null,
      sizeBytes: null,
    });
  }
  return { releases, jobsByRun };
}

/** Each release with its image, from the versions and sizes the Mac uploaded; none known before its first upload. */
export function withImages(releases: Release[], images: ImageRead | null): Release[] {
  return releases.map((r) => {
    const v = images?.versions.find((x) => x.tags.includes(r.tag));
    return { ...r, digest: v?.digest ?? null, imageCreatedAt: v?.createdAt ?? null, sizeBytes: v ? (images!.sizes[v.digest] ?? null) : null };
  });
}
