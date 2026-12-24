import { useRef, useState, type ReactElement } from "react";
import {
  createRequestId,
  invokeFormWrite,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiFormActionsProps,
  type UiFormFieldProps,
  type UiFormLayoutProps,
  type UiFormProps,
} from "@madarch/contract-ui";
import { FieldInput } from "./edit-field.tsx";
import { fieldLabel, t } from "./messages.ts";
import type { LoadedObjectModel } from "./model.ts";
import {
  buildInitialDraft,
  buildPatch,
  parseEditSchema,
  type EditableField,
  type ParsedEditSchema,
} from "./schema-edit.ts";

function useEditState(
  ctx: UiComponentContext,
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
    const input = {
      id: loaded.model.ref.id,
      expectedVersion: loaded.model.revision,
      patch,
      requestId: createRequestId(),
    };
    const outcome = await invokeFormWrite(() => ctx.invoke(`${loaded.prefix}.update`, input, ctx.signal));
    setBusy(false);
    if (outcome === "committed") onSaved();
    else setError(outcome === "rejected" ? t("update-conflict") : t("update-failed"));
  };
  return { draft, setDraft, busy, error, submit };
}

function EditActions({
  context,
  busy,
  onCancel,
}: {
  readonly context: UiComponentContext;
  readonly busy: boolean;
  readonly onCancel: () => void;
}): ReactElement {
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Actions>
      <Button type="submit" variant="default" size="default" disabled={busy}>
        {busy ? t("saving") : t("save-changes")}
      </Button>
      <Button type="button" variant="outline" size="default" onClick={onCancel}>
        {t("cancel")}
      </Button>
    </Actions>
  );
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
  const Layout = p.context.component<UiFormLayoutProps>("ui.form-layout");
  const Field = p.context.component<UiFormFieldProps>("ui.form-field");
  return (
    <Layout>
      {p.fields.map((field) => {
        const label = fieldLabel(field.name, p.loaded.binding.owner, p.loaded.binding.collection.locales);
        return (
          <Field key={field.name} label={label} placeholder={label}>
            <FieldInput
              context={p.context}
              field={field}
              value={p.draft[field.name] ?? ""}
              onChange={(next) => {
                p.onField(field.name, next);
              }}
            />
          </Field>
        );
      })}
      <EditActions context={p.context} busy={p.busy} onCancel={p.onCancel} />
    </Layout>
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
        <EditFields
          context={p.context}
          loaded={p.loaded}
          fields={editable}
          draft={s.draft}
          busy={s.busy}
          onField={onField}
          onCancel={p.onCancel}
        />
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
