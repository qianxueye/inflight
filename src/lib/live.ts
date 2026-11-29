import { useSyncExternalStore } from "react";
import type { RefreshState, Snapshot } from "../model.ts";
import type { StreamHealth } from "./freshness.ts";
import { t } from "./i18n.ts";

/**
 * `?demo`, or a build with VITE_INFLIGHT_DEMO=1 (the public demo site), shows the bundled demo snapshot with no live
 * updates.
 */
export const DEMO = import.meta.env.VITE_INFLIGHT_DEMO === "1" || new URLSearchParams(location.search).has("demo");
const SNAPSHOT_URL = DEMO ? "/demo-snapshot.json" : "/snapshot.json";
const DEMO_NEXT_URL = "/demo-snapshot-next.json";
const STREAM_URL = "/api/stream";
const REFRESH_URL = "/api/refresh";

/** `stream` is null in demo mode, which has no server to hear from. */
export type LiveState = { snap: Snapshot | null; error: string | null; stream: StreamHealth | null; refresh: RefreshState | null };

/**
 * The board's one source of data: the latest snapshot, refetched whenever the server announces a new one over SSE.
 * It lives outside React so components read it with useSyncExternalStore instead of fetching in effects.
 */
let state: LiveState = { snap: null, error: null, stream: DEMO ? null : { connected: false, lastHeardAt: null }, refresh: null };
const listeners = new Set<() => void>();
let stream: EventSource | null = null;
let demoNext = true;

function set(next: Partial<LiveState>): void {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

async function readSnapshot(url: string): Promise<Snapshot> {
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(t("live.snapshotFailed", { status: r.status }));
  return (await r.json()) as Snapshot;
}

async function load(): Promise<void> {
  try {
    set({ snap: await readSnapshot(SNAPSHOT_URL), error: null });
  } catch (e) {
    set({ error: String(e) });
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!stream && DEMO && !state.snap) void load();
  if (!stream && !DEMO) {
    void load();
    stream = new EventSource(STREAM_URL);
    const heard = () => set({ stream: { connected: true, lastHeardAt: Date.now() } });
    stream.onopen = heard;
    stream.addEventListener("ping", heard);
    // The server's GitHub refresh, step by step, for the Refresh button's progress.
    stream.addEventListener("refresh", (e) => {
      heard();
      set({ refresh: JSON.parse((e as MessageEvent<string>).data) as RefreshState });
    });
    stream.onmessage = () => {
      heard();
      void load();
    };
    // EventSource reconnects by itself; until it does, the board says it is cut off.
    stream.onerror = () => set({ stream: { connected: false, lastHeardAt: state.stream?.lastHeardAt ?? null } });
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
  if (DEMO) {
    const snap = await readSnapshot(demoNext ? DEMO_NEXT_URL : SNAPSHOT_URL);
    demoNext = !demoNext;
    set({ snap, error: null });
    return;
  }
  const r = await fetch(REFRESH_URL, { method: "POST" });
  // 429: a refresh ran moments ago, so the board is already current.
  if (!r.ok && r.status !== 429) throw new Error(t("live.refreshFailed", { status: r.status }));
  await load();
}

/** The wall clock, ticking every few seconds, for "how long ago" that must move even when no data arrives. */
const CLOCK_TICK_MS = 5_000;
let wall = Date.now();
const clockListeners = new Set<() => void>();
let clockTimer: ReturnType<typeof setInterval> | undefined;
function subscribeClock(listener: () => void): () => void {
  clockListeners.add(listener);
  clockTimer ??= setInterval(() => {
    wall = Date.now();
    for (const l of clockListeners) l();
  }, CLOCK_TICK_MS);
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0) {
      clearInterval(clockTimer);
      clockTimer = undefined;
    }
  };
}
export const useWallClock = (): number => useSyncExternalStore(subscribeClock, () => wall);
