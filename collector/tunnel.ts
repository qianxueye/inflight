// Gives the webhook listener a public URL (a Cloudflare quick tunnel) and points the train repository's GitHub webhook at it.
// The quick tunnel's URL changes each start, so the webhook is created or updated every time.
import { spawn } from "node:child_process";
import { TRAIN_REPO as REPO } from "../src/lib/pipeline.ts";
import { ensureWebhook } from "./github.ts";

const PORT = Number(process.env.INFLIGHT_WEBHOOK_PORT ?? 5198);
const SECRET = process.env.INFLIGHT_WEBHOOK_SECRET;
const CLOUDFLARED = process.env.CLOUDFLARED ?? "cloudflared";
const TUNNEL_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

if (!REPO) throw new Error("INFLIGHT_TRAIN_REPO is not set");
if (!SECRET) throw new Error("INFLIGHT_WEBHOOK_SECRET is not set");
const child = spawn(CLOUDFLARED, ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${PORT}`], { stdio: ["ignore", "inherit", "pipe"] });
let pointed = false;
child.stderr.on("data", (chunk: Buffer) => {
  const text = chunk.toString();
  process.stderr.write(text);
  const url = TUNNEL_URL.exec(text)?.[0];
  if (!url || pointed) return;
  pointed = true;
  ensureWebhook(REPO, `${url}/api/github`, SECRET)
    .then((id) => console.log(`[inflight tunnel] webhook ${id} -> ${url}/api/github`))
    .catch((e: unknown) => {
      console.error("[inflight tunnel] could not point the webhook:", e);
      process.exitCode = 1;
    });
});
child.on("exit", (code) => process.exit(code ?? 1));
