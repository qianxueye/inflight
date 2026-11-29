import type { Snapshot } from "../model.ts";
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
const ago = (t: number, wall: number) => {
  if (!known(t)) return "尚无";
  return wall - t < JUST_NOW_MS ? "刚刚" : `${formatDuration(wall - t)}前`;
};

export function freshness(snap: Snapshot, stream: StreamHealth | null, wall: number, loadError: string | null): Freshness {
  const githubAt = Date.parse(snap.sources.githubAt);
  const localAt = Date.parse(snap.sources.localAt);
  const problems: string[] = [];
  let stale = false;
  if (loadError) {
    problems.push(`最新看板没有加载成功：${loadError}`);
    stale = true;
  }
  if (stream && !stream.connected) {
    problems.push("与服务器断开，正在重连");
    stale = true;
  } else if (stream?.lastHeardAt && wall - stream.lastHeardAt > STREAM_STALE_MS) {
    problems.push(`已 ${formatDuration(wall - stream.lastHeardAt)} 没有收到服务器消息`);
    stale = true;
  }
  if (snap.sources.githubError) {
    problems.push(`GitHub 刷新失败：${snap.sources.githubError}`);
    stale ||= wall - githubAt > GITHUB_STALE_MS;
  } else if (!known(githubAt)) {
    problems.push("正在等待第一次读取 GitHub");
    stale = true;
  } else if (wall - githubAt > GITHUB_STALE_MS) {
    problems.push(`GitHub 数据落后 ${formatDuration(wall - githubAt)}`);
    stale = true;
  }
  if (!known(localAt)) problems.push("还没有收到本机的 Agent 数据");
  else if (wall - localAt > LOCAL_STALE_MS) problems.push(`Agent 数据落后 ${formatDuration(wall - localAt)}：本机上传程序已停止`);
  return {
    stale,
    problems,
    sources: [
      ["GitHub", ago(githubAt, wall)],
      ["本机 Agent", ago(localAt, wall)],
      ["服务器连接", stream ? (stream.connected ? (stream.lastHeardAt ? ago(stream.lastHeardAt, wall) : "已连接") : "正在重连") : "演示数据，非实时"],
    ],
  };
}
