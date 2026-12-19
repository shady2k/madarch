import { forwardRef, type ComponentProps } from "react";
import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { CircleIcon } from "lucide-react";
import { spaceClasses, type SpaceAround } from "./spacing.ts";
import { cn } from "./utils.ts";

export const RadioGroup = forwardRef<
  HTMLDivElement,
  ComponentProps<typeof RadioGroupPrimitive.Root> & { space?: SpaceAround }
>(function RadioGroup({ className, space, ...props }, ref) {
  return (
    <RadioGroupPrimitive.Root
      ref={ref}
      className={cn(
        "grid gap-2 [&[aria-invalid=true]_[role=radio]]:border-ink [&[aria-invalid=true]_[role=radio]]:ring-2 [&[aria-invalid=true]_[role=radio]]:ring-ink/30",
        spaceClasses(space),
        className,
      )}
      {...props}
    />
  );
});

export const RadioGroupItem = forwardRef<HTMLButtonElement, ComponentProps<typeof RadioGroupPrimitive.Item>>(
  function RadioGroupItem({ className, ...props }, ref) {
    return (
      <RadioGroupPrimitive.Item
        ref={ref}
        className={cn(
          "aspect-square size-4 shrink-0 cursor-pointer rounded-[var(--radius-full)] border border-[var(--text-muted)] bg-[var(--surface-card)] text-ink outline-none hover:enabled:border-ink hover:enabled:bg-[var(--surface-hover)] data-[state=checked]:border-ink data-[state=checked]:bg-[var(--surface-active)] focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-page aria-invalid:border-ink aria-invalid:ring-2 aria-invalid:ring-ink/30 disabled:cursor-not-allowed disabled:opacity-50",
          className,
        )}
        {...props}
      >
        <RadioGroupPrimitive.Indicator className="flex items-center justify-center">
          <CircleIcon aria-hidden="true" className="size-2 fill-current" />
        </RadioGroupPrimitive.Indicator>
      </RadioGroupPrimitive.Item>
    );
  },
);
