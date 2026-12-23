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

function FieldInput(p: {
  readonly context: UiComponentContext;
  readonly field: EditableField;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const { context, field, value, onChange } = p;
  if (field.kind === "enum" && field.values?.length) {
    const options = field.values.map((v) => ({ value: v, label: v }));
    return <ChoiceField context={context} label={field.name} value={value} options={options} onChange={onChange} />;
  }
  if (field.kind === "boolean") {
    const options = [
      { value: "true", label: t("bool-true") },
      { value: "false", label: t("bool-false") },
    ];
    return <ChoiceField context={context} label={field.name} value={value || "false"} options={options} onChange={onChange} />;
  }
  if (field.kind === "multiline") {
    const Textarea = context.component<UiTextareaProps>("ui.textarea");
    return (
      <Textarea
        value={value}
        rows={4}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
    );
  }
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <Input
      type={field.kind === "number" ? "number" : "text"}
      value={value}
      onChange={(e) => {
        onChange(e.target.value);
      }}
    />
  );
}

function useEditState(ctx: UiComponentContext, loaded: LoadedObjectModel, schema: ParsedEditSchema, onSaved: () => void) {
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
    const outcome = await invokeFormWrite(() => ctx.invoke(`${loaded.prefix}.update`, input, ctx.signal));
    setBusy(false);
    if (outcome === "committed") onSaved();
    else setError(outcome === "rejected" ? t("update-conflict") : t("update-failed"));
  };
  return { draft, setDraft, busy, error, submit };
}

function EditFields(p: {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly fields: readonly EditableField[];
  readonly draft: Readonly<Record<string, string>>;
  readonly busy: boolean;
  readonly onField: (name: string, next: string) => void;
  readonly onCancel: () => void;
}): ReactElement {
  const [FieldLabel, Button] = [p.context.component<UiFieldLabelProps>("ui.field-label"), p.context.component<UiButtonProps>("ui.button")];
  return (
    <div className="flex flex-col gap-3">
      {p.fields.map((field) => (
        <FieldLabel key={field.name} stacked small emphasis>
          {fieldLabel(field.name, p.loaded.binding.owner, p.loaded.binding.collection.locales)}
          <FieldInput context={p.context} field={field} value={p.draft[field.name] ?? ""} onChange={(next) => p.onField(field.name, next)} />
        </FieldLabel>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="default" size="default" disabled={p.busy}>
          {p.busy ? t("saving") : t("save-changes")}
        </Button>
        <Button type="button" variant="outline" size="default" onClick={p.onCancel}>
          {t("cancel")}
        </Button>
      </div>
    </div>
  );
}

function EditFormInner(p: {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly onCancel: () => void;
  readonly onSaved: () => void;
}): ReactElement {
  const schema = parseEditSchema(p.loaded.rawSchema, p.loaded.binding.collection.fields);
  const editable = schema.fields.filter((f) => !f.immutable);
  const s = useEditState(p.context, p.loaded, schema, p.onSaved);
  const [Form, Alert] = [p.context.component<UiFormProps>("ui.form"), p.context.component<UiAlertProps>("ui.alert")];
  const onField = (name: string, next: string) => {
    if (!s.busy) s.setDraft((prev) => ({ ...prev, [name]: next }));
  };
  return (
    <div className="flex flex-col gap-3">
      {s.error ? <Alert variant="problem">{s.error}</Alert> : null}
      <Form
        onSubmit={(e) => {
          e.preventDefault();
          if (!s.busy) void s.submit();
        }}
      >
        <EditFields context={p.context} loaded={p.loaded} fields={editable} draft={s.draft} busy={s.busy} onField={onField} onCancel={p.onCancel} />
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
