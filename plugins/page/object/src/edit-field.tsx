import type { ReactElement } from "react";
import type {
  UiChoiceMenuProps,
  UiComponentContext,
  UiInputProps,
  UiObjectBinding,
  UiTextareaProps,
} from "@madarch/contract-ui";
import { declaredValueLabel } from "@madarch/contract-i18n";
import { fieldLabel, t } from "./messages.ts";
import type { EditableField } from "./schema-edit.ts";

function ChoiceField(p: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly onChange: (next: string) => void;
}): ReactElement {
  const Choice = p.context.component<UiChoiceMenuProps>("ui.choice-menu");
  return <Choice label={p.label} value={p.value} options={p.options} onChange={p.onChange} />;
}

function TextField(p: {
  readonly context: UiComponentContext;
  readonly kind: EditableField["kind"];
  readonly required: boolean;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const handle = (e: { readonly target: { readonly value: string } }) => {
    p.onChange(e.target.value);
  };
  if (p.kind === "multiline" || p.kind === "list") {
    const Textarea = p.context.component<UiTextareaProps>("ui.textarea");
    return <Textarea value={p.value} rows={4} required={p.required} onChange={handle} />;
  }
  const Input = p.context.component<UiInputProps>("ui.input");
  return (
    <Input type={p.kind === "number" ? "number" : "text"} required={p.required} value={p.value} onChange={handle} />
  );
}

export function FieldInput(p: {
  readonly context: UiComponentContext;
  readonly field: EditableField;
  readonly binding: UiObjectBinding;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const { context, field, value, onChange, binding } = p;
  const {
    owner,
    collection: { locales },
  } = binding;
  const label = fieldLabel(field.name, owner, locales);
  if (field.kind === "enum" && field.values?.length) {
    const options = field.values.map((v) => ({ value: v, label: declaredValueLabel(owner, locales, v) }));
    return <ChoiceField context={context} label={label} value={value} options={options} onChange={onChange} />;
  }
  if (field.kind === "boolean") {
    const options = [
      { value: "true", label: t("bool-true") },
      { value: "false", label: t("bool-false") },
    ];
    return (
      <ChoiceField context={context} label={label} value={value || "false"} options={options} onChange={onChange} />
    );
  }
  return (
    <TextField
      context={context}
      kind={field.kind}
      required={field.required === true}
      value={value}
      onChange={onChange}
    />
  );
}
