// App-mode check with a generated key and a stubbed GitHub: JWT, per-owner routing, 401 renewal, missing installation, partial GraphQL, upload guard, refresh gap, secret grep.
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { gzipSync } from "node:zlib";

import type { Snapshot } from "../../../src/model.ts";

const scenario = process.argv[2] ?? "all";
const OUT = mkdtempSync("/tmp/inflight-app-mode-");
process.on("exit", () => rmSync(OUT, { recursive: true, force: true }));

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
writeFileSync(`${OUT}/test-app.pem`, privateKey.export({ type: "pkcs8", format: "pem" }));
process.env.INFLIGHT_APP_ID = "1";
process.env.INFLIGHT_APP_KEY_FILE = `${OUT}/test-app.pem`;
process.env.INFLIGHT_API_LOG = `${OUT}/meter.jsonl`;
process.env.INFLIGHT_STATE = `${OUT}/state.json`;
process.env.INFLIGHT_TRAIN_REPO = "acme/engine";
process.env.INFLIGHT_ORGS = "Example-Labs, Sample-Tools";
process.env.INFLIGHT_CLOUD_SECRET = "cl0ud-key";
process.env.INFLIGHT_CLOUD_PORT = String(52000 + (process.pid % 1000));
delete process.env.GITHUB_TOKEN;
delete process.env.INFLIGHT_WEBHOOK_SECRET;

