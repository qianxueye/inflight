import { Button, Tooltip } from "@heroui/react";
import { AlertCircleIcon, CheckmarkCircle02Icon, Loading03Icon, RefreshIcon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import { useEffect, useState } from "react";
import { formatClock, formatDuration, ms } from "../lib/time.ts";
import type { RefreshState, RefreshStep, RefreshTrigger } from "../model.ts";
import "./RefreshButton.css";

const TRIGGER: Record<RefreshTrigger, string> = {
  startup: "the server starting",
  poll: "the five-minute check",
  webhook: "a GitHub webhook",
  button: "the Refresh button",
};

function StepRow({ step, wall }: { step: RefreshStep; wall: number }) {
  const took = (step.end ? ms(step.end) : wall) - ms(step.start);
  const state = step.failed ? "failed" : step.end ? "done" : "running";
  return (
    <div className={`refresh-step s-${state}`}>
      <span className="refresh-icon">
        {state === "failed" ? <AlertCircleIcon size={13} /> : state === "done" ? <CheckmarkCircle02Icon size={13} /> : <Loading03Icon size={13} className="spin" />}
      </span>
      <span className="refresh-name">{step.name}</span>
      <span className="refresh-detail num">{step.detail}</span>
      <span className="refresh-time num">{step.cached ? "cached" : formatDuration(took)}</span>
    </div>
  );
}

function RefreshTip({ refresh, wall, error }: { refresh: RefreshState | null; wall: number; error: string | null }) {
  if (!refresh) return <div className="tip">{error ?? "No GitHub refresh has run since this page opened."}</div>;
  const running = refresh.endedAt === null;
  const took = (refresh.endedAt ? ms(refresh.endedAt) : wall) - ms(refresh.startedAt);
  return (
    <div className="tip tip-wide refresh-tip">
      <div className="tip-head">
        <span className={`tip-title${refresh.error ? " tone-danger" : ""}`}>
          {running ? "Refreshing from GitHub" : refresh.error ? "Last refresh failed" : "Last refresh"}
        </span>
        <span className="tip-state num">{running ? `${formatDuration(took)} so far` : `${formatClock(ms(refresh.endedAt!))}, took ${formatDuration(took)}`}</span>
      </div>
      <p className="tip-lead">
        Started by {TRIGGER[refresh.trigger]}. Webhooks keep the board live; a refresh re-reads PRs, runs and jobs to catch anything they missed.
      </p>
      <div className="refresh-steps">
        {refresh.steps.map((s) => (
          <StepRow key={s.name} step={s} wall={wall} />
        ))}
      </div>
      {(refresh.error ?? error) && <div className="tip-dim tone-danger">{refresh.error ?? error}</div>}
    </div>
  );
}

const TICK_MS = 1_000;

/** This browser's clock, ticking every second only while `active`, so a running refresh's timers count up smoothly. */
function useTicking(active: boolean, wall: number): number {
  const [now, setNow] = useState(wall);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(id);
  }, [active]);
  return active ? Math.max(now, wall) : wall;
}

/** Refresh, with the server's refresh shown step by step: open while it runs, and on hover afterwards. */
export function RefreshButton({ refresh, wall, onRefresh }: { refresh: RefreshState | null; wall: number; onRefresh: () => Promise<void> }) {
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = hovered || pressed;
  const clock = useTicking(open && refresh?.endedAt === null, wall);
  const press = () => {
    setPressed(true);
    setError(null);
    onRefresh()
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setPressed(false));
  };
  return (
    <Tooltip isOpen={open} onOpenChange={setHovered} delay={200} closeDelay={0}>
      {/* The button is the tooltip's trigger itself; wrapping it would nest one focusable button in another. */}
      <Button size="sm" variant="tertiary" isPending={pressed} onPress={press} className={error ? "tone-danger" : undefined}>
        {!pressed && <RefreshIcon size={15} />}
        {pressed ? "Refreshing" : error ? "Refresh failed" : "Refresh"}
      </Button>
      <Tooltip.Content placement="bottom end" className="max-w-xl break-normal text-sm">
        <RefreshTip refresh={refresh} wall={clock} error={error} />
      </Tooltip.Content>
    </Tooltip>
  );
}
