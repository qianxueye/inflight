import type { LocalBranch, Session, Tool } from "../model.ts";

export const TOOL_NAME: Record<Tool, string> = {
  conductor: "Conductor",
  "claude-code": "Claude Code",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  bb: "bb",
  codex: "Codex",
};

/** Who is working, as a person reads it: the model's maker for Claude Code sessions, else the tool. */
export const AGENT_NAME: Record<Tool, string> = { ...TOOL_NAME, "claude-code": "Claude" };

/** The one session that best answers "who is on this": a live one, else the latest. */
export function leadSession(sessions: Session[], branch: string): Session | undefined {
  return sessions.toSorted(
    // A session on the branch itself comes before one linked only by commands it ran there, such as a coordinator's.
    (a, b) =>
      Number(workingOn(b, branch)) - Number(workingOn(a, branch)) ||
      Number(b.branch === branch) - Number(a.branch === branch) ||
      b.end.localeCompare(a.end),
  )[0];
}

/** A session counts as on a PR right now only while it is running on that PR's branch. */
export const workingOn = (s: Session, branch: string): boolean => s.state === "running" && s.branch === branch;

/** Someone is on the branch right now: a session running on it, a Codex run still going, or an agent's command in its worktree. */
export const agentOnBranch = (sessions: Session[], branch: string, local: LocalBranch | null): boolean =>
  workingTool(sessions, branch, local) !== null || (local?.agentCommands.length ?? 0) > 0;

/** The agent tool doing the work on a branch right now: a running session's, else a Codex run still going. */
export function workingTool(sessions: Session[], branch: string, local: LocalBranch | null): Tool | null {
  const running = sessions.find((s) => workingOn(s, branch));
  if (running) return running.tool;
  return local?.run?.state === "running" ? "codex" : null;
}
