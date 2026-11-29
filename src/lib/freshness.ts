import type { Snapshot } from "../model.ts";
import { t } from "./i18n.ts";
import { formatDuration } from "./time.ts";

/** How often each source refreshes; the server and the board both read these, so "behind" means the same thing on both. */
export const GITHUB_POLL_MS = 5 * 60_000;
export const LOCAL_PUSH_MS = 10_000;
export const HEARTBEAT_MS = 20_000;

/** A source is behind once it has missed about two refreshes. */
const GITHUB_STALE_MS = 2 * GITHUB_POLL_MS + 60_000;
export const LOCAL_STALE_MS = 6 * LOCAL_PUSH_MS;
const STREAM_STALE_MS = 2.5 * HEARTBEAT_MS;

/** GitHub data recent enough to act on, by the snapshot's own clock. */
export const githubCurrent = (snap: Pick<Snapshot, "sources">, now: number): boolean => {
  const at = Date.parse(snap.sources.githubAt);
  return at > 0 && now - at <= GITHUB_STALE_MS;
};

export interface StreamHealth {
  connected: boolean;
  /** Last message or heartbeat from the server, by this browser's clock. */
  lastHeardAt: number | null;
}

export interface Freshness {
  /** The board itself is out of date: GitHub data or the connection. Agent data lagging alone does not dim it. */
  stale: boolean;
  problems: string[];
  /** Each source and how long ago it last reported. */
  sources: Array<[string, string]>;
}

/** The epoch stands for "never reported" (a fresh server, or state saved before the field existed). */
const known = (t: number) => t > 0;
const JUST_NOW_MS = 10_000;
const ago = (at: number, wall: number) => {
  if (!known(at)) return t("fresh.notYet");
  return wall - at < JUST_NOW_MS ? t("fresh.justNow") : t("fresh.ago", { d: formatDuration(wall - at) });
};

export function freshness(snap: Snapshot, stream: StreamHealth | null, wall: number, loadError: string | null): Freshness {
  const githubAt = Date.parse(snap.sources.githubAt);
  const localAt = Date.parse(snap.sources.localAt);
  const problems: string[] = [];
  let stale = false;
  if (loadError) {
    problems.push(t("fresh.loadFailed", { error: loadError }));
    stale = true;
  }
  if (stream && !stream.connected) {
    problems.push(t("fresh.disconnected"));
    stale = true;
  } else if (stream?.lastHeardAt && wall - stream.lastHeardAt > STREAM_STALE_MS) {
    problems.push(t("fresh.silent", { d: formatDuration(wall - stream.lastHeardAt) }));
    stale = true;
  }
  if (snap.sources.githubError) {
    problems.push(t("fresh.githubFailing", { error: snap.sources.githubError }));
    stale ||= wall - githubAt > GITHUB_STALE_MS;
  } else if (!known(githubAt)) {
    problems.push(t("fresh.githubFirst"));
    stale = true;
  } else if (wall - githubAt > GITHUB_STALE_MS) {
    problems.push(t("fresh.githubBehind", { d: formatDuration(wall - githubAt) }));
    stale = true;
  }
  if (!known(localAt)) problems.push(t("fresh.noAgents"));
  else if (wall - localAt > LOCAL_STALE_MS) problems.push(t("fresh.agentsBehind", { d: formatDuration(wall - localAt) }));
  return {
    stale,
    problems,
    sources: [
      ["GitHub", ago(githubAt, wall)],
      [t("fresh.source.agents"), ago(localAt, wall)],
      [t("fresh.source.server"), stream ? (stream.connected ? (stream.lastHeardAt ? ago(stream.lastHeardAt, wall) : t("fresh.connected")) : t("fresh.reconnecting")) : t("fresh.demo")],
    ],
  };
}
