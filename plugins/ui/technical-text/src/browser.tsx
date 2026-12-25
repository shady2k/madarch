import { createElement, type ReactElement, type ReactNode } from "react";
import { cn, type UiReactComponentProps, type UiTechnicalTextProps } from "@madarch/contract-ui";

export default function TechnicalTextComponent({
  context,
  props,
}: UiReactComponentProps<UiTechnicalTextProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiTechnicalTextProps;
  const { surface, inline, wrap, className, children, ...rest } = raw;
  const classes = cn(
    "ui-technical-text m-0 font-mono text-code leading-[var(--fs-code-line)]",
    wrap !== false ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre overflow-x-auto",
    surface === true &&
      "rounded-[var(--radius-code)] border border-line bg-[var(--surface-code)] p-3 text-[var(--code-ink)]",
    className,
  );
  const tag = inline === true ? "code" : "pre";
  return createElement(tag, { ...rest, className: classes }, children as ReactNode);
}
