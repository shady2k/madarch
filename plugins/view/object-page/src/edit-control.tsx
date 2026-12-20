import { t } from "./messages.ts";
import type { ReactElement } from "react";
import { ChoiceMenu, Input, Textarea } from "@madarch/ui-primitives";
import type { EditableField } from "./schema-edit.ts";

const BOOL_OPTS = [
  { value: "", label: "—" },
  { value: "true", label: t("yes") },
  { value: "false", label: t("no") },
];

function ChoiceControl({
  field,
  value,
  onChange,
}: {
  readonly field: EditableField;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const options = field.kind === "boolean" ? BOOL_OPTS : (field.values ?? []).map((v) => ({ value: v, label: v }));
  const selected = field.kind === "boolean" ? value : value || (options[0]?.value ?? "");
  return <ChoiceMenu label={field.name} value={selected} options={options} onChange={onChange} />;
}

export function EditControl({
  field,
  value,
  onChange,
}: {
  readonly field: EditableField;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  if (field.kind === "boolean" || (field.kind === "enum" && field.values?.length)) {
    return <ChoiceControl field={field} value={value} onChange={onChange} />;
  }
  if (field.kind === "multiline") {
    return (
      <Textarea
        name={field.name}
        aria-label={field.name}
        rows={4}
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
      value={value}
      onChange={(e) => {
        onChange(e.target.value);
      }}
    />
  );
}
