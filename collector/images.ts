import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ImageVersion } from "../src/model.ts";
import { TRAIN_REPO, WATCHED_OWNERS } from "../src/lib/pipeline.ts";
import { headerToken } from "./auth.ts";
import { meter } from "./github.ts";
import { emptyRegistryCache, imageSize } from "./registry.ts";

const run = promisify(execFile);
const API = "https://api.github.com";
const [OWNER, NAME] = TRAIN_REPO.split("/");
const packageOwner = WATCHED_OWNERS.find((owner) => owner.login === OWNER.toLowerCase())?.qualifier.startsWith("org:") ? "orgs" : "users";
const versionsPath = `/${packageOwner}/${OWNER}/packages/container/${NAME}/versions`;
/** Ten minutes, the cadence of the server's release read. Plain configuration. */
const READ_EVERY_MS = 10 * 60_000;
const VERSIONS_READ = 50;
/** Sizes are read for the newest release images only; older ones are long installed or replaced. Plain configuration. */
const SIZED = 5;
const RELEASE_TAG = /^v\d/;
/** A read that has not answered in this long has hung. Plain configuration. */
const REQUEST_TIMEOUT_MS = 30_000;

/** The train repository's published images, read on this Mac: the GitHub App cannot read the private package. */
export interface ImageRead {
  versions: ImageVersion[];
  /** Compressed size by digest for the newest release images; null when the registry would not say. */
  sizes: Record<string, number | null>;
  readAt: string;
  error: string | null;
}

const registry = emptyRegistryCache();
let state: ImageRead | null = null;
let reading: Promise<void> | null = null;

async function read(): Promise<ImageRead> {
  // Read in this process for each pass and kept nowhere: the Mac's own gh login.
  const token = headerToken("gh auth token", (await run("gh", ["auth", "token"], { timeout: REQUEST_TIMEOUT_MS })).stdout);
  const res = await fetch(`${API}${versionsPath}?per_page=${VERSIONS_READ}`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
  });
  meter({ resource: res.headers.get("x-ratelimit-resource"), status: res.status, path: versionsPath, owner: OWNER });
  if (!res.ok) throw new Error(`GitHub ${res.status} for package versions`);
  const raw = (await res.json()) as Array<{ name: string; created_at: string; metadata?: { container?: { tags?: string[] } } }>;
  const versions = raw.map((v) => ({ digest: v.name, tags: v.metadata?.container?.tags ?? [], createdAt: v.created_at }));
  const sizes: Record<string, number | null> = {};
  for (const v of versions.filter((x) => x.tags.some((t) => RELEASE_TAG.test(t))).slice(0, SIZED)) sizes[v.digest] = await imageSize(TRAIN_REPO, v.digest, registry, token);
  return { versions, sizes, readAt: new Date().toISOString(), error: null };
}

/** The last image read; a failed read keeps the last versions and sizes and says why. Null until the first read lands. */
export function imageState(): ImageRead | null {
  if (!TRAIN_REPO) return null;
  const due = !state || Date.now() - Date.parse(state.readAt) >= READ_EVERY_MS;
  if (due && !reading)
    reading = read()
      .then((next) => void (state = next))
      .catch((e: unknown) => {
        const error = (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 200);
        state = { versions: state?.versions ?? [], sizes: state?.sizes ?? {}, readAt: new Date().toISOString(), error };
      })
      .finally(() => (reading = null));
  return state;
}
