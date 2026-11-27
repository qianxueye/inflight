import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const COLLECTOR = fileURLToPath(new URL("./snapshot.ts", import.meta.url));
const ROUTE = "/api/refresh";

/** Dev-only: re-runs the collector on request, one run at a time, and answers when the new snapshot is written. */
export function refreshPlugin(): Plugin {
  let running: Promise<{ ok: boolean; log: string }> | null = null;
  const collect = () =>
    new Promise<{ ok: boolean; log: string }>((resolve) => {
      const child = spawn(process.execPath, [COLLECTOR], { stdio: ["ignore", "pipe", "pipe"] });
      let log = "";
      child.stdout.on("data", (d: Buffer) => (log += d.toString()));
      child.stderr.on("data", (d: Buffer) => (log += d.toString()));
      child.on("close", (code) => resolve({ ok: code === 0, log: log.trim().split("\n").at(-1) ?? "" }));
    });
  return {
    name: "inflight-refresh",
    configureServer(server) {
      server.middlewares.use(ROUTE, (req, res) => {
        if (req.method !== "POST") {
          res.statusCode = 405;
          res.end();
          return;
        }
        running ??= collect().finally(() => (running = null));
        void running.then((result) => {
          res.statusCode = result.ok ? 200 : 500;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(result));
        });
      });
    },
  };
}
