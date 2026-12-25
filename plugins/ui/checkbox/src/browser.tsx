import type { ReactElement } from "react";
import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import { cn, type UiCheckboxProps, type UiIconProps, type UiReactComponentProps } from "@madarch/contract-ui";

const CHECKBOX_CLASS =
  "ui-checkbox peer grid size-4 shrink-0 cursor-pointer place-items-center rounded-[var(--radius-control)] border border-[var(--text-muted)] bg-[var(--surface-soft)] text-ink outline-none transition-colors motion-reduce:transition-none hover:enabled:border-ink hover:enabled:bg-[var(--surface-hover)] focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-page disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-ink data-[state=indeterminate]:border-ink [&[data-state=checked]]:bg-[var(--surface-active)] [&[data-state=indeterminate]]:bg-[var(--surface-active)]";
const INDICATOR_CLASS = "ui-checkbox-indicator grid place-items-center text-ink";
const MARK_CLASS = "ui-checkbox-mark";

function rootProps(raw: UiCheckboxProps) {
  const {
    className: _className,
    checked,
    defaultChecked,
    onCheckedChange,
    name,
    value,
    required,
    disabled,
    ...rest
  } = raw;
  void _className;
  return {
    ...(checked === undefined ? {} : { checked }),
    ...(defaultChecked === undefined ? {} : { defaultChecked }),
    ...(onCheckedChange === undefined ? {} : { onCheckedChange }),
    ...(name === undefined ? {} : { name }),
    ...(value === undefined ? {} : { value }),
    ...(required === undefined ? {} : { required }),
    ...(disabled === undefined ? {} : { disabled }),
    ...rest,
  };
}

export default function CheckboxPlugin({ context, props }: UiReactComponentProps<UiCheckboxProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiCheckboxProps;
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <CheckboxPrimitive.Root {...rootProps(raw)} className={cn(CHECKBOX_CLASS, raw.className)}>
      <CheckboxPrimitive.Indicator className={INDICATOR_CLASS}>
        <Icon name="check" size={12} className={`${MARK_CLASS} ui-checkbox-mark-check`} />
        <Icon name="minus" size={12} className={`${MARK_CLASS} ui-checkbox-mark-minus`} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}
