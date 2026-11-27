import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";
import type { Snapshot } from "../src/model.ts";
import { assemble, type GithubData, type LocalData } from "./assemble.ts";
import { collectGithub, emptyCache } from "./github-state.ts";

const WINDOW_HOURS = 30;
/** Webhooks arrive in bursts (a push fires dozens of job events); one refresh per burst keeps API use to a handful of calls. */
const WEBHOOK_DEBOUNCE_MS = 4_000;
/** A safety net for a missed delivery; webhooks carry the real-time updates. */
const POLL_MS = 5 * 60_000;
const MAX_BODY_BYTES = 25 * 1024 * 1024;
/**
 * GitHub delivers to a listener of its own that answers nothing but signed webhook posts, so the public tunnel
 * (Tailscale Funnel) can point at it while the board itself stays on the tailnet.
 */
const WEBHOOK_PORT = Number(process.env.INFLIGHT_WEBHOOK_PORT ?? 5198);

/** The last GitHub and Mac data, on disk, so a restart shows the board as it was instead of a blank one. */
const STATE_FILE = process.env.INFLIGHT_STATE ?? join(homedir(), ".cache/inflight/state.json");
/** The saved state is several MB; writing it once per half minute is plenty for surviving a restart. */
const SAVE_EVERY_MS = 30_000;

function loadState(): { github: GithubData | null; local: LocalData | null } {
  if (!existsSync(STATE_FILE)) return { github: null, local: null };
  return JSON.parse(readFileSync(STATE_FILE, "utf8")) as { github: GithubData | null; local: LocalData | null };
}

function saveState(github: GithubData | null, local: LocalData): void {
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify({ github, local }));
}

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
/**
 * Vite re-imports this plugin whenever a file it depends on changes, while the old instance is still shutting down.
 * The webhook port is opened once per process and kept on globalThis; each plugin instance only swaps in its handler.
 */
const shared = globalThis as typeof globalThis & { inflightHooks?: { server: Server; handler: Handler } };
function webhookListener(handler: Handler): void {
  if (!shared.inflightHooks) {
    const holder: { server: Server; handler: Handler } = { server: createServer((req, res) => holder.handler(req, res)), handler };
    holder.server.listen(WEBHOOK_PORT, "127.0.0.1");
    shared.inflightHooks = holder;
  }
  shared.inflightHooks.handler = handler;
}

const EMPTY_LOCAL: LocalData = { collectedAt: new Date(0).toISOString(), sessions: [], branchesBySession: {}, prsBySession: {}, localEvents: [], branches: {} };

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) reject(new Error("body too large"));
      else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function signatureOk(secret: string, body: Buffer, header: string | undefined): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
  const got = Buffer.from(header);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
};

/**
 * The live board in the dev server: GitHub webhooks and the Mac uploader push in, the board streams out.
 * GitHub data refreshes on each webhook burst (finished runs' jobs are cached, so a refresh costs a few calls);
 * local data arrives every few seconds from the uploader.
 */
export function livePlugin(): Plugin {
  const secret = process.env.INFLIGHT_WEBHOOK_SECRET;
  const cache = emptyCache();
  const saved = loadState();
  let github: GithubData | null = saved.github;
  // Finished runs' jobs never change: seed the cache from the saved state so a restart re-fetches only live runs.
  for (const r of saved.github?.runs ?? []) if (r.status === "completed" && saved.github!.jobsByRun[r.id]) cache.jobs.set(r.id, saved.github!.jobsByRun[r.id]);
  let local: LocalData = saved.local ?? EMPTY_LOCAL;
  let snapshot: Snapshot | null = null;
  let refreshing: Promise<void> | null = null;
  let debounce: NodeJS.Timeout | undefined;
  const clients = new Set<ServerResponse>();
  let lastSave = 0;

  const publish = () => {
    if (!github) return;
    snapshot = assemble(github, local);
    if (Date.now() - lastSave > SAVE_EVERY_MS) {
      lastSave = Date.now();
      saveState(github, local);
    }
    const msg = `data: ${JSON.stringify({ generatedAt: snapshot.generatedAt })}\n\n`;
    for (const c of clients) c.write(msg);
  };
  const refreshGithub = () =>
    (refreshing ??= collectGithub(Date.now() - WINDOW_HOURS * 3600_000, cache)
      .then((g) => {
        github = g;
        publish();
      })
      .catch((e: unknown) => console.error("[inflight] GitHub refresh failed:", e))
      .finally(() => (refreshing = null)));

  const onWebhook = async (req: IncomingMessage, res: ServerResponse) => {
    const body = await readBody(req);
    if (!secret) return json(res, 500, { error: "INFLIGHT_WEBHOOK_SECRET is not set" });
    if (!signatureOk(secret, body, req.headers["x-hub-signature-256"] as string | undefined)) return json(res, 401, { error: "bad signature" });
    clearTimeout(debounce);
    debounce = setTimeout(() => void refreshGithub(), WEBHOOK_DEBOUNCE_MS);
    return json(res, 202, { queued: true, event: req.headers["x-github-event"] });
  };

  return {
    name: "inflight-live",
    configureServer(server) {
      publish();
      void refreshGithub();
      webhookListener((req, res) => {
        if (req.method === "POST" && req.url?.split("?")[0] === "/api/github")
          onWebhook(req, res).catch((e: unknown) => json(res, 500, { error: String(e) }));
        else json(res, 404, { error: "not found" });
      });
      const poll = setInterval(() => void refreshGithub(), POLL_MS);
      server.httpServer?.on("close", () => clearInterval(poll));

      server.middlewares.use(async (req, res, next) => {
        const url = req.url?.split("?")[0];
        try {
          if (url === "/snapshot.json" && req.method === "GET") {
            if (!snapshot) await refreshGithub();
            return snapshot ? json(res, 200, snapshot) : json(res, 503, { error: "first GitHub refresh failed; see the server log" });
          }
          if (url === "/api/refresh" && req.method === "POST") {
            await refreshGithub();
            return json(res, 200, { ok: true });
          }
          if (url === "/api/stream" && req.method === "GET") {
            res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
            res.write(": connected\n\n");
            clients.add(res);
            req.on("close", () => clients.delete(res));
            return;
          }
          if (url === "/api/local" && req.method === "POST") {
            local = JSON.parse((await readBody(req)).toString("utf8")) as LocalData;
            publish();
            // Tell the uploader which branches matter, so it only runs git where an open PR is.
            const open = snapshot?.prs.filter((p) => p.state === "open").map((p) => p.branch) ?? null;
            return json(res, 200, { branches: open });
          }
          if (url === "/api/github" && req.method === "POST") return await onWebhook(req, res);
        } catch (e) {
          return json(res, 500, { error: String(e) });
        }
        next();
      });
    },
  };
}
