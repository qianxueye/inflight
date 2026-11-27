import { Tooltip } from "@heroui/react";
import { type ComponentProps, type PointerEvent, type ReactNode, useState } from "react";
import { usePrUrl } from "../lib/context.ts";
import { tokens } from "../lib/text.ts";
import { TextTip } from "./Tips.tsx";

type TriggerProps = Omit<ComponentProps<typeof Tooltip.Trigger>, "children">;

/** A HeroUI tooltip whose trigger is the element itself, so absolutely placed marks keep their position. */
export function Hint({ content, children, disabled = false, ...trigger }: TriggerProps & { content: ReactNode; children?: ReactNode; disabled?: boolean }) {
  return (
    <Tooltip delay={200} closeDelay={0} isDisabled={disabled}>
      <Tooltip.Trigger {...trigger}>{children}</Tooltip.Trigger>
      <Tooltip.Content placement="top" className="max-w-xl break-normal text-sm">
        {content}
      </Tooltip.Content>
    </Tooltip>
  );
}

/** Single-line text that shows its full content on hover whenever it had to be cut. */
export function Truncate({ text, className = "" }: { text: string; className?: string }) {
  const [cut, setCut] = useState(false);
  return (
    <Hint
      content={<TextTip text={text} />}
      disabled={!cut}
      className={`truncate ${className}`}
      onPointerEnter={(e: PointerEvent<HTMLDivElement>) => setCut(e.currentTarget.scrollWidth > e.currentTarget.clientWidth)}
    >
      {text}
    </Hint>
  );
}

/** Text with every "#1234" turned into a link to that PR. */
export function Linked({ text }: { text: string }) {
  return (
    <>
      {tokens(text, /(#\d+)/).map(({ part, at }) => {
        const m = /^#(\d+)$/.exec(part);
        return m ? <PrLink key={at} n={Number(m[1])} /> : <span key={at}>{part}</span>;
      })}
    </>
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
