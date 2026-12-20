import { forwardRef, type AnchorHTMLAttributes, type HTMLAttributes } from "react";
import { gapClasses, spaceClasses, type Space, type SpaceAround } from "./spacing.ts";
import { buildStackClass, omitStackProps, STACK_LAYOUT, type StackProps } from "./stack-styles.ts";
import { cn, flags } from "./utils.ts";

export { STACK_LAYOUT };

interface InlineGroupProps extends HTMLAttributes<HTMLDivElement> {
  readonly align?: "center" | "baseline";
  readonly flush?: boolean;
  readonly gap?: Space;
  readonly gapX?: Space;
  readonly gapY?: Space;
  readonly space?: SpaceAround;
}

export function InlineGroup({
  align = "center",
  flush,
  gap,
  gapX,
  gapY,
  space,
  className,
  ...props
}: InlineGroupProps) {
  const noGap = gap === undefined && gapX === undefined && gapY === undefined;
  const onlyGapX = gap === undefined && gapX !== undefined && gapY === undefined;
  return (
    <div
      className={cn(
        "flex flex-wrap",
        flags([
          [!flush, "mb-2"],
          [noGap, "gap-2"],
          [onlyGapX, "gap-y-2"],
          [align === "baseline", "items-baseline"],
          [align !== "baseline", "items-center"],
        ]),
        gapClasses(gap, gapX, gapY),
        spaceClasses(space),
        className,
      )}
      {...props}
    />
  );
}

export const CodeFrame = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function CodeFrame(
  { className, ...props },
  ref,
) {
  return (
    <div
      ref={ref}
      className={cn("source-view overflow-hidden rounded-[var(--radius-card)] border border-line", className)}
      {...props}
    />
  );
});

export function Preformatted(props: HTMLAttributes<HTMLPreElement>) {
  return <pre {...props} />;
}

export function FileTitle(props: HTMLAttributes<HTMLHeadingElement>) {
  return <h1 className="break-all font-mono text-h2" {...props} />;
}

export function TextLink({
  emphasis,
  className,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & { emphasis?: boolean }) {
  return (
    <a
      className={cn(
        "text-ink underline decoration-current underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2",
        emphasis && "font-medium",
        className,
      )}
      {...props}
    />
  );
}

export function Stack(allProps: StackProps) {
  const rest = omitStackProps(allProps);
  return allProps.unstyled ? <div {...rest} /> : <div className={buildStackClass(allProps)} {...rest} />;
}
