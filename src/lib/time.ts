export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

export const ms = (iso: string): number => Date.parse(iso);

const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const day = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "short" });

export const formatClock = (t: number): string => clock.format(t);
export const formatDay = (t: number): string => day.format(t);

/** "45秒", "14分钟", "1小时05分": durations read at a glance, never with decimals. */
export function formatDuration(msValue: number): string {
  const s = Math.max(0, Math.round(msValue / 1000));
  if (s < 60) return `${s}秒`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}分钟`;
  const h = Math.floor(m / 60);
  if (h >= 48) return `${Math.floor(h / 24)}天${h % 24}小时`;
  return `${h}小时${String(m % 60).padStart(2, "0")}分`;
}

export interface Scale {
  start: number;
  end: number;
  pxPerMin: number;
  x: (t: number) => number;
  width: number;
}

export function makeScale(start: number, end: number, pxPerMin: number): Scale {
  const x = (t: number) => ((t - start) / MINUTE) * pxPerMin;
  return { start, end, pxPerMin, x, width: x(end) };
}

/** Tick spacing that keeps labels at least ~64px apart at this zoom. */
export function tickStep(pxPerMin: number): number {
  for (const minutes of [5, 10, 15, 30, 60, 120, 240]) if (minutes * pxPerMin >= 64) return minutes * MINUTE;
  return 240 * MINUTE;
}

/** "4分钟后", "1小时05分后": how far away an estimate is, which a glance needs more than the clock time. */
/** A duration inside a timeline bar, where width is short: minutes read 「16分」 rather than 「16分钟」. */
export function formatSpan(msValue: number): string {
  return formatDuration(msValue).replace(/^(\d+)分钟$/, "$1分");
}

export function formatIn(at: number, now: number): string {
  const d = at - now;
  if (d < 60_000) return "即将";
  return `${formatDuration(d)}后`;
}

/** Every estimate on the board reads the same way: how long from now, then the clock time. */
export const formatEta = (at: number, now: number): string => `${formatIn(at, now)} · ${formatClock(at)}`;
