import { isValidElement, type ReactElement, type ReactNode } from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { cn, type UiReactComponentProps, type UiTooltipProps } from "@madarch/contract-ui";

const CONTENT_CLASS =
  "wiki-menu-layer max-w-[min(20rem,calc(100vw-2rem))] break-words rounded-[var(--radius-card)] border border-line bg-[var(--surface-menu)] px-2.5 py-1.5 text-small text-ink shadow-[var(--shadow-low)] outline-none [overflow-wrap:anywhere]";

function tooltipText(raw: UiTooltipProps): string {
  return raw.content ?? raw.title ?? raw.label ?? "";
}

function rootProps(raw: UiTooltipProps) {
  return {
    ...(raw.open === undefined ? {} : { open: raw.open }),
    ...(raw.defaultOpen === undefined ? {} : { defaultOpen: raw.defaultOpen }),
    ...(raw.onOpenChange === undefined ? {} : { onOpenChange: raw.onOpenChange }),
  };
}

function triggerNode(raw: UiTooltipProps, text: string): ReactElement {
  if (raw.trigger !== undefined) return raw.trigger;
  if (isValidElement(raw.children)) return raw.children;
  const child: ReactNode = typeof raw.children === "string" || typeof raw.children === "number" ? raw.children : text;
  return (
    <span className="ui-tooltip-trigger" tabIndex={0}>
      {child}
    </span>
  );
}

function contentLayout(raw: UiTooltipProps) {
  return {
    side: raw.side ?? "top",
    align: raw.align ?? "center",
    sideOffset: raw.sideOffset ?? 6,
    collisionPadding: 16,
    className: cn(CONTENT_CLASS, raw.className),
    "data-testid": raw.testId ?? raw["data-testid"],
  };
}

export default function TooltipPlugin({ context, props }: UiReactComponentProps<UiTooltipProps>): ReactElement | null {
  const raw = (props ?? context.props ?? {}) as UiTooltipProps;
  const text = tooltipText(raw);
  const trigger = triggerNode(raw, text);
  if (raw.disabled) return trigger;
  return (
    <TooltipPrimitive.Provider delayDuration={raw.delayDuration ?? 200} skipDelayDuration={0}>
      <TooltipPrimitive.Root {...rootProps(raw)}>
        <TooltipPrimitive.Trigger asChild>{trigger}</TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content {...contentLayout(raw)}>{text}</TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}
