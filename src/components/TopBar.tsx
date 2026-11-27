import { AlertCircleIcon, MinusSignIcon, PlusSignIcon, Rocket01Icon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { Summary } from "../lib/derive.ts";
import { formatClock } from "../lib/time.ts";
import "./TopBar.css";

export type GroupMode = "status" | "agent";

const NEXT_SHOWN = 4;

interface Props {
  summary: Summary;
  now: number;
  mode: GroupMode;
  onMode: (m: GroupMode) => void;
  onZoom: (factor: number) => void;
  onNow: () => void;
  onJump: (pr: number) => void;
}

export function TopBar({ summary, now, mode, onMode, onZoom, onNow, onJump }: Props) {
  const { ready, failing, review } = summary.needYou;
  const needs = ready + failing + review;
  const parts = [
    ready && `${ready} to queue`,
    failing && `${failing} failing with no agent`,
    review && `${review} in review`,
  ].filter(Boolean);
  return (
    <header className="topbar">
      <div className={`block needs${needs ? "" : " calm"}`}>
        <AlertCircleIcon size={18} />
        <span className="block-n num">{needs}</span>
        <span className="block-text">
          <span className="block-label">{needs === 1 ? "needs you" : "need you"}</span>
          <span className="block-sub">{parts.length ? parts.join(" · ") : "nothing waiting on you"}</span>
        </span>
      </div>

      <div className="block tb-next">
        <Rocket01Icon size={18} />
        <span className="block-text">
          <span className="block-label">Next to production</span>
          <span className="next-list">
            {summary.next.length === 0 && <span className="block-sub">nothing on its way</span>}
            {summary.next.slice(0, NEXT_SHOWN).map((n) => (
              <button key={n.pr} type="button" className="next-item" onClick={() => onJump(n.pr)}>
                <span className="num">#{n.pr}</span>
                <span className="num next-at">~{formatClock(n.at)}</span>
              </button>
            ))}
          </span>
        </span>
      </div>

      <div className="block landed">
        <span className="block-n num">{summary.landed}</span>
        <span className="block-text">
          <span className="block-label">landed</span>
          <span className="block-sub num">{summary.lastDeploy ? `last deploy ${formatClock(summary.lastDeploy)}` : "no deploy yet"}</span>
        </span>
      </div>

      <div className="controls">
        <div className="segmented" role="tablist" aria-label="Group rows by">
          {(["status", "agent"] as const).map((m) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} className={mode === m ? "on" : ""} onClick={() => onMode(m)}>
              {m === "status" ? "Pipeline" : "Agents"}
            </button>
          ))}
        </div>
        <div className="zoom">
          <button type="button" className="ctl icon" onClick={() => onZoom(1 / 1.4)} aria-label="Zoom out">
            <MinusSignIcon size={15} />
          </button>
          <button type="button" className="ctl icon" onClick={() => onZoom(1.4)} aria-label="Zoom in">
            <PlusSignIcon size={15} />
          </button>
        </div>
        <button type="button" className="ctl" onClick={onNow}>
          Now
        </button>
        <span className="stamp num">{formatClock(now)}</span>
      </div>
    </header>
  );
}
