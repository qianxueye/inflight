import type { Pr, Span } from "../model.ts";
import { ms } from "./time.ts";

export const SPLIT_WINDOW_MS = 24 * 60 * 60_000;

export type Bucket = "ready" | "checks" | "queue" | "red" | "shipping";

export const BUCKET_LABEL: Record<Bucket, string> = {
  ready: "检查通过，待入合并队列",
  checks: "检查",
  queue: "合并队列",
  red: "失败，等待修复",
  shipping: "版本发布",
};

/** Labels for a board that shows no PR of the train's repository. */
export const PLAIN_BUCKET_LABEL: Record<Bucket, string> = { ...BUCKET_LABEL, ready: "检查通过，待合并", queue: "GitHub 合并队列", shipping: "发布" };

/** The same, short enough for the top bar. */
export const BUCKET_SHORT: Record<Bucket, string> = {
  ready: "待入合并队列",
  checks: "检查中",
  queue: "队列中",
  red: "失败",
  shipping: "发布中",
};
export const PLAIN_BUCKET_SHORT: Record<Bucket, string> = { ...BUCKET_SHORT, ready: "待合并" };

export const BUCKET_FILL: Record<Bucket, string> = {
  ready: "var(--pr-open)",
  checks: "var(--text-3)",
  queue: "var(--queue)",
  red: "var(--danger)",
  shipping: "var(--ship)",
};

const BUCKET_OF: Partial<Record<Span["kind"], Bucket>> = { ready: "ready", checks: "checks", queue: "queue", verify: "shipping", deploy: "shipping" };

export interface TimeSplit {
  totalMs: number;
  parts: Array<{ bucket: Bucket; ms: number; share: number }>;
}

/**
 * Where PR time went over the last day, summed over every PR: each stage's time, plus the time a PR sat red between a
 * failed run and its next one. Parallel PRs add up, so the total is PR-hours, not wall-clock hours.
 */
export function timeSplit(prs: Pr[], now: number): TimeSplit {
  const from = now - SPLIT_WINDOW_MS;
  const sums: Record<Bucket, number> = { ready: 0, checks: 0, queue: 0, red: 0, shipping: 0 };
  const add = (bucket: Bucket, start: number, end: number) => {
    sums[bucket] += Math.max(0, Math.min(end, now) - Math.max(start, from));
  };
  for (const pr of prs) {
    const timeline = pr.spans.filter((s) => s.kind !== "local").sort((a, b) => ms(a.start) - ms(b.start));
    for (const s of pr.spans) {
      const bucket = BUCKET_OF[s.kind];
      if (bucket) add(bucket, ms(s.start), s.end ? ms(s.end) : now);
    }
    timeline.forEach((s, i) => {
      if (s.outcome !== "failure" || !s.end) return;
      const next = timeline[i + 1];
      if (next) add("red", ms(s.end), ms(next.start));
      else if (pr.state === "open") add("red", ms(s.end), now);
    });
  }
  const totalMs = Object.values(sums).reduce((a, b) => a + b, 0);
  const parts = (Object.keys(sums) as Bucket[])
    .flatMap((bucket) => (sums[bucket] > 0 ? [{ bucket, ms: sums[bucket], share: sums[bucket] / totalMs }] : []))
    .sort((a, b) => b.ms - a.ms);
  return { totalMs, parts };
}
