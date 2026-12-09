import { Hint } from "./Text.tsx";
import { Tip } from "./Tips.tsx";
import type { SummaryPr } from "../lib/derive.ts";
import type { Freshness } from "../lib/freshness.ts";
import { type PlainKey, t } from "../lib/i18n.ts";
import { BUCKET_FILL, bucketLabel, bucketShort, type TimeSplit } from "../lib/time-split.ts";
import { formatClock, formatDuration } from "../lib/time.ts";
import type { Accuracy, AccuracyScore, OwnerDecisions, RegisteredWork, WheelhouseState } from "../model.ts";
import { openWork, workStatusKey } from "../lib/registered-work.ts";
import { BOARD_PIPELINE } from "../lib/pipeline.ts";

const pct = (share: number) => `${Math.round(share * 100)}%`;

/** Where the last day's PR time went, as one thin bar and its biggest share. */
export function TimeSplitChip({ split, train }: { split: TimeSplit; train: boolean }) {
  const top = split.parts[0];
  if (!top) return null;
  return (
    <Hint
      className="tb-block tb-split"
      content={
        <Tip
          title={t("stats.splitTitle")}
          state={t("stats.splitTotal", { d: formatDuration(split.totalMs) })}
          list={split.parts.map((p) => (
            <div key={p.bucket} className="split-row">
              <span className="split-swatch" style={{ background: BUCKET_FILL[p.bucket] }} />
              <span className="split-name">{bucketLabel(p.bucket, train)}</span>
              <span className="num split-val">{formatDuration(p.ms)}</span>
              <span className="num split-pct">{pct(p.share)}</span>
            </div>
          ))}
          hint={t("stats.splitHint")}
        />
      }
    >
      <span className="split-bar" aria-hidden>
        {split.parts.map((p) => (
          <span key={p.bucket} style={{ flexGrow: p.share, background: BUCKET_FILL[p.bucket] }} />
        ))}
      </span>
      <span className="tb-sub">
        <span className="num tb-strong">{pct(top.share)}</span> {bucketShort(top.bucket, train)}
      </span>
    </Hint>
  );
}

const bias = (s: AccuracyScore) => {
  const b = Math.round(s.biasSec / 60);
  if (b === 0) return t("stats.onTime");
  return b > 0 ? t("stats.later", { d: formatDuration(s.biasSec * 1000) }) : t("stats.earlier", { d: formatDuration(-s.biasSec * 1000) });
};

