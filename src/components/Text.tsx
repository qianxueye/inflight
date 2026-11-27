import type { MouseEvent } from "react";
import { setHover } from "../lib/hover.ts";
import { usePrUrl } from "../lib/repo.ts";

/** Single-line text that shows its full content on hover whenever it had to be cut. */
export function Truncate({ text, className = "" }: { text: string; className?: string }) {
  const show = (e: MouseEvent<HTMLSpanElement>) => {
    const el = e.currentTarget;
    if (el.scrollWidth > el.clientWidth) setHover({ type: "text", text }, e);
  };
  return (
    <span className={`truncate ${className}`} onMouseEnter={show} onMouseMove={show} onMouseLeave={() => setHover(null)}>
      {text}
    </span>
  );
}

/** Every PR number on the board opens that PR on GitHub. */
export function PrLink({ n, className = "" }: { n: number; className?: string }) {
  const url = usePrUrl();
  return (
    <a className={`pr-link num ${className}`} href={url(n)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
      #{n}
    </a>
  );
}
