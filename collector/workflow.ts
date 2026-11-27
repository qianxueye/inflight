import { parse } from "yaml";
import type { WorkflowJob } from "../src/model.ts";
import { ghJson } from "./github.ts";

interface JobDef {
  name?: unknown;
  needs?: unknown;
  if?: unknown;
  uses?: unknown;
}

const EXPRESSION = "${{";
const TRAILING_PUNCTUATION = /[\s(/:-]+$/;
/** A condition on the event or ref means the job never runs on some runs, so a missing job is expected there. */
const EVENT_GATE = /github\.(ref|ref_name|event_name|event\.)/;

function literalName(name: unknown): string | null {
  if (typeof name !== "string" || !name.trim()) return null;
  if (!name.includes(EXPRESSION)) return name.trim();
  return name.split(EXPRESSION)[0].replace(TRAILING_PUNCTUATION, "").trim() || null;
}

function needsOf(def: JobDef): string[] {
  if (!def.needs) return [];
  return (Array.isArray(def.needs) ? def.needs : [def.needs]).map(String);
}

export async function fetchWorkflow(repo: string, path: string): Promise<WorkflowJob[]> {
  const file = await ghJson<{ content: string }>(["api", `repos/${repo}/contents/${path}`]);
  const doc = parse(Buffer.from(file.content, "base64").toString("utf8")) as { jobs?: Record<string, JobDef> };
  return Object.entries(doc.jobs ?? {}).map(([id, def]) => {
    const label = literalName(def.name) ?? id;
    const cond = typeof def.if === "string" ? def.if : "";
    return {
      id,
      label,
      bases: [...new Set([label, id])],
      needs: needsOf(def),
      gated: Boolean(cond) && !/always\(\)/.test(cond) && EVENT_GATE.test(cond),
      reusable: Boolean(def.uses),
    };
  });
}
