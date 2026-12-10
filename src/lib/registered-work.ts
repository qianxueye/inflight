import type { RegisteredWork } from "../model.ts";
import { type PlainKey } from "./i18n.ts";

/** The word for where a registered task stands; a flag outranks the outcome, and a refused launch never ran. */
export function workStatusKey(w: Pick<RegisteredWork, "flag" | "outcome">): PlainKey {
  if (w.flag === "lost") return "work.lost";
  if (w.flag === "unregistered") return "work.unregistered";
  return ({ open: "work.open", finished: "work.finished", stopped: "work.stopped", refused: "work.refused" } as const)[w.outcome];
}

/** Tasks that need a look: flagged, or still open. */
export const openWork = (work: RegisteredWork[] | null): RegisteredWork[] => (work ?? []).filter((w) => w.flag !== null || w.outcome === "open");
