import { meter } from "./github.ts";

const REGISTRY = "https://ghcr.io";
const REQUEST_TIMEOUT_MS = 20_000;
/** A registry pull token lasts five minutes; it is renewed a little before. */
const TOKEN_TTL_MS = 4 * 60_000;
const MANIFEST_TYPES = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(",");

/** Sizes never change for a digest, so each is read once; the pull token is reused while it lasts. */
export interface RegistryCache {
  sizes: Map<string, number | null>;
  pull: { value: string; at: number } | null;
}

export const emptyRegistryCache = (): RegistryCache => ({ sizes: new Map(), pull: null });

/** A pull token for the private package, exchanged with the Mac's GitHub token (read:packages); never logged. */
async function pullToken(image: string, cache: RegistryCache, token: string): Promise<string> {
  if (cache.pull && Date.now() - cache.pull.at < TOKEN_TTL_MS) return cache.pull.value;
  const res = await fetch(`${REGISTRY}/token?service=ghcr.io&scope=repository:${image}:pull`, {
    headers: { authorization: `Basic ${Buffer.from(`token:${token}`).toString("base64")}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  meter({ resource: "ghcr", status: res.status, path: "token" });
  if (!res.ok) throw new Error(`GHCR token: ${res.status}`);
  cache.pull = { value: ((await res.json()) as { token: string }).token, at: Date.now() };
  return cache.pull.value;
}

async function manifest(image: string, digest: string, cache: RegistryCache, token: string): Promise<{ manifests?: Array<{ digest: string; platform?: { os: string } }>; layers?: Array<{ size: number }> }> {
  const res = await fetch(`${REGISTRY}/v2/${image}/manifests/${digest}`, {
    headers: { authorization: `Bearer ${await pullToken(image, cache, token)}`, accept: MANIFEST_TYPES },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  meter({ resource: "ghcr", status: res.status, path: "manifest" });
  if (!res.ok) throw new Error(`GHCR manifest ${digest.slice(0, 19)}: ${res.status}`);
  return (await res.json()) as never;
}

/** The compressed size of an image's first real platform, summed from its layers; null when the registry will not say. */
export async function imageSize(image: string, digest: string, cache: RegistryCache, token: string): Promise<number | null> {
  if (cache.sizes.has(digest)) return cache.sizes.get(digest)!;
  let size: number | null = null;
  try {
    const top = await manifest(image, digest, cache, token);
    const platform = top.manifests?.find((m) => m.platform && m.platform.os !== "unknown");
    const image1 = platform ? await manifest(image, platform.digest, cache, token) : top;
    size = image1.layers ? image1.layers.reduce((n, l) => n + l.size, 0) : null;
  } catch {
    // Unreadable stays unknown for this refresh and is tried again on the next.
    return null;
  }
  cache.sizes.set(digest, size);
  return size;
}
