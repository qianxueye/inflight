import type { ReactNode } from "react";
import { type Deploy, type Forecast, runningSpan } from "../lib/derive.ts";
import { type FlowNode, typicalOf } from "../lib/flow.ts";
import { useSnapshot } from "../lib/context.ts";
import { STAGE_PHRASE } from "../lib/explain.ts";
import { MEDIAN_OF, OUTCOME_LABEL, STAGE_INK, STAGE_LABEL } from "../lib/stage.ts";
import { formatClock, formatDuration, formatEta, ms } from "../lib/time.ts";
import { TOOL_NAME } from "../lib/tools.ts";
import type { Lane, Marker, Outcome, Pr, Session, Snapshot, Span } from "../model.ts";
import type { KeyMark } from "../lib/key.ts";
import { BuiltImages } from "./ImageList.tsx";
import { KeyRow } from "./Key.tsx";
import "./Tips.css";

const MAX_LIST = 8;

/** Every tooltip has the same skeleton: a title with its state, label/value facts, one list, and what a click does. */
export function Tip({ title, state, tone, lead, facts, list, listTitle, sections, hint, mark }: {
  mark?: KeyMark;
  title: ReactNode;
  /** One plain sentence on what this means, before any numbers. */
  lead?: ReactNode;
  state?: string;
  tone?: string;
  facts?: Array<[string, ReactNode]>;
  list?: ReactNode[];
  listTitle?: string;
  /** Further titled blocks after the list, for a tip that has more than one kind of thing to list. */
  sections?: Array<{ title: string; body: ReactNode }>;
  hint?: string;
}) {
  return (
    <div className="tip">
      {mark && <KeyRow mark={mark} />}
      <div className="tip-head">
        <span className="tip-title" style={tone ? { color: tone } : undefined}>
          {title}
        </span>
        {state && <span className="tip-state">{state}</span>}
      </div>
      {lead && <p className="tip-lead">{lead}</p>}
      {facts && facts.length > 0 && (
        <dl className="tip-facts">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd className="num">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {list && list.length > 0 && (
        <div className="tip-section">
          {listTitle && <div className="tip-section-title">{listTitle}</div>}
          <div className="tip-list">{list}</div>
        </div>
      )}
      {sections?.map((s) => (
        <div key={s.title} className="tip-section">
          <div className="tip-section-title">{s.title}</div>
          {s.body}
        </div>
      ))}
      {hint && <div className="tip-hint">{hint}</div>}
    </div>
  );
}

function LaneRows({ lanes, now }: { lanes: Lane[]; now: number }): ReactNode[] {
  const ranked = [...lanes]
    .map((l) => ({ ...l, dur: (l.end ? ms(l.end) : now) - ms(l.start) }))
    .sort((a, b) => Number(b.outcome === "failure") - Number(a.outcome === "failure") || b.dur - a.dur);
  const longest = Math.max(...ranked.map((l) => l.dur), 1);
  const rows = ranked.slice(0, MAX_LIST).map((l) => (
    <div key={l.name} className="tip-lane">
      <span className={`tip-lane-name${l.outcome === "failure" ? " tone-danger" : ""}`}>{l.name}</span>
      <span className="tip-lane-track">
        <span className={`tip-lane-bar o-${l.outcome}`} style={{ width: `${Math.max(4, (l.dur / longest) * 100)}%` }} />
      </span>
      <span className="tip-lane-dur num">{formatDuration(l.dur)}</span>
    </div>
  ));
  if (ranked.length > MAX_LIST) rows.push(<div key="more" className="tip-more">{ranked.length - MAX_LIST} more jobs</div>);
  return rows;
}

export function SpanTip({ span, snap, now }: { span: Span; snap: Snapshot; now: number }) {
  const end = span.end ? ms(span.end) : now;
  const key = MEDIAN_OF[span.kind];
  const facts: Array<[string, ReactNode]> = [
    ["When", `${formatClock(ms(span.start))} to ${span.end ? formatClock(end) : "now"}`],
    ["Took", formatDuration(end - ms(span.start))],
  ];
  if (key) facts.push(["Usually", `${formatDuration(snap.medians[key] * 1000)}, slow is ${formatDuration(snap.p90[key] * 1000)}`]);
  if (span.behindPr !== undefined) facts.push(["Built on", `#${span.behindPr}'s queue entry`]);
  const failed = span.outcome === "failure";
  return (
    <Tip
      mark={span.kind === "local" ? { kind: "local", failed } : { kind: "stage", stage: span.kind, outcome: span.outcome }}
      title={span.label}
      tone={failed ? "var(--danger)" : STAGE_INK[span.kind]}
      state={OUTCOME_LABEL[span.outcome as Outcome]}
      facts={facts}
      listTitle={span.lanes?.length ? (failed ? "Failed and slowest jobs" : "Slowest jobs") : undefined}
      list={span.lanes?.length ? LaneRows({ lanes: span.lanes, now }) : undefined}
      hint={span.lanes?.length ? "Click to open the run graph" : undefined}
    />
  );
}

const PROJECTED: Record<string, string> = { checks: "Checks finish", queue: "Merges", verify: "Master build done", deploy: "Live" };

/** Jobs still running in the live run, longest first, each against its usual time. */
function RunningJobs({ span, snap, now }: { span: Span; snap: Snapshot; now: number }): ReactNode[] {
  return (span.lanes ?? [])
    .filter((l) => l.end === null)
    .map((l) => ({ l, took: now - ms(l.start), usual: typicalOf(snap.jobDurations[`${span.kind}:${l.name}`] ?? []) ?? undefined }))
    .sort((a, b) => b.took - a.took)
    .slice(0, MAX_LIST)
    .map(({ l, took, usual }) => {
      const slow = usual !== undefined && took > usual * 1000;
      return (
        <div key={l.name} className="tip-job">
          <span className={`tip-job-name${slow ? " tone-attention" : ""}`}>{l.name}</span>
          <span className="num tip-job-time">
            {formatDuration(took)}
            {usual !== undefined && <span className="tip-dim">, usually {formatDuration(usual * 1000)}</span>}
          </span>
        </div>
      );
    });
}

/** The dashed part: what is running, whether it is slow, what it is waiting on, and when each step should land. */
export function ForecastTip({ forecast, pr, snap, now }: { forecast: Forecast; pr: Pr; snap: Snapshot; now: number }) {
  const first = forecast.segments[0];
  const live = runningSpan(pr);
  const key = live ? MEDIAN_OF[live.kind] : undefined;
  const calibrated = first.kind === "checks" || first.kind === "queue" ? first.kind : null;
  let lead: ReactNode = live ? null : "Waiting in the merge queue: it builds once a slot frees up, then merges in queue order.";
  if (live && key) {
    const took = formatDuration(now - ms(live.start));
    const usual = formatDuration(snap.medians[key] * 1000);
    const slow = formatDuration(snap.p90[key] * 1000);
    lead = first.overdue ? (
      <span className="tone-attention">
        Running slow. {STAGE_PHRASE[live.kind]} has taken {took}; 9 in 10 finish within {slow}, and it usually takes {usual}.
      </span>
    ) : (
      `${STAGE_PHRASE[live.kind]} has taken ${took} so far; it usually takes ${usual}.`
    );
  }
  const jobs = live ? RunningJobs({ span: live, snap, now }) : [];
  return (
    <Tip
      mark={{ kind: "projection", stage: first.kind, overdue: first.overdue }}
      title={forecast.landsAt ? `Live ${formatEta(forecast.landsAt, now)}` : `Checks done ${formatEta(first.end, now)}`}
      tone={first.overdue ? "var(--attention)" : forecast.landsAt ? "var(--live)" : undefined}
      state={first.overdue ? "slower than usual" : "estimate"}
      lead={lead}
      facts={[
        // The title already says when it is live; the steps before it are what the list adds.
        ...forecast.segments.flatMap((s): Array<[string, ReactNode]> =>
          forecast.landsAt && s.end === forecast.landsAt ? [] : [[PROJECTED[s.kind] ?? STAGE_LABEL[s.kind], formatEta(s.end, now)]],
        ),
        ...(calibrated ? ([["Accuracy", `9 in 10 estimates like this landed within ${formatDuration(snap.etaBand[calibrated] * 1000)}`]] as Array<[string, ReactNode]>) : []),
      ]}
      listTitle={jobs.length ? "Still running" : live?.lanes?.length ? "Every job has finished; slowest first" : undefined}
      list={jobs.length ? jobs : live?.lanes?.length ? LaneRows({ lanes: live.lanes, now }) : undefined}
      hint="Worked out from each job's typical time in the order ci.yml runs them, after any queue entries ahead."
    />
  );
}

export function MarkerTip({ marker }: { marker: Marker }) {
  return (
    <Tip
      mark={{ kind: "marker", marker: marker.kind, ok: marker.ok }}
      title={marker.label}
      tone={marker.ok ? undefined : "var(--danger)"}
      state={marker.ok ? undefined : "failed"}
      facts={[["At", formatClock(ms(marker.at))], ...(marker.durationMs !== undefined ? ([["Took", formatDuration(marker.durationMs)]] as Array<[string, ReactNode]>) : [])]}
    />
  );
}

export function ActivityTip({ session, burst }: { session: Session; burst: [string, string] }) {
  return (
    <Tip
      mark={{ kind: "activity" }}
      title={session.title}
      state={session.state === "running" ? "working now" : "idle"}
      facts={[
        ["Agent", `${TOOL_NAME[session.tool]} · ${session.folder}`],
        ...(session.model ? ([["Model", session.model]] as Array<[string, ReactNode]>) : []),
        ["Worked", `${formatClock(ms(burst[0]))} to ${formatClock(ms(burst[1]))} · ${formatDuration(ms(burst[1]) - ms(burst[0]))}`],
      ]}
    />
  );
}

/** Which half of production a deploy job puts live. */
const DEPLOY_TARGET: Array<[RegExp, string]> = [
  [/^deploy-web/, "Web app on Cloudflare"],
  [/trigger-deploy/, "Backend on the Swarm host"],
];

export function DeployTip({ deploy }: { deploy: Deploy }) {
  const snap = useSnapshot();
  const builds = snap.registry.builds[deploy.sha] ?? [];
  const targets = deploy.jobs.flatMap((j): Array<[string, ReactNode]> => {
    const target = DEPLOY_TARGET.find(([re]) => re.test(j.name))?.[1];
    return target && j.end ? [[target, `${OUTCOME_LABEL[j.outcome]} in ${formatDuration(ms(j.end) - ms(j.start))}`]] : [];
  });
  return (
    <Tip
      mark={{ kind: "deploy" }}
      title="Deployed to production"
      tone="var(--live)"
      state={formatClock(deploy.at)}
      facts={[["Deploy took", formatDuration(deploy.at - deploy.start)], ["Commit", deploy.sha.slice(0, 7)], ...targets]}
      sections={[
        {
          title: builds.length ? "Images it built" : "Images",
          body: builds.length ? (
            <BuiltImages builds={builds} registry={snap.registry} />
          ) : (
            <div className="tip-dim">No backend image was rebuilt for this commit; production kept the ones it was running.</div>
          ),
        },
      ]}
      listTitle={`${deploy.prs.length} ${deploy.prs.length === 1 ? "PR" : "PRs"} in this deploy`}
      list={deploy.prs.map((p) => (
        <div key={p.number} className="tip-pr">
          <span className="num tip-dim">#{p.number}</span>
          <span>{p.title}</span>
        </div>
      ))}
      hint="Click to open the deploy run on GitHub"
    />
  );
}

export function NodeTip({ node, upstreamFailed, now }: { node: FlowNode; upstreamFailed: string[]; now: number }) {
  const usual = node.usual !== null ? node.usual * 1000 : null;
  const facts: Array<[string, ReactNode]> = [];
  if (node.start !== null) {
    facts.push(["When", `${formatClock(node.start)} to ${node.end ? formatClock(node.end) : "now"}`]);
    facts.push(["Took", formatDuration((node.end ?? now) - node.start)]);
  }
  if (usual) facts.push(["Typically", formatDuration(usual)]);
  if (node.critical) facts.push(["Pace", "on the longest chain: this run could not finish before it"]);
  const blamed = node.status === "failure" && upstreamFailed.length > 0 && node.failed.every((j) => j.name === node.label);
  if (blamed) facts.push(["Why", `failed because ${upstreamFailed.join(", ")} failed`]);
  return (
    <Tip
      title={node.label}
      tone={node.status === "failure" ? "var(--danger)" : undefined}
      state={node.status === "pending" ? "not started" : node.status}
      facts={facts}
      listTitle={node.jobs.length > 1 ? "Jobs" : undefined}
      list={node.jobs.length > 1 ? LaneRows({ lanes: node.jobs, now }) : undefined}
      hint={node.jobs.length ? "Click to open the job log" : "Starts when the jobs before it finish"}
    />
  );
}

export function TextTip({ text }: { text: string }) {
  return <div className="tip tip-text">{text}</div>;
}
