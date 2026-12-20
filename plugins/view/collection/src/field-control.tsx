import type { ReactElement } from "react";
import type { UiChoiceMenuProps, UiComponentContext, UiInputProps, UiTextareaProps } from "@madarch/contract-ui";
import type { ParsedField } from "./schema-form.ts";

const BOOL_OPTIONS = [
  { value: "", label: "—" },
  { value: "true", label: "true" },
  { value: "false", label: "false" },
];

function ChoiceField({
  context,
  field,
  value,
  onChange,
}: {
  readonly context: UiComponentContext;
  readonly field: ParsedField;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const options =
    field.kind === "boolean" ? BOOL_OPTIONS : (field.values ?? []).map((item) => ({ value: item, label: item }));
  const selected = field.kind === "boolean" ? value : value || (options[0]?.value ?? "");
  return <ChoiceMenu label={field.name} value={selected} options={options} onChange={onChange} />;
}

interface FieldControlProps {
  readonly context: UiComponentContext;
  readonly field: ParsedField;
  readonly value: string;
  readonly onChange: (next: string) => void;
}

export function FieldControl({ context, field, value, onChange }: FieldControlProps): ReactElement {
  if (field.kind === "boolean" || (field.kind === "enum" && field.values?.length)) {
    return <ChoiceField context={context} field={field} value={value} onChange={onChange} />;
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
  const placeholder = field.kind === "list" ? "item1, item2" : "";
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
