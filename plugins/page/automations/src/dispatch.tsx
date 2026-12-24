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
import { KindsField } from "./kinds.tsx";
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

export function menu(
  ctx: UiComponentContext,
  label: string,
  value: string,
  options: UiChoiceMenuProps["options"],
  onChange: (value: string) => void,
  disabled: boolean,
) {
  const Choice = ctx.component<UiChoiceMenuProps>("ui.choice-menu");
  return (
    <Choice
      label={label}
      labelled
      value={value}
      options={options}
      onChange={onChange}
      {...(disabled ? { disabledReason: t("loading") } : {})}
    />
  );
}

type FieldControl = {
  ctx: UiComponentContext;
  label: string;
  value: unknown;
  change: (value: unknown) => void;
  disabled: boolean;
  placeholder?: string | undefined;
  hint?: string | undefined;
  error?: string | undefined;
};
export function textField({ ctx, label, value, change, disabled, placeholder, hint, error }: FieldControl) {
  const Input = ctx.component<UiInputProps>("ui.input");
  const Field = ctx.component<UiFormFieldProps>("ui.form-field");
  return (
    <Field
      label={label}
      {...(placeholder !== undefined ? { placeholder } : {})}
      {...(hint !== undefined ? { hint } : {})}
      {...(error !== undefined ? { error } : {})}
    >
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

function control(field: DispatchField, props: FieldControl, title: (key: string) => string) {
  if (field.type === "entity-kinds") return <KindsField {...props} />;
  if (field.type === "choice")
    return menu(
      props.ctx,
      props.label,
      typeof props.value === "string" ? props.value : (field.options[0]?.value ?? ""),
      field.options.map((option) => ({ value: option.value, label: title(option.label) })),
      props.change,
      props.disabled,
    );
  return textField(props);
}

function changeFor(field: DispatchField, input: Row, change: (input: Row) => void) {
  return (value: unknown) => {
    const next = field.type === "string" && !field.required && value === "" ? undefined : value;
    change(setField(input, field.path, next));
  };
}

function fieldProps(
  field: DispatchField,
  ctx: UiComponentContext,
  input: Row,
  change: (input: Row) => void,
  disabled: boolean,
  title: (key: string) => string,
  optional: (key: string) => string | undefined,
): FieldControl {
  const placeholder = optional(`${field.label}-placeholder`);
  const hint = optional(`${field.label}-hint`);
  return {
    ctx,
    label: title(field.label),
    value: fieldValue(input, field.path),
    change: changeFor(field, input, change),
    disabled,
    ...(placeholder !== undefined ? { placeholder } : {}),
    ...(hint !== undefined ? { hint } : {}),
  };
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
  const optional = (key: string): string | undefined => schema.locales[lang]?.[key] ?? schema.locales.en?.[key];
  const title = (key: string) => optional(key) ?? key;
  return schema.fields.map((field) => (
    <div key={JSON.stringify(field.path)}>
      {control(field, fieldProps(field, ctx, input, change, disabled, title, optional), title)}
    </div>
  ));
}