function ScoreBlock({ title, score }: { title: string; score: AccuracyScore }) {
  const facts: Array<[string, string]> = [
    [t("stats.typicalMiss"), formatDuration(score.medianAbsSec * 1000)],
    [t("stats.nineInTen"), t("stats.within", { d: formatDuration(score.p90AbsSec * 1000) })],
    [t("stats.lean"), bias(score)],
    [t("stats.scored"), t("stats.scoredCount", { estimates: score.estimates, prs: score.prs })],
  ];
  return (
    <div className="acc-block">
      <div className="tip-section-title">{title}</div>
      <dl className="tip-facts">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className="num">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** How close the board's own estimates came over the last day, scored against what actually happened. */
export function AccuracyChip({ accuracy }: { accuracy: Accuracy }) {
  const head = accuracy.live ?? accuracy.checks;
  return (
    <Hint
      className="tb-accuracy"
      content={
        <Tip
          title={t("stats.accuracyTitle")}
          list={[
            accuracy.live && <ScoreBlock key="live" title={t(BOARD_PIPELINE.deployAfterMerge ? "stats.liveIn" : "stats.mergedIn")} score={accuracy.live} />,
            accuracy.checks && <ScoreBlock key="checks" title={t("stats.checksIn")} score={accuracy.checks} />,
          ].filter(Boolean)}
          hint={
            head ? t("stats.accuracyHint") : t("stats.unscoredHint")
          }
        />
      }
    >
      <span className="tb-sub num">{head ? `±${formatDuration(head.medianAbsSec * 1000)}` : t("stats.unscored")}</span>
    </Hint>
  );
}

/** "as of 04:13" while every source is current; otherwise what is behind, in the warning colour. */
export function FreshnessStamp({ fresh, now }: { fresh: Freshness; now: number }) {
  const problem = fresh.problems[0];
  return (
    <Hint
      className={`tb-stamp num${problem ? " tb-behind" : ""}`}
      content={<Tip title={t(problem ? "stats.behind" : "stats.current")} list={fresh.problems.map((p) => <div key={p}>{p}</div>)} facts={fresh.sources} />}
    >
      {problem ?? t("stats.asOf", { at: formatClock(now) })}
    </Hint>
  );
}

/** The Owner's open questions from the decision ledger; unknown when the ledger could not be read. */
export function OwnerChip({ owner }: { owner: OwnerDecisions | null }) {
  const n = owner && !owner.error ? owner.open.length : null;
  const lines = [...(owner?.open ?? []), ...(owner?.confirm ?? [])].map((d) => (
    <div key={d.id} className="tip-decision">
      <span className="num tip-dim">{d.id}</span>
      <span className="truncate">{d.question}</span>
      <span className="tip-dim">{owner!.confirm.includes(d) ? t("stats.toConfirm") : d.item}</span>
    </div>
  ));
  return (
    <Hint
      className={`tb-block tb-needs${n ? "" : " calm"}`}
      content={
        <Tip
          wide
          title={n === null ? t("stats.decisionsUnread") : n ? t("stats.decisions", { n }) : t("stats.noDecisions")}
          lead={owner?.error ?? t("stats.decisionsLead")}
          list={lines.length ? lines : undefined}
          facts={owner && !owner.error ? [[t("stats.toConfirm"), String(owner.confirm.length)], [t("stats.yourNextSteps"), String(owner.later)]] : undefined}
        />
      }
    >
      <span className="tb-n num">{n ?? "?"}</span>
      <span className="tb-label">{t("stats.forYou")}</span>
      {owner && owner.confirm.length > 0 && <span className="tb-sub">{t("stats.confirmCount", { n: owner.confirm.length })}</span>}
    </Hint>
  );
}

/** Work dispatchers reported at creation: what is open or flagged, with who sent it and how it stands. */
export function WorkChip({ work }: { work: RegisteredWork[] | null }) {
  const open = openWork(work);
  const flagged = open.filter((w) => w.flag).length;
  const lines = [...open, ...(work ?? []).filter((w) => !open.includes(w)).slice(-5)].map((w) => (
    <div key={`${w.kind}:${w.id}`} className="tip-decision">
      <span className="tip-dim">{t(`work.kind.${w.kind}`)}</span>
      <span className="truncate">{w.title ?? w.id}</span>
      <span className={w.flag || w.outcome === "refused" ? "tone-danger" : "tip-dim"}>{t(workStatusKey(w))}</span>
      {w.parent && <span className="tip-dim truncate">{t("work.by", { parent: w.parent })}</span>}
      {w.startedAt && <span className="num tip-dim">{t("work.since", { at: formatClock(Date.parse(w.startedAt)) })}</span>}
    </div>
  ));
  return (
    <Hint
      className={`tb-block tb-needs${flagged ? "" : " calm"}`}
      content={<Tip wide title={work === null ? t("stats.workUnread") : open.length ? t("stats.workTitle", { n: open.length }) : t("stats.noWork")} lead={t("stats.workLead")} list={lines.length ? lines : undefined} />}
    >
      <span className="tb-n num">{work === null ? "?" : open.length}</span>
      <span className="tb-label">{t("stats.work")}</span>
      {flagged > 0 && <span className="tb-sub">{t("stats.workFlagged", { n: flagged })}</span>}
    </Hint>
  );
}

const DOCKET_STATUS: Record<string, PlainKey> = { todo: "stats.docket.todo", in_progress: "stats.docket.inProgress", done: "stats.docket.done", dropped: "stats.docket.dropped" };

/** Wheelhouse on this Mac: open dockets, what needs you there and unread messages; the chip opens its web app. */
export function WheelhouseChip({ wheelhouse: w }: { wheelhouse: WheelhouseState | null }) {
  if (!w) return null;
  const needs = w.error ? 0 : w.attention.length + w.unread;
  const lines = w.dockets.map((d) => (
    <div key={d.id} className="tip-decision">
      <span className="num tip-dim">{d.id}</span>
      <span className="truncate">{d.title || d.agent?.pane || t("snap.untitled")}</span>
      <span className="tip-dim">{DOCKET_STATUS[d.status] ? t(DOCKET_STATUS[d.status]) : d.status}</span>
    </div>
  ));
  const chip = (
    <>
      <span className="tb-n num">{w.error ? "?" : w.dockets.length}</span>
      <span className="tb-label">{t("stats.dockets")}</span>
      {needs > 0 && <span className="tb-sub">{[w.attention.length && t("stats.attention", { n: w.attention.length }), w.unread && t("stats.unread", { n: w.unread })].filter(Boolean).join(" · ")}</span>}
    </>
  );
  return (
    <Hint
      className={`tb-block tb-needs${needs ? "" : " calm"}`}
      content={
        <Tip
          wide
          title={w.error ? t("stats.wheelhouseUnread") : t("stats.openDockets", { n: w.dockets.length })}
          lead={w.error ?? (w.attention.length ? w.attention.join(t("join.facts")) : t("stats.openWheelhouse"))}
          list={lines.length ? lines : undefined}
        />
      }
    >
      {w.url ? (
        <a href={w.url} target="_blank" rel="noreferrer" className="tb-link">
          {chip}
        </a>
      ) : (
        chip
      )}
    </Hint>
  );
}

const LIST_MAX = 10;

/** A short list of PRs for a top-bar hover: number, title, and why it is listed. */
export function PrList({ prs }: { prs: SummaryPr[] }) {
  const rows = prs.slice(0, LIST_MAX).map((p) => (
    <div key={p.pr} className="tip-pr">
      <span className="num tip-dim">{p.ref}</span>
      <span className="truncate">{p.title}</span>
      <span className="tip-dim num">{p.why}</span>
    </div>
  ));
  return (
    <>
      {rows}
      {prs.length > LIST_MAX && <div className="tip-more">{t("stats.more", { n: prs.length - LIST_MAX })}</div>}
    </>
  );
}
