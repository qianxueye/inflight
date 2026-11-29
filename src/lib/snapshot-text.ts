import type { Marker, Pr, Session, Snapshot, Span, TextRef } from "../model.ts";
import { trainReason } from "./derive.ts";
import { say, t } from "./i18n.ts";

/** A coded text in the reader's language; a `reason` parameter is the merge train's and is worded too. */
function word(ref: TextRef | undefined, fallback: string): string {
  const reason = ref?.params?.reason;
  return say(typeof reason === "string" ? { ...ref!, params: { ...ref!.params, reason: trainReason(reason) } } : ref, fallback);
}

const marker = (m: Marker): Marker => (m.text ? { ...m, label: word(m.text, m.label) } : m);

function span(s: Span): Span {
  const said = s.text ? word(s.text, "") : "";
  if (!said) return s;
  return { ...s, label: s.attempt && s.attempt > 1 ? t("snap.attempt", { label: said, n: s.attempt }) : said };
}

function pr(p: Pr): Pr {
  return {
    ...p,
    title: word(p.titleText, p.title),
    markers: p.markers.map(marker),
    spans: p.spans.map(span),
    release: p.release?.state === "unknown" ? { ...p.release, why: word(p.release.whyText, p.release.why) } : p.release,
    demo: p.demo?.state === "unknown" ? { ...p.demo, why: word(p.demo.whyText, p.demo.why) } : p.demo,
  };
}

const session = (s: Session): Session => ({ ...s, title: word(s.titleText, s.title), folder: word(s.folderText, s.folder) });

/** The snapshot with every collector text in the reader's language; texts without a code stay as the collector wrote them. */
export function localize(snap: Snapshot): Snapshot {
  return {
    ...snap,
    prs: snap.prs.map(pr),
    sessions: snap.sessions.map(session),
    demo: snap.demo ? { ...snap.demo, error: snap.demo.error === null ? null : word(snap.demo.errorText, snap.demo.error) } : snap.demo,
  };
}
