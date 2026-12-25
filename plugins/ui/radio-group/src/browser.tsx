import type { ReactElement } from "react";
import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { cn, type UiRadioGroupProps, type UiReactComponentProps } from "@madarch/contract-ui";
import { spaceClasses } from "./spacing.ts";

function valueProps(raw: UiRadioGroupProps) {
  return {
    ...(raw.value === undefined ? {} : { value: raw.value }),
    ...(raw.defaultValue === undefined ? {} : { defaultValue: raw.defaultValue }),
    ...(raw.onValueChange === undefined ? {} : { onValueChange: raw.onValueChange }),
    ...(raw.name === undefined ? {} : { name: raw.name }),
    ...(raw.required === undefined ? {} : { required: raw.required }),
    ...(raw.disabled === undefined ? {} : { disabled: raw.disabled }),
  };
}

function layoutProps(raw: UiRadioGroupProps, testId: string | undefined) {
  return {
    ...(raw.orientation === undefined ? {} : { orientation: raw.orientation }),
    ...(raw.loop === undefined ? {} : { loop: raw.loop }),
    ...(testId === undefined ? {} : { "data-testid": testId }),
  };
}

function rootProps(raw: UiRadioGroupProps, testId: string | undefined) {
  const { options: _options, space: _space, className: _className, ...rest } = raw;
  void [_options, _space, _className];
  return { ...rest, ...valueProps(raw), ...layoutProps(raw, testId) };
}

function RadioOption({
  option,
  disabled,
}: {
  readonly option: NonNullable<UiRadioGroupProps["options"]>[number];
  readonly disabled: boolean;
}) {
  return (
    <RadioGroupPrimitive.Item
      value={option.value}
      disabled={disabled || option.disabled === true}
      data-testid={option.testId}
      className="ui-radio-item"
    >
      <span className="ui-radio-indicator" aria-hidden="true">
        <RadioGroupPrimitive.Indicator className="ui-radio-dot" />
      </span>
      <span className="ui-radio-content">
        <span className="ui-radio-label">{option.label}</span>
        {option.description === undefined ? null : <span className="ui-radio-description">{option.description}</span>}
      </span>
    </RadioGroupPrimitive.Item>
  );
}

export default function RadioGroupPlugin({ context, props }: UiReactComponentProps<UiRadioGroupProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiRadioGroupProps;
  const testId = raw.testId ?? raw["data-testid"];
  return (
    <RadioGroupPrimitive.Root
      {...rootProps(raw, testId)}
      className={cn("ui-radio-group", spaceClasses(raw.space), raw.className)}
    >
      {raw.options.map((option) => (
        <RadioOption key={option.value} option={option} disabled={raw.disabled === true} />
      ))}
    </RadioGroupPrimitive.Root>
  );
}
