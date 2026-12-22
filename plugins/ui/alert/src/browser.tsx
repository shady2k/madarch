import { createElement, type HTMLAttributes, type ReactElement, type ReactNode } from "react";
import { cn, type UiAlertProps, type UiAlertVariant, type UiReactComponentProps } from "@madarch/contract-ui";

const VARIANTS: Readonly<Record<UiAlertVariant, string>> = {
  default: "border border-line bg-[var(--surface-soft)]",
  warning: "border border-[var(--facet-key-line)] bg-[var(--facet-key-soft)]",
  problem: "border border-[var(--facet-risk-line)] bg-[var(--facet-risk-soft)]",
};

export default function AlertPlugin({ context, props }: UiReactComponentProps<UiAlertProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiAlertProps;
  const variant: UiAlertVariant = raw.variant ?? "default";
  const { variant: _v, title, className, children, ...rest } = raw;
  void _v;

  return createElement(
    "div",
    {
      role: "alert",
      "data-variant": variant,
      className: cn(
        "ui-alert rounded-[var(--radius-card)] px-4 py-3 text-small text-ink",
        VARIANTS[variant],
        className,
      ),
      ...(rest as HTMLAttributes<HTMLDivElement>),
    },
    title ? <h5 className="!m-0 text-small font-[600] leading-snug">{title}</h5> : null,
    <div className="mt-1 text-small text-secondary [&_p]:!m-0">{children as ReactNode}</div>,
  );
}
