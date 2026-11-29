// Replays finished runs part-way through and reports how far the ETA engine was off, before and after calibration.
import { readFileSync } from "node:fs";
import { BACKTEST_CUTS, CALIBRATED_STAGES, calibration, samples } from "../src/lib/backtest.ts";
import type { Snapshot } from "../src/model.ts";

const snap = JSON.parse(readFileSync(new URL("../public/snapshot.json", import.meta.url), "utf8")) as Snapshot;
const all = samples(snap);
const factors = calibration(all);
for (const [history, k] of Object.entries(factors))
for (const kind of CALIBRATED_STAGES)
  for (const cut of BACKTEST_CUTS) {
    const xs = all.filter((s) => s.history === history && s.kind === kind && s.cut === cut);
    if (!xs.length) continue;
    const stats = (errs: number[]) => {
      const abs = errs.map(Math.abs).sort((a, b) => a - b);
      const bias = errs.reduce((a, b) => a + b, 0) / errs.length;
      return `median ${abs[Math.floor(abs.length / 2)].toFixed(1)}m p90 ${abs[Math.floor(abs.length * 0.9)].toFixed(1)}m bias ${bias.toFixed(1)}m`;
    };
    const raw = xs.map((s) => (s.estimated - s.actual) / 60_000);
    const cal = xs.map((s) => (s.at + (s.estimated - s.at) * k[kind] - s.actual) / 60_000);
    console.log(`${history} ${kind} at ${cut * 100}% (n=${xs.length})  raw: ${stats(raw)}  calibrated x${k[kind].toFixed(2)}: ${stats(cal)}`);
  }
