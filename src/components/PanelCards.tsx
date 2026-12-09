import { Button, ScrollShadow } from "@heroui/react";
import {
  AlertCircleIcon,
  ArrowUpRight01Icon,
  CheckmarkCircle02Icon,
  CloudUploadIcon,
  GitBranchIcon,
  PencilEdit02Icon,
} from "@theexperiencecompany/gaia-icons/solid-rounded";
import { type ReactNode, useEffect, useRef } from "react";
import { t } from "../lib/i18n.ts";
import { formatDuration, ms } from "../lib/time.ts";
import { TOOL_NAME, toolName, workingOn } from "../lib/tools.ts";
import type { LocalBranch, Session } from "../model.ts";
import { ToolIcon } from "./icons.tsx";
import { tokens } from "../lib/text.ts";
import { Hint, Truncate } from "./Text.tsx";
import { TextTip } from "./Tips.tsx";
import "./PanelCards.css";

/** Above this share of its context window an agent is close to compacting and losing detail. */
const CONTEXT_WARN_PCT = 80;

function agentState(s: Session, branch: string, now: number): { text: string; tone: string } {
  if (workingOn(s, branch)) return { text: t(s.activity_state === "tool" ? "card.runningTool" : "group.workingNow"), tone: "live" };
  if (s.state === "running") return { text: t("card.otherBranch"), tone: "neutral" };
  return { text: t("card.idle", { d: formatDuration(now - ms(s.end)) }), tone: "muted" };
}

/** Who is on this PR, what it last said, and what it costs to keep it there. */
export function AgentCard({ session, branch, now }: { session: Session; branch: string; now: number }) {
  const state = agentState(session, branch, now);
  const ctx = session.contextPct;
  return (
    <div className="card">
      <div className="card-head">
        <ToolIcon tool={session.tool} model={session.model} size={20} />
        <Truncate text={session.title} className="card-title" />
        <span className={`pill tone-${state.tone}`}>
          {state.tone === "live" && <span className="pulse" />}
          {state.text}
        </span>
      </div>
      {session.recent.length > 0 ? (
        <Conversation session={session} now={now} />
      ) : (
        session.lastWords && (
          <Hint content={<TextTip text={session.lastWords.text} />} className="quote">
            <span className="quote-text">{session.lastWords.text}</span>
            <span className="quote-at num">{t("card.saidAgo", { d: formatDuration(now - ms(session.lastWords.at)) })}</span>
          </Hint>
        )
      )}
      <div className="card-meta num">
        <span>{toolName(session.tool, session.model)}</span>
        <span>{session.folder}</span>
        {session.model && <span>{session.model}</span>}
        {session.costUsd !== null && <span>${session.costUsd.toFixed(2)}</span>}
        {ctx !== null && (
          <Hint content={<TextTip text={t("card.contextTip")} />} className={`ctx${ctx >= CONTEXT_WARN_PCT ? " warn" : ""}`}>
            <span className="ctx-track">
              <span className="ctx-fill" style={{ width: `${Math.min(100, ctx)}%` }} />
            </span>
            {t("card.context", { pct: Math.round(ctx) })}
          </Hint>
        )}
      </div>
      {session.url && (
        <Button size="sm" variant="tertiary" className="card-action" onPress={() => window.open(session.url, "_self")}>
          {t("card.openIn", { tool: TOOL_NAME[session.tool] })} <ArrowUpRight01Icon size={12} />
        </Button>
      )}
    </div>
  );
}

