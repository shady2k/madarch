import { createElement, type ReactElement, type ReactNode } from "react";
import {
  cn,
  FACET_CLASSES,
  type UiBadgeProps,
  type UiBadgeVariant,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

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
  const wrap = Boolean(raw.wrap);
  const { variant: _v, status: _s, wrap: _w, className, children, ref, ...rest } = raw;
  void [_v, _s, _w];

  return createElement(
    "span",
    {
      ref,
      "data-variant": variant,
      "data-status": String(status),
      ...(wrap ? { "data-wrap": "true" } : {}),
      className: cn(
        "ui-badge inline-flex items-center rounded-[var(--radius-pill)] border px-[6px] text-[var(--fs-badge)] font-medium",
        wrap
          ? "h-auto min-w-0 max-w-full shrink whitespace-normal [overflow-wrap:anywhere] py-0.5 leading-[1.35]"
          : "h-5 shrink-0 whitespace-nowrap leading-none",
        VARIANT_CLASSES[variant],
        status && "h-auto px-2 py-0.5 text-small leading-[1.35]",
        className,
      ),
      ...rest,
    },
    children as ReactNode,
  );
}
