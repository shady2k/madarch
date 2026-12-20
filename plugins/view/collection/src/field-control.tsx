import { enumLabel } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import type { ReactElement } from "react";
import type { UiChoiceMenuProps, UiComponentContext, UiInputProps, UiTextareaProps } from "@madarch/contract-ui";
import type { ParsedField } from "./schema-form.ts";

const boolOptions = () => [
  { value: "", label: "—" },
  { value: "true", label: t("yes") },
  { value: "false", label: t("no") },
];

function ChoiceField({
  context,
  prefix,
  field,
  value,
  onChange,
}: {
  readonly context: UiComponentContext;
  readonly prefix: string;
  readonly field: ParsedField;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const descriptor = context.operations.find(({ name }) => name === `${prefix}.list`);
  const label = (item: string) => enumLabel(descriptor?.owner ?? prefix, descriptor?.collection?.locales, item);
  const options =
    field.kind === "boolean"
      ? boolOptions()
      : (field.values ?? []).map((item) => ({ value: item, label: label(item) }));
  const selected = field.kind === "boolean" ? value : value || (options[0]?.value ?? "");
  return <ChoiceMenu label={field.name} value={selected} options={options} onChange={onChange} />;
}

interface FieldControlProps {
  readonly context: UiComponentContext;
  readonly prefix: string;
  readonly field: ParsedField;
  readonly value: string;
  readonly onChange: (next: string) => void;
}

export function FieldControl({ context, prefix, field, value, onChange }: FieldControlProps): ReactElement {
  if (field.kind === "boolean" || (field.kind === "enum" && field.values?.length)) {
    return <ChoiceField context={context} prefix={prefix} field={field} value={value} onChange={onChange} />;
  }
  const handle = (e: { readonly target: { readonly value: string } }) => {
    onChange(e.target.value);
  };
  if (field.kind === "multiline") {
    const Textarea = context.component<UiTextareaProps>("ui.textarea");
    return <Textarea name={field.name} aria-label={field.name} rows={3} value={value} onChange={handle} />;
  }
  const Input = context.component<UiInputProps>("ui.input");
  const type = field.kind === "number" ? "number" : "text";
  const placeholder = field.kind === "list" ? t("list-placeholder") : "";
  return (
    <Input
      name={field.name}
      aria-label={field.name}
      type={type}
      placeholder={placeholder}
      value={value}
      onChange={handle}
    />
  );
}
