import { STAGE_FILL, STAGE_LABEL } from "../lib/stage.ts";
import type { StageKind } from "../model.ts";
import "./Legend.css";

const SHOWN: StageKind[] = ["checks", "ready", "queue", "verify", "deploy"];
const NAMES: Partial<Record<StageKind, string>> = { ready: "Green, waiting on you", verify: "Master build" };

/** What every mark on the rail means, in the corner the rows already leave empty. */
export function Legend() {
  return (
    <div className="legend">
      {SHOWN.map((k) => (
        <span key={k} className="legend-item">
          <span className="sw" style={{ background: STAGE_FILL[k] }} />
          {NAMES[k] ?? STAGE_LABEL[k]}
        </span>
      ))}
      <span className="legend-item">
        <span className="sw" style={{ background: "var(--stage-failure)" }} />
        Failed
      </span>
      <span className="legend-item">
        <span className="sw sw-forecast" />
        Expected
      </span>
      <span className="legend-item">
        <span className="sw sw-agent" />
        Agent on it
      </span>
    </div>
  );
}
