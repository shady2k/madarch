import { createElement, type ButtonHTMLAttributes, type ReactElement, type ReactNode } from "react";
import type { UiButtonProps, UiButtonSize, UiButtonVariant, UiReactComponentProps } from "@madarch/contract-ui";
import { Button, cn, type ButtonProps } from "@madarch/ui-primitives";

function stripCustomProps(raw: UiButtonProps) {
  const {
    variant: _v,
    size: _s,
    fit: _f,
    disabled: _d,
    disabledReason: _dr,
    className: _c,
    children,
    type,
    ref,
    ...rest
  } = raw;
  void [_v, _s, _f, _d, _dr, _c];
  return { children, type, ref, rest };
}

function resolveButtonState(raw: UiButtonProps) {
  const variant: UiButtonVariant = raw.variant ?? "default";
  const size: UiButtonSize = raw.size ?? "default";
  const disabled = Boolean(raw.disabled);
  const fit = Boolean(raw.fit);
  const iconOnly = size === "icon" || size === "icon-sm";
  const disabledReason = disabled ? (raw.disabledReason ?? "") : "";
  return { variant, size, disabled, disabledReason, fit, className: cn(iconOnly && "p-0", raw.className) };
}

export default function ButtonPlugin({ context, props }: UiReactComponentProps<UiButtonProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiButtonProps;
  const state = resolveButtonState(raw);
  const { children, type, ref, rest } = stripCustomProps(raw);
  const dataAttrs = {
    "data-variant": state.variant,
    "data-size": state.size,
    "data-disabled": String(state.disabled),
    "data-fit": String(state.fit),
  };
  const buttonProps = {
    ref,
    type: type ?? "button",
    variant: state.variant,
    size: state.size,
    fit: state.fit,
    className: state.className,
    ...dataAttrs,
    ...(rest as Omit<ButtonHTMLAttributes<HTMLButtonElement>, "disabled">),
    disabled: state.disabled,
    disabledReason: state.disabledReason,
  } as ButtonProps & { readonly ref?: UiButtonProps["ref"] };

  return createElement(Button, buttonProps, children as ReactNode);
}
