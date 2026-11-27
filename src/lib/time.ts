export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

export const ms = (iso: string): number => Date.parse(iso);

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const day = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });

export const formatClock = (t: number): string => clock.format(t);
export const formatDay = (t: number): string => day.format(t);

/** "45s", "14m", "1h 05m": durations read at a glance, never with decimals. */
export function formatDuration(msValue: number): string {
  const s = Math.max(0, Math.round(msValue / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, "0")}m`;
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

/** "in 4m", "in 1h 05m": how far away an estimate is, which a glance needs more than the clock time. */
export function formatIn(at: number, now: number): string {
  const d = at - now;
  if (d < 60_000) return "any minute";
  return `in ${formatDuration(d)}`;
}

/** Every estimate on the board reads the same way: how long from now, then the clock time. */
export const formatEta = (at: number, now: number): string => `${formatIn(at, now)} · ${formatClock(at)}`;
