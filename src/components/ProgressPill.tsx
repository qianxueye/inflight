import { DitherGradient } from "@/components/dither-kit/gradient";
import "./ProgressPill.css";

/**
 * The inside of a stage still in progress: solid for the part done so far, then a dither ramp for the part still
 * expected, thinning toward where it should end. One pill, so elapsed and remaining read as one thing.
 */
export function ProgressPill({ doneWidth, doneLabel, restLabel }: { doneWidth: number; doneLabel: string | null; restLabel: string | null }) {
  return (
    <>
      <span className="pill-done" style={{ width: doneWidth }}>
        {doneLabel && <span className="seg-label num">{doneLabel}</span>}
      </span>
      <span className="pill-rest" style={{ left: doneWidth }}>
        <DitherGradient from="currentColor" direction="right" cell={2} opacity={0.75} />
        {restLabel && <span className="pill-rest-label num">{restLabel}</span>}
      </span>
    </>
  );
}
