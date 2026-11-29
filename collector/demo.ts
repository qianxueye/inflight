import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { DemoState } from "../src/model.ts";

const run = promisify(execFile);
/** One fixed read-only command, no more than once per ten minutes, even across restarts. */
const HOST = process.env.INFLIGHT_DEMO_HOST?.trim();
const COMMAND = "docker ps --format '{{.Image}}\t{{.Names}}\t{{.Status}}\t{{.CreatedAt}}'";
const READ_EVERY_MS = 10 * 60_000;
const TIMEOUT_MS = 60_000;
const SAVED = join(homedir(), ".cache/inflight", `demo-${encodeURIComponent(HOST ?? "")}.json`);

function load(): DemoState | null {
  try {
    return existsSync(SAVED) ? (JSON.parse(readFileSync(SAVED, "utf8")) as DemoState) : null;
  } catch {
    return null;
  }
}

function save(state: DemoState): void {
  mkdirSync(dirname(SAVED), { recursive: true });
  writeFileSync(`${SAVED}.partial`, JSON.stringify(state));
  renameSync(`${SAVED}.partial`, SAVED);
}

/** "2026-11-15 19:55:01 +0000 UTC" as ISO; null when docker printed something else. */
function created(text: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})/.exec(text);
  return m ? new Date(`${m[1]}T${m[2]}${m[3]}:${m[4]}`).toISOString() : null;
}

let state: DemoState | null = HOST ? load() : null;
let reading: Promise<void> | null = null;

/** What the Demo host runs, as `docker ps` printed it at the last read; an SSH failure is kept as unknown, never as "nothing installed". */
export function demoState(): DemoState | null {
  if (!HOST) return null;
  const due = !state || Date.now() - Date.parse(state.readAt) >= READ_EVERY_MS;
  if (due && !reading)
    reading = run("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "--", HOST, COMMAND], { timeout: TIMEOUT_MS })
      .then(({ stdout }) => {
        const containers = stdout
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const [image = "", name = "", status = "", at = ""] = line.split("\t");
            return { image, name, status, createdAt: created(at) };
          });
        state = { readAt: new Date().toISOString(), containers, error: null };
      })
      .catch((e: unknown) => {
        state = { readAt: new Date().toISOString(), containers: state?.containers ?? [], error: String(e).split("\n")[0].slice(0, 200) };
      })
      .finally(() => {
        if (state) save(state);
        reading = null;
      });
  return state;
}
