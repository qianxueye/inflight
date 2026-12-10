// The Mac side of the live board: every few seconds, post this machine's agent sessions and worktree state to the server.
import { networkInterfaces } from "node:os";
import { gzipSync } from "node:zlib";
import { LOCAL_PUSH_MS } from "../src/lib/freshness.ts";
import { headerToken } from "./auth.ts";
import { collectLocal } from "./local-state.ts";
import { watchReports } from "./reported.ts";
import { uploadRefusal } from "./upload-target.ts";
import { writeWorklist } from "./worklist-feed.ts";

const SERVER = process.env.INFLIGHT_SERVER ?? "http://127.0.0.1:5173";
const SECRET = process.env.INFLIGHT_UPLOAD_SECRET ? headerToken("INFLIGHT_UPLOAD_SECRET", process.env.INFLIGHT_UPLOAD_SECRET) : undefined;
// Transcript excerpts travel in every upload: to this Mac, or with the upload secret to a board on the approved tailnet.
const own = Object.values(networkInterfaces()).flatMap((list) => (list ?? []).map((i) => i.address));
const refused = uploadRefusal(SERVER, SECRET, own);
if (refused) throw new Error(refused);
const INTERVAL_MS = Number(process.env.INFLIGHT_PUSH_MS ?? LOCAL_PUSH_MS);
const WINDOW_HOURS = 30;
/** Uploads failing this long mean the board moved (a new tailnet address): exit so the supervisor starts over. Plain configuration. */
const GIVE_UP_MS = 5 * 60_000;
let lastOk = Date.now();

// Empty until the server names the open PRs' branches, so no pass runs git across every worktree.
let branches: string[] = [];
// A dispatcher's report cuts the wait short, so a run shows within a pass rather than at the next tick.
let wake: (() => void) | null = null;
let woken = false;
watchReports(() => {
  woken = true;
  wake?.();
});
for (;;) {
  woken = false;
  const started = Date.now();
  try {
    const data = await collectLocal(Date.now() - WINDOW_HOURS * 3600_000, branches);
    // The worklist is a local file and never delays or fails an upload.
    void writeWorklist().catch((e) => console.error(`[inflight worklist] ${new Date().toISOString()} ${String(e)}`));
    // A redirect could carry the upload past the pinned target, so none is followed.
    const res = await fetch(`${SERVER}/api/local`, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json", "content-encoding": "gzip", ...(SECRET ? { authorization: `Bearer ${SECRET}` } : {}) },
      body: gzipSync(JSON.stringify(data)),
    });
    if (!res.ok) throw new Error(`server answered ${res.status}: ${await res.text()}`);
    branches = ((await res.json()) as { branches: string[] | null }).branches ?? [];
    lastOk = Date.now();
  } catch (e) {
    console.error(`[inflight push] ${new Date().toISOString()} ${String(e)}`);
    if (Date.now() - lastOk > GIVE_UP_MS) {
      console.error(`[inflight push] no upload for ${GIVE_UP_MS / 60_000} min; exiting so the supervisor restarts it`);
      process.exit(1);
    }
  }
  if (woken) continue;
  await new Promise<void>((r) => {
    const timer = setTimeout(r, Math.max(1_000, INTERVAL_MS - (Date.now() - started)));
    wake = () => {
      clearTimeout(timer);
      r();
    };
  });
  wake = null;
}
