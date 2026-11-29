// Red-proofs for the four review findings: header-unsafe tokens, App mode without the upload secret, half-set App env, foreign pagination host.
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

import { fileURLToPath } from "node:url";

const pushFile = fileURLToPath(new URL("../../../collector/push.ts", import.meta.url));
const MARK = "FAKELEAK";
const BAD = `gho_${MARK}\rX\n`;
const testCase = process.argv[2];

if (!testCase) {
  const T = mkdtempSync("/tmp/inflight-review-");
  process.on("exit", () => rmSync(T, { recursive: true, force: true }));
  for (const d of ["bin", "home/.claude/projects", "repo"]) mkdirSync(`${T}/${d}`, { recursive: true });
  writeFileSync(`${T}/bin/gh`, `#!/bin/sh\nprintf 'gho_${MARK}\\rX\\n'\n`);
  chmodSync(`${T}/bin/gh`, 0o755);
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  writeFileSync(`${T}/app.pem`, privateKey.export({ type: "pkcs8", format: "pem" }));
  const base: Record<string, string> = { PATH: `${T}/bin:/usr/bin:/bin:${process.execPath.replace(/\/node$/, "")}`, HOME: `${T}/home`, INFLIGHT_STATE: `${T}/state.json` };
  const cases: Array<[string, Record<string, string>]> = [
    ["leak-env", { GITHUB_TOKEN: BAD }],
    ["leak-gh", {}],
    ["leak-images", { INFLIGHT_TRAIN_REPO: "acme/engine" }],
    ["leak-push", {}],
    ["nosecret", { INFLIGHT_APP_ID: "1", INFLIGHT_APP_KEY_FILE: `${T}/app.pem` }],
    ["half-id", { INFLIGHT_APP_ID: "1" }],
    ["half-key", { INFLIGHT_APP_KEY_FILE: `${T}/app.pem` }],
    ["pagination", { GITHUB_TOKEN: "ghp_fakevalid" }],
  ];
  let bad = 0;
  for (const [name, env] of cases) {
    const args = name === "leak-push" ? [pushFile] : [process.argv[1], name];
    const extra = name === "leak-push" ? { INFLIGHT_UPLOAD_SECRET: BAD, INFLIGHT_SERVER: "http://127.0.0.1:9", INFLIGHT_REPO_ROOT: `${T}/repo`, INFLIGHT_TRAIN_REPO: "acme/engine" } : {};
    const r = spawnSync(process.execPath, args, { env: { ...base, ...env, ...extra }, encoding: "utf8", timeout: 15_000 });
    const out = `${r.stdout}${r.stderr}`;
    let pass: boolean;
    let why: string;
    if (name === "leak-push") {
      pass = !out.includes(MARK) && /INFLIGHT_UPLOAD_SECRET/.test(out);
      why = out.split("\n").find((l) => l.includes("INFLIGHT_UPLOAD_SECRET") || l.includes("inflight push")) ?? out.slice(0, 160);
    } else {
      pass = r.status === 0 && !out.includes(MARK);
      why = out.trim().split("\n").pop() ?? "";
    }
    if (!pass) bad++;
    console.log(`${pass ? "PASS" : "FAIL"} ${name}: ${why.replaceAll("\r", "\\r").slice(0, 220)}`);
  }
  process.exit(bad ? 1 : 0);
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const done = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok" : "not ok"} ${what}`);
  process.exit(ok ? 0 : 1);
};
const offHost: string[] = [];
const realFetch = globalThis.fetch;
// Header checks as undici does them, and never the network.
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("http://127.0.0.1")) return realFetch(input, init);
  const h = new Headers(init?.headers);
  if (new URL(url).origin !== "https://api.github.com" && h.get("authorization")) offHost.push(new URL(url).origin);
  if (url.includes("/pulls") && !url.includes("evil")) return new Response("[1]", { status: 200, headers: { link: '<https://evil.example.com/repos/a/b/pulls?page=2>; rel="next"' } });
  return new Response("{}", { status: 404 });
}) as typeof fetch;

if (testCase === "leak-env" || testCase === "leak-gh") {
  const gh = await import("../../../collector/github.ts");
  const e = await gh.getJson("repos/a/b").then(() => "no error", msg);
  done(!e.includes(MARK) && e !== "no error", `token error: ${e}`);
}
if (testCase === "leak-images") {
  const { imageState } = await import("../../../collector/images.ts");
  imageState();
  await new Promise((r) => setTimeout(r, 500));
  const e = imageState()?.error ?? "no error";
  done(!e.includes(MARK) && e !== "no error", `images.error: ${e}`);
}
if (testCase === "half-id" || testCase === "half-key") {
  const { credentialsFromEnv } = await import("../../../collector/auth.ts");
  const missing = testCase === "half-id" ? "INFLIGHT_APP_KEY_FILE" : "INFLIGHT_APP_ID";
  let e = "no error";
  try {
    credentialsFromEnv(() => {});
  } catch (x) {
    e = msg(x);
  }
  done(e.includes(missing), `half App env: ${e}`);
}
if (testCase === "nosecret") {
  const { livePlugin } = await import("../../../collector/live-plugin.ts");
  const http = createServer();
  let e = "no error";
  try {
    (livePlugin().configureServer as (s: unknown) => void)({ middlewares: { use() {} }, httpServer: http });
  } catch (x) {
    e = msg(x);
  }
  http.close();
  done(/INFLIGHT_UPLOAD_SECRET/.test(e), `App mode without the upload secret: ${e}`);
}
if (testCase === "pagination") {
  const gh = await import("../../../collector/github.ts");
  const e = await gh.allPages("repos/a/b/pulls", (p: unknown) => p as number[]).then(() => "no error", msg);
  done(offHost.length === 0 && e !== "no error", `foreign next page: ${e}; authorized requests off api.github.com: ${offHost.length}`);
}
