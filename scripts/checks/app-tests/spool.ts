// The event spool: parse, append, concurrent append, the join with scans, and both discrepancy flags.
import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { execFile, spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { appendEvent, joinWork, LOST_GRACE_MS, parseSpoolLine, prsByBranch, SpoolReader, type Scanned } from "../../../collector/spool.ts";

const emit = fileURLToPath(new URL("../../../collector/emit.ts", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "inflight-spool-"));
process.on("exit", () => rmSync(temp, { recursive: true, force: true }));
const file = join(temp, "events.jsonl");
const T0 = Date.parse("2026-12-04T10:00:00Z");
const at = (ms: number) => new Date(T0 + ms).toISOString();

// parse
strictEqual(parseSpoolLine("not json"), null);
strictEqual(parseSpoolLine(JSON.stringify({ at: at(0), event: "start", kind: "bogus", id: "x" })), null);
strictEqual(parseSpoolLine(JSON.stringify({ at: at(0), event: "start", kind: "codex" })), null, "an event without an id");
const ev = parseSpoolLine(JSON.stringify({ at: at(0), event: "start", kind: "codex", id: "codex:t1", title: "a\nb", pr: 4, secret: "x" }));
strictEqual(ev?.title, "a b");
strictEqual(ev?.pr, 4);
ok(!("secret" in (ev ?? {})), "unknown fields are dropped");
console.log("PASS spool lines are parsed and cleaned");

// append and read with an offset
appendEvent({ event: "start", kind: "codex", id: "codex:t1", model: "m", at: at(0) }, file);
const reader = new SpoolReader(file);
reader.read();
strictEqual(reader.tasks.size, 1);
appendFileSync(file, '{"at":"2026-12-04T10:00:05Z","event":"fin');
reader.read();
strictEqual(reader.tasks.get("codex\0codex:t1")?.endedAt, null, "a half-written line waits for its newline");
appendFileSync(file, 'ish","kind":"codex","id":"codex:t1"}\n');
reader.read();
strictEqual(reader.tasks.get("codex\0codex:t1")?.endedAt, "2026-12-04T10:00:05Z");
console.log("PASS the reader keeps an offset and holds a partial line");

// the PR a fold round's dispatch named, by branch: the newest start wins, and a task naming no PR names none
const folds = join(temp, "folds.jsonl");
appendEvent({ event: "start", kind: "codex", id: "codex:r1", branch: "fix/r", pr: 7, at: at(0) }, folds);
appendEvent({ event: "start", kind: "codex", id: "codex:r2", branch: "fix/r", pr: 8, at: at(60_000) }, folds);
appendEvent({ event: "finish", kind: "codex", id: "codex:r1", at: at(120_000) }, folds);
appendEvent({ event: "start", kind: "codex", id: "codex:n", branch: "fix/n", at: at(0) }, folds);
const foldReader = new SpoolReader(folds);
foldReader.read();
deepStrictEqual([...prsByBranch(foldReader.tasks.values())], [["fix/r", 8]]);
console.log("PASS a branch's PR is the one its newest dispatch named");

// concurrent writers: the CLI once, then six processes appending 200 long lines each to one file
const cli = spawnSync(process.execPath, [emit, "start", "subagent", "a1", "--title", "x"], { env: { ...process.env, INFLIGHT_SPOOL: join(temp, "cli.jsonl") }, encoding: "utf8" });
strictEqual(cli.status, 0, cli.stderr);
strictEqual(parseSpoolLine(readFileSync(join(temp, "cli.jsonl"), "utf8").trim())?.id, "a1");
const many = join(temp, "many.jsonl");
const spoolUrl = fileURLToPath(new URL("../../../collector/spool.ts", import.meta.url));
const code = `import { appendEvent } from "${spoolUrl}"; for (let i = 0; i < 200; i++) appendEvent({ event: "start", kind: "llm", id: process.argv[1] + "-" + i, title: "y".repeat(190) }, process.argv[2]);`;
await Promise.all(Array.from({ length: 6 }, (_, w) => new Promise<void>((done, fail) => {
  execFile(process.execPath, ["--input-type=module", "-e", code, `w${w}`, many], (err) => (err ? fail(err) : done()));
})));
const written = readFileSync(many, "utf8").trim().split("\n");
strictEqual(written.length, 1200);
ok(written.every((l) => parseSpoolLine(l)), "every concurrent line is whole");
console.log("PASS concurrent appends");

// the join and both flags
const mk = (id: string, kind: "codex" | "claude-session" | "subagent" | "workflow", startMs: number, endMs: number | null) => ({
  id, kind, parent: null, host: null, model: null, effort: null, title: null, pr: null, branch: null,
  startedAt: at(startMs), endedAt: endMs === null ? null : at(endMs), last: endMs === null ? "start" as const : "finish" as const, outcome: endMs === null ? "open" as const : "finished" as const, owner: null,
});
const now = T0 + LOST_GRACE_MS + 60_000;
const scans = new Map<string, Scanned>([
  ["codex:seen", { kind: "codex", start: at(1000) }],
  ["codex:old", { kind: "codex", start: at(-3_600_000) }],
  ["sess-new", { kind: "claude-session", start: at(2000) }],
]);
const rows = joinWork([mk("codex:seen", "codex", 0, null), mk("codex:gone", "codex", 0, null), mk("codex:done", "codex", 0, 5000), mk("sub1", "workflow", 0, null)], scans, now, T0);
const flag = (id: string) => rows.find((r) => r.id === id)?.flag;
strictEqual(flag("codex:seen"), null, "a start the scan sees is not lost");
strictEqual(flag("codex:gone"), "lost", "a start nothing confirms after the grace period");
strictEqual(flag("codex:done"), null, "a finished task is not lost");
strictEqual(flag("sub1"), null, "a kind no scan can see is never called lost");
strictEqual(flag("sess-new"), "unregistered", "a scanned session with no start event");
strictEqual(rows.find((r) => r.id === "codex:old"), undefined, "work from before emitters went live is not flagged");
strictEqual(joinWork([mk("codex:gone", "codex", 0, null)], new Map(), T0 + LOST_GRACE_MS - 1000, T0)[0].flag, null, "inside the grace period");
console.log("PASS join, unregistered and lost");
deepStrictEqual(joinWork([], scans, now, null), [], "no emitter yet: nothing is unregistered");

// stop events never read as failures: a retire is stopped, a refused launch is refused, a finish carries no exit status
const outcomes = join(temp, "outcomes.jsonl");
appendEvent({ event: "stop", kind: "codex", id: "codex:retired", at: at(0) }, outcomes);
appendEvent({ event: "stop", kind: "codex", id: "codex:refused", title: "t: launch refused: no slot", at: at(0) }, outcomes);
appendEvent({ event: "start", kind: "codex", id: "codex:ok", at: at(0) }, outcomes);
appendEvent({ event: "finish", kind: "codex", id: "codex:ok", at: at(1000) }, outcomes);
const seenOutcomes = new SpoolReader(outcomes);
seenOutcomes.read();
const byId = new Map([...seenOutcomes.tasks.values()].map((t) => [t.id, t]));
deepStrictEqual([byId.get("codex:retired")?.outcome, byId.get("codex:refused")?.outcome, byId.get("codex:ok")?.outcome], ["stopped", "refused", "finished"]);
deepStrictEqual(joinWork(seenOutcomes.tasks.values(), new Map(), now, T0).map((r) => r.flag), [null, null, null], "a stop with no start is not unregistered, and no stop is lost");
console.log("PASS stop outcomes");

// the board's words for registered work
const { setLocale, t } = await import("../../../src/lib/i18n.ts");
const { openWork, workStatusKey } = await import("../../../src/lib/registered-work.ts");
const entry = (flag: "lost" | "unregistered" | null, outcome: "open" | "finished" | "stopped" | "refused") => ({
  id: "x", kind: "codex" as const, title: null, parent: null, startedAt: null, endedAt: null, flag, outcome,
});
setLocale("zh-CN");
deepStrictEqual(
  [entry(null, "refused"), entry(null, "stopped"), entry(null, "open"), entry("lost", "open"), entry("unregistered", "open")].map((w) => t(workStatusKey(w))),
  ["启动被拒", "已停止", "进行中", "启动后再无踪迹", "启动时未登记"],
);
setLocale("en");
strictEqual(t(workStatusKey(entry(null, "refused"))), "launch refused");
deepStrictEqual(openWork([entry(null, "finished"), entry(null, "open"), entry("lost", "finished")]).length, 2, "finished work drops out unless flagged");
console.log("PASS board words for registered work");

// a subagent transcript is scanned as the subagent its start event names
const { scanIdentity } = await import("../../../collector/spool.ts");
deepStrictEqual(scanIdentity("claude-code", "S1/agent-a1b2"), { kind: "subagent", id: "a1b2" });
deepStrictEqual(scanIdentity("claude-code", "S1"), { kind: "claude-session", id: "S1" });
deepStrictEqual(scanIdentity("opencode", "S1"), null);
const sub = joinWork([mk("a1b2", "subagent", 0, null)], new Map([["a1b2", { kind: "subagent" as const, start: at(0) }]]), now, T0);
strictEqual(sub[0].flag, null, "a subagent its transcript shows is registered");
strictEqual(joinWork([mk("zz", "subagent", 0, null)], new Map(), now, T0)[0].flag, "lost", "a subagent start nothing shows after the grace period");
console.log("PASS subagent scans");
