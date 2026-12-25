import type { ReactElement, ReactNode } from "react";
import * as TogglePrimitive from "@radix-ui/react-toggle";
import { cn, type UiReactComponentProps, type UiToggleProps } from "@madarch/contract-ui";

const TOGGLE_CLASS =
  "ui-toggle inline-flex min-h-[var(--control-compact)] select-none items-center justify-center rounded-[var(--radius-control)] border border-transparent px-2 text-small text-secondary outline-none transition-colors duration-150 motion-reduce:transition-none hover:enabled:bg-[var(--surface-hover)] hover:enabled:text-ink focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-page data-[state=on]:border-[var(--border-strong)] data-[state=on]:bg-[var(--surface-active)] data-[state=on]:text-ink disabled:pointer-events-none disabled:opacity-50";

function rootProps(raw: UiToggleProps) {
  const {
    className: _className,
    children: _children,
    pressed,
    defaultPressed,
    onPressedChange,
    disabled,
    type,
    ...rest
  } = raw;
  void [_className, _children];
  return {
    ...(pressed === undefined ? {} : { pressed }),
    ...(defaultPressed === undefined ? {} : { defaultPressed }),
    ...(onPressedChange === undefined ? {} : { onPressedChange }),
    ...(disabled === undefined ? {} : { disabled }),
    type: type ?? "button",
    ...rest,
  };
}

export default function TogglePlugin({ context, props }: UiReactComponentProps<UiToggleProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiToggleProps;
  return (
    <TogglePrimitive.Root {...rootProps(raw)} className={cn(TOGGLE_CLASS, raw.className)}>
      {raw.children as ReactNode}
    </TogglePrimitive.Root>
  );
}
