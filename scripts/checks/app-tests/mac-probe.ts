// Mac mode against live GitHub: server read with the local gh token, uploader read of images, one snapshot.
import { writeFileSync } from "node:fs";
import { collectGithub, emptyCache } from "../../../collector/github-state.ts";
import { assemble } from "../../../collector/assemble.ts";
import { silentProgress } from "../../../collector/refresh-progress.ts";

const output = process.argv[2];
if (!output) throw new Error("usage: node scripts/checks/app-tests/mac-probe.ts <output.json>");
const { collectLocal } = await import("../../../collector/local-state.ts");
const cache = emptyCache();
const sinceMs = Date.now() - 30 * 3600_000;
const t0 = Date.now();
const gh = await collectGithub(sinceMs, cache, silentProgress());
console.log(`server read: ${gh.gql.length} PRs, ${gh.runs.length} runs, ${gh.releases.length} releases, readErrors=${JSON.stringify(gh.readErrors)}, releaseError=${gh.releaseError}, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
let local = await collectLocal(sinceMs, []);
for (let i = 0; i < 60 && !local.images; i++) { await new Promise((r) => setTimeout(r, 1000)); local = await collectLocal(sinceMs, []); }
console.log(`uploader images: ${local.images ? `${local.images.versions.length} versions, sizes ${JSON.stringify(Object.values(local.images.sizes))}, error=${local.images.error}` : "none"}`);
const posted = JSON.parse(JSON.stringify(local));
const snap = assemble(gh, posted, null, null);
const builds = Object.values(snap.registry.builds).flat() as Array<{ tag: string; digest: string; sizeBytes: number | null }>;
console.log(`snapshot: ${snap.prs.length} PRs, ${snap.sessions.length} sessions, ${builds.length} release builds with an image: ${builds.slice(-5).map((b) => `${b.tag} ${b.digest.slice(7, 19)} ${b.sizeBytes}`).join(", ")}; githubError=${snap.sources.githubError}`);
const body = JSON.stringify(snap);
writeFileSync(output, body);
console.log(`payload has token prefixes: ${/ghs_|ghp_|gho_|github_pat|eyJ/.test(JSON.stringify(posted)) || /ghs_|ghp_|gho_|github_pat|eyJ/.test(body)}`);
process.exit(0);
