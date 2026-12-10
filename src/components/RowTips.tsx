import { Loading03Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { ReactNode } from "react";
import { useSnapshot } from "../lib/context.ts";
import type { Row } from "../lib/derive.ts";
import { agentAbsence, statusMeaning, waitingOn } from "../lib/explain.ts";
import { t } from "../lib/i18n.ts";
import { formatClock, formatDuration, ms } from "../lib/time.ts";
import { agentOnBranch, toolName, workingOn } from "../lib/tools.ts";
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
      <span className="tip-dim num">{t("status.runningFor", { d: formatDuration(now - ms(command.startedAt)) })}</span>
    </div>
  );
}

/** One agent session in a list: its tool, its tab title, and where it is now. */
function AgentLine({ session, pr }: { session: Session; pr: Pr }) {
  const here = workingOn(session, pr.branchKey);
  return (
    <div className="tip-agent">
      <ToolIcon tool={session.tool} model={session.model} size={14} />
      <span className="truncate">{session.title}</span>
      <span className="tip-dim num">{here ? t("group.workingNow") : t("group.idleSince", { at: formatClock(ms(session.end)) })}</span>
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
  if (status.fact) facts.push([t(status.kind === "live" ? "rowtip.liveSince" : "rowtip.now"), status.fact]);
  if (status.next && status.next !== status.fact) facts.push([t("rowtip.next"), status.next]);
  const who = waitingOn(status, agentOn, pr);
  if (who) facts.push([t("rowtip.waitingOn"), who]);
  return (
    <Tip
      title={withTitle ? pr.title : <span className={`tone-${status.tone}`}>{status.text}</span>}
      state={withTitle ? status.text : undefined}
      lead={statusMeaning(status, pr)}
      facts={facts}
      listTitle={row.sessions.length || pr.local?.agentCommands.length ? t("rowtip.agentsOnIt") : undefined}
      list={[
        ...row.sessions.map((s) => <AgentLine key={s.id} session={s} pr={pr} />),
        ...(pr.local?.agentCommands ?? []).map((c) => <CommandLine key={c.startedAt + c.command} command={c} now={now} />),
      ]}
      hint={t("rowtip.rowHint")}
    />
  );
}

/** The agent chip: which session it is, whether it is on this branch right now, and what it last said. */
export function AgentTip({ session, pr, now }: { session: Session; pr: Pr; now: number }) {
  const here = workingOn(session, pr.branchKey);
  const facts: Array<[string, ReactNode]> = [[t("rowtip.folder"), session.folder]];
  if (session.model) facts.push([t("tip.model"), session.model]);
  if (session.lastWords)
    facts.push([
      t("rowtip.lastSaid"),
      t("rowtip.saidAgo", { d: formatDuration(now - ms(session.lastWords.at)), text: `${session.lastWords.text.slice(0, LAST_WORDS_CHARS)}${session.lastWords.text.length > LAST_WORDS_CHARS ? "…" : ""}` }),
    ]);
  if (session.costUsd !== null) facts.push([t("tip.spent"), `$${session.costUsd.toFixed(2)}`]);
  if (session.contextPct !== null) facts.push([t("tip.context"), t("tip.contextFull", { pct: Math.round(session.contextPct) })]);
  return (
    <Tip
      title={session.title}
      state={here ? t("group.workingNow") : session.state === "running" ? t("rowtip.elsewhere") : t("group.idleSince", { at: formatClock(ms(session.end)) })}
      lead={t(here ? "rowtip.sessionHere" : "rowtip.sessionEarlier", { tool: toolName(session.tool, session.model) })}
      facts={facts}
      hint={t("rowtip.conversationHint")}
    />
  );
}

export function NoAgentTip({ row }: { row: Row }) {
  const why = agentAbsence(row.lead, row.pr);
  return <Tip title={why.short} lead={why.detail} />;
}

export function AgentFixingTip() {
  return <Tip title={t("rowtip.fixing")} lead={t("rowtip.fixingLead")} />;
}

export function EjectedTip({ pr }: { pr: Pr }) {
  const ejections = pr.markers.filter((m) => m.kind === "ejected");
  return (
    <Tip
      title={t("rowtip.ejected", { n: ejections.length })}
      tone="var(--danger)"
      lead={t("rowtip.ejectedLead")}
      list={ejections.map((m) => (
        <div key={m.at}>
          <span className="num">{formatClock(ms(m.at))}</span> <span className="tip-dim">{m.label}</span>
        </div>
      ))}
      listTitle={t("tip.when")}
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
      title={t("rowtip.stack", { n: stack.index })}
      state={t("rowtip.stackPlace", { at: stack.depth + 1, of: stack.size })}
      lead={t("rowtip.stackLead")}
      listTitle={t("rowtip.bottomFirst")}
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
  return <Tip title={t("rowtip.threads", { n })} lead={t("rowtip.threadsLead")} />;
}

/** For a landed PR: what the note after its bar is measuring. */
export function ShippedNoteTip() {
  return (
    <Tip
      title={t("rowtip.howShipped")}
      facts={[
        [t("rowtip.queue"), t("rowtip.queueTook")],
        [t("rowtip.liveAfterMerge"), t("rowtip.mergeToDeploy")],
      ]}
    />
  );
}
