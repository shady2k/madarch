import { t } from "./messages.ts";
import type { ReactElement } from "react";
import { ChoiceMenu, Input, Textarea } from "@madarch/ui-primitives";
import type { ParsedField } from "./schema-form.ts";

const boolOptions = () => [
  { value: "", label: "—" },
  { value: "true", label: t("yes") },
  { value: "false", label: t("no") },
];

function ChoiceField({
  field,
  value,
  onChange,
}: {
  readonly field: ParsedField;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const options =
    field.kind === "boolean" ? boolOptions() : (field.values ?? []).map((item) => ({ value: item, label: item }));
  const selected = field.kind === "boolean" ? value : value || (options[0]?.value ?? "");
  return <ChoiceMenu label={field.name} value={selected} options={options} onChange={onChange} />;
}

export function FieldControl({
  field,
  value,
  onChange,
}: {
  readonly field: ParsedField;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  if (field.kind === "boolean" || (field.kind === "enum" && field.values?.length)) {
    return <ChoiceField field={field} value={value} onChange={onChange} />;
  }
  if (field.kind === "multiline") {
    return (
      <Textarea
        name={field.name}
        aria-label={field.name}
        rows={3}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
    );
  }
  return (
    <Input
      name={field.name}
      aria-label={field.name}
      type={field.kind === "number" ? "number" : "text"}
      placeholder={field.kind === "list" ? t("list-placeholder") : ""}
      value={value}
      onChange={(e) => {
        onChange(e.target.value);
      }}
    />
  );
}
