import type { LocalBranch, Session, Tool } from "../model.ts";

export const TOOL_NAME: Record<Tool, string> = {
  conductor: "Conductor",
  "claude-code": "Claude Code",
  opencode: "OpenCode",
  bb: "bb",
};

/** The one session that best answers "who is on this": a live one, else the latest. */
export function leadSession(sessions: Session[], branch: string): Session | undefined {
  return sessions.toSorted(
    (a, b) => Number(workingOn(b, branch)) - Number(workingOn(a, branch)) || b.end.localeCompare(a.end),
  )[0];
}

/** A session counts as on a PR right now only while it is running on that PR's branch. */
export const workingOn = (s: Session, branch: string): boolean => s.state === "running" && s.branch === branch;

/** Someone is on the branch right now: a session running on it, or a command an agent started still running in its worktree. */
export const agentOnBranch = (sessions: Session[], branch: string, local: LocalBranch | null): boolean =>
  sessions.some((s) => workingOn(s, branch)) || (local?.agentCommands.length ?? 0) > 0;
