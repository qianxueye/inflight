import {
  AlertCircleIcon,
  CancelCircleIcon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  Comment01Icon,
  AiBrain01Icon,
  ComputerTerminal01Icon,
  GitBranchIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  Loading03Icon,
  Queue01Icon,
  CloudUploadIcon,
  Globe02Icon,
  PackageIcon,
} from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { ComponentType } from "react";
import claudeCodeSvg from "simple-icons/icons/claudecode.svg?raw";
import type { StatusKind } from "../lib/derive.ts";
import { prStateLabel } from "../lib/explain.ts";
import { TOOL_NAME, workingTool } from "../lib/tools.ts";
import type { Row, Tone } from "../lib/derive.ts";
import { type CommitPlace, commitPlace } from "../lib/local-work.ts";
import type { Pr, Tool } from "../model.ts";
import "./icons.css";

interface IconProps {
  size?: number;
  className?: string;
}

const STATUS_ICON: Record<StatusKind, ComponentType<IconProps>> = {
  live: Globe02Icon,
  deploying: CloudUploadIcon,
  building: CloudUploadIcon,
  merged: GitMergeIcon,
  queued: Queue01Icon,
  checks: Loading03Icon,
  failed: AlertCircleIcon,
  ejected: AlertCircleIcon,
  green: CheckmarkCircle02Icon,
  threads: Comment01Icon,
  draft: GitPullRequestDraftIcon,
  working: AiBrain01Icon,
  held: AlertCircleIcon,
  open: Clock01Icon,
  committed: PackageIcon,
  closed: CancelCircleIcon,
};

const PLACE_ICON: Record<CommitPlace, ComponentType<{ size?: number }>> = {
  main: GitMergeIcon,
  pr: GitPullRequestIcon,
  pushed: CloudUploadIcon,
  committed: PackageIcon,
};

/** The mark of where a committed branch's work is: merged, in a PR, pushed, or only on this machine. */
export function PlaceIcon({ place, size = 13 }: { place: CommitPlace; size?: number }) {
  const Icon = PLACE_ICON[place];
  return <Icon size={size} />;
}

export function StatusIcon({ kind, size = 16 }: { kind: StatusKind; size?: number }) {
  const Icon = STATUS_ICON[kind];
  return <Icon size={size} className={kind === "checks" ? "spin" : undefined} />;
}

/** GitHub's own vocabulary: the icon says open, draft, merged or closed before any text does. */
export function PrStateIcon({ pr, size = 17 }: { pr: Pr; size?: number }) {
  const label = prStateLabel(pr);
  const Icon = pr.branchOnly
    ? GitBranchIcon
    : pr.state === "merged"
      ? GitMergeIcon
      : pr.state === "closed"
        ? GitPullRequestClosedIcon
        : pr.isDraft
          ? GitPullRequestDraftIcon
          : GitPullRequestIcon;
  const tone = pr.state === "open" ? (pr.isDraft ? "draft" : "open") : pr.state;
  return (
    <span className={`pr-icon ${tone}`} role="img" aria-label={label}>
      <Icon size={size} />
    </span>
  );
}

/** Claude Code's mark, read from its own SVG so the whole simple-icons set (12.8 MB) never loads. */
const CLAUDE_CODE_PATH = /\sd="([^"]+)"/.exec(claudeCodeSvg)?.[1] ?? "";
/** Claude Code's brand colour, as simple-icons records it. */
const CLAUDE_CODE_HEX = "#D97757";

function BrandPath({ path, size, color }: { path: string; size: number; color: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={color} aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

export function ToolIcon({ tool, size = 16 }: { tool: Tool; size?: number }) {
  const icon =
    tool === "conductor" ? (
      <img src="/brand/conductor.png" width={size} height={size} alt="" />
    ) : tool === "claude-code" ? (
      <BrandPath path={CLAUDE_CODE_PATH} size={size} color={CLAUDE_CODE_HEX} />
    ) : tool === "opencode" ? (
      <img src="/brand/opencode.png" width={size} height={size} alt="" />
    ) : (
      <ComputerTerminal01Icon size={size} />
    );
  return (
    <span className="tool-icon" title={TOOL_NAME[tool]} style={{ width: size, height: size }}>
      {icon}
    </span>
  );
}

const TONE_VAR: Record<Tone, string> = {
  neutral: "var(--text-2)",
  attention: "var(--attention)",
  ready: "var(--pr-open)",
  danger: "var(--danger)",
  live: "var(--live)",
  queue: "var(--queue)",
  ship: "var(--ship)",
  committed: "var(--committed)",
  merged: "var(--pr-merged)",
  muted: "var(--text-3)",
};

/** The colour of an agent tool's model family. */
export function toolTone(tool: Tool): string {
  return tool === "claude-code" ? "var(--agent-claude)" : tool === "codex" ? "var(--agent-codex)" : "var(--agent-other)";
}

/** The colour a row's end mark takes: the working agent's, else the status tone's. */
export function rowTone(row: Row): string {
  const tool = row.status.kind === "working" ? workingTool(row.sessions, row.pr.branchKey, row.pr.local) : null;
  return tool ? toolTone(tool) : TONE_VAR[row.status.tone];
}

/** A row's status icon; when an agent is working it is that agent's own mark. */
export function RowStatusIcon({ row, size = 16 }: { row: Row; size?: number }) {
  const tool = row.status.kind === "working" ? workingTool(row.sessions, row.pr.branchKey, row.pr.local) : null;
  if (tool) return <ToolIcon tool={tool} size={size} />;
  return row.status.kind === "committed" ? <PlaceIcon place={commitPlace(row.pr.local?.published)} size={size} /> : <StatusIcon kind={row.status.kind} size={size} />;
}
