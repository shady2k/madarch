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

function choiceOptions(
  field: EditableField,
  binding: UiObjectBinding,
): readonly { readonly value: string; readonly label: string }[] | undefined {
  if (field.kind === "enum" && field.values?.length) {
    return field.values.map((v) => ({
      value: v,
      label: declaredValueLabel(binding.owner, binding.collection.locales, v),
    }));
  }
  if (field.kind === "boolean") {
    return [
      { value: "true", label: t("bool-true") },
      { value: "false", label: t("bool-false") },
    ];
  }
  return undefined;
}

function ChoiceField(p: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly disabledReason?: string | null | undefined;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const Choice = p.context.component<UiChoiceMenuProps>("ui.choice-menu");
  return (
    <Choice
      label={p.label}
      value={p.value}
      options={p.options}
      onChange={p.onChange}
      {...(p.disabledReason ? { disabledReason: p.disabledReason } : {})}
    />
  );
}

function TextField(p: {
  readonly context: UiComponentContext;
  readonly kind: EditableField["kind"];
  readonly required: boolean;
  readonly value: string;
  readonly disabled?: boolean | undefined;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const handle = (e: { readonly target: { readonly value: string } }) => {
    p.onChange(e.target.value);
  };
  if (p.kind === "multiline" || p.kind === "list") {
    const Textarea = p.context.component<UiTextareaProps>("ui.textarea");
    return <Textarea value={p.value} rows={4} required={p.required} disabled={Boolean(p.disabled)} onChange={handle} />;
  }
  const Input = p.context.component<UiInputProps>("ui.input");
  return (
    <Input
      type={p.kind === "number" ? "number" : "text"}
      required={p.required}
      value={p.value}
      disabled={Boolean(p.disabled)}
      onChange={handle}
    />
  );
}

export function FieldInput(p: {
  readonly context: UiComponentContext;
  readonly field: EditableField;
  readonly binding: UiObjectBinding;
  readonly value: string;
  readonly disabled?: boolean | undefined;
  readonly disabledReason?: string | null | undefined;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const { context, field, value, disabled, disabledReason, onChange, binding } = p;
  const options = choiceOptions(field, binding);
  if (options) {
    const label = fieldLabel(field.name, binding.owner, binding.collection.locales);
    const current = field.kind === "boolean" ? value || "false" : value;
    return (
      <ChoiceField
        context={context}
        label={label}
        value={current}
        options={options}
        disabledReason={disabledReason}
        onChange={onChange}
      />
    );
  }
  return (
    <TextField
      context={context}
      kind={field.kind}
      required={field.required === true}
      value={value}
      disabled={disabled}
      onChange={onChange}
    />
  );
}
