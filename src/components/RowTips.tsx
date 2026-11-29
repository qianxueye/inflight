import { Loading03Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { ReactNode } from "react";
import { useSnapshot } from "../lib/context.ts";
import type { Row } from "../lib/derive.ts";
import { agentAbsence, statusMeaning, waitingOn } from "../lib/explain.ts";
import { formatClock, formatDuration, ms } from "../lib/time.ts";
import { agentOnBranch, TOOL_NAME, workingOn } from "../lib/tools.ts";
import { prRef } from "../lib/pipeline.ts";
import type { AgentCommand, Pr, PrKey, Session } from "../model.ts";
import { ToolIcon } from "./icons.tsx";
import { Tip } from "./Tips.tsx";

const LAST_WORDS_CHARS = 160;

/** A command an agent left running in the branch's worktree, and for how long. */
function CommandLine({ command, now }: { command: AgentCommand; now: number }) {
  return (
    <div className="tip-agent">
      <Loading03Icon size={14} className="spin" />
      <span className="truncate">{command.command}</span>
      <span className="tip-dim num">已运行 {formatDuration(now - ms(command.startedAt))}</span>
    </div>
  );
}

/** One agent session in a list: its tool, its tab title, and where it is now. */
function AgentLine({ session, pr }: { session: Session; pr: Pr }) {
  const here = workingOn(session, pr.branchKey);
  return (
    <div className="tip-agent">
      <ToolIcon tool={session.tool} size={14} />
      <span className="truncate">{session.title}</span>
      <span className="tip-dim num">{here ? "正在工作" : `${formatClock(ms(session.end))} 起空闲`}</span>
    </div>
  );
}

/**
 * The row's state: what it means, what it is doing now, what comes next, whose move it is, and the agents that worked
 * on it. `withTitle` heads it with the PR's title, for the compact shipped rows where the title is all there is.
 */
export function StatusTip({ row, withTitle = false }: { row: Row; withTitle?: boolean }) {
  const { status, pr } = row;
  const agentOn = agentOnBranch(row.sessions, pr.branchKey, pr.local);
  const now = ms(useSnapshot().generatedAt);
  const facts: Array<[string, ReactNode]> = [];
  if (status.fact) facts.push([status.kind === "live" ? "上线时间" : "现在", status.fact]);
  if (status.next && status.next !== status.fact) facts.push(["下一步", status.next]);
  const who = waitingOn(status, agentOn, pr);
  if (who) facts.push(["在等", who]);
  return (
    <Tip
      title={withTitle ? pr.title : <span className={`tone-${status.tone}`}>{status.text}</span>}
      state={withTitle ? status.text : undefined}
      lead={statusMeaning(status, pr)}
      facts={facts}
      listTitle={row.sessions.length || pr.local?.agentCommands.length ? "处理它的 Agent" : undefined}
      list={[
        ...row.sessions.map((s) => <AgentLine key={s.id} session={s} pr={pr} />),
        ...(pr.local?.agentCommands ?? []).map((c) => <CommandLine key={c.startedAt + c.command} command={c} now={now} />),
      ]}
      hint="点击这一行查看完整进度和对话"
    />
  );
}

/** The agent chip: which session it is, whether it is on this branch right now, and what it last said. */
export function AgentTip({ session, pr, now }: { session: Session; pr: Pr; now: number }) {
  const here = workingOn(session, pr.branchKey);
  const facts: Array<[string, ReactNode]> = [["文件夹", session.folder]];
  if (session.model) facts.push(["模型", session.model]);
  if (session.lastWords)
    facts.push([
      "最后说的话",
      `${formatDuration(now - ms(session.lastWords.at))}前：${session.lastWords.text.slice(0, LAST_WORDS_CHARS)}${session.lastWords.text.length > LAST_WORDS_CHARS ? "…" : ""}`,
    ]);
  if (session.costUsd !== null) facts.push(["花费", `$${session.costUsd.toFixed(2)}`]);
  if (session.contextPct !== null) facts.push(["上下文", `已用 ${Math.round(session.contextPct)}%`]);
  return (
    <Tip
      title={session.title}
      state={here ? "正在工作" : session.state === "running" ? "在别的分支" : `${formatClock(ms(session.end))} 起空闲`}
      lead={
        here
          ? `一个 ${TOOL_NAME[session.tool]} 会话，检出了这个 PR 的分支，正在工作。`
          : `一个 ${TOOL_NAME[session.tool]} 会话，之前处理过这个分支，现在不在这个分支上。`
      }
      facts={facts}
      hint="点击这一行查看对话"
    />
  );
}

export function NoAgentTip({ row }: { row: Row }) {
  const why = agentAbsence(row.lead, row.pr);
  return <Tip title={why.short} lead={why.detail} />;
}

export function AgentFixingTip() {
  return <Tip title="Agent 正在修复" lead="有 Agent 正在这个分支上工作，失败正在处理。" />;
}

export function EjectedTip({ pr }: { pr: Pr }) {
  const ejections = pr.markers.filter((m) => m.kind === "ejected");
  return (
    <Tip
      title={`被移出 ${ejections.length} 次`}
      tone="var(--danger)"
      lead="合并队列把这个 PR 叠在 main 和前面各项之上测试，运行失败，GitHub 把它移出了队列。"
      list={ejections.map((m) => (
        <div key={m.at}>
          <span className="num">{formatClock(ms(m.at))}</span> <span className="tip-dim">{m.label}</span>
        </div>
      ))}
      listTitle="时间"
    />
  );
}

/** Every PR in the stack, bottom first, read from the parent and child links. */
function stackMembers(root: Pr, byKey: Map<PrKey, Pr>): Pr[] {
  const out: Pr[] = [];
  const walk = (p: Pr) => {
    out.push(p);
    for (const c of p.stackChildren) {
      const child = byKey.get(c);
      if (child) walk(child);
    }
  };
  walk(root);
  return out;
}

export function StackTip({ row, prs }: { row: Row; prs: Pr[] }) {
  const stack = row.stack!;
  const byKey = new Map(prs.map((p) => [p.key, p]));
  const root = byKey.get(stack.root);
  const members = root ? stackMembers(root, byKey) : [row.pr];
  return (
    <Tip
      title={`堆叠 ${stack.index}`}
      state={`第 ${stack.depth + 1} 个，共 ${stack.size} 个`}
      lead="堆叠的 PR 层层依赖，从最下面开始合并，所以上面的 PR 要等下面的先合并。"
      listTitle="从下往上"
      list={members.map((p) => (
        <div key={p.key} className={`tip-pr${p.key === row.pr.key ? " tip-strong" : ""}`}>
          <span className="num tip-dim">{prRef(p.repo, p.number)}</span>
          <span>{p.title}</span>
        </div>
      ))}
    />
  );
}

export function ThreadsTip({ n }: { n: number }) {
  return <Tip title={`${n} 条未解决的评审讨论`} lead="PR 上还没有人解决的评论。合并前请在 GitHub 上解决。" />;
}

/** For a landed PR: what the note after its bar is measuring. */
export function ShippedNoteTip() {
  return (
    <Tip
      title="如何发布"
      facts={[
        ["队列", "合并队列运行用了多久"],
        ["合并后上线", "从合并到部署完成"],
      ]}
    />
  );
}
