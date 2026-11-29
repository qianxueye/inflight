// Groups the live snapshot with the working-tree derive code; prints section sizes and the opening time range.
import { readFileSync } from "node:fs";
const root = process.argv[2];
const { buildRows, groupRows, fitWindow, summarize } = await import(`${root}/src/lib/derive.ts`);
const snap = JSON.parse(readFileSync(process.argv[3], "utf8"));
const now = Date.parse(snap.generatedAt);
const rows = buildRows(snap, now);
for (const g of groupRows(rows, now, "stage", "merge")) console.log(String(g.rows.length).padStart(3), g.title ?? g.key, g.history ? "(history)" : "");
const fit = fitWindow(rows, now);
console.log("fit hours", ((fit.to - fit.from) / 3600_000).toFixed(1), "past", ((now - fit.from) / 3600_000).toFixed(1));
const s = summarize(rows); console.log("needYou", JSON.stringify({ ...s.needYou, prs: undefined }), "other", JSON.stringify({ ...s.otherNeedYou, prs: undefined }));
const { sectionOf } = await import(`${root}/src/lib/derive.ts`).catch(() => ({}));
const act = rows.filter((r: any) => r.pr.spans.length && !["landed", "quiet"].includes(sectionOf ? sectionOf(r) : ""));
act.sort((a: any, b: any) => Math.min(...a.pr.spans.map((s: any) => Date.parse(s.start))) - Math.min(...b.pr.spans.map((s: any) => Date.parse(s.start))));
for (const r of act.slice(0, 8)) console.log("early", r.pr.repo.split("/")[1], r.pr.number, sectionOf?.(r), ((now - Math.min(...r.pr.spans.map((s: any) => Date.parse(s.start)))) / 3600_000).toFixed(1) + "h", r.pr.spans.map((s: any) => s.kind).join(","));
