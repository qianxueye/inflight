import { Minus, Plus } from "lucide-react";
import type { Summary } from "../lib/derive.ts";
import { formatClock } from "../lib/time.ts";
import "./TopBar.css";

interface Props {
  summary: Summary;
  now: number;
  onZoom: (dir: 1 | -1) => void;
  onNow: () => void;
}

export function TopBar({ summary, now, onZoom, onNow }: Props) {
  const facts: Array<{ n: number; text: string; tone: string }> = [
    { n: summary.needs, text: summary.needs === 1 ? "needs you" : "need you", tone: "attention" },
    { n: summary.checks, text: "running checks", tone: "neutral" },
    { n: summary.inQueue, text: "in the merge queue", tone: "neutral" },
    { n: summary.deploying, text: "deploying", tone: "neutral" },
  ];
  return (
    <header className="topbar">
      <div className="brand">
        <span className="wordmark">inflight</span>
        <span className="repo">gaia</span>
      </div>
      <div className="facts">
        {facts.map((f) => (
          <span key={f.text} className={`fact${f.n === 0 ? " zero" : ""}`}>
            <span className={`num fact-n tone-${f.n ? f.tone : "muted"}`}>{f.n}</span> {f.text}
          </span>
        ))}
        {summary.nextLanding && (
          <span className="fact">
            next live <span className="mono">#{summary.nextLanding.pr}</span>{" "}
            <span className="num">~{formatClock(summary.nextLanding.at)}</span>
          </span>
        )}
      </div>
      <div className="controls">
        <span className="stamp num">snapshot {formatClock(now)}</span>
        <button type="button" className="ctl" onClick={onNow}>
          Now
        </button>
        <div className="zoom">
          <button type="button" className="ctl icon" onClick={() => onZoom(-1)} aria-label="Zoom out">
            <Minus size={13} />
          </button>
          <button type="button" className="ctl icon" onClick={() => onZoom(1)} aria-label="Zoom in">
            <Plus size={13} />
          </button>
        </div>
      </div>
    </header>
  );
}
