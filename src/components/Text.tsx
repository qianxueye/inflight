import { Tooltip } from "@heroui/react";
import { type ComponentProps, type PointerEvent, type ReactNode, useState } from "react";
import { prRef, prUrl } from "../lib/pipeline.ts";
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

/** Text with every "#1234" turned into a link to that PR of `repo`, the repository the text is about. */
export function Linked({ text, repo }: { text: string; repo: string }) {
  return (
    <>
      {tokens(text, /(#\d+)/).map(({ part, at }) => {
        const m = /^#(\d+)$/.exec(part);
        return m ? <PrLink key={at} repo={repo} n={Number(m[1])} bare /> : <span key={at}>{part}</span>;
      })}
    </>
  );
}

/** Every PR number on the board opens that PR on GitHub; `bare` shows only "#12" where the repository is already said. */
export function PrLink({ repo, n, className = "", bare = false }: { repo: string; n: number; className?: string; bare?: boolean }) {
  return (
    <a className={`pr-link num ${className}`} href={prUrl(repo, n)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
      {bare ? `#${n}` : prRef(repo, n)}
    </a>
  );
}
