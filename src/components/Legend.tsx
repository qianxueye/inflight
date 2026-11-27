import { STAGE_FILL } from "../lib/stage.ts";
import type { StageKind } from "../model.ts";
import "./Legend.css";

const ITEMS: Array<[StageKind, string]> = [
  ["checks", "Checks"],
  ["ready", "Green, not queued"],
  ["queue", "Queue"],
  ["verify", "Master"],
  ["deploy", "Deploy"],
];

/** The five colours on the rail, nothing else; failures, forecasts and markers explain themselves on hover. */
export function Legend() {
  return (
    <div className="legend">
      {ITEMS.map(([k, name]) => (
        <span key={k} className="legend-item">
          <span className="sw" style={{ background: STAGE_FILL[k] }} />
          {name}
        </span>
      ))}
    </div>
  );
}
