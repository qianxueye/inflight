import { AlertCircleIcon, CheckmarkCircle02Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { ReactNode } from "react";
import { type Deploy, type Forecast, runningSpan } from "../lib/derive.ts";
import type { FlowNode } from "../lib/flow.ts";
import { runProgressSections } from "./run-progress.tsx";
import { useSnapshot } from "../lib/context.ts";
import { STAGE_PHRASE } from "../lib/explain.ts";
import { COMMIT_LABEL, HANDED_LABEL, OUTCOME_LABEL, STAGE_INK, stageLabel, usualKey } from "../lib/stage.ts";
import { CI_WORKFLOW_FILE, pipelineOf, prRef } from "../lib/pipeline.ts";
import { formatClock, formatDuration, formatEta, ms } from "../lib/time.ts";
import { TOOL_NAME } from "../lib/tools.ts";
import type { Lane, Marker, Outcome, Pr, Session, Snapshot, Span } from "../model.ts";
import type { KeyMark } from "../lib/key.ts";
import { BuiltImages } from "./ImageList.tsx";
import { KeyRow } from "./Key.tsx";
import "./Tips.css";

const MAX_LIST = 8;

/** Every tooltip has the same skeleton: a title with its state, label/value facts, one list, and what a click does. */
export function Tip({ title, state, tone, lead, facts, list, listTitle, sections, hint, mark, wide = false }: {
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
  /** A tip that is mostly a table (images, jobs, PR lists) gets more room; prose wraps at the normal width. */
  wide?: boolean;
}) {
  return (
    <div className={`tip${wide ? " tip-wide" : ""}`}>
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
  if (ranked.length > MAX_LIST) rows.push(<div key="more" className="tip-more">还有 {ranked.length - MAX_LIST} 个作业</div>);
  return rows;
}

export function SpanTip({ span, pr, snap, now }: { span: Span; pr: Pr; snap: Snapshot; now: number }) {
  const end = span.end ? ms(span.end) : now;
  const key = usualKey(span.kind, pipelineOf(pr.repo));
  const facts: Array<[string, ReactNode]> = [
    ["时间", `${formatClock(ms(span.start))} 至 ${span.end ? formatClock(end) : "现在"}`],
    ["用时", formatDuration(end - ms(span.start))],
  ];
  if (key) facts.push(["通常", `${formatDuration(snap.medians[key] * 1000)}，慢时 ${formatDuration(snap.p90[key] * 1000)}`]);
  if (span.behindPr !== undefined) facts.push(["基于", `${prRef(pr.repo, span.behindPr)} 的队列项`]);
  const failed = span.outcome === "failure";
  return (
    <Tip
      mark={span.kind === "local" ? { kind: "local", failed } : { kind: "stage", stage: span.kind, outcome: span.outcome, plain: !pipelineOf(pr.repo).mergeTrain }}
      title={span.label}
      tone={failed ? "var(--danger)" : STAGE_INK[span.kind]}
      state={span.handed ? HANDED_LABEL[span.handed] : OUTCOME_LABEL[span.outcome as Outcome]}
      lead={span.kind === "local" ? LOCAL_MARK_LEAD[span.label === COMMIT_LABEL ? "commit" : "gate"] : undefined}
      facts={facts}
      // A run in progress lists done, running and next, like every other progress tooltip; a finished one, its slowest jobs.
      listTitle={!span.end ? undefined : span.lanes?.length ? (failed ? "失败和最慢的作业" : "最慢的作业") : undefined}
      list={!span.end ? undefined : span.lanes?.length ? LaneRows({ lanes: span.lanes, now }) : undefined}
      sections={!span.end && span.lanes?.length ? runProgressSections(span, snap, now) : undefined}
      wide={Boolean(span.lanes?.length)}
      hint={span.lanes?.length ? "点击打开运行图" : undefined}
    />
  );
}

const PROJECTED: Record<string, string> = { checks: "检查完成", queue: "合并", verify: "main 分支构建完成", deploy: "上线" };

/** The replay band for the running run's own repository and workflow; none before any run there was replayed. */
function calibratedBand(snap: Snapshot, live: Span | undefined, kind: Span["kind"]): number | null {
  if (kind !== "checks" && kind !== "queue") return null;
  return snap.etaBand[live?.history ?? ""]?.[kind] ?? null;
}

/** The dashed part: what is running, whether it is slow, what it is waiting on, and when each step should land. */
export function ForecastTip({ forecast, pr, snap, now }: { forecast: Forecast; pr: Pr; snap: Snapshot; now: number }) {
  const first = forecast.segments[0];
  const live = runningSpan(pr);
  const pipeline = pipelineOf(pr.repo);
  const key = live ? usualKey(live.kind, pipeline) : undefined;
  const band = calibratedBand(snap, live, first.kind);
  let lead: ReactNode = live ? null : "在合并队列中等待：有空闲名额时开始构建，然后按队列顺序合并。";
  if (live && key) {
    const took = formatDuration(now - ms(live.start));
    const usual = formatDuration(snap.medians[key] * 1000);
    const slow = formatDuration(snap.p90[key] * 1000);
    lead = first.overdue ? (
      <span className="tone-attention">
        运行偏慢。{STAGE_PHRASE[live.kind]}已用 {took}；九成在 {slow} 内完成，通常需要 {usual}。
      </span>
    ) : (
      `${STAGE_PHRASE[live.kind]}到目前已用 ${took}，通常需要 ${usual}。`
    );
  }
  const progress = live?.lanes?.length ? runProgressSections(live, snap, now) : [];
  return (
    <Tip
      // On a running stage's own pill, the key says what that pill is; on the dashes, what the dashes are.
      mark={live && !first.overdue ? { kind: "stage", stage: live.kind, outcome: "running", plain: !pipeline.mergeTrain } : { kind: "projection", stage: first.kind, overdue: first.overdue }}
      title={forecast.landsAt ? `上线：${formatEta(forecast.landsAt, now)}` : `检查完成：${formatEta(first.end, now)}`}
      tone={first.overdue ? "var(--attention)" : forecast.landsAt ? "var(--ship)" : undefined}
      state={first.overdue ? "比平常慢" : "估计"}
      lead={lead}
      facts={[
        // The title already says when it is live; the steps before it are what the list adds.
        ...forecast.segments.flatMap((s): Array<[string, ReactNode]> =>
          forecast.landsAt && s.end === forecast.landsAt ? [] : [[PROJECTED[s.kind] ?? stageLabel(s.kind, pipeline), formatEta(s.end, now)]],
        ),
        ...(band !== null ? ([["回放检验", `过去的运行在同一进度时，九成的实际结束时间与这类估计相差不超过 ${formatDuration(band * 1000)}`]] as Array<[string, ReactNode]>) : []),
      ]}
      wide
      sections={progress}
      hint={`按 ${pipeline.mergeTrain ? CI_WORKFLOW_FILE : "工作流"} 中作业的运行顺序，用每个作业的典型用时推算；排在前面的队列项先算。`}
    />
  );
}

/** Marks an agent leaves on this Mac: what each one was, in plain words. */
const LOCAL_MARK_LEAD: Partial<Record<Marker["kind"], string>> = {
  commit: "本机上的一次提交，以及它运行的提交钩子。",
  push: "从本机推送，随后 GitHub 开始运行 CI。",
  gate: "推送前在本机运行的一次本地 CI 检查。",
};

export function MarkerTip({ marker, pr }: { marker: Marker; pr?: Pr }) {
  const facts: Array<[string, ReactNode]> = [["时间", formatClock(ms(marker.at))]];
  if (marker.durationMs !== undefined) facts.push(["用时", formatDuration(marker.durationMs)]);
  if (LOCAL_MARK_LEAD[marker.kind] && pr?.local) facts.push(["位置", pr.local.worktree.split("/").slice(-2).join("/")]);
  return (
    <Tip
      mark={{ kind: "marker", marker: marker.kind, ok: marker.ok, plain: pr !== undefined && !pipelineOf(pr.repo).mergeTrain }}
      title={marker.label}
      tone={marker.ok ? undefined : "var(--danger)"}
      state={marker.ok ? undefined : "失败"}
      lead={LOCAL_MARK_LEAD[marker.kind]}
      facts={facts}
    />
  );
}

/** Local marks that say what an agent did with the branch. */
const AGENT_MARKS = new Set<Marker["kind"]>(["commit", "push", "gate"]);
/** A message or a mark this close to a stretch of work belongs to it. */
const BURST_SLACK_MS = 60_000;
const SAID_CHARS = 160;
const SAID_SHOWN = 3;

/** One stretch of an agent's work on the branch: who, when, what it did, and what it said meanwhile. */
export function ActivityTip({ session, burst, pr }: { session: Session; burst: [string, string]; pr: Pr }) {
  const from = ms(burst[0]);
  const to = ms(burst[1]);
  const within = (at: string) => ms(at) >= from - BURST_SLACK_MS && ms(at) <= to + BURST_SLACK_MS;
  // The same check run several times in a row reads as one line with a count and its time range.
  const did = pr.markers
    .filter((m) => AGENT_MARKS.has(m.kind) && within(m.at))
    .reduce<Array<{ m: Marker; count: number; last: string; ok: boolean }>>((runs, m) => {
      const prev = runs.at(-1);
      if (prev && prev.m.label === m.label && prev.m.kind === m.kind) {
        prev.count += 1;
        prev.last = m.at;
        prev.ok &&= m.ok;
      } else runs.push({ m, count: 1, last: m.at, ok: m.ok });
      return runs;
    }, []);
  const said = session.recent.filter((m) => within(m.at)).slice(-SAID_SHOWN);
  const now = session.state === "running" && session.branch === pr.branchKey && burst[1] === session.end;
  const facts: Array<[string, ReactNode]> = [["Agent", `${TOOL_NAME[session.tool]} · ${session.folder}`]];
  if (session.model) facts.push(["模型", session.model]);
  if (session.costUsd !== null) facts.push(["花费", `本会话 $${session.costUsd.toFixed(2)}`]);
  if (session.contextPct !== null) facts.push(["上下文", `已用 ${Math.round(session.contextPct)}%`]);
  const sections: Array<{ title: string; body: ReactNode }> = [];
  if (did.length)
    sections.push({
      title: "做了什么",
      body: did.map(({ m, count, last, ok }) => (
        <div key={m.at + m.kind} className="tip-did">
          {ok ? <CheckmarkCircle02Icon size={13} className="tone-live" /> : <AlertCircleIcon size={13} className="tone-danger" />}
          <span className="truncate">
            {m.label}
            {count > 1 && <span className="tip-dim num"> × {count}</span>}
          </span>
          <span className="num tip-dim">{count > 1 ? `${formatClock(ms(m.at))} 至 ${formatClock(ms(last))}` : formatClock(ms(m.at))}</span>
        </div>
      )),
    });
  if (said.length)
    sections.push({
      title: "说了什么",
      body: said.map((m) => (
        <div key={m.at} className="tip-said">
          <span className="tip-dim num">
            {m.role === "user" ? "你" : "Agent"} · {formatClock(ms(m.at))}
          </span>
          <span className="tip-said-text">
            {m.text.slice(0, SAID_CHARS)}
            {m.text.length > SAID_CHARS ? "…" : ""}
          </span>
        </div>
      )),
    });
  return (
    <Tip
      mark={{ kind: "activity" }}
      title={session.title}
      state={now ? "正在工作" : session.state === "running" ? "现在在别的分支" : "现在空闲"}
      lead={
        now
          ? `正在这个分支上工作，从 ${formatClock(from)} 起已 ${formatDuration(to - from)}。`
          : `在这个分支上工作了 ${formatDuration(to - from)}，${formatClock(from)} 至 ${formatClock(to)}。`
      }
      facts={facts}
      sections={sections}
      hint="点击这一行查看完整对话"
    />
  );
}

/** Which half of production a deploy job puts live. */
const DEPLOY_TARGET: Array<[RegExp, string]> = [
  [/^deploy-web/, "Cloudflare 上的网页应用"],
  [/trigger-deploy/, "Swarm 主机上的后端"],
];

export function DeployTip({ deploy }: { deploy: Deploy }) {
  const snap = useSnapshot();
  const builds = snap.registry.builds[deploy.sha] ?? [];
  const targets = deploy.jobs.flatMap((j): Array<[string, ReactNode]> => {
    const target = DEPLOY_TARGET.find(([re]) => re.test(j.name))?.[1];
    return target && j.end ? [[target, `${OUTCOME_LABEL[j.outcome]}，用时 ${formatDuration(ms(j.end) - ms(j.start))}`]] : [];
  });
  return (
    <Tip
      wide
      mark={{ kind: "deploy" }}
      title="已部署到生产环境"
      tone="var(--ship)"
      state={formatClock(deploy.at)}
      facts={[["部署用时", formatDuration(deploy.at - deploy.start)], ["提交", deploy.sha.slice(0, 7)], ...targets]}
      sections={[
        {
          title: builds.length ? "构建的镜像" : "镜像",
          body: builds.length ? (
            <BuiltImages builds={builds} registry={snap.registry} />
          ) : (
            <div className="tip-dim">这个提交没有重新构建后端镜像，生产环境继续运行原来的镜像。</div>
          ),
        },
      ]}
      listTitle={`本次部署包含 ${deploy.prs.length} 个 PR`}
      list={deploy.prs.map((p) => (
        <div key={p.key} className="tip-pr">
          <span className="num tip-dim">{prRef(p.repo, p.number)}</span>
          <span>{p.title}</span>
        </div>
      ))}
      hint="点击在 GitHub 上打开部署运行"
    />
  );
}

export function NodeTip({ node, upstreamFailed, now }: { node: FlowNode; upstreamFailed: string[]; now: number }) {
  const usual = node.usual !== null ? node.usual * 1000 : null;
  const facts: Array<[string, ReactNode]> = [];
  if (node.start !== null) {
    facts.push(["时间", `${formatClock(node.start)} 至 ${node.end ? formatClock(node.end) : "现在"}`]);
    facts.push(["用时", formatDuration((node.end ?? now) - node.start)]);
  }
  if (usual) facts.push(["通常", formatDuration(usual)]);
  if (node.critical) facts.push(["最长链", "它不结束，这次运行就不会结束"]);
  const blamed = node.status === "failure" && upstreamFailed.length > 0 && node.failed.every((j) => j.name === node.label);
  if (blamed) facts.push(["原因", `受上游 ${upstreamFailed.join("、")} 失败牵连`]);
  return (
    <Tip
      title={node.label}
      tone={node.status === "failure" ? "var(--danger)" : undefined}
      state={node.status === "pending" ? "未开始" : OUTCOME_LABEL[node.status]}
      facts={facts}
      listTitle={node.jobs.length > 1 ? "作业" : undefined}
      list={node.jobs.length > 1 ? LaneRows({ lanes: node.jobs, now }) : undefined}
      hint={node.jobs.length ? "点击打开作业日志" : "前面的作业完成后开始"}
    />
  );
}

export function TextTip({ text }: { text: string }) {
  return <div className="tip tip-text">{text}</div>;
}
