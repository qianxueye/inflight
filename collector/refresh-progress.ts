import { english } from "../src/lib/i18n.ts";
import type { RefreshStep, TextRef } from "../src/model.ts";

export interface Progress {
  /** Run one step, timing it; `note` updates its detail while it runs. */
  step<T>(name: TextRef, run: (note: (detail: TextRef) => void) => Promise<T>): Promise<T>;
  /** A step answered from the cache, so it took no time and asked GitHub nothing. */
  cached(name: TextRef, detail: TextRef): void;
}

/** Steps of one refresh, reported to `onChange` every time one starts, moves on or ends. */
export function trackProgress(onChange: (steps: RefreshStep[]) => void): Progress {
  const steps: RefreshStep[] = [];
  const now = () => new Date().toISOString();
  const emit = () => onChange(steps.map((s) => ({ ...s })));
  return {
    async step(name, run) {
      const s: RefreshStep = { name: english(name), detail: null, text: name, start: now(), end: null, cached: false, failed: false };
      steps.push(s);
      emit();
      try {
        const value = await run((detail) => {
          s.detail = english(detail);
          s.detailText = detail;
          emit();
        });
        s.end = now();
        emit();
        return value;
      } catch (e) {
        s.end = now();
        s.failed = true;
        emit();
        throw e;
      }
    },
    cached(name, detail) {
      const at = now();
      steps.push({ name: english(name), detail: english(detail), text: name, detailText: detail, start: at, end: at, cached: true, failed: false });
      emit();
    },
  };
}

/** For a one-shot collect, where nobody is watching. */
export const silentProgress = (): Progress => trackProgress(() => {});
