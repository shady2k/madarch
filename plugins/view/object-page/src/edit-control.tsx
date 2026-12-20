import type { ReactElement } from "react";
import type { UiChoiceMenuProps, UiComponentContext, UiInputProps, UiTextareaProps } from "@madarch/contract-ui";
import type { EditableField } from "./schema-edit.ts";

const BOOL_OPTS = [
  { value: "", label: "—" },
  { value: "true", label: "true" },
  { value: "false", label: "false" },
];

function ChoiceControl({
  context,
  field,
  value,
  onChange,
}: {
  readonly context: UiComponentContext;
  readonly field: EditableField;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const options = field.kind === "boolean" ? BOOL_OPTS : (field.values ?? []).map((v) => ({ value: v, label: v }));
  const selected = field.kind === "boolean" ? value : value || (options[0]?.value ?? "");
  return <ChoiceMenu label={field.name} value={selected} options={options} onChange={onChange} />;
}

interface EditControlProps {
  readonly context: UiComponentContext;
  readonly field: EditableField;
  readonly value: string;
  readonly onChange: (next: string) => void;
}

export function EditControl({ context, field, value, onChange }: EditControlProps): ReactElement {
  if (field.kind === "boolean" || (field.kind === "enum" && field.values?.length)) {
    return <ChoiceControl context={context} field={field} value={value} onChange={onChange} />;
  }
  const handle = (e: { readonly target: { readonly value: string } }) => {
    onChange(e.target.value);
  };
  if (field.kind === "multiline") {
    const Textarea = context.component<UiTextareaProps>("ui.textarea");
    return <Textarea name={field.name} aria-label={field.name} rows={4} value={value} onChange={handle} />;
  }
  const Input = context.component<UiInputProps>("ui.input");
  const type = field.kind === "number" ? "number" : "text";
  return <Input name={field.name} aria-label={field.name} type={type} value={value} onChange={handle} />;
}
