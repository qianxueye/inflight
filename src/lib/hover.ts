import { useSyncExternalStore } from "react";
import type { Marker, Pr, Session, Span } from "../model.ts";
import type { ForecastSegment } from "./derive.ts";

export type HoverTarget =
  | { type: "span"; span: Span; pr: Pr }
  | { type: "marker"; marker: Marker }
  | { type: "forecast"; segment: ForecastSegment; pr: Pr }
  | { type: "activity"; session: Session; burst: [string, string] }
  | { type: "deploy"; at: number; prs: number[] }
  | { type: "text"; text: string };

export interface HoverState {
  target: HoverTarget;
  x: number;
  y: number;
}

// Hover lives outside React state so a mouse move re-renders the tooltip, not the board.
let current: HoverState | null = null;
const listeners = new Set<() => void>();

export function setHover(target: HoverTarget | null, e?: { clientX: number; clientY: number }): void {
  current = target && e ? { target, x: e.clientX, y: e.clientY } : null;
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useHover = (): HoverState | null => useSyncExternalStore(subscribe, () => current);
