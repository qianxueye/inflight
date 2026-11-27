import {
  AlertCircleIcon,
  Loading03Icon,
  MinusSignIcon,
  PlusSignIcon,
  Queue01Icon,
  Rocket01Icon,
  ServerStack01Icon,
} from "@theexperiencecompany/gaia-icons/stroke-rounded";
import type { ComponentType } from "react";
import type { Summary, Tone } from "../lib/derive.ts";
import { formatClock } from "../lib/time.ts";
import "./TopBar.css";

export type GroupMode = "status" | "agent";

interface Props {
  summary: Summary;
  now: number;
  mode: GroupMode;
  onMode: (m: GroupMode) => void;
  onZoom: (factor: number) => void;
  onNow: () => void;
  onJump: (pr: number) => void;
}

interface Stat {
  n: number;
  label: string;
  tone: Tone;
  Icon: ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
  spin?: boolean;
}

export function TopBar({ summary, now, mode, onMode, onZoom, onNow, onJump }: Props) {
  const stats: Stat[] = [
    { n: summary.needs, label: "need you", tone: "attention", Icon: AlertCircleIcon },
    { n: summary.checks, label: "checks running", tone: "neutral", Icon: Loading03Icon, spin: true },
    { n: summary.shipping, label: "shipping", tone: "queue", Icon: ServerStack01Icon },
    { n: summary.shippedToday, label: "landed", tone: "live", Icon: Rocket01Icon },
  ];
  return (
    <header className="topbar">
      <div className="stats">
        {stats.map(({ n, label, tone, Icon, spin }) => (
          <div key={label} className={`stat${n === 0 ? " zero" : ""}`}>
            <span className={`stat-icon tone-${n ? tone : "muted"}`}>
              <Icon size={16} strokeWidth={1.9} className={spin && n ? "spin" : undefined} />
            </span>
            <span className="stat-n num">{n}</span>
            <span className="stat-label">{label}</span>
          </div>
        ))}
      </div>

      <div className="queue-lane">
        <span className="queue-title">
          <Queue01Icon size={16} strokeWidth={1.9} />
          Merge queue
        </span>
        {summary.queue.length === 0 && <span className="queue-empty">empty</span>}
        {summary.queue.map((q) => (
          <button type="button" key={q.pr} className={`queue-chip${q.slow ? " slow" : ""}`} onClick={() => onJump(q.pr)}>
            <span className="queue-pos num">{q.position}</span>
            <span className="num">#{q.pr}</span>
            {q.landsAt && <span className="queue-eta num">live ~{formatClock(q.landsAt)}</span>}
          </button>
        ))}
      </div>

      <div className="controls">
        <div className="segmented" role="tablist" aria-label="Group rows by">
          {(["status", "agent"] as const).map((m) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} className={mode === m ? "on" : ""} onClick={() => onMode(m)}>
              {m === "status" ? "By status" : "By agent"}
            </button>
          ))}
        </div>
        <div className="zoom">
          <button type="button" className="ctl icon" onClick={() => onZoom(1 / 1.4)} aria-label="Zoom out">
            <MinusSignIcon size={15} strokeWidth={2} />
          </button>
          <button type="button" className="ctl icon" onClick={() => onZoom(1.4)} aria-label="Zoom in">
            <PlusSignIcon size={15} strokeWidth={2} />
          </button>
        </div>
        <button type="button" className="ctl" onClick={onNow}>
          Now
        </button>
        <span className="stamp num">updated {formatClock(now)}</span>
      </div>
    </header>
  );
}
