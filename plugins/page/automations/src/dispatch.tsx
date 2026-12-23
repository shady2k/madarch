import { localization } from "@madarch/contract-i18n";
import {
  record,
  type DispatchField,
  type OperationDispatch,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiFieldLabelProps,
  type UiInputProps,
} from "@madarch/contract-ui";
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

function Kinds({ ctx, label, value, change, disabled }: FieldControl) {
  const Input = ctx.component<UiInputProps>("ui.input");
  const Label = ctx.component<UiFieldLabelProps>("ui.field-label");
  const selected = Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  const kinds = new Map<string, string>();
  for (const { entityKind, collection } of ctx.operations) {
    if (entityKind && collection) kinds.set(entityKind, collection.label);
  }
  for (const kind of selected) if (!kinds.has(kind)) kinds.set(kind, kind);
  return (
    <fieldset>
      <legend>{label}</legend>
      <p>{t("kind-help")}</p>
      {[...kinds].map(([kind, name]) => (
        <Label key={kind} inline>
          <Input
            type="checkbox"
            checked={selected.includes(kind)}
            disabled={disabled}
            onChange={({ target }) => {
              const next = target.checked ? [...selected, kind] : selected.filter((item) => item !== kind);
              change(next.length ? next : undefined);
            }}
          />
          {name}
        </Label>
      ))}
    </fieldset>
  );
}

type FieldControl = {
  ctx: UiComponentContext;
  label: string;
  value: unknown;
  change: (value: unknown) => void;
  disabled: boolean;
};
export function textField({ ctx, label, value, change, disabled }: FieldControl) {
  const Input = ctx.component<UiInputProps>("ui.input");
  const Label = ctx.component<UiFieldLabelProps>("ui.field-label");
  return (
    <Label stacked>
      {label}
      <Input
        disabled={disabled}
        value={typeof value === "string" ? value : ""}
        onChange={({ target }) => {
          change(target.value);
        }}
      />
    </Label>
  );
}

function control(field: DispatchField, props: FieldControl, title: (key: string) => string) {
  if (field.type === "entity-kinds") return <Kinds {...props} />;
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
  const title = (key: string) => schema.locales[lang]?.[key] ?? schema.locales.en?.[key] ?? key;
  return schema.fields.map((field) => (
    <div key={JSON.stringify(field.path)}>
      {control(
        field,
        {
          ctx,
          label: title(field.label),
          value: fieldValue(input, field.path),
          change: (value) => {
            change(
              setField(
                input,
                field.path,
                field.type === "string" && !field.required && value === "" ? undefined : value,
              ),
            );
          },
          disabled,
        },
        title,
      )}
    </div>
  ));
}
