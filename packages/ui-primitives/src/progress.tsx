import { forwardRef, type ComponentProps } from "react";
import * as ProgressPrimitive from "@radix-ui/react-progress";
import { cn } from "./utils.ts";

function clampProgress(value: number | null | undefined, max: number | undefined) {
  const limit = typeof max === "number" && Number.isFinite(max) && max > 0 ? max : 100;
  const current = typeof value === "number" && Number.isFinite(value) ? Math.min(limit, Math.max(0, value)) : null;
  const offset = current === null ? undefined : `translateX(-${String(100 - (current / limit) * 100)}%)`;
  return { limit, current, offset };
}

export const Progress = forwardRef<
  HTMLDivElement,
  ComponentProps<typeof ProgressPrimitive.Root> & { prominent?: boolean; thin?: boolean }
>(function Progress({ className, value, max, prominent, thin, ...props }, ref) {
  const { limit, current, offset } = clampProgress(value, max);
  return (
    <ProgressPrimitive.Root
      ref={ref}
      value={current}
      max={limit}
      className={cn(
        "relative h-2 w-full overflow-hidden rounded-[var(--radius-full)] bg-[var(--surface-active)]",
        prominent && "h-2.5",
        thin && "h-1.5",
        className,
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        className="h-full w-full bg-[var(--action-bg)] transition-transform motion-reduce:transition-none data-[state=indeterminate]:opacity-50"
        {...(offset !== undefined ? { style: { transform: offset } } : {})}
      />
    </ProgressPrimitive.Root>
  );
});
