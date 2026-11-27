import { createContext, useContext } from "react";

export const RepoContext = createContext("");

export function usePrUrl(): (n: number) => string {
  const repo = useContext(RepoContext);
  return (n) => `https://github.com/${repo}/pull/${n}`;
}