/** Chat text with its **bold** and `code` spans rendered, in the board's own type; no other markdown is interpreted. */
function Prose({ text }: { text: string }) {
  return (
    <>
      {tokens(text, /(\*\*[^*]+\*\*|`[^`]+`)/).map(({ part, at }) =>
        part.startsWith("**") && part.endsWith("**") ? (
          <strong key={at}>{part.slice(2, -2)}</strong>
        ) : part.startsWith("`") && part.endsWith("`") && part.length > 1 ? (
          <span key={at} className="code">
            {part.slice(1, -1)}
          </span>
        ) : (
          <span key={at}>{part}</span>
        ),
      )}
    </>
  );
}

/** The last few messages each way, newest at the bottom like the chat itself, scrolled there on open. */
function Conversation({ session, now }: { session: Session; now: number }) {
  const list = useRef<HTMLDivElement>(null);
  // Start at the newest message, scrolling only the conversation, never the panel around it.
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [session.recent]);
  return (
    <ScrollShadow ref={list} className="convo" hideScrollBar={false}>
      {session.recent.map((m) => (
        <div key={`${m.at}-${m.role}`} className={`msg msg-${m.role}`}>
          <div className="msg-head">
            {m.role === "agent" ? <ToolIcon tool={session.tool} model={session.model} size={13} /> : null}
            <span className="msg-who">{m.role === "agent" ? "Agent" : "You"}</span>
            <span className="msg-at num">{formatDuration(now - ms(m.at))} ago</span>
          </div>
          <div className="msg-text">
            <Prose text={m.text} />
          </div>
        </div>
      ))}
    </ScrollShadow>
  );
}

function Fact({ icon, tone, children, sub }: { icon: ReactNode; tone: string; children: ReactNode; sub?: ReactNode }) {
  return (
    <div className={`local-fact tone-${tone}`}>
      <span className="local-fact-icon">{icon}</span>
      <span className="local-fact-body">
        <span className="local-fact-main">{children}</span>
        {sub && <span className="local-fact-sub">{sub}</span>}
      </span>
    </div>
  );
}

/** The branch on this machine against what CI and master have seen: the things that make a green check stale. */
export function LocalCard({ local }: { local: LocalBranch }) {
  const name = local.worktree.split("/").at(-1) ?? "";
  // Claude Code's isolated subagent worktrees are named agent-<id>; the id means nothing to a person.
  const folder = name.startsWith("agent-") ? t("card.subagentWorktree") : name;
  const base = local.defaultBranch ?? t("card.defaultBranch");
  return (
    <div className="card">
      <div className="card-head">
        <span className="card-title">{t("card.thisMac")}</span>
        <span className="pill tone-muted">{folder}</span>
      </div>
      <div className="local-facts">
        {local.unpushed === null ? (
          <Fact icon={<CloudUploadIcon size={16} />} tone="attention">
            {t("card.neverPushed")}
          </Fact>
        ) : local.unpushed > 0 ? (
          <Fact icon={<CloudUploadIcon size={16} />} tone="attention" sub={t("card.olderCode")}>
            {t("card.unpushed", { n: local.unpushed })}
          </Fact>
        ) : (
          <Fact icon={<CheckmarkCircle02Icon size={16} />} tone="muted">
            {t("card.allPushed")}
          </Fact>
        )}
        {local.uncommitted === null ? null : local.uncommitted > 0 ? (
          <Fact icon={<PencilEdit02Icon size={16} />} tone="attention" sub={t("card.uncommittedSub")}>
            {t("card.uncommitted", { n: local.uncommitted })}
          </Fact>
        ) : (
          <Fact icon={<CheckmarkCircle02Icon size={16} />} tone="muted">
            {t("card.clean")}
          </Fact>
        )}
        {!local.mergeChecked ? null : local.conflicts.length > 0 ? (
          <Fact
            icon={<AlertCircleIcon size={16} />}
            tone="danger"
            sub={
              <span className="conflicts">
                {local.conflicts.map((f) => (
                  <span key={f}>{f}</span>
                ))}
              </span>
            }
          >
            {t("card.conflicts", { base, n: local.conflicts.length })}
          </Fact>
        ) : (
          <Fact icon={<GitBranchIcon size={16} />} tone="ready" sub={local.behindMaster === null ? t("card.behindUnread", { base }) : local.behindMaster ? t("card.behind", { base, n: local.behindMaster }) : t("card.upToDate", { base })}>
            {t("card.mergesCleanly", { base })}
          </Fact>
        )}
      </div>
    </div>
  );
}
