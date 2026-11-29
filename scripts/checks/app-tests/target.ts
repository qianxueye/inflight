import { networkInterfaces } from "node:os";
import { uploadRefusal } from "../../../collector/upload-target.ts";

delete process.env.INFLIGHT_TAILNET_SUFFIX;
if (uploadRefusal("http://board.example.ts.net:5173", "x", []) === null) {
  throw new Error("remote uploads must be refused without an allowed suffix");
}
process.env.INFLIGHT_TAILNET_SUFFIX = ".example.ts.net";
const own = Object.values(networkInterfaces()).flatMap((l) => (l ?? []).map((i) => i.address));
const cases: Array<[string, string | undefined, boolean]> = [
  ["http://192.0.2.10:5173", "x", false], ["http://192.0.2.10:5173", undefined, false],
  ["http://example.com", "x", false], ["http://example.com", undefined, false],
  ["http://board.example.ts.net:5173", "x", true], ["http://board.example.ts.net:5173", undefined, false],
  ["http://BOARD.Example.ts.net:5173", "x", true], ["http://evil.example.ts.net.example.com", "x", false], ["http://example.ts.net", "x", false],
  ["http://127.0.0.1:5173", undefined, true], ["http://localhost:5173", undefined, true], ["http://127.0.0.1:5173", "x", true],
];
let bad = 0;
for (const [url, secret, ok] of cases) { const r = uploadRefusal(url, secret, own); const pass = (r === null) === ok; if (!pass) bad++; console.log(`${pass ? "PASS" : "FAIL"} ${url} secret=${secret ? "set" : "unset"} -> ${r ?? "allowed"}`); }
process.exit(bad ? 1 : 0);
