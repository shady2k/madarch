import { enumLabel } from "@madarch/contract-i18n";
import { displayLabel, t } from "./messages.ts";
import type { ReactElement } from "react";
import type { UiChoiceMenuProps, UiComponentContext, UiInputProps, UiTextareaProps } from "@madarch/contract-ui";
import type { CollectionPresentation } from "./sections.tsx";
import type { EditableField } from "./schema-edit.ts";

const boolOptions = () => [
  { value: "", label: "—" },
  { value: "true", label: t("yes") },
  { value: "false", label: t("no") },
];

function ChoiceControl({
  context,
  prefix,
  field,
  metadata,
  value,
  onChange,
}: {
  readonly context: UiComponentContext;
  readonly prefix: string;
  readonly field: EditableField;
  readonly metadata: CollectionPresentation;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const descriptor = context.operations.find(({ name }) => name === `${prefix}.list`);
  const label = (item: string) => enumLabel(descriptor?.owner ?? prefix, descriptor?.collection?.locales, item);
  const options =
    field.kind === "boolean" ? boolOptions() : (field.values ?? []).map((v) => ({ value: v, label: label(v) }));
  const selected = field.kind === "boolean" ? value : value || (options[0]?.value ?? "");
  return (
    <ChoiceMenu
      label={displayLabel(field.name, { owner: prefix, metadata })}
      value={selected}
      options={options}
      onChange={onChange}
    />
  );
}

interface EditControlProps {
  readonly context: UiComponentContext;
  readonly prefix: string;
  readonly field: EditableField;
  readonly metadata: CollectionPresentation;
  readonly value: string;
  readonly onChange: (next: string) => void;
}

export function EditControl({ context, prefix, field, metadata, value, onChange }: EditControlProps): ReactElement {
  if (field.kind === "boolean" || (field.kind === "enum" && field.values?.length)) {
    return (
      <ChoiceControl
        context={context}
        prefix={prefix}
        field={field}
        metadata={metadata}
        value={value}
        onChange={onChange}
      />
    );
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
