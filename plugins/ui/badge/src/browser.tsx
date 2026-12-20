import { createElement, type ReactElement, type ReactNode } from "react";
import type { UiBadgeProps, UiBadgeVariant, UiReactComponentProps } from "@madarch/contract-ui";
import { cn, FACET_CLASSES } from "@madarch/ui-primitives";

const VARIANT_CLASSES: Readonly<Record<UiBadgeVariant, string>> = {
  outline: "border-[var(--border-strong)] bg-transparent text-muted",
  solid: "border-ink bg-ink text-page",
  neutral: "border-[var(--border-strong)] bg-[var(--surface-soft)] font-mono text-secondary",
  ...FACET_CLASSES,
};

export default function BadgePlugin({ context, props }: UiReactComponentProps<UiBadgeProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiBadgeProps;
  const variant: UiBadgeVariant = raw.variant ?? "outline";
  const status = Boolean(raw.status);
  const { variant: _v, status: _s, className, children, ref, ...rest } = raw;
  void [_v, _s];

  return createElement(
    "span",
    {
      ref,
      "data-variant": variant,
      "data-status": String(status),
      className: cn(
        "ui-badge inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-[var(--radius-pill)] border px-[6px] text-[var(--fs-badge)] font-medium leading-none",
        VARIANT_CLASSES[variant],
        status && "h-auto px-2 py-0.5 text-small leading-[1.35]",
        className,
      ),
      ...rest,
    },
    children as ReactNode,
  );
}
