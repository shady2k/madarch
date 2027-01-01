import type { UiChoiceMenuProps, UiComponentContext, UiFormFieldProps, UiInputProps } from "@madarch/contract-ui";
import { normalizeNumberInput, optionalFieldProps, type FieldMeta } from "./dispatch-model.ts";
import { t } from "./messages.ts";
import { type JsonValue } from "@madarch/contract-ui";

type Json = JsonValue | undefined;

type Props = {
  readonly ctx: UiComponentContext;
  readonly label: string;
  readonly value: Json;
  readonly change: (value: Json) => void;
  readonly disabled: boolean;
  readonly meta: FieldMeta;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly options?: UiChoiceMenuProps["options"];
};

export function NumberField({ ctx, label, value, change, disabled, meta, min, max }: Props) {
  const Input = ctx.component<UiInputProps>("ui.input");
  const Field = ctx.component<UiFormFieldProps>("ui.form-field");
  const text = typeof value === "number" || typeof value === "string" ? String(value) : "";
  return (
    <Field label={label} {...optionalFieldProps(meta)}>
      <Input
        type="number"
        disabled={disabled}
        value={text}
        {...(min !== undefined ? { min } : {})}
        {...(max !== undefined ? { max } : {})}
        onChange={({ target }) => {
          change(normalizeNumberInput(target.value));
        }}
      />
    </Field>
  );
}

function selectedOption(options: UiChoiceMenuProps["options"], value: Json): string {
  const raw = typeof value === "string" ? value : Array.isArray(value) && value.length > 0 ? String(value[0]) : "";
  return options.some((option) => option.value === raw) ? raw : "";
}
export function ChoiceListField({ ctx, label, value, change, disabled, meta, options = [] }: Props) {
  const Choice = ctx.component<UiChoiceMenuProps>("ui.choice-menu");
  const Field = ctx.component<UiFormFieldProps>("ui.form-field");
  return (
    <Field label={label} {...optionalFieldProps(meta)}>
      <Choice
        label={label}
        className="w-full"
        value={selectedOption(options, value)}
        options={options}
        onChange={(next) => {
          change(next === "" ? undefined : [next]);
        }}
        {...(disabled ? { disabledReason: t("loading") } : {})}
      />
    </Field>
  );
}
