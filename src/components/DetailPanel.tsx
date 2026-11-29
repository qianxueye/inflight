import { Button } from "@heroui/react";
import { ArrowUpRight01Icon, Cancel01Icon, Github01Icon, Layers01Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { Row } from "../lib/derive.ts";
import { failedLanes } from "../lib/derive.ts";
import { t } from "../lib/i18n.ts";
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
        <Hint content={<TextTip text={t("panel.usualTick", { d: formatDuration(usual) })} />} className="stage-usual" style={{ left: `${Math.min(100, (usual / longest) * 100)}%` }} />
      )}
    </span>
  );
}

function versusUsual(span: Span, pr: Pr, snap: Snapshot, now: number): string | null {
  const key = usualKey(span.kind, pipelineOf(pr.repo));
  if (!key || span.outcome === "cancelled" || span.outcome === "failure") return null;
  const diff = (span.end ? ms(span.end) : now) - ms(span.start) - snap.medians[key] * 1000;
  if (Math.abs(diff) < 60_000) return t("panel.asUsual");
  return diff > 0 ? t("panel.slower", { d: formatDuration(diff) }) : t("panel.faster", { d: formatDuration(-diff) });
}

export function DetailPanel({ row, snap, now, onClose, onOpenRun }: Props) {
  const { pr, sessions, status, forecast, stack } = row;
  const path = pr.spans.filter((s) => s.kind !== "local");
  const longest = Math.max(...path.map((s) => (s.end ? ms(s.end) : now) - ms(s.start)), 1);
  const local = pr.markers.filter((m) => m.kind === "commit" || m.kind === "gate");
  const commits = local.filter((m) => m.kind === "commit").length;
  const hookTime = local.filter((m) => m.kind === "commit").reduce((a, m) => a + (m.durationMs ?? 0), 0);
  return (
    <aside className="panel" aria-label={pr.branchOnly ? t("panel.branch", { branch: pr.branch }) : `PR ${prRef(pr.repo, pr.number)}`}>
      {/* The header is the panel's own child, so it sticks for the whole scroll, not just while its box is in view. */}
      <header className="panel-head">
        <div className="panel-meta">
          <PrStateIcon pr={pr} />
          {!pr.branchOnly && <PrLink repo={pr.repo} n={pr.number} className="panel-number" />}
          <Truncate text={pr.branch} className="panel-branch" />
          <Button size="sm" variant="ghost" isIconOnly aria-label={t("panel.close")} onPress={onClose}>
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
            {status.next && !status.fact?.includes(status.next) && <span className="callout-next">{t("panel.next", { next: status.next })}</span>}
          </span>
        </div>
        {!pr.branchOnly && (
        <div className="panel-links">
          <a href={pr.url} target="_blank" rel="noreferrer">
            <Github01Icon size={15} /> GitHub <ArrowUpRight01Icon size={12} />
          </a>
          <span className="diffstat num">
            <span className="tone-live">+{pr.additions}</span> <span className="tone-danger">-{pr.deletions}</span> · {t("panel.files", { n: pr.changedFiles })}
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
        <h3>{t("panel.progress")}</h3>
        <ol className="path">
          {[...forecast.segments].reverse().map((f) => (
            <li key={`f-${f.kind}`} className="forecast">
              <div className="path-item">
                <span className="path-dot hollow" style={{ borderColor: STAGE_INK[f.kind] }} />
                <span className="path-main">
                  <span className="path-line">
                    <span className="path-label muted">{t(f.kind === "verify" ? "panel.build" : f.kind === "deploy" ? "tip.projected.deploy" : f.kind === "queue" ? "tip.projected.queue" : "tip.projected.checks")}</span>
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
                    {s.outcome === "failure" && <span className="tone-danger">{lanes.length ? t("status.lanesFailed", { lanes: lanes.slice(0, 3).join(t("join.list")) }) : t("run.failed")}</span>}
                    {s.outcome === "cancelled" && <span>{t("outcome.cancelled")}</span>}
                    {s.outcome === "running" && <span>{t(s.kind === "ready" ? (pipelineOf(pr.repo).mergeTrain ? "panel.readyTrain" : "panel.readyPlain") : "panel.running")}</span>}
                    {s.behindPr !== undefined && (
                      <span>
                        {t("panel.behindBefore")}<PrLink repo={pr.repo} n={s.behindPr} />{t("panel.behindAfter")}
                      </span>
                    )}
                    {versusUsual(s, pr, snap, now) && <span>{versusUsual(s, pr, snap, now)}</span>}
                    {openable && <span className="path-open">{t("panel.openRun")}</span>}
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
          <h3>{t("panel.context")}</h3>
          <dl className="facts">
            {stack && (
              <div className="fact-row">
                <dt>{t("panel.stack")}</dt>
                <dd>
                  <Layers01Icon size={14} /> {t("rowtip.stackPlace", { at: stack.depth + 1, of: stack.size })}
                  {pr.stackParent !== null && (
                    <>
                      {t("panel.onBefore")}<KeyLink k={pr.stackParent} snap={snap} />{t("panel.onAfter")}
                    </>
                  )}
                  {pr.stackChildren.map((c) => (
                    <span key={c}>
                      {t("panel.underBefore")}<KeyLink k={c} snap={snap} />{t("panel.underAfter")}
                    </span>
                  ))}
                </dd>
              </div>
            )}
            {pr.shippedBy && pr.shippedBy.withPrs.length > 0 && (
              <div className="fact-row">
                <dt>{t("panel.deployedWith")}</dt>
                <dd>
                  {pr.shippedBy.withPrs.map((n, i) => (
                    <span key={n}>
                      {i > 0 && t("join.list")}
                      <KeyLink k={n} snap={snap} />
                    </span>
                  ))}
                </dd>
              </div>
            )}
            {local.length > 0 && (
              <div className="fact-row">
                <dt>{t("panel.local")}</dt>
                <dd>
                  {t("panel.commits", { n: commits, hooks: formatDuration(hookTime) })}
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
