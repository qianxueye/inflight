import { createContext, useContext } from "react";
import type { Snapshot } from "../model.ts";

export const SnapshotContext = createContext<Snapshot | null>(null);

export function useSnapshot(): Snapshot {
  const snap = useContext(SnapshotContext);
  if (!snap) throw new Error("useSnapshot needs a SnapshotContext provider");
  return snap;
}

export function usePrUrl(): (n: number) => string {
  const { repo } = useSnapshot();
  return (n) => `https://github.com/${repo}/pull/${n}`;
}
