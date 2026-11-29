import { Button } from "@heroui/react";
import { ArrowUpRight01Icon, Cancel01Icon, Github01Icon, Layers01Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { Row } from "../lib/derive.ts";
import { failedLanes } from "../lib/derive.ts";
import { STAGE_INK, usualKey } from "../lib/stage.ts";
import { formatClock, formatDuration, formatEta, ms } from "../lib/time.ts";
import { pipelineOf, prRef } from "../lib/pipeline.ts";
import type { Pr, PrKey, Snapshot, Span } from "../model.ts";
import { PrStateIcon, StatusIcon } from "./icons.tsx";
import { AgentCard, LocalCard } from "./PanelCards.tsx";
import { Hint, PrLink, Truncate } from "./Text.tsx";
import { TextTip } from "./Tips.tsx";
import "./DetailPanel.css";

interface Props {
  row: Row;
  snap: Snapshot;
  now: number;
  onClose: () => void;
  onOpenRun: (pr: PrKey, spanStart: string) => void;
}

/** A link to a PR named by its key: same-repository stack and shipping links. */
function KeyLink({ k, snap }: { k: PrKey; snap: Snapshot }) {
  const pr = snap.prs.find((p) => p.key === k);
  const [repo, n] = pr ? [pr.repo, pr.number] : [k.slice(0, k.lastIndexOf("#")), Number(k.slice(k.lastIndexOf("#") + 1))];
  return <PrLink repo={repo} n={n} />;
}

function StageBar({ span, pr, snap, now, longest }: { span: Span; pr: Pr; snap: Snapshot; now: number; longest: number }) {
  const key = usualKey(span.kind, pipelineOf(pr.repo));
  const took = (span.end ? ms(span.end) : now) - ms(span.start);
  const usual = key ? snap.medians[key] * 1000 : null;
  const color = span.outcome === "failure" ? "var(--danger)" : STAGE_INK[span.kind];
  return (
    <span className="stage-bar">
      <span className="stage-fill" style={{ width: `${Math.max(2, (took / longest) * 100)}%`, background: color }} />
      {usual && (
        <Hint content={<TextTip text={`刻度线是通常用时：${formatDuration(usual)}`} />} className="stage-usual" style={{ left: `${Math.min(100, (usual / longest) * 100)}%` }} />
      )}
    </span>
  );
}

function versusUsual(span: Span, pr: Pr, snap: Snapshot, now: number): string | null {
  const key = usualKey(span.kind, pipelineOf(pr.repo));
  if (!key || span.outcome === "cancelled" || span.outcome === "failure") return null;
  const diff = (span.end ? ms(span.end) : now) - ms(span.start) - snap.medians[key] * 1000;
  if (Math.abs(diff) < 60_000) return "与平常相同";
  return diff > 0 ? `比平常慢 ${formatDuration(diff)}` : `比平常快 ${formatDuration(-diff)}`;
}

export function DetailPanel({ row, snap, now, onClose, onOpenRun }: Props) {
  const { pr, sessions, status, forecast, stack } = row;
  const path = pr.spans.filter((s) => s.kind !== "local");
  const longest = Math.max(...path.map((s) => (s.end ? ms(s.end) : now) - ms(s.start)), 1);
  const local = pr.markers.filter((m) => m.kind === "commit" || m.kind === "gate");
  const commits = local.filter((m) => m.kind === "commit").length;
  const hookTime = local.filter((m) => m.kind === "commit").reduce((a, m) => a + (m.durationMs ?? 0), 0);
  return (
    <aside className="panel" aria-label={pr.branchOnly ? `分支 ${pr.branch}` : `PR ${prRef(pr.repo, pr.number)}`}>
      {/* The header is the panel's own child, so it sticks for the whole scroll, not just while its box is in view. */}
      <header className="panel-head">
        <div className="panel-meta">
          <PrStateIcon pr={pr} />
          {!pr.branchOnly && <PrLink repo={pr.repo} n={pr.number} className="panel-number" />}
          <Truncate text={pr.branch} className="panel-branch" />
          <Button size="sm" variant="ghost" isIconOnly aria-label="关闭" onPress={onClose}>
            <Cancel01Icon size={16} />
          </Button>
        </div>
        <h2>{pr.title}</h2>
        <div className={`callout tone-${status.tone}`}>
          <StatusIcon kind={status.kind} />
          <span className="callout-text">
            <span className="callout-main">
              {/* "Ready · ready for 46m" says one thing twice: when the fact already starts with the state, it is the line. */}
              {status.fact?.toLowerCase().startsWith(status.text.toLowerCase()) ? (
                status.fact.charAt(0).toUpperCase() + status.fact.slice(1)
              ) : (
                <>
                  {status.text}
                  {status.fact && <span className="callout-fact"> · {status.fact}</span>}
                </>
              )}
            </span>
            {status.next && !status.fact?.includes(status.next) && <span className="callout-next">下一步：{status.next}</span>}
          </span>
        </div>
        {!pr.branchOnly && (
        <div className="panel-links">
          <a href={pr.url} target="_blank" rel="noreferrer">
            <Github01Icon size={15} /> GitHub <ArrowUpRight01Icon size={12} />
          </a>
          <span className="diffstat num">
            <span className="tone-live">+{pr.additions}</span> <span className="tone-danger">-{pr.deletions}</span> · {pr.changedFiles} 个文件
          </span>
        </div>
        )}
      </header>

      {(sessions.length > 0 || pr.local) && (
        <section>
          {sessions.map((s) => (
            <AgentCard key={s.id} session={s} branch={pr.branchKey} now={now} />
          ))}
          {pr.local && <LocalCard local={pr.local} />}
        </section>
      )}

      <section>
        <h3>进度</h3>
        <ol className="path">
          {[...forecast.segments].reverse().map((f) => (
            <li key={`f-${f.kind}`} className="forecast">
              <div className="path-item">
                <span className="path-dot hollow" style={{ borderColor: STAGE_INK[f.kind] }} />
                <span className="path-main">
                  <span className="path-line">
                    <span className="path-label muted">{f.kind === "verify" ? "构建" : f.kind === "deploy" ? "上线" : f.kind === "queue" ? "合并" : "检查完成"}</span>
                    <span className="path-time num">{formatEta(f.end, now)}</span>
                  </span>
                </span>
              </div>
            </li>
          ))}
          {[...path].reverse().map((s) => {
            const lanes = failedLanes(s, pr);
            const openable = Boolean(s.lanes?.length);
            const body = (
              <>
                <span className="path-dot" style={{ background: s.outcome === "failure" ? "var(--danger)" : STAGE_INK[s.kind] }} />
                <span className="path-main">
                  <span className="path-line">
                    <span className={`path-label${s.outcome === "cancelled" ? " muted" : ""}`}>{s.label}</span>
                    <span className="path-time num">
                      {formatClock(ms(s.start))} · {formatDuration((s.end ? ms(s.end) : now) - ms(s.start))}
                    </span>
                  </span>
                  <StageBar span={s} pr={pr} snap={snap} now={now} longest={longest} />
                  <span className="path-sub">
                    {s.outcome === "failure" && <span className="tone-danger">{lanes.length ? `${lanes.slice(0, 3).join("、")} 失败` : "运行失败"}</span>}
                    {s.outcome === "cancelled" && <span>已取消</span>}
                    {s.outcome === "running" && <span>{s.kind === "ready" ? (pipelineOf(pr.repo).mergeTrain ? "检查通过，尚未进入批次" : "检查通过，尚未合并") : "正在运行"}</span>}
                    {s.behindPr !== undefined && (
                      <span>
                        排在 <PrLink repo={pr.repo} n={s.behindPr} /> 之后
                      </span>
                    )}
                    {versusUsual(s, pr, snap, now) && <span>{versusUsual(s, pr, snap, now)}</span>}
                    {openable && <span className="path-open">查看运行图</span>}
                  </span>
                </span>
              </>
            );
            return (
              <li key={`${s.kind}-${s.start}`}>
                {openable ? (
                  <button type="button" className="path-item" onClick={() => onOpenRun(pr.key, s.start)}>
                    {body}
                  </button>
                ) : (
                  <div className="path-item">{body}</div>
                )}
              </li>
            );
          })}
        </ol>
      </section>

      {/* Only when there is something to say: a stack, PRs that shipped with it, or local work. */}
      {(stack || (pr.shippedBy && pr.shippedBy.withPrs.length > 0) || local.length > 0) && (
        <section>
          <h3>相关信息</h3>
          <dl className="facts">
            {stack && (
              <div className="fact-row">
                <dt>堆叠</dt>
                <dd>
                  <Layers01Icon size={14} /> 第 {stack.depth + 1} 个，共 {stack.size} 个
                  {pr.stackParent !== null && (
                    <>
                      ，在 <KeyLink k={pr.stackParent} snap={snap} /> 之上
                    </>
                  )}
                  {pr.stackChildren.map((c) => (
                    <span key={c}>
                      ，在 <KeyLink k={c} snap={snap} /> 之下
                    </span>
                  ))}
                </dd>
              </div>
            )}
            {pr.shippedBy && pr.shippedBy.withPrs.length > 0 && (
              <div className="fact-row">
                <dt>一同部署</dt>
                <dd>
                  {pr.shippedBy.withPrs.map((n, i) => (
                    <span key={n}>
                      {i > 0 && "、"}
                      <KeyLink k={n} snap={snap} />
                    </span>
                  ))}
                </dd>
              </div>
            )}
            {local.length > 0 && (
              <div className="fact-row">
                <dt>本地</dt>
                <dd>
                  {commits} 次提交，钩子用时 {formatDuration(hookTime)}
                  <ul className="local-list">
                    {local.map((m) => (
                      <li key={`${m.kind}-${m.at}`} className={m.ok ? "" : "tone-danger"}>
                        <span>{m.label}</span>
                        <span className="num">
                          {formatClock(ms(m.at))} · {formatDuration(m.durationMs ?? 0)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </dd>
              </div>
            )}
          </dl>
        </section>
      )}
    </aside>
  );
}