let failures = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${what}`);
  if (!ok) failures++;
};

// Stub tokens carry every prefix the secret grep looks for.
const PREFIX: Record<string, string> = { acme: "ghs_", "example-labs": "gho_", "sample-tools": "github_pat_" };
const INSTALLED: Record<string, { id: number; login: string }> = {
  acme: { id: 11, login: "acme" },
  "example-labs": { id: 22, login: "Example-Labs" },
  "sample-tools": { id: 33, login: "Sample-Tools" },
};
if (scenario === "missing") delete INSTALLED["example-labs"];
const ownerOfToken = new Map<string, string>();
const mints: Record<string, number> = {};
const jwts: string[] = [];
const seen: Array<{ path: string; owner: string | null; tokenOwner: string | null }> = [];
let failNextTools401 = scenario === "all";
let flakyCalls = 0;
const realFetch = globalThis.fetch;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");

function jsonRes(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-ratelimit-resource": "core", ...headers } });
}

function pr(repo: string, n: number, updatedAt: string) {
  return {
    number: n, updatedAt, repository: { nameWithOwner: repo, defaultBranchRef: { name: "main" } }, title: `t${n}`, url: `https://github.com/${repo}/pull/${n}`,
    state: "OPEN", isDraft: false, createdAt: updatedAt, mergedAt: null, headRefName: `b${n}`, headRefOid: "a".repeat(40), baseRefName: "main",
    additions: 1, deletions: 1, changedFiles: 1, mergeStateStatus: "CLEAN", mergeCommit: null, statusCheckRollup: null, mergeQueueEntry: null,
    reviewThreads: { nodes: [] }, timelineItems: { nodes: [] },
  };
}
const now = new Date().toISOString();
const run = (id: number, repo: string, branch: string, path: string) => ({
  id, repo, path, event: "pull_request", head_branch: branch, head_sha: "b".repeat(40), status: "completed", conclusion: "success",
  created_at: now, run_started_at: now, updated_at: now, html_url: `https://github.com/${repo}/actions/runs/${id}`, run_attempt: 1,
});

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("http://127.0.0.1")) return realFetch(input, init);
  // The saved state must answer before the first refresh lands.
  if (scenario === "oldstate") await new Promise((r) => setTimeout(r, 4000));
  const auth = new Headers(init?.headers).get("authorization") ?? "";
  const bearer = auth.replace(/^Bearer /, "");
  const u = new URL(url);
  const path = u.pathname.replace(/^\//, "");
  if (path.startsWith("app/")) {
    jwts.push(bearer);
    const [h, p, sig] = bearer.split(".");
    const okSig = verify("sha256", Buffer.from(`${h}.${p}`), publicKey, Buffer.from(sig, "base64url"));
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    const t = Math.floor(Date.now() / 1000);
    if (!okSig || claims.iss !== "1" || claims.exp - claims.iat !== 600 || Math.abs(claims.iat - (t - 60)) > 2) return jsonRes(401, { message: "bad jwt" });
    if (path === "app/installations") return jsonRes(200, Object.values(INSTALLED).map((i) => ({ id: i.id, account: { login: i.login } })));
    const m = /^app\/installations\/(\d+)\/access_tokens$/.exec(path);
    const inst = Object.entries(INSTALLED).find(([, i]) => String(i.id) === m?.[1]);
    if (!inst || init?.method !== "POST") return jsonRes(404, { message: "no" });
    const login = inst[0];
    mints[login] = (mints[login] ?? 0) + 1;
    const token = `${PREFIX[login]}${login.replace(/-/g, "")}${mints[login]}`;
    ownerOfToken.set(token, login);
    return jsonRes(201, { token, expires_at: new Date(Date.now() + 3600_000).toISOString() });
  }
  const tokenOwner = ownerOfToken.get(bearer) ?? null;
  if (path === "graphql") {
    const body = JSON.parse(String(init?.body));
    const owner = /(?:user|org):(\S+)/.exec(body.variables.q)?.[1]?.toLowerCase() ?? null;
    seen.push({ path: `graphql ${body.variables.q}`, owner, tokenOwner });
    const repo = owner === "acme" ? "acme/engine" : owner === "example-labs" ? "Example-Labs/web" : `${owner}/x`;
    const nodes: unknown[] = [pr(repo, owner === "acme" ? 1 : 2, now)];
    const errors = owner === "example-labs" ? [{ type: "FORBIDDEN", path: ["search", "nodes", 1, "statusCheckRollup"], message: "Resource not accessible by integration" }] : undefined;
    if (errors) nodes.push(null);
    return jsonRes(200, { data: { rateLimit: { cost: 1 }, search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } }, errors });
  }
  const pathOwner = /^(?:repos|users|orgs)\/([^/]+)/.exec(path)?.[1]?.toLowerCase() ?? (path.startsWith("repositories/") ? "acme" : null);
  seen.push({ path, owner: pathOwner, tokenOwner });
  if (!tokenOwner) return jsonRes(401, { message: "Bad credentials" });
  if (pathOwner === "sample-tools" && failNextTools401) {
    failNextTools401 = false;
    return jsonRes(401, { message: "Bad credentials" });
  }
  if (path === "repos/acme/engine/actions/workflows/gate-verification.yml/runs") {
    if (u.searchParams.get("status")) return jsonRes(200, { workflow_runs: [] });
    return jsonRes(200, { workflow_runs: [run(100, "acme/engine", "b1", ".github/workflows/gate-verification.yml")] }, { link: '<https://api.github.com/repositories/123/actions/workflows/9/runs?page=2>; rel="next"' });
  }
  if (path === "repositories/123/actions/workflows/9/runs") return jsonRes(200, { workflow_runs: [] });
  if (path.endsWith("/contents/.github/workflows/gate-verification.yml")) return jsonRes(200, { content: b64("x").slice(0, 0) + Buffer.from("jobs:\n  a:\n    name: A\n").toString("base64") });
  if (path === "repos/acme/flaky") return ++flakyCalls === 1 ? jsonRes(502, { message: "Bad Gateway" }) : jsonRes(200, { ok: true });
  if (path === "repos/acme/a/actions/runs/77/jobs")
    return u.searchParams.get("per_page") === "100" ? jsonRes(502, { message: "Server Error" }) : jsonRes(200, { jobs: [{ name: "big" }] });
  if (/\/actions\/runs\/\d+\/jobs$/.test(path)) return jsonRes(200, { jobs: [] });
  if (/\/actions\/runs$/.test(path)) return jsonRes(200, { workflow_runs: [] });
  if (path === "repos/acme/engine/actions/workflows/release.yml/runs")
    return jsonRes(200, { workflow_runs: [{ ...run(200, "acme/engine", "v1.0.0", ".github/workflows/release.yml"), event: "push", head_sha: "c".repeat(40) }] });
  if (path.startsWith("repos/") && path.split("/").length === 3) return jsonRes(200, { ok: true });
  return jsonRes(404, { message: "Not Found" });
}) as typeof fetch;

const errLines: string[] = [];
const origErr = console.error;
console.error = (...a: unknown[]) => {
  errLines.push(a.map(String).join(" "));
  origErr(...a);
};

if (scenario === "oldstate") {
  const old = {
    sinceMs: Date.parse(now) - 30 * 3600_000,
    gql: [1, 2, 3].map((number) => pr("acme/engine", number, now)),
    runs: [], jobsByRun: {}, workflows: {},
    stats: { medians: { checks: 0, queue: 0, verify: 0, deploy: 0 }, p90: { checks: 0, queue: 0, verify: 0, deploy: 0 } },
    fetchedAt: now,
  };
  const oldLocal = { collectedAt: new Date().toISOString(), sessions: [], branchesBySession: {}, prsBySession: {}, localEvents: [], branches: {}, train: null, owner: null, demo: null };
  writeFileSync(process.env.INFLIGHT_STATE, JSON.stringify({ github: old, local: oldLocal }));
}

