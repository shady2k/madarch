import type { DetailsHTMLAttributes, HTMLAttributes } from "react";
import { gapClasses, spaceClasses, type Space, type SpaceAround } from "./spacing.ts";
import { cn, flags } from "./utils.ts";

interface DisclosureProps extends DetailsHTMLAttributes<HTMLDetailsElement> {
  readonly card?: boolean;
  readonly anchor?: boolean;
  readonly small?: boolean;
  readonly space?: SpaceAround;
}

export function Disclosure({ card, anchor, small, space, className, ...props }: DisclosureProps) {
  return (
    <details
      className={cn(
        flags([
          [card, "rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-3 text-ink"],
          [anchor, "scroll-mt-4"],
          [small, "text-small"],
        ]),
        spaceClasses(space),
        className,
      )}
      {...props}
    />
  );
}

interface DisclosureSummaryProps extends HTMLAttributes<HTMLElement> {
  readonly row?: boolean;
  readonly align?: "center" | "baseline";
  readonly full?: boolean;
  readonly muted?: boolean;
  readonly small?: boolean;
  readonly spacious?: boolean;
  readonly gapX?: Space;
  readonly gapY?: Space;
}

export function DisclosureSummary({
  row,
  align,
  full,
  muted,
  small,
  spacious,
  gapX,
  gapY,
  className,
  ...props
}: DisclosureSummaryProps) {
  return (
    <summary
      className={cn(
        "cursor-pointer rounded-[var(--radius-row)] hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink",
        flags([
          [row, "flex flex-wrap"],
          [align === "baseline", "items-baseline"],
          [align === "center", "items-center"],
          [full, "w-full"],
          [muted, "text-muted"],
          [small, "text-small"],
          [spacious, "py-3"],
        ]),
        gapClasses(undefined, gapX, gapY),
        className,
      )}
      {...props}
    />
  );
}
