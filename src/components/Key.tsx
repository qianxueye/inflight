import { GitPullRequestIcon, Globe02Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { ReactNode } from "react";
import { STAGE_FILL, STAGE_INK } from "../lib/stage.ts";
import type { KeyMark } from "../lib/key.ts";
import { meaning } from "../lib/key.ts";
import "./Key.css";

/** The mark itself, drawn small in the same style it has on the timeline. */
function Swatch({ mark }: { mark: KeyMark }): ReactNode {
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
    return <span className="ksw-proj" style={{ color: mark.overdue ? "var(--attention)" : STAGE_INK[mark.stage] }} />;
  if (mark.kind === "marker" && mark.marker === "opened")
    return (
      <span className="ksw-marker marker-opened">
        <GitPullRequestIcon size={12} />
      </span>
    );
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
