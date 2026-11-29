import { Hint } from "./Text.tsx";
import { Tip } from "./Tips.tsx";
import type { SummaryPr } from "../lib/derive.ts";
import type { Freshness } from "../lib/freshness.ts";
import { BUCKET_FILL, BUCKET_LABEL, BUCKET_SHORT, PLAIN_BUCKET_LABEL, PLAIN_BUCKET_SHORT, type TimeSplit } from "../lib/time-split.ts";
import { formatClock, formatDuration } from "../lib/time.ts";
import type { Accuracy, AccuracyScore, OwnerDecisions, WheelhouseState } from "../model.ts";
import { BOARD_PIPELINE } from "../lib/pipeline.ts";

const pct = (share: number) => `${Math.round(share * 100)}%`;

/** Where the last day's PR time went, as one thin bar and its biggest share. */
export function TimeSplitChip({ split, train }: { split: TimeSplit; train: boolean }) {
  const top = split.parts[0];
  const label = train ? BUCKET_LABEL : PLAIN_BUCKET_LABEL;
  const short = train ? BUCKET_SHORT : PLAIN_BUCKET_SHORT;
  if (!top) return null;
  return (
    <Hint
      className="tb-block tb-split"
      content={
        <Tip
          title="过去 24 小时 PR 的时间花在哪里"
          state={`PR 时间共 ${formatDuration(split.totalMs)}`}
          list={split.parts.map((p) => (
            <div key={p.bucket} className="split-row">
              <span className="split-swatch" style={{ background: BUCKET_FILL[p.bucket] }} />
              <span className="split-name">{label[p.bucket]}</span>
              <span className="num split-val">{formatDuration(p.ms)}</span>
              <span className="num split-pct">{pct(p.share)}</span>
            </div>
          ))}
          hint="按每个 PR 累加，并行的 PR 时间会叠加。"
        />
      }
    >
      <span className="split-bar" aria-hidden>
        {split.parts.map((p) => (
          <span key={p.bucket} style={{ flexGrow: p.share, background: BUCKET_FILL[p.bucket] }} />
        ))}
      </span>
      <span className="tb-sub">
        <span className="num tb-strong">{pct(top.share)}</span> {short[top.bucket]}
      </span>
    </Hint>
  );
}

const bias = (s: AccuracyScore) => {
  const b = Math.round(s.biasSec / 60);
  if (b === 0) return "总体准时";
  return b > 0 ? `总体比显示的晚 ${formatDuration(s.biasSec * 1000)}` : `总体比显示的早 ${formatDuration(-s.biasSec * 1000)}`;
};

function ScoreBlock({ title, score }: { title: string; score: AccuracyScore }) {
  const facts: Array<[string, string]> = [
    ["典型偏差", formatDuration(score.medianAbsSec * 1000)],
    ["九成以内", formatDuration(score.p90AbsSec * 1000)],
    ["偏向", bias(score)],
    ["已评分", `${score.prs} 个 PR 的 ${score.estimates} 次估计`],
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
          title="过去 24 小时估计的准确度"
          list={[
            accuracy.live && <ScoreBlock key="live" title={BOARD_PIPELINE.deployAfterMerge ? "上线时间" : "合并时间"} score={accuracy.live} />,
            accuracy.checks && <ScoreBlock key="checks" title="检查完成时间" score={accuracy.checks} />,
          ].filter(Boolean)}
          hint={
            head
              ? "看板每两分钟记下当时显示的估计，再与实际的部署或检查通过时间比对。被移出队列和失败的运行不计入。"
              : "还没有评分：看板会记下估计，等结果出来（检查通过或上线）后再评分。"
          }
        />
      }
    >
      <span className="tb-sub num">{head ? `±${formatDuration(head.medianAbsSec * 1000)}` : "未评分"}</span>
    </Hint>
  );
}

/** "as of 04:13" while every source is current; otherwise what is behind, in the warning colour. */
export function FreshnessStamp({ fresh, now }: { fresh: Freshness; now: number }) {
  const problem = fresh.problems[0];
  return (
    <Hint
      className={`tb-stamp num${problem ? " tb-behind" : ""}`}
      content={<Tip title={problem ? "部分数据落后" : "数据都是最新的"} list={fresh.problems.map((p) => <div key={p}>{p}</div>)} facts={fresh.sources} />}
    >
      {problem ?? `更新于 ${formatClock(now)}`}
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
      <span className="tip-dim">{owner!.confirm.includes(d) ? "待确认" : d.item}</span>
    </div>
  ));
  return (
    <Hint
      className={`tb-block tb-needs${n ? "" : " calm"}`}
      content={
        <Tip
          wide
          title={n === null ? "待你决定：未能读取" : n ? `${n} 个问题待你决定` : "没有待你决定的问题"}
          lead={owner?.error ?? "决策台账中的待处理问题和待确认事项。"}
          list={lines.length ? lines : undefined}
          facts={owner && !owner.error ? [["待确认", String(owner.confirm.length)], ["你的后续步骤", String(owner.later)]] : undefined}
        />
      }
    >
      <span className="tb-n num">{n ?? "?"}</span>
      <span className="tb-label">待你决定</span>
      {owner && owner.confirm.length > 0 && <span className="tb-sub">{owner.confirm.length} 项待确认</span>}
    </Hint>
  );
}

const DOCKET_STATUS: Record<string, string> = { todo: "待开始", in_progress: "进行中", done: "已完成", dropped: "已放弃" };

/** Wheelhouse on this Mac: open dockets, what needs you there and unread messages; the chip opens its web app. */
export function WheelhouseChip({ wheelhouse: w }: { wheelhouse: WheelhouseState | null }) {
  if (!w) return null;
  const needs = w.error ? 0 : w.attention.length + w.unread;
  const lines = w.dockets.map((d) => (
    <div key={d.id} className="tip-decision">
      <span className="num tip-dim">{d.id}</span>
      <span className="truncate">{d.title || d.agent?.pane || "无标题"}</span>
      <span className="tip-dim">{DOCKET_STATUS[d.status] ?? d.status}</span>
    </div>
  ));
  const chip = (
    <>
      <span className="tb-n num">{w.error ? "?" : w.dockets.length}</span>
      <span className="tb-label">Wheelhouse 工单</span>
      {needs > 0 && <span className="tb-sub">{[w.attention.length && `${w.attention.length} 项待你处理`, w.unread && `${w.unread} 条未读`].filter(Boolean).join(" · ")}</span>}
    </>
  );
  return (
    <Hint
      className={`tb-block tb-needs${needs ? "" : " calm"}`}
      content={
        <Tip
          wide
          title={w.error ? "Wheelhouse：未能读取" : `${w.dockets.length} 个未关闭的工单`}
          lead={w.error ?? (w.attention.length ? w.attention.join("；") : "点击打开 Wheelhouse。")}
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
      {prs.length > LIST_MAX && <div className="tip-more">还有 {prs.length - LIST_MAX} 个</div>}
    </>
  );
}
