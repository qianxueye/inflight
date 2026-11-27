import {
  AlertCircleIcon,
  CancelCircleIcon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  Comment01Icon,
  ComputerTerminal01Icon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  Loading03Icon,
  Queue01Icon,
  Rocket01Icon,
  ServerStack01Icon,
} from "@theexperiencecompany/gaia-icons/stroke-rounded";
import type { ComponentType } from "react";
import { siClaudecode, siOpencode } from "simple-icons";
import type { StatusKind } from "../lib/derive.ts";
import { TOOL_NAME } from "../lib/tools.ts";
import type { Pr, Tool } from "../model.ts";
import "./icons.css";

interface IconProps {
  size?: number;
  className?: string;
  strokeWidth?: number;
}

const STATUS_ICON: Record<StatusKind, ComponentType<IconProps>> = {
  live: Rocket01Icon,
  deploying: Rocket01Icon,
  building: ServerStack01Icon,
  merged: GitMergeIcon,
  queued: Queue01Icon,
  checks: Loading03Icon,
  failed: AlertCircleIcon,
  ejected: AlertCircleIcon,
  green: CheckmarkCircle02Icon,
  threads: Comment01Icon,
  draft: GitPullRequestDraftIcon,
  working: ComputerTerminal01Icon,
  open: Clock01Icon,
  closed: CancelCircleIcon,
};

export function StatusIcon({ kind, size = 15 }: { kind: StatusKind; size?: number }) {
  const Icon = STATUS_ICON[kind];
  return <Icon size={size} strokeWidth={1.8} className={kind === "checks" ? "spin" : undefined} />;
}

/** GitHub's own vocabulary: the icon says open, draft, merged or closed before any text does. */
export function PrStateIcon({ pr, size = 16 }: { pr: Pr; size?: number }) {
  if (pr.state === "merged") return <GitMergeIcon size={size} strokeWidth={1.8} className="pr-icon merged" />;
  if (pr.state === "closed") return <GitPullRequestClosedIcon size={size} strokeWidth={1.8} className="pr-icon closed" />;
  if (pr.isDraft) return <GitPullRequestDraftIcon size={size} strokeWidth={1.8} className="pr-icon draft" />;
  return <GitPullRequestIcon size={size} strokeWidth={1.8} className="pr-icon open" />;
}

function BrandPath({ path, size, color }: { path: string; size: number; color: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={color} aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

export function ToolIcon({ tool, size = 14 }: { tool: Tool; size?: number }) {
  const icon =
    tool === "conductor" ? (
      <img src="/brand/conductor.png" width={size} height={size} alt="" />
    ) : tool === "claude-code" ? (
      <BrandPath path={siClaudecode.path} size={size} color={`#${siClaudecode.hex}`} />
    ) : tool === "opencode" ? (
      <BrandPath path={siOpencode.path} size={size - 2} color="var(--text-2)" />
    ) : (
      <ComputerTerminal01Icon size={size} strokeWidth={1.8} />
    );
  return (
    <span className="tool-icon" title={TOOL_NAME[tool]}>
      {icon}
    </span>
  );
}
