#!/usr/bin/env node
// Claude Code hook for cloud sessions: tells the inflight board what this session is doing. Usage: node inflight-cloud-hook.mjs <event>.
// It prints nothing and always exits 0 at once: the report goes out from a detached child, so a slow network never holds
// the session. Outside a cloud session, or without INFLIGHT_CLOUD_URL, it does nothing. The bearer key is added by the
// environment's network secret, never by this script.
import { spawn, spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Tool events come many per minute; one delivered report a minute keeps a working session alive on the board. */
const TOOL_EVERY_MS = 60_000;
const TIMEOUT_S = 3;
const SEND = "--send";

/** The repository's owner/name from its origin URL, SSH or HTTPS, with or without `.git` and a trailing slash. */
export function repoOf(remote) {
  return /[/:]([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(remote.trim())?.[1] ?? null;
}

/** A folder only this user can write, or null; anything else could plant a link where the marker goes. */
function privateDir() {
  const uid = process.getuid?.();
  if (uid === undefined) return null;
  const dir = join(tmpdir(), `inflight-cloud-hook-${uid}`);
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch {
    // Already there: checked below.
  }
  try {
    const st = lstatSync(dir);
    return st.isDirectory() && st.uid === uid && (st.mode & 0o077) === 0 ? dir : null;
  } catch {
    return null;
  }
}

function send(event, input) {
  const url = process.env.INFLIGHT_CLOUD_URL;
  const session = input.session_id || process.env.CLAUDE_CODE_REMOTE_SESSION_ID;
  if (!url || !session) return;
  let mark = null;
  if (event === "tool") {
    const dir = privateDir();
    if (!dir) return;
    mark = join(dir, String(session).replace(/[^\w.-]/g, "_"));
    try {
      const st = lstatSync(mark);
      if (!st.isFile() || Date.now() - st.mtimeMs < TOOL_EVERY_MS) return;
    } catch {
      // No report delivered yet for this session.
    }
  }
  // The project folder, not the hook's working folder: a session may cd anywhere, even into another checkout.
  const project = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const git = (...args) => {
    const r = spawnSync("git", ["-C", project, ...args], { encoding: "utf8", timeout: 2000 });
    return r.status === 0 ? r.stdout.trim() : "";
  };
  const repo = repoOf(git("remote", "get-url", "origin"));
  if (!repo) return;
  const branch = git("rev-parse", "--abbrev-ref", "HEAD");
  const body = JSON.stringify({
    event,
    session,
    agent: input.agent_id || null,
    agentType: input.agent_type || null,
    repo,
    branch: branch && branch !== "HEAD" ? branch : null,
    model: input.model?.id || input.model || null,
  });
  // -q ignores the user's .curlrc (no retries that could double a report); the proxy settings still apply, which is
  // where the network secret is added.
  const r = spawnSync("curl", ["-q", "-sS", "-o", "/dev/null", "-w", "%{http_code}", "-m", String(TIMEOUT_S), "-X", "POST",
    "-H", "content-type: application/json", "--data-binary", "@-", url], { input: body, encoding: "utf8", timeout: (TIMEOUT_S + 1) * 1000 });
  // The throttle advances only on a delivered report, so a failed one is retried at the next tool event.
  if (mark && r.status === 0 && /^2\d\d$/.test(r.stdout.trim())) writeFileSync(mark, "");
}

function main() {
  const event = process.argv[2];
  if (process.env.CLAUDE_CODE_REMOTE !== "true" || !process.env.INFLIGHT_CLOUD_URL || !event) return;
  let raw = "";
  try {
    raw = readFileSync(0, "utf8");
  } catch {
    // No input: the child reports what the environment says.
  }
  if (process.argv[3] === SEND) {
    let input = {};
    try {
      input = JSON.parse(raw || "{}");
    } catch {
      // Bad input: report with the environment's session id.
    }
    send(event, input);
    return;
  }
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), event, SEND], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  child.stdin.end(raw);
  child.unref();
}

try {
  main();
} catch {
  // A report that fails is dropped; the session goes on.
}
if (process.argv[3] === SEND) process.exit(0);
