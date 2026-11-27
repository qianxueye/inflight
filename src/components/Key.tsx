import { Globe02Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { ReactNode } from "react";
import { STAGE_FILL, STAGE_INK } from "../lib/stage.ts";
import type { MarkerKind, Outcome, StageKind } from "../model.ts";
import "./Key.css";

export type KeyMark =
  | { kind: "stage"; stage: StageKind; outcome: Outcome }
  | { kind: "projection"; stage: StageKind; overdue: boolean }
  | { kind: "marker"; marker: MarkerKind; ok: boolean }
  | { kind: "activity" }
  | { kind: "local"; failed: boolean }
  | { kind: "deploy" };

const STAGE_MEANING: Record<StageKind, string> = {
  checks: "CI on the PR's latest push",
  ready: "Checks passed; the PR is waiting for someone to add it to the merge queue",
  queue: "A merge-queue run: this PR tested on top of master and the entries ahead of it",
  verify: "Master's build after the merge",
  deploy: "Deploying to production",
  local: "A local check on the agent's machine",
};

const MARKER_MEANING: Record<MarkerKind, string> = {
  opened: "PR opened",
  enqueued: "Added to the merge queue",
  ejected: "Removed from the merge queue without merging",
  merged: "Merged into master",
  deployed: "Live in production",
  commit: "A local commit and its hooks",
  push: "Pushed",
  gate: "A local CI check",
};

/** What a mark on the timeline means, in one sentence. */
export function meaning(mark: KeyMark): string {
  if (mark.kind === "stage") {
    if (mark.outcome === "failure") return `Red: this ${mark.stage === "queue" ? "merge-queue run" : "run"} failed`;
    if (mark.outcome === "cancelled") return "Outline only: GitHub cancelled this run because a newer push replaced it";
    if (mark.outcome === "running" || mark.outcome === "queued") return `${STAGE_MEANING[mark.stage]}, running now (the sheen moves while it runs)`;
    return STAGE_MEANING[mark.stage];
  }
  if (mark.kind === "projection")
    return mark.overdue
      ? "Red dashes: expected next, but this stage is already slower than 9 in 10 recent runs"
      : "Dashes: what is expected next, each stage in its own colour, ending where the PR should be live";
  if (mark.kind === "marker") return mark.ok ? MARKER_MEANING[mark.marker] : `${MARKER_MEANING[mark.marker]}, which failed`;
  if (mark.kind === "activity") return "The line under the bar: an agent working on this branch; bright while it works";
  if (mark.kind === "local") return mark.failed ? "Red under the bar: a local check that failed" : "Thick grey under the bar: a local check that ran over a minute";
  return "Globe on the time axis: a deploy to production";
}

/** The mark itself, drawn small in the same style it has on the timeline. */
export function Swatch({ mark }: { mark: KeyMark }): ReactNode {
  if (mark.kind === "stage") {
    const failed = mark.outcome === "failure";
    const cancelled = mark.outcome === "cancelled";
    return (
      <span
        className={`ksw-bar${failed ? " failed" : ""}${cancelled ? " cancelled" : ""}`}
        style={{ background: cancelled ? "transparent" : failed ? "var(--stage-failure)" : STAGE_FILL[mark.stage] }}
      />
    );
  }
  if (mark.kind === "projection")
    return <span className="ksw-proj" style={{ color: mark.overdue ? "var(--danger)" : STAGE_INK[mark.stage] }} />;
  if (mark.kind === "marker") return <span className={`ksw-marker marker-${mark.marker}${mark.ok ? "" : " failed"}`} />;
  if (mark.kind === "activity") return <span className="ksw-line" />;
  if (mark.kind === "local") return <span className={`ksw-local${mark.failed ? " failed" : ""}`} />;
  return (
    <span className="ksw-deploy">
      <Globe02Icon size={11} />
    </span>
  );
}

/** The first row of every timeline tooltip: the mark and what it means. */
export function KeyRow({ mark }: { mark: KeyMark }) {
  return (
    <div className="key-row">
      <span className="key-sw">
        <Swatch mark={mark} />
      </span>
      <span className="key-meaning">{meaning(mark)}</span>
    </div>
  );
}
