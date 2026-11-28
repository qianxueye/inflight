import type { ImageBuild, Registry } from "../model.ts";

export type ImageState = "live" | "waiting" | "replaced";

export const IMAGE_STATE_LABEL: Record<ImageState, string> = { live: "live", waiting: "not live yet", replaced: "replaced" };

/**
 * Where a built image stands: what production runs now, built after what it runs (so it has not gone out yet, or its
 * deploy failed), or since replaced by a newer build.
 */
export function imageState(build: ImageBuild, registry: Registry): ImageState {
  if (build.live) return "live";
  const live = Object.values(registry.builds)
    .flat()
    .find((b) => b.repo === build.repo && b.live);
  // Production runs a build older than the window: anything built in the window is newer and not out yet.
  if (!live?.createdAt || !build.createdAt) return live ? "replaced" : "waiting";
  return build.createdAt > live.createdAt ? "waiting" : "replaced";
}

/** "1.9 GB", "742 MB": an image's size at a glance. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return `${Math.round(bytes / 1e6)} MB`;
}
