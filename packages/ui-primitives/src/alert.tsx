import { forwardRef, type HTMLAttributes } from "react";
import { spaceClasses, type SpaceAround } from "./spacing.ts";
import { cn } from "./utils.ts";

export type AlertVariant = "default" | "problem" | "warning";

const variants: Record<AlertVariant, string> = {
  default: "border border-line bg-[var(--surface-soft)]",
  warning: "border border-line border-s-4 border-s-[var(--facet-key)] bg-[var(--surface-soft)]",
  problem: "border border-[var(--facet-risk-line)] border-s-4 border-s-[var(--facet-risk)] bg-[var(--surface-soft)]",
};

export const Alert = forwardRef<
  HTMLDivElement,
  HTMLAttributes<HTMLDivElement> & { variant?: AlertVariant; space?: SpaceAround }
>(function Alert({ className, variant = "default", space, ...props }, ref) {
  return (
    <div
      ref={ref}
      role="alert"
      className={cn(
        "ui-alert rounded-[var(--radius-card)] px-4 py-3 text-small text-ink",
        variants[variant],
        spaceClasses(space),
        className,
      )}
      {...props}
    />
  );
});

export const AlertTitle = forwardRef<HTMLHeadingElement, HTMLAttributes<HTMLHeadingElement>>(function AlertTitle(
  { className, ...props },
  ref,
) {
  return <h5 ref={ref} className={cn("!m-0 text-small font-[600] leading-snug", className)} {...props} />;
});

export const AlertDescription = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function AlertDescription(
  { className, ...props },
  ref,
) {
  return <div ref={ref} className={cn("mt-1 text-small text-secondary [&_p]:!m-0", className)} {...props} />;
});
