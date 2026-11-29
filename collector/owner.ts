import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { OwnerDecisions, OwnerItem } from "../src/model.ts";

const run = promisify(execFile);
/** The ledger of questions put to the Owner, read through the records CLI; never written. */
const RECORDS = join(homedir(), ".claude/tools/records.py");
const LEDGER = process.env.INFLIGHT_OWNER_LEDGER;
const READ_EVERY_MS = 10 * 60_000;
const TIMEOUT_MS = 30_000;

/** "D-<yyyymmdd>-<nn> | status | asked <date> | item | question | options | default | link" */
function parse(body: string): Omit<OwnerDecisions, "readAt" | "error"> {
  const open: OwnerItem[] = [];
  const confirm: OwnerItem[] = [];
  let later = 0;
  for (const line of body.split("\n")) {
    const cells = line.replace(/^[\s*-]+/, "").split("|").map((c) => c.trim());
    if (!/^D-\d{8}-\d+$/.test(cells[0] ?? "")) continue;
    const status = cells[1] ?? "";
    const item: OwnerItem = { id: cells[0], asked: (cells[2] ?? "").replace(/^asked\s*/, ""), item: cells[3] ?? "", question: cells[4] ?? "" };
    if (/^open\b/.test(status)) open.push(item);
    else if (/^batch\b/.test(status)) confirm.push(item);
    else if (/^later\b/.test(status)) later += 1;
  }
  return { open, confirm, later };
}

let cached: OwnerDecisions | null = null;
let reading: Promise<void> | null = null;

/** The Owner's open questions; refreshed in the background at most every ten minutes, so an upload never waits on it. */
export function ownerDecisions(): OwnerDecisions | null {
  if (!LEDGER) return null;
  const stale = !cached || Date.now() - Date.parse(cached.readAt) >= READ_EVERY_MS;
  if (stale && !reading)
    reading = run("/usr/bin/python3", [RECORDS, "get", LEDGER], { env: { ...process.env, RECORDS_ACTOR: "inflight" }, timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 })
      .then(({ stdout }) => {
        const body = (JSON.parse(stdout) as { data?: { body?: string } }).data?.body ?? "";
        cached = { readAt: new Date().toISOString(), ...parse(body), error: null };
      })
      .catch((e: unknown) => {
        cached = { readAt: new Date().toISOString(), open: [], confirm: [], later: 0, error: String(e).slice(0, 300) };
      })
      .finally(() => (reading = null));
  return cached;
}
