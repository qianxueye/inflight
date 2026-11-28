import type { ImageBuild, ImageKind, LiveImage, Registry } from "../src/model.ts";

const REGISTRY = "https://ghcr.io";
/** Production answers health checks with the commit it runs; deploy.sh verify-commit reads the same endpoints. */
const PROD_ORIGIN = "https://api.heygaia.io";
const HEALTH_PATH: Partial<Record<ImageKind, string>> = {
  api: "/health",
  discord: "/bots/discord/health",
  slack: "/bots/slack/health",
  telegram: "/bots/telegram/health",
  whatsapp: "/bots/whatsapp/health",
  imessage: "/bots/imessage/health",
};
/** Commits are compared on the short form both a release tag and a health endpoint carry. */
const SHORT_SHA = 7;
const NAMESPACE = "theexperiencecompany";
/** The images production runs, the way scripts/ci/lib/image-repos.sh lists them. */
export const IMAGES: Array<{ repo: string; kind: ImageKind; label: string }> = [
  { repo: "gaia", kind: "api", label: "API" },
  { repo: "gaia-voice-agent", kind: "voice", label: "Voice agent" },
  { repo: "gaia-bot-discord", kind: "discord", label: "Discord bot" },
  { repo: "gaia-bot-slack", kind: "slack", label: "Slack bot" },
  { repo: "gaia-bot-telegram", kind: "telegram", label: "Telegram bot" },
  { repo: "gaia-bot-whatsapp", kind: "whatsapp", label: "WhatsApp bot" },
  { repo: "gaia-bot-imessage", kind: "imessage", label: "iMessage bot" },
  { repo: "gaia-grafana", kind: "grafana", label: "Grafana" },
];
const MANIFEST_TYPES = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(",");
const TAG_PAGE = 1000;
const REQUEST_TIMEOUT_MS = 20_000;
/** New tags appear with each master build; re-listing them this often is enough between deploys. */
const TAG_LIST_TTL_MS = 2 * 60_000;

interface Details {
  createdAt: string | null;
  sizeBytes: number | null;
  platforms: string[];
  /** The digest and every platform image inside it: promoting a tag to :latest can wrap the same image in a new list. */
  identity: string[];
}

/** What never changes once read (a tag's digest, a digest's details), and what does (tag lists), kept between refreshes. */
export interface RegistryCache {
  digests: Map<string, string>;
  details: Map<string, Details>;
  tags: Map<string, { at: number; tags: string[] }>;
}

export const emptyRegistryCache = (): RegistryCache => ({ digests: new Map(), details: new Map(), tags: new Map() });

/** A pull token for one public repo; GHCR hands them out anonymously. */
async function tokenFor(repo: string): Promise<string> {
  const res = await fetch(`${REGISTRY}/token?scope=repository:${NAMESPACE}/${repo}:pull`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`GHCR token for ${repo}: ${res.status}`);
  return ((await res.json()) as { token: string }).token;
}

