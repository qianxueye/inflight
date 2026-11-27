// The Mac side of the live board: every few seconds, post this machine's agent sessions and worktree state to the server.
import { collectLocal } from "./local-state.ts";

const SERVER = process.env.INFLIGHT_SERVER ?? "https://gaia-home-server.taila76294.ts.net:5199";
const INTERVAL_MS = Number(process.env.INFLIGHT_PUSH_MS ?? 10_000);
const WINDOW_HOURS = 30;

let branches: string[] | null = null;
for (;;) {
  const started = Date.now();
  try {
    const data = await collectLocal(Date.now() - WINDOW_HOURS * 3600_000, branches);
    const res = await fetch(`${SERVER}/api/local`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
    if (!res.ok) throw new Error(`server answered ${res.status}: ${await res.text()}`);
    branches = ((await res.json()) as { branches: string[] | null }).branches;
  } catch (e) {
    console.error(`[inflight push] ${new Date().toISOString()} ${String(e)}`);
  }
  await new Promise((r) => setTimeout(r, Math.max(1_000, INTERVAL_MS - (Date.now() - started))));
}
