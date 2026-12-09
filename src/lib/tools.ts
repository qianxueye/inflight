import type { LocalBranch, Session, Tool } from "../model.ts";
import { FAMILY_NAME, isPiModel, modelFamily } from "./agents.ts";

export const TOOL_NAME: Record<Tool, string> = {
  conductor: "Conductor",
  "claude-code": "Claude Code",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  bb: "bb",
  codex: "Codex",
};

/** Who is working, as a person reads it: the model's maker for Claude Code sessions, else the tool. */
const AGENT_NAME: Record<Tool, string> = { ...TOOL_NAME, "claude-code": "Claude" };

/** The tool a person reads; a Codex dispatcher run that pi drives on another provider's model reads as Pi. */
export const toolName = (tool: Tool, model?: string | null): string => (tool === "codex" && isPiModel(model) ? "Pi" : TOOL_NAME[tool]);

/** Who is working: a pi run's model family, such as DeepSeek or Qwen, or Pi when the family is unknown; else as AGENT_NAME. */
export function agentName(tool: Tool, model?: string | null): string {
  if (tool !== "codex" || !isPiModel(model)) return AGENT_NAME[tool];
  const f = modelFamily(model);
  return f && f !== "other" ? FAMILY_NAME[f] : "Pi";
}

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
  workingAgent(sessions, branch, local) !== null || (local?.agentCommands.length ?? 0) > 0;

/** The agent doing the work on a branch right now, with its model: a running session's, else a Codex run still going. */
export function workingAgent(sessions: Session[], branch: string, local: LocalBranch | null): Pick<Session, "tool" | "model"> | null {
  const running = sessions.find((s) => workingOn(s, branch));
  if (running) return running;
  return local?.run?.state === "running" ? { tool: "codex", model: runningModel(local) } : null;
}

/** The model of the branch's dispatcher run still going, as its round on the rail records it. */
export const runningModel = (local: LocalBranch | null | undefined): string | null => local?.runs?.findLast((r) => r.end === null)?.model ?? null;