async function get(token: string, path: string, method: "GET" | "HEAD" = "GET"): Promise<Response> {
  const res = await fetch(`${REGISTRY}/v2/${NAMESPACE}/${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, accept: MANIFEST_TYPES },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`GHCR ${method} ${path}: ${res.status}`);
  return res;
}

async function digestOf(token: string, repo: string, ref: string): Promise<string> {
  const digest = (await get(token, `${repo}/manifests/${ref}`, "HEAD")).headers.get("docker-content-digest");
  if (!digest) throw new Error(`GHCR gave no digest for ${repo}:${ref}`);
  return digest;
}

async function listTags(token: string, repo: string): Promise<string[]> {
  const out: string[] = [];
  let last = "";
  for (;;) {
    const page = ((await (await get(token, `${repo}/tags/list?n=${TAG_PAGE}${last ? `&last=${encodeURIComponent(last)}` : ""}`)).json()) as { tags: string[] | null }).tags ?? [];
    out.push(...page);
    if (page.length < TAG_PAGE) return out;
    last = page.at(-1)!;
  }
}

interface Manifest {
  manifests?: Array<{ digest: string; platform?: { os: string; architecture: string } }>;
  config?: { digest: string };
  layers?: Array<{ size: number }>;
}

const realPlatforms = (m: Manifest) => (m.manifests ?? []).filter((x) => x.platform && x.platform.os !== "unknown");

/** The digest and the platform images a manifest names, without build attestations. */
async function identityOf(token: string, repo: string, digest: string): Promise<{ index: Manifest; identity: string[] }> {
  const index = (await (await get(token, `${repo}/manifests/${digest}`)).json()) as Manifest;
  return { index, identity: [digest, ...realPlatforms(index).map((m) => m.digest)] };
}

/** When the image was built, how big it is and what it runs on, read from its manifest, first platform and config. */
async function detailsOf(token: string, repo: string, digest: string): Promise<Details> {
  const { index, identity } = await identityOf(token, repo, digest);
  const listed = realPlatforms(index);
  const image = listed.length ? ((await (await get(token, `${repo}/manifests/${listed[0].digest}`)).json()) as Manifest) : index;
  const sizeBytes = image.layers ? image.layers.reduce((n, l) => n + l.size, 0) : null;
  const config = image.config
    ? ((await (await get(token, `${repo}/blobs/${image.config.digest}`)).json()) as { created?: string; os?: string; architecture?: string })
    : null;
  const platforms = listed.length
    ? listed.map((m) => `${m.platform!.os}/${m.platform!.architecture}`)
    : config?.os
      ? [`${config.os}/${config.architecture}`]
      : [];
  return { createdAt: config?.created ?? null, sizeBytes, platforms, identity };
}

interface Health {
  commit: string | null;
  status: string;
  healthy: boolean;
}

/** What a service reports about itself. A health check that fails is reported as such, never as "not live". */
async function healthOf(kind: ImageKind): Promise<Health | null> {
  const path = HEALTH_PATH[kind];
  if (!path) return null;
  try {
    const res = await fetch(`${PROD_ORIGIN}${path}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!res.ok) return { commit: null, status: `health check answered ${res.status}`, healthy: false };
    const body = (await res.json()) as { status?: string; commit?: string };
    return { commit: body.commit ?? null, status: body.status ?? "answered", healthy: body.status === "online" || body.status === "ok" };
  } catch (e) {
    // Production being unreachable is a fact to show on the board, not a reason to fail the whole refresh.
    return { commit: null, status: `health check failed: ${e instanceof Error ? e.message : String(e)}`, healthy: false };
  }
}

/** A commit's tag in a repo: the release tag "YYMM.DD.<sha7>", or the full sha where the image is tagged by commit. */
const tagForCommit = (tags: string[], sha: string): string | undefined =>
  tags.find((t) => t.endsWith(`.${sha.slice(0, 7)}`) && /^\d{4}\.\d+\./.test(t)) ?? tags.find((t) => t === sha);

/** Every production image each master commit built, which of them production runs now, and what it runs for the rest. */
export async function collectRegistry(masterShas: string[], cache: RegistryCache): Promise<Registry> {
  const builds: Record<string, ImageBuild[]> = {};
  const live: LiveImage[] = [];
  await Promise.all(
    IMAGES.map(async (img) => {
      const token = await tokenFor(img.repo);
      const health = await healthOf(img.kind);
      const latest = await digestOf(token, img.repo, "latest");
      const liveIdentity = new Set((await identityOf(token, img.repo, latest)).identity);
      const cachedTags = cache.tags.get(img.repo);
      const tags = cachedTags && Date.now() - cachedTags.at < TAG_LIST_TTL_MS ? cachedTags.tags : await listTags(token, img.repo);
      cache.tags.set(img.repo, { at: cachedTags && tags === cachedTags.tags ? cachedTags.at : Date.now(), tags });
      const found = await Promise.all(
        masterShas.map(async (sha) => {
          const tag = tagForCommit(tags, sha);
          if (!tag) return null;
          const key = `${img.repo}:${tag}`;
          const digest = cache.digests.get(key) ?? (await digestOf(token, img.repo, tag));
          cache.digests.set(key, digest);
          const details = cache.details.get(digest) ?? (await detailsOf(token, img.repo, digest));
          cache.details.set(digest, details);
          // A service that reports its commit is the truth; :latest only moves once a deploy has finished.
          const isLive = health?.commit ? sha.startsWith(health.commit.slice(0, SHORT_SHA)) : details.identity.some((d) => liveIdentity.has(d));
          return { sha, build: { ...img, tag, digest, createdAt: details.createdAt, sizeBytes: details.sizeBytes, platforms: details.platforms, live: isLive } };
        }),
      );
      for (const f of found) if (f) (builds[f.sha] ??= []).push(f.build);
      live.push({
        ...img,
        source: health ? "health" : "registry",
        commit: health?.commit ?? null,
        status: health?.status ?? null,
        healthy: health?.healthy ?? null,
        tag: found.find((f) => f?.build.live)?.build.tag ?? null,
      });
    }),
  );
  for (const list of Object.values(builds)) list.sort((a, b) => IMAGES.findIndex((i) => i.repo === a.repo) - IMAGES.findIndex((i) => i.repo === b.repo));
  live.sort((a, b) => IMAGES.findIndex((i) => i.repo === a.repo) - IMAGES.findIndex((i) => i.repo === b.repo));
  return { builds, live, readAt: new Date().toISOString() };
}
