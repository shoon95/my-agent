import { useLingui } from "@lingui/react/macro";
import { majorityDirection } from "@rakazo/chat-ui/text-direction";
import type { CardRow } from "@rakazo/core";
import type { AskRow } from "@rakazo/i18n/approval-card";
import { showAllLabel } from "@rakazo/i18n/approval-card";
import { Button, cn } from "@rakazo/ui-web";
import type { ComponentProps } from "react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useEventListener } from "../../lib/use-event-listener";

/**
 * Names at the edge and values inside it, also where a line wraps, so none passes for the other.
 * A value keeps its own direction, or `dir`: read right to left, an address such as 1@a.example
 * would show as another.
 */
export function AskRows({ rows, dir }: { rows: CardRow[]; dir?: "ltr" }) {
  return rows.map(({ name, text }, index) => (
    <span key={index} className="flex flex-wrap">
      {name === undefined ? null : (
        <span className="max-w-full font-sans font-medium text-muted-foreground">{`${name}: `}</span>
      )}
      <span
        className={cn(
          "min-w-0",
          name !== undefined && "ms-3 text-foreground",
          name !== undefined && text.includes("\n") && "basis-full border-s border-border ps-3",
        )}
      >
        <bdi dir={dir}>{text}</bdi>
      </span>
    </span>
  ));
}

/**
 * A card's detail, cut where it would push the answers away. What it does not show to its end is
 * named or counted right above the answers, since any value may be who a call reaches. That line
 * is held to two lines, so that the rows above it stay on the screen with the answers. A notice is
 * never cut, however long it is.
 */
export function AskDetail({
  rows: all,
  folded,
  ...props
}: ComponentProps<"pre"> & { rows: AskRow[]; folded?: boolean }) {
  const { t } = useLingui();
  const explains = all.filter((row) => row.explains);
  const rows = all.filter((row) => !row.explains);
  const ref = useRef<HTMLPreElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState({ height: 0, from: rows.length });
  const notice = rows.findIndex((row) => row.notice);
  const measure = useCallback(() => {
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    const drawn = [...(ref.current?.children ?? [])] as HTMLElement[];
    const ends = drawn.map((row) => row.offsetTop + row.offsetHeight);
    const height = Math.max(Math.min(18 * rem, window.innerHeight * 0.4), ends[notice] ?? 0);
    const from = ends.findIndex((end) => end > height);
    setCut({ height, from: from < 0 ? drawn.length : from });
  }, [notice]);
  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(measure);
    for (const row of ref.current?.children ?? []) observer.observe(row);
    return () => observer.disconnect();
  }, [measure]);
  useEventListener(window, "resize", measure);
  const hidden = folded ? rows : rows.slice(cut.from);
  return (
    <>
      {explains.map((row, index) => (
        <p
          key={index}
          dir={majorityDirection(row.text)}
          className="mt-1.5 break-words text-body leading-[1.5] text-foreground"
        >
          {row.text}
        </p>
      ))}
      <pre
        {...props}
        ref={ref}
        hidden={!rows.length || (folded && !open)}
        className={cn("relative overflow-clip whitespace-pre-wrap", props.className)}
        style={hidden.length && !folded && !open ? { maxHeight: cut.height } : undefined}
      >
        <AskRows rows={rows} />
      </pre>
      {hidden.length ? (
        <Button
          variant="ghost"
          size="sm"
          className="-ms-2 mt-1 h-auto max-w-full justify-start text-start whitespace-normal"
          aria-expanded={open}
          onClick={({ currentTarget }) => {
            flushSync(() => setOpen(!open));
            // Closing long details would leave a reader far below the card, and focus out of sight.
            if (open) currentTarget.scrollIntoView({ block: "center" });
          }}
        >
          <span className="line-clamp-2 min-w-0 break-words">
            {open ? t`Hide` : folded ? t`Details` : showAllLabel(hidden)}
          </span>
        </Button>
      ) : null}
    </>
  );
}
