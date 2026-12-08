import type { Session } from "../model.ts";

/** The model family an agent runs on; the board colours each family the same way everywhere. */
export type AgentFamily = "claude" | "codex" | "gemini" | "deepseek" | "qwen" | "other";

/** The family from the model id when it names one, else from the tool that ran the session. */
export function agentFamily(s: Pick<Session, "tool" | "model">): AgentFamily {
  const m = (s.model ?? "").toLowerCase();
  if (/gemini/.test(m)) return "gemini";
  if (/deepseek/.test(m)) return "deepseek";
  if (/qwen/.test(m)) return "qwen";
  if (/claude|opus|sonnet|haiku|fable/.test(m)) return "claude";
  if (/gpt|codex|\bo[134]\b/.test(m)) return "codex";
  if (m) return "other";
  if (s.tool === "claude-code") return "claude";
  if (s.tool === "codex") return "codex";
  return "other";
}

/** The CSS colour of a family, for an inline `--agent` custom property. */
export const agentColor = (f: AgentFamily): string => `var(--agent-${f})`;
