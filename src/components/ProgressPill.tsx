import { DitherGradient } from "@/components/dither-kit/gradient";
import "./ProgressPill.css";

/** The dither starts this share of the done part before now, so solid runs into dither instead of stopping at a seam. */
const LEAD_IN_SHARE = 0.18;
const LEAD_IN_MAX_PX = 40;

/**
 * The inside of a stage still in progress: its fill, solid for the part done so far, dissolving in a dither from just
 * before now to where it should end. One pill, one colour, so elapsed and remaining read as one thing.
 */
export function ProgressPill({ doneWidth, doneLabel, restLabel }: { doneWidth: number; doneLabel: string | null; restLabel: string | null }) {
  const leadIn = Math.min(LEAD_IN_MAX_PX, doneWidth * LEAD_IN_SHARE);
  const solid = doneWidth - leadIn;
  return (
    <>
      <span className="pill-done" style={{ width: solid }} />
      <span className="pill-rest" style={{ left: solid }}>
        <DitherGradient from="currentColor" direction="right" cell={2} crisp />
      </span>
      {/* The dither's outline, open on the left where it joins the solid, so the part still to come reads as a shape. */}
      <span className="pill-outline" style={{ left: doneWidth }} />
      {doneLabel && (
        <span className="pill-label seg-label num" style={{ left: 0, width: doneWidth }}>
          {doneLabel}
        </span>
      )}
      {restLabel && (
        <span className="pill-label pill-rest-label num" style={{ left: doneWidth }}>
          {restLabel}
        </span>
      )}
    </>
  );
}
