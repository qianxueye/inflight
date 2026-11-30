// How long a running job will take in all, given how long it has run (a mathematical model; the minimum pool size is
// plain configuration): the median of the finished jobs that ran longer, else, past all of them, a log-normal's tail.
// Job lengths are often two groups (quick checks, long fixes), which a single log-normal's tail overstates.
const ETA_MIN_RUNS = 5;

/** Median total length given `elapsedS` so far, from the first pool with at least ETA_MIN_RUNS samples; null if none. */
export function logNormalEta<T extends { s: number }>(samples: T[], pools: Array<(x: T) => boolean>, elapsedS: number): number | null {
  for (const inPool of pools) {
    const lengths = samples.filter((x) => inPool(x) && x.s > 0).map((x) => x.s);
    if (lengths.length < ETA_MIN_RUNS) continue;
    const longer = lengths.filter((s) => s > elapsedS).sort((a, b) => a - b);
    if (longer.length) return (longer[Math.floor((longer.length - 1) / 2)] + longer[Math.floor(longer.length / 2)]) / 2;
    const logs = lengths.map((s) => Math.log(s));
    const n = logs.length;
    const mu = logs.reduce((a, b) => a + b, 0) / n;
    const sigma = Math.sqrt(logs.reduce((a, b) => a + (b - mu) ** 2, 0) / (n - 1));
    if (sigma === 0) return Math.exp(mu) > elapsedS ? Math.exp(mu) : null;
    return Math.exp(mu + sigma * conditionalMedianZ(elapsedS > 0 ? (Math.log(elapsedS) - mu) / sigma : -Infinity));
  }
  return null;
}

/** Standard-normal z whose upper tail is half the upper tail at `zt`: the median given survival past `zt`. */
function conditionalMedianZ(zt: number): number {
  const target = upperTail(zt) / 2;
  if (target === 0) return zt + Math.LN2 / zt;
  let lo = Math.max(zt, -40);
  let hi = lo + 1;
  while (upperTail(hi) > target) hi += 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (upperTail(mid) > target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** P(Z > z) through Numerical Recipes' erfcc, whose fractional error stays below 1.2e-7 far into the tail. */
function upperTail(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.5 * x);
  const r = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 +
    t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return z >= 0 ? r / 2 : 1 - r / 2;
}