const gh = await import("../../../collector/github.ts");
if (scenario === "all") {
  // Three owners through the REST layer, then a 401 that renews once.
  for (const repo of ["acme/a", "Example-Labs/b", "Sample-Tools/c"]) await gh.getJson(`repos/${repo}`);
  check(mints["sample-tools"] === 2, `401 renews once: sample-tools minted ${mints["sample-tools"]} tokens`);
  for (const o of ["acme", "Example-Labs", "Sample-Tools"]) await gh.searchPrs(o, `is:pr is:open ${o === "acme" ? "user" : "org"}:${o}`);
  check(jwts.length > 0 && jwts.every((j) => j.startsWith("eyJ")), `JWT verified with the public key and claims right (${jwts.length} App calls)`);
  const flaky = await gh.getJson<{ ok: boolean }>("repos/acme/flaky");
  check(flaky.ok && flakyCalls === 2, `a single GitHub 502 is retried, not reported (${flakyCalls} calls)`);
  const big = await gh.listJobs("acme/a", 77);
  check(big.length === 1 && big[0].name === "big", "a jobs list GitHub fails at 100 a page is read at 50");
}
if (scenario === "missing") {
  const r = await Promise.allSettled([gh.getJson("repos/acme/a"), gh.getJson("repos/Example-Labs/b"), gh.getJson("repos/Sample-Tools/c")]);
  check(r[0].status === "fulfilled" && r[2].status === "fulfilled" && r[1].status === "rejected" && /no installation for Example-Labs/i.test(String((r[1] as PromiseRejectedResult).reason)), "missing installation rejects that owner only");
}

const { livePlugin } = await import("../../../collector/live-plugin.ts");
async function boot(secret: string | undefined) {
  if (secret) process.env.INFLIGHT_UPLOAD_SECRET = secret;
  else delete process.env.INFLIGHT_UPLOAD_SECRET;
  const plugin = livePlugin();
  let mw: ((req: unknown, res: unknown, next: () => void) => void) | null = null;
  const http = createServer((req, res) => mw!(req, res, () => { res.statusCode = 404; res.end(); }));
  (plugin.configureServer as (s: unknown) => void)({ middlewares: { use: (f: typeof mw) => (mw = f) }, httpServer: http });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", () => r()));
  const port = (http.address() as { port: number }).port;
  return { base: `http://127.0.0.1:${port}`, http, mw: mw! };
}

const local = (images: unknown) => JSON.stringify({ collectedAt: now, sessions: [], branchesBySession: {}, prsBySession: {}, localEvents: [], branches: {}, train: null, owner: null, demo: null, images });
const images = { versions: [{ digest: "sha256:" + "d".repeat(64), tags: ["v1.0.0"], createdAt: now }], sizes: { ["sha256:" + "d".repeat(64)]: 12345 }, readAt: now, error: null };

