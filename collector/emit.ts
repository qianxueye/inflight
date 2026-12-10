// Appends one event to the spool: node collector/emit.ts <event> <kind> <id> [--parent X --host X --model X --effort X --title X --pr N --branch X].
import { parseArgs } from "node:util";
import { appendEvent, EVENTS, KINDS, type SpoolEventName, type SpoolKind } from "./spool.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { parent: { type: "string" }, host: { type: "string" }, model: { type: "string" }, effort: { type: "string" }, title: { type: "string" }, pr: { type: "string" }, branch: { type: "string" } },
});
const [event, kind, id] = positionals;
if (!EVENTS.includes(event as SpoolEventName) || !KINDS.includes(kind as SpoolKind) || !id) {
  console.error(`usage: emit.ts <${EVENTS.join("|")}> <${KINDS.join("|")}> <id> [--parent --host --model --effort --title --pr --branch]`);
  process.exit(2);
}
appendEvent({
  event: event as SpoolEventName, kind: kind as SpoolKind, id,
  ...(values.parent && { parent: values.parent }), ...(values.host && { host: values.host }), ...(values.model && { model: values.model }),
  ...(values.effort && { effort: values.effort }), ...(values.title && { title: values.title.slice(0, 200) }), ...(values.branch && { branch: values.branch }),
  ...(values.pr && Number.isInteger(Number(values.pr)) && { pr: Number(values.pr) }),
});
