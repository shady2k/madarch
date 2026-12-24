import { localization } from "@madarch/contract-i18n";
import {
  record,
  type DispatchField,
  type OperationDispatch,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiFormFieldProps,
  type UiInputProps,
} from "@madarch/contract-ui";
import { KindsField, normalizeEntityKinds } from "./kinds.tsx";
import { t } from "./messages.ts";
import type { Row } from "./rows.tsx";

export const fieldValue = (input: unknown, path: readonly string[]): unknown =>
  path.reduce<unknown>((value, key) => record(value)?.[key], input);

const own = (row: Row | undefined, key: string) => (row && Object.hasOwn(row, key) ? row[key] : undefined);
export function setField(input: unknown, path: readonly string[], value: unknown): Row {
  const [key, ...rest] = path;
  if (!key) return record(input) ?? {};
  const row = record(input);
  if (!rest.length && value === undefined)
    return Object.fromEntries(Object.entries(row ?? {}).filter(([name]) => name !== key));
  return { ...row, [key]: rest.length ? setField(own(row, key), rest, value) : value };
}

function menu(
  ctx: UiComponentContext,
  label: string,
  value: string,
  options: UiChoiceMenuProps["options"],
  onChange: (value: string) => void,
  disabled: boolean,
  labelled = true,
) {
  const Choice = ctx.component<UiChoiceMenuProps>("ui.choice-menu");
  return (
    <Choice
      label={label}
      {...(labelled ? { labelled: true } : {})}
      value={value}
      options={options}
      onChange={onChange}
      {...(disabled ? { disabledReason: t("loading") } : {})}
    />
  );
}

type FieldMeta = {
  readonly placeholder?: string | undefined;
  readonly hint?: string | undefined;
  readonly error?: string | undefined;
  readonly required?: boolean | undefined;
};
type FieldControl = FieldMeta & {
  readonly ctx: UiComponentContext;
  readonly label: string;
  readonly value: unknown;
  readonly change: (value: unknown) => void;
  readonly disabled: boolean;
};
function optionalFieldProps(meta: FieldMeta) {
  return {
    ...(meta.placeholder !== undefined ? { placeholder: meta.placeholder } : {}),
    ...(meta.hint !== undefined ? { hint: meta.hint } : {}),
    ...(meta.error !== undefined ? { error: meta.error } : {}),
    ...(meta.required ? { required: true } : {}),
  };
}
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
      {menu(ctx, label, value, options, onChange, disabled, false)}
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

function fieldError(field: DispatchField, value: unknown, label: string): string | undefined {
  if (field.type !== "string" || !field.required) return undefined;
  return typeof value === "string" && value.trim() !== "" ? undefined : t("field-required", { label });
}
function fieldChange(field: DispatchField, input: Row, change: (input: Row) => void) {
  return (value: unknown) => {
    const next = field.type === "string" && !field.required && value === "" ? undefined : value;
    change(setField(input, field.path, next));
  };
}
function control(field: DispatchField, props: FieldControl, title: (key: string) => string) {
  if (field.type === "entity-kinds") return <KindsField {...props} />;
  if (field.type === "choice")
    return fieldMenu(
      props.ctx,
      props.label,
      typeof props.value === "string" ? props.value : (field.options[0]?.value ?? ""),
      field.options.map((option) => ({ value: option.value, label: title(option.label) })),
      props.change,
      props.disabled,
      props,
    );
  return textField(props);
}

export function normalizeDispatchInput(
  operations: UiComponentContext["operations"],
  schema: OperationDispatch,
  input: Row,
): Row {
  let next = input;
  for (const field of schema.fields) {
    if (field.type !== "entity-kinds") continue;
    const raw = fieldValue(next, field.path);
    const normalized = normalizeEntityKinds(operations, raw);
    if (normalized !== raw) next = setField(next, field.path, normalized);
  }
  return next;
}
export function DispatchFields({
  ctx,
  schema,
  input,
  change,
  disabled,
}: {
  ctx: UiComponentContext;
  schema: OperationDispatch;
  input: Row;
  change: (input: Row) => void;
  disabled: boolean;
}) {
  const lang = localization()?.language().split("-")[0] ?? "en";
  const optional = (key: string) => schema.locales[lang]?.[key] ?? schema.locales.en?.[key];
  const title = (key: string) => optional(key) ?? key;
  return schema.fields.map((field) => {
    const label = title(field.label);
    const value = fieldValue(input, field.path);
    const error = fieldError(field, value, label);
    const placeholder = optional(`${field.label}-placeholder`);
    const hint = optional(`${field.label}-hint`);
    const props: FieldControl = {
      ctx,
      label,
      value,
      change: fieldChange(field, input, change),
      disabled,
      ...(placeholder !== undefined ? { placeholder } : {}),
      ...(hint !== undefined ? { hint } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(field.type === "string" && field.required ? { required: true } : {}),
    };
    return (
      <div key={JSON.stringify(field.path)} className="min-w-0">
        {control(field, props, title)}
      </div>
    );
  });
}
