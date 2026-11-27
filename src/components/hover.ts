import type { Marker, Pr, Session, Span } from "../model.ts";
import type { ForecastSegment } from "../lib/derive.ts";

export type HoverTarget =
  | { type: "span"; span: Span; pr: Pr }
  | { type: "marker"; marker: Marker }
  | { type: "forecast"; segment: ForecastSegment; pr: Pr }
  | { type: "activity"; session: Session; burst: [string, string] };

export interface HoverState {
  target: HoverTarget;
  x: number;
  y: number;
}

export type OnHover = (target: HoverTarget | null, e?: { clientX: number; clientY: number }) => void;
