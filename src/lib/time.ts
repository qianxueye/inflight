import { getLocale, type Locale, t } from "./i18n.ts";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

export const ms = (iso: string): number => Date.parse(iso);

const formats = new Map<Locale, { clock: Intl.DateTimeFormat; day: Intl.DateTimeFormat }>();
function formatsOf(locale: Locale) {
  let f = formats.get(locale);
  if (!f) {
    f = {
      clock: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
      day: new Intl.DateTimeFormat(locale, locale === "zh-CN" ? { month: "long", day: "numeric", weekday: "short" } : { weekday: "short", day: "numeric", month: "short" }),
    };
    formats.set(locale, f);
  }
  return f;
}

export const formatClock = (at: number): string => formatsOf(getLocale()).clock.format(at);
export const formatDay = (at: number): string => formatsOf(getLocale()).day.format(at);

/** "45s", "14m", "1h 05m": durations read at a glance, never with decimals. */
export function formatDuration(msValue: number): string {
  const s = Math.max(0, Math.round(msValue / 1000));
  if (s < 60) return t("time.seconds", { n: s });
  const m = Math.round(s / 60);
  if (m < 60) return t("time.minutes", { n: m });
  const h = Math.floor(m / 60);
  if (h >= 48) return t("time.days", { d: Math.floor(h / 24), h: h % 24 });
  return t("time.hours", { h, m: String(m % 60).padStart(2, "0") });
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

/** A duration inside a timeline bar, where width is short: whole minutes take the short unit. */
export function formatSpan(msValue: number): string {
  const s = Math.max(0, Math.round(msValue / 1000));
  const m = Math.round(s / 60);
  return s >= 60 && m < 60 ? t("time.minutesShort", { n: m }) : formatDuration(msValue);
}

/** "in 4m", "in 1h 05m": how far away an estimate is, which a glance needs more than the clock time. */
export function formatIn(at: number, now: number): string {
  const d = at - now;
  if (d < 60_000) return t("time.soon");
  return t("time.in", { d: formatDuration(d) });
}

/** Every estimate on the board reads the same way: how long from now, then the clock time. */
export const formatEta = (at: number, now: number): string => `${formatIn(at, now)} · ${formatClock(at)}`;
