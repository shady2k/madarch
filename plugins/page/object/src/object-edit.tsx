import { useRef, useState, type ReactElement } from "react";
import {
  createRequestId,
  invokeFormWrite,
  type UiAlertProps,
  type UiButtonProps,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiFieldLabelProps,
  type UiFormProps,
  type UiInputProps,
  type UiTextareaProps,
} from "@madarch/contract-ui";
import { fieldLabel, t } from "./messages.ts";
import type { LoadedObjectModel } from "./model.ts";
import { buildInitialDraft, buildPatch, parseEditSchema, type EditableField, type ParsedEditSchema } from "./schema-edit.ts";

function FieldInput(p: {
  readonly context: UiComponentContext;
  readonly field: EditableField;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const { context, field, value, onChange } = p;
  if (field.kind === "enum" && field.values?.length) {
    const Choice = context.component<UiChoiceMenuProps>("ui.choice-menu");
    return (
      <Choice
        label={field.name}
        value={value}
        options={field.values.map((v) => ({ value: v, label: v }))}
        onSelect={onChange}
      />
    );
  }
  if (field.kind === "boolean") {
    const Choice = context.component<UiChoiceMenuProps>("ui.choice-menu");
    const options = [
      { value: "true", label: t("bool-true") },
      { value: "false", label: t("bool-false") },
    ];
    return <Choice label={field.name} value={value || "false"} options={options} onSelect={onChange} />;
  }
  if (field.kind === "multiline") {
    const Textarea = context.component<UiTextareaProps>("ui.textarea");
    return <Textarea value={value} rows={4} onChange={(e) => onChange(e.target.value)} />;
  }
  const Input = context.component<UiInputProps>("ui.input");
  return <Input type={field.kind === "number" ? "number" : "text"} value={value} onChange={(e) => onChange(e.target.value)} />;
}

function useEditState(
  context: UiComponentContext,
  loaded: LoadedObjectModel,
  schema: ParsedEditSchema,
  onSaved: () => void,
) {
  const original = useRef(loaded.rawEntity).current;
  const [draft, setDraft] = useState(() => buildInitialDraft(schema, original));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const patch = buildPatch(schema, original, draft);
    if (!Object.keys(patch).length) {
      setError(t("no-changes"));
      return;
    }
    setBusy(true);
    setError(null);
    const input = { id: loaded.model.ref.id, expectedVersion: loaded.model.revision, patch, requestId: createRequestId() };
    const outcome = await invokeFormWrite(context, `${loaded.prefix}.update`, input);
    setBusy(false);
    if (outcome === "committed") onSaved();
    else setError(outcome === "conflict" ? t("update-conflict") : t("update-failed"));
  };
  return { draft, setDraft, busy, error, submit };
}

function EditFormInner(p: {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly onCancel: () => void;
  readonly onSaved: () => void;
}): ReactElement {
  const { context, loaded, onCancel, onSaved } = p;
  const schema = parseEditSchema(loaded.rawSchema, loaded.binding.collection.fields);
  const editable = schema.fields.filter((f) => !f.immutable);
  const s = useEditState(context, loaded, schema, onSaved);
  const [Form, FieldLabel, Button, Alert] = [
    context.component<UiFormProps>("ui.form"),
    context.component<UiFieldLabelProps>("ui.field-label"),
    context.component<UiButtonProps>("ui.button"),
    context.component<UiAlertProps>("ui.alert"),
  ];
  return (
    <div className="flex flex-col gap-3">
      {s.error ? <Alert variant="problem">{s.error}</Alert> : null}
      <Form
        onSubmit={(e) => {
          e.preventDefault();
          if (!s.busy) void s.submit();
        }}
      >
        <div className="flex flex-col gap-3">
          {editable.map((field) => (
            <FieldLabel key={field.name} stacked small emphasis>
              {fieldLabel(field.name, loaded.binding.owner, loaded.binding.collection.locales)}
              <FieldInput
                context={context}
                field={field}
                value={s.draft[field.name] ?? ""}
                onChange={(next) => {
                  if (!s.busy) s.setDraft((prev) => ({ ...prev, [field.name]: next }));
                }}
              />
            </FieldLabel>
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="default" size="default" disabled={s.busy}>
              {s.busy ? t("saving") : t("save-changes")}
            </Button>
            <Button type="button" variant="outline" size="default" onClick={onCancel}>
              {t("cancel")}
            </Button>
          </div>
        </div>
      </Form>
    </div>
  );
}

export function ObjectEditForm(p: {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly onCancel: () => void;
  readonly onSaved: () => void;
}): ReactElement {
  const Card = p.context.component("ui.card");
  return <Card title={t("edit-object")} content={<EditFormInner {...p} />} />;
}
