import { useId, type ReactElement } from "react";
import {
  type UiComponentContext,
  type UiDateTimeLabels,
  type UiFieldLabelProps,
  type UiInputProps,
} from "@madarch/contract-ui";
import { parseUnit, unitText, type DateTimeParts } from "./model.ts";

type UnitField = "hour" | "minute" | "second";

function unitMax(field: UnitField): number {
  return field === "hour" ? 23 : 59;
}

function ClockField({
  context,
  field,
  value,
  labels,
  number,
}: {
  readonly context: UiComponentContext;
  readonly field: UnitField;
  readonly value: number;
  readonly labels: UiDateTimeLabels;
  readonly number: (field: UnitField, max: number, text: string) => void;
}): ReactElement {
  const Label = context.component<UiFieldLabelProps>("ui.field-label");
  const Input = context.component<UiInputProps>("ui.input");
  const id = useId();
  const inputId = `${id}-${field}`;
  const max = unitMax(field);
  return (
    <div className="ui-date-time-unit">
      <Label htmlFor={inputId} stacked small muted>
        {labels[field]}
      </Label>
      <Input
        id={inputId}
        type="number"
        min={0}
        max={max}
        value={unitText(value)}
        onChange={(event) => {
          number(field, max, event.currentTarget.value);
        }}
        data-testid={`date-time-${field}`}
        className="w-20"
      />
    </div>
  );
}

export function ClockInputs({
  context,
  parts,
  labels,
  setParts,
}: {
  readonly context: UiComponentContext;
  readonly parts: DateTimeParts;
  readonly labels: UiDateTimeLabels;
  readonly setParts: (parts: DateTimeParts) => void;
}): ReactElement {
  const number = (field: UnitField, max: number, text: string): void => {
    const held = parseUnit(text, max);
    if (held === undefined) return;
    setParts({ ...parts, [field]: held });
  };
  return (
    <div className="ui-date-time-time">
      {(["hour", "minute", "second"] as const).map((field) => (
        <ClockField key={field} context={context} field={field} value={parts[field]} labels={labels} number={number} />
      ))}
    </div>
  );
}
