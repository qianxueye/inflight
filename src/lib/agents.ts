import type { Session } from "../model.ts";

/** The model family an agent runs on; the board colours each family the same way everywhere. */
export type AgentFamily = "claude" | "codex" | "gemini" | "deepseek" | "qwen" | "other";

/** A run pi drives for the Codex dispatcher names its model as provider/model, such as deepseek/deepseek-flash. */
export const isPiModel = (model: string | null | undefined): boolean => /^[a-z0-9][\w.-]*\/\S/i.test(model ?? "");

/** The family a model id names; null when there is no model id. */
export function modelFamily(model: string | null | undefined): AgentFamily | null {
  const m = (model ?? "").toLowerCase();
  if (/gemini/.test(m)) return "gemini";
  if (/deepseek/.test(m)) return "deepseek";
  if (/qwen/.test(m)) return "qwen";
  if (/claude|opus|sonnet|haiku|fable/.test(m)) return "claude";
  if (/gpt|codex|\bo[134]\b/.test(m)) return "codex";
  return m ? "other" : null;
}

/** The family from the model id when it names one, else from the tool that ran the session. */
export function agentFamily(s: Pick<Session, "tool" | "model">): AgentFamily {
  return modelFamily(s.model) ?? (s.tool === "claude-code" ? "claude" : s.tool === "codex" ? "codex" : "other");
}

/** The name a person reads for a family's models; "other" has none. */
export const FAMILY_NAME: Record<Exclude<AgentFamily, "other">, string> = {
  claude: "Claude",
  codex: "Codex",
  gemini: "Gemini",
  deepseek: "DeepSeek",
  qwen: "Qwen",
};

/** The CSS colour of a family, for an inline `--agent` custom property. */
export const agentColor = (f: AgentFamily): string => `var(--agent-${f})`;
