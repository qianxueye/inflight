import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { WheelhouseDocket, WheelhouseState } from "../src/model.ts";

const run = promisify(execFile);
/** Wheelhouse's own CLI, read only: list, export, attention, inbox and web never change the record. */
const WH = join(homedir(), ".local/bin/wh");
/** Dockets change at human pace; plain configuration. */
const READ_EVERY_MS = 60_000;
const TIMEOUT_MS = 20_000;

const wh = async (...args: string[]): Promise<string> => (await run(WH, args, { timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 })).stdout;

/** `wh ls` rows: "  DEMO-8  in_progress 94f7ca80  Sample project". */
function parseList(text: string): Array<Omit<WheelhouseDocket, "agent">> {
  return text.split("\n").flatMap((line) => {
    const m = /^\s+([A-Z]+-\d+)\s+(todo|in_progress|done|dropped)\s+[0-9a-f]{8}\s+(.*?)\s*(?:●.*)?$/.exec(line);
    return m ? [{ id: m[1], status: m[2] as WheelhouseDocket["status"], title: m[3].trim() }] : [];
  });
}

/** The agent a docket was opened for, from the first entry of its exported record. */
async function agentOf(id: string): Promise<WheelhouseDocket["agent"]> {
  for (const line of (await wh("export", id)).split("\n")) {
    let envelope: unknown;
    try {
      envelope = (JSON.parse(line) as { envelope?: unknown }).envelope;
    } catch {
      continue;
    }
    if (!envelope) continue;
    const env = (typeof envelope === "string" ? JSON.parse(envelope) : envelope) as { payload?: string };
    const entry = JSON.parse(Buffer.from(env.payload ?? "", "base64").toString("utf8")) as { kind?: string; data?: { agent?: { app?: string; cwd?: string; pane?: string } } };
    if (entry.kind !== "open") continue;
    const a = entry.data?.agent;
    return a?.cwd ? { app: a.app ?? null, cwd: a.cwd, pane: a.pane ?? null } : null;
  }
  return null;
}

/** "Nothing needs your attention…" and "No messages." are the empty answers; anything else is one item per line. */
const items = (text: string, empty: RegExp): string[] => (empty.test(text) ? [] : text.split("\n").map((l) => l.trim()).filter(Boolean));

async function read(): Promise<WheelhouseState> {
  const [list, attention, inbox, web] = await Promise.all([wh("ls"), wh("attention"), wh("inbox"), wh("web")]);
  const dockets = await Promise.all(parseList(list).map(async (d) => ({ ...d, agent: await agentOf(d.id).catch(() => null) })));
  return {
    readAt: new Date().toISOString(),
    url: /https:\/\/\S+/.exec(web)?.[0] ?? null,
    dockets,
    attention: items(attention, /^Nothing needs your attention/m),
    unread: items(inbox, /^No messages\./m).length,
    error: null,
  };
}

let cached: WheelhouseState | null = null;
let reading: Promise<void> | null = null;

/** Open dockets, what needs the Owner and unread messages; null when Wheelhouse is not installed here. */
export function wheelhouseState(): WheelhouseState | null {
  if (!existsSync(WH)) return null;
  const stale = !cached || Date.now() - Date.parse(cached.readAt) >= READ_EVERY_MS;
  if (stale && !reading)
    reading = read()
      .then((s) => {
        cached = s;
      })
      .catch((e: unknown) => {
        cached = { readAt: new Date().toISOString(), url: cached?.url ?? null, dockets: cached?.dockets ?? [], attention: [], unread: 0, error: String(e).slice(0, 300) };
      })
      .finally(() => (reading = null));
  return cached;
}