if (scenario === "oldstate") {
  const a = await boot("s3cret-upload");
  const r = await realFetch(`${a.base}/snapshot.json`);
  const snap = (await r.json()) as Snapshot;
  check(r.status === 200 && snap.prs.length > 2 && snap.sources.githubError === null, `old saved state loads and assembles before any refresh (${snap.prs.length} PRs, status ${r.status})`);
  a.http.close();
} else {
  const a = await boot("s3cret-upload");
  const snapRes = await realFetch(`${a.base}/snapshot.json`);
  const body = await snapRes.text();
  writeFileSync(`${OUT}/snapshot.json`, body);
  const snap = JSON.parse(body);
  const repos = snap.prs.map((p: { repo: string }) => p.repo).sort();
  console.log(`snapshot: ${snap.prs.length} PRs ${repos.join(", ")}; githubError=${snap.sources.githubError}`);
  if (scenario === "all") {
    check(repos.includes("acme/engine") && repos.includes("Example-Labs/web"), "both watched owners' PRs on the board, partial owner's data kept");
    check(/example-labs: GraphQL FORBIDDEN at search\.nodes\.1\.statusCheckRollup/.test(snap.sources.githubError ?? ""), "partial GraphQL error recorded for its owner");
    check(errLines.some((l) => l.includes("type=FORBIDDEN") && l.includes("owner=Example-Labs") && !l.includes("query")), "one stderr line per GraphQL error with type, path, owner");
  } else {
    check(repos.includes("acme/engine") && !repos.some((r: string) => r.startsWith("Example-Labs")), "missing owner leaves the other owner's PRs");
    check(/example-labs: the GitHub App has no installation for example-labs/.test(snap.sources.githubError ?? ""), `missing owner is a read error: ${snap.sources.githubError}`);
  }
  const bad = seen.filter((s) => s.owner !== s.tokenOwner && !(s.tokenOwner === null && s.owner === "sample-tools"));
  check(seen.length > 0 && bad.length === 0, `every request used its owner's token (${seen.length} calls${bad.length ? `; wrong: ${JSON.stringify(bad.slice(0, 3))}` : ""})`);
  check(seen.filter((s) => s.path.startsWith("graphql")).every((s) => s.owner === s.tokenOwner), "each GraphQL request is one owner, with that owner's token");

  const post = (h: Record<string, string>, b = local(images)) => realFetch(`${a.base}/api/local`, { method: "POST", headers: { "content-type": "application/json", ...h }, body: b });
  check((await post({ authorization: "Bearer s3cret-upload" })).status === 200, "upload with the right bearer: 200");
  check((await post({ authorization: "Bearer wrong" })).status === 403, "upload with a wrong bearer: 403");
  check((await post({})).status === 403, "upload without a bearer: 403");
  const gz = await realFetch(`${a.base}/api/local`, { method: "POST", headers: { "content-type": "application/json", "content-encoding": "gzip", authorization: "Bearer s3cret-upload" }, body: gzipSync(local(images)) });
  check(gz.status === 200, `a gzip upload is read: ${gz.status}`);
  const cloudPost = (auth: string | null, repo = "acme/engine") => realFetch(`http://127.0.0.1:${process.env.INFLIGHT_CLOUD_PORT}/api/cloud-agent`, {
    method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) },
    body: JSON.stringify({ event: "prompt", session: "cs-9", repo, branch: "feature" }),
  }).then((r) => r.status);
  check((await cloudPost(null)) === 401 && (await cloudPost("Bearer wrong")) === 401 && (await cloudPost("Bearer s3cret-upload")) === 401, "a cloud event without the cloud secret is refused, the upload secret included");
  check((await cloudPost("Bearer cl0ud-key", "stranger/x")) === 422, "a cloud event for an unwatched owner is refused");
  check((await cloudPost("Bearer cl0ud-key")) === 202, "a cloud event with the cloud secret is taken");
  const sc = (await (await realFetch(`${a.base}/snapshot.json`)).json()) as Snapshot;
  check(sc.sessions.some((x) => x.id === "cloud:cs-9" && x.state === "running"), "the cloud session is on the board");
  check((await realFetch(`http://127.0.0.1:${process.env.INFLIGHT_CLOUD_PORT}/snapshot.json`)).status === 404, "the cloud port serves nothing else");
  const s2 = (await (await realFetch(`${a.base}/snapshot.json`)).json()) as Snapshot;
  const build = s2.registry.builds["c".repeat(40)]?.[0];
  check(build?.digest === images.versions[0].digest && build?.sizeBytes === 12345, `uploaded images join the release: ${JSON.stringify(build && { digest: build.digest.slice(0, 15), size: build.sizeBytes })}`);
  await post({ authorization: "Bearer s3cret-upload" }, local(null));
  const s3 = (await (await realFetch(`${a.base}/snapshot.json`)).json()) as Snapshot;
  check(s3.registry.builds["c".repeat(40)]?.[0]?.sizeBytes === 12345, "an upload without images keeps the last image read");

  const r1 = await realFetch(`${a.base}/api/refresh`, { method: "POST" });
  const r2 = await realFetch(`${a.base}/api/refresh`, { method: "POST" });
  check(r1.status === 200 && r2.status === 429 && Number(r2.headers.get("retry-after")) > 0 && Number(r2.headers.get("retry-after")) <= 30, `refresh 200 then 429 retry-after=${r2.headers.get("retry-after")}`);
  a.http.close();

  const refusal = await boot(undefined).then((x) => (x.http.close(), "started"), (e: Error) => e.message);
  check(/INFLIGHT_UPLOAD_SECRET/.test(refusal), `App mode without the upload secret refuses to start: ${refusal}`);
  // The this-Mac checks below are single-token mode.
  delete process.env.INFLIGHT_APP_ID;
  delete process.env.INFLIGHT_APP_KEY_FILE;
  const b = await boot(undefined);
  const nb = await realFetch(`${b.base}/api/local`, { method: "POST", headers: { "content-type": "application/json" }, body: local(images) });
  check(nb.status === 200, "without the secret, an upload from this Mac (127.0.0.1) still gets 200");
  const fake = { statusCode: 0, setHeader() {}, end() {} };
  b.mw({ url: "/api/local", method: "POST", headers: {}, socket: { remoteAddress: "203.0.113.5" }, on() {} }, fake, () => {});
  await new Promise((r) => setTimeout(r, 50));
  check(fake.statusCode === 403, `without the secret, an upload from another address gets 403 (${fake.statusCode})`);
  b.http.close();
  // Wait for the last state save of the second instance before grepping.
  await new Promise((r) => setTimeout(r, 500));
}
writeFileSync(`${OUT}/stderr.log`, errLines.join("\n"));
console.log(`mints ${JSON.stringify(mints)}; ${failures} failures`);
process.exit(failures ? 1 : 0);
