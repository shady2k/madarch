import type { HTMLAttributes } from "react";
import { gapClasses, spaceClasses, type Space, type SpaceAround } from "./spacing.ts";
import { cn, flags } from "./utils.ts";

export function BulletList({ className, ...props }: HTMLAttributes<HTMLUListElement>) {
  return <ul className={cn("list-disc pl-6", className)} {...props} />;
}

export function OrderedList({
  className,
  compact = false,
  ...props
}: HTMLAttributes<HTMLOListElement> & { compact?: boolean }) {
  return <ol className={cn("list-decimal pl-6", compact && "m-0 grid gap-1", className)} {...props} />;
}

export function PlainList({
  flush = false,
  grid = false,
  gap,
  space,
  className,
  ...props
}: HTMLAttributes<HTMLUListElement> & {
  readonly flush?: boolean;
  readonly grid?: boolean;
  readonly gap?: Space;
  readonly space?: SpaceAround;
}) {
  return (
    <ul
      className={cn(
        "ui-plain-list list-none",
        flush && "m-0 p-0",
        grid && "grid",
        gapClasses(gap),
        spaceClasses(space),
        className,
      )}
      {...props}
    />
  );
}

export function ListItem({
  variant,
  density,
  row = false,
  gap,
  small = false,
  muted = false,
  space,
  className,
  ...props
}: HTMLAttributes<HTMLLIElement> & {
  readonly variant?: "divided" | "trailing" | "card";
  readonly density?: "tight" | "normal" | "roomy";
  readonly row?: boolean;
  readonly gap?: Space;
  readonly small?: boolean;
  readonly muted?: boolean;
  readonly space?: SpaceAround;
}) {
  const classes = cn(
    flags([
      [variant === "divided", "border-b border-line last:border-b-0"],
      [variant === "trailing", "border-b border-line"],
      [variant === "card", "rounded-lg border border-line p-3"],
      [density === "tight", "py-1.5"],
      [density === "normal", "py-2"],
      [density === "roomy", "py-3"],
      [row, "flex flex-wrap items-center"],
      [small, "text-small"],
      [muted, "text-muted"],
    ]),
    gapClasses(gap),
    spaceClasses(space),
    className,
  );
  return <li {...(classes === "" ? {} : { className: classes })} {...props} />;
}
