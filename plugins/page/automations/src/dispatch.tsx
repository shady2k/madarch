import type { ReactNode } from "react";
import { localization } from "@madarch/contract-i18n";
import {
  type DispatchField,
  type OperationDispatch,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiFormFieldProps,
  type UiInputProps,
  type JsonValue,
} from "@madarch/contract-ui";
import { ChoiceListField, NumberField } from "./dispatch-extra.tsx";
import {
  applyDefaults,
  choiceOptions,
  fieldValue,
  fieldVisible,
  optionalFieldProps,
  pruneHiddenInput,
  setField,
  validNumberField,
  type FieldMeta,
} from "./dispatch-model.ts";
import { KindsField, normalizeEntityKinds } from "./kinds.tsx";
import { t } from "./messages.ts";
import type { Row } from "./rows.tsx";

type Json = JsonValue | undefined;

export { fieldValue, optionalFieldProps, setField };
export type { FieldMeta };

function menu(
  ctx: UiComponentContext,
  label: string,
  value: string,
  options: UiChoiceMenuProps["options"],
  onChange: (value: string) => void,
  disabled: boolean,
  labelled = true,
  className?: string,
) {
  const Choice = ctx.component<UiChoiceMenuProps>("ui.choice-menu");
  return (
    <Choice
      label={label}
      {...(labelled ? { labelled: true } : {})}
      {...(className ? { className } : {})}
      value={value}
      options={options}
      onChange={onChange}
      {...(disabled ? { disabledReason: t("loading") } : {})}
    />
  );
}

type FieldControl = FieldMeta & {
  readonly ctx: UiComponentContext;
  readonly label: string;
  readonly value: Json;
  readonly change: (value: Json) => void;
  readonly disabled: boolean;
};
export function fieldMenu(
  ctx: UiComponentContext,
  label: string,
  value: string,
  options: UiChoiceMenuProps["options"],
  onChange: (value: string) => void,
  disabled: boolean,
  meta: FieldMeta,
) {
  const Field = ctx.component<UiFormFieldProps>("ui.form-field");
  return (
    <Field label={label} {...optionalFieldProps(meta)}>
      {menu(ctx, label, value, options, onChange, disabled, false, "w-full")}
    </Field>
  );
}
export function textField({ ctx, label, value, change, disabled, ...meta }: FieldControl) {
  const Input = ctx.component<UiInputProps>("ui.input");
  const Field = ctx.component<UiFormFieldProps>("ui.form-field");
  return (
    <Field label={label} {...optionalFieldProps(meta)}>
      <Input
        disabled={disabled}
        value={typeof value === "string" ? value : ""}
        onChange={({ target }) => {
          change(target.value);
        }}
      />
    </Field>
  );
}

function fieldError(field: DispatchField, value: Json, label: string): string | undefined {
  if (field.type === "string" && field.required) {
    return typeof value === "string" && value.trim() !== "" ? undefined : t("field-required", { label });
  }
  return validNumberField(field, value) ? undefined : t("field-positive-int", { label });
}
function fieldChange(field: DispatchField, schema: OperationDispatch, input: Row, change: (input: Row) => void) {
  return (value: Json) => {
    const next = field.type === "string" && !field.required && value === "" ? undefined : value;
    change(pruneHiddenInput(schema, setField(input, field.path, next)));
  };
}
function control(field: DispatchField, props: FieldControl, title: (key: string) => string) {
  if (field.type === "entity-kinds") return <KindsField {...props} />;
  if (field.type === "choice") {
    return fieldMenu(
      props.ctx,
      props.label,
      typeof props.value === "string" ? props.value : (field.options[0]?.value ?? ""),
      choiceOptions(field.options, title),
      props.change,
      props.disabled,
      props,
    );
  }
  if (field.type === "choice-list") {
    return <ChoiceListField {...props} meta={props} options={choiceOptions(field.options, title)} />;
  }
  return field.type === "number" ? (
    <NumberField {...props} meta={props} min={field.min} max={field.max} />
  ) : (
    textField(props)
  );
}

export function normalizeDispatchInput(
  operations: UiComponentContext["operations"],
  schema: OperationDispatch,
  input: Row,
): Row {
  let next = applyDefaults(schema, pruneHiddenInput(schema, input));
  for (const field of schema.fields) {
    if (field.type !== "entity-kinds") continue;
    const raw = fieldValue(next, field.path);
    const normalized = normalizeEntityKinds(operations, raw);
    if (normalized !== raw) next = setField(next, field.path, normalized);
  }
  return pruneHiddenInput(schema, next);
}
type DispatchProps = {
  ctx: UiComponentContext;
  schema: OperationDispatch;
  input: Row;
  change: (input: Row) => void;
  disabled: boolean;
  availabilityNotice?: ReactNode;
};
export function DispatchFields({ ctx, schema, input, change, disabled, availabilityNotice }: DispatchProps) {
  const lang = localization()?.language().split("-")[0] ?? "en";
  const optional = (key: string) => schema.locales[lang]?.[key] ?? schema.locales.en?.[key];
  const title = (key: string) => optional(key) ?? key;
  const fields = schema.fields.filter((field) => fieldVisible(field, input));
  const availabilityPath = JSON.stringify(schema.availability?.when?.path);
  const availabilityField = fields.find((field) => JSON.stringify(field.path) === availabilityPath);
  return (
    <>
      {fields.map((field) => {
        const label = title(field.label);
        const value = fieldValue(input, field.path);
        const error = fieldError(field, value, label);
        const placeholder = optional(`${field.label}-placeholder`);
        const hint = optional(`${field.label}-hint`);
        const props: FieldControl = {
          ctx,
          label,
          value,
          change: fieldChange(field, schema, input, change),
          disabled,
          ...(placeholder !== undefined ? { placeholder } : {}),
          ...(hint !== undefined ? { hint } : {}),
          ...(error !== undefined ? { error } : {}),
          ...(field.type === "string" && field.required ? { required: true } : {}),
        };
        return (
          <div key={JSON.stringify(field.path)} className="grid min-w-0 gap-2">
            {control(field, props, title)}
            {field === availabilityField ? availabilityNotice : null}
          </div>
        );
      })}
      {availabilityField ? null : availabilityNotice}
    </>
  );
}
