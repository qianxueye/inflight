import { useSyncExternalStore } from "react";
import type { Snapshot } from "../model.ts";

/** `?demo` shows the bundled demo snapshot (every section filled, for screenshots) with no live updates. */
const DEMO = new URLSearchParams(location.search).has("demo");
const SNAPSHOT_URL = DEMO ? "/demo-snapshot.json" : "/snapshot.json";
const STREAM_URL = "/api/stream";
const REFRESH_URL = "/api/refresh";

export type LiveState = { snap: Snapshot | null; error: string | null };

/**
 * The board's one source of data: the latest snapshot, refetched whenever the server announces a new one over SSE.
 * It lives outside React so components read it with useSyncExternalStore instead of fetching in effects.
 */
let state: LiveState = { snap: null, error: null };
const listeners = new Set<() => void>();
let stream: EventSource | null = null;

function set(next: LiveState): void {
  state = next;
  for (const l of listeners) l();
}

async function load(): Promise<void> {
  try {
    const r = await fetch(SNAPSHOT_URL, { cache: "no-store" });
    if (!r.ok) throw new Error(`snapshot request failed: ${r.status}`);
    set({ snap: (await r.json()) as Snapshot, error: null });
  } catch (e) {
    set({ snap: state.snap, error: String(e) });
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!stream && DEMO && !state.snap) void load();
  if (!stream && !DEMO) {
    void load();
    stream = new EventSource(STREAM_URL);
    stream.onmessage = () => void load();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stream?.close();
      stream = null;
    }
  };
}

export const useLive = (): LiveState => useSyncExternalStore(subscribe, () => state);

/** Ask the server to re-read GitHub now; the new snapshot arrives through the stream like any other. */
export async function refreshNow(): Promise<void> {
  const r = await fetch(REFRESH_URL, { method: "POST" });
  if (!r.ok) throw new Error(`refresh failed: ${r.status}`);
  await load();
}
