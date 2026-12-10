import type { MarkerKind, Outcome, StageKind } from "../model.ts";
import { t } from "./i18n.ts";

/** `plain` marks belong to a repository without the merge train, releases or the Demo. */
export type KeyMark =
  | { kind: "stage"; stage: StageKind; outcome: Outcome; plain?: boolean }
  | { kind: "projection"; stage: StageKind; overdue: boolean }
  | { kind: "marker"; marker: MarkerKind; ok: boolean; plain?: boolean }
  | { kind: "activity" }
  | { kind: "local"; failed: boolean }
  | { kind: "deploy" };

const stageMeaning = (stage: StageKind, plain: boolean | undefined): string =>
  plain && stage !== "checks" && stage !== "local" ? t(`key.plainStage.${stage}`) : t(`key.stage.${stage}`);

const markerMeaning = (marker: MarkerKind, plain: boolean | undefined): string =>
  plain && (marker === "enqueued" || marker === "ejected" || marker === "merged" || marker === "deployed") ? t(`key.plainMarker.${marker}`) : t(`key.marker.${marker}`);

/** What a mark on the timeline means, in one sentence. */
export function meaning(mark: KeyMark): string {
  if (mark.kind === "stage") {
    if (mark.outcome === "failure") return t(mark.stage === "queue" ? "key.failedQueue" : "key.failedRun");
    if (mark.outcome === "cancelled") return t("key.cancelled");
    const said = stageMeaning(mark.stage, mark.plain);
    if (mark.outcome === "queued") return t("key.queued", { said });
    if (mark.outcome === "running") return t("key.running", { said });
    return said;
  }
  if (mark.kind === "projection") return t(mark.overdue ? "key.projectionOverdue" : "key.projection");
  if (mark.kind === "marker") {
    const said = markerMeaning(mark.marker, mark.plain);
    return mark.ok ? said : t("key.markerFailed", { said });
  }
  if (mark.kind === "activity") return t("key.activity");
  if (mark.kind === "local") return t(mark.failed ? "key.localFailed" : "key.local");
  return t("key.deploy");
}
