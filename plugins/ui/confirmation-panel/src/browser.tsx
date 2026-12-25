import { createElement, type HTMLAttributes, type ReactElement, type ReactNode } from "react";
import { cn, type UiConfirmationPanelProps, type UiReactComponentProps } from "@madarch/contract-ui";

const PANEL_CLASS =
  "mt-3 grid min-w-0 gap-2 rounded-[var(--radius-card)] border border-dashed border-ink bg-[var(--surface-soft)] p-4 text-small text-secondary [overflow-wrap:anywhere]";

export default function ConfirmationPanelPlugin({
  context,
  props,
}: UiReactComponentProps<UiConfirmationPanelProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiConfirmationPanelProps;
  const { className, children, ...rest } = raw;
  return createElement(
    "div",
    {
      role: "group",
      ...(rest as HTMLAttributes<HTMLDivElement>),
      className: cn(PANEL_CLASS, className),
    },
    children as ReactNode,
  );
}
