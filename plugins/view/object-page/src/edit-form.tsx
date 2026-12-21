import { t } from "./messages.ts";
import { useRef, useState, type ReactElement } from "react";
import {
  record,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiFieldLabelProps,
  type UiFormProps,
} from "@madarch/contract-ui";
import { checkUpdate } from "./check-update.ts";
import { EditControl } from "./edit-control.tsx";
import { buildInitialDraft, buildPatch, type EditableField, type ParsedEditSchema } from "./schema-edit.ts";

const checkMessages = {
  "update-absent": () => t("update-absent"),
  "update-present": () => t("update-present"),
  "update-conflict": () => t("update-conflict"),
};

interface EditBodyProps {
  readonly prefix: string;
  readonly context: UiComponentContext;
  readonly fields: readonly EditableField[];
  readonly draft: Readonly<Record<string, string>>;
  readonly saving: boolean;
  readonly checking: boolean;
  readonly onField: (name: string, next: string) => void;
  readonly onSubmit: (event: { preventDefault: () => void }) => void;
  readonly onCancel: () => void;
}

function EditFormBody({
  context,
  prefix,
  fields,
  draft,
  saving,
  checking,
  onField,
  onSubmit,
  onCancel,
}: EditBodyProps): ReactElement {
  const Form = context.component<UiFormProps>("ui.form");
  const FieldLabel = context.component<UiFieldLabelProps>("ui.field-label");
  return (
    <Form onSubmit={onSubmit}>
      <div className="flex flex-col gap-3">
        {fields.map((field) => (
          <FieldLabel key={field.name} stacked small emphasis>
            {field.name}
            <EditControl
              context={context}
              prefix={prefix}
              field={field}
              value={draft[field.name] ?? ""}
              onChange={(next) => {
                onField(field.name, next);
              }}
            />
          </FieldLabel>
        ))}
        <EditActions context={context} saving={saving} checking={checking} onCancel={onCancel} />
      </div>
    </Form>
  );
}

function EditActions({
  context,
  saving,
  checking,
  onCancel,
}: Pick<EditBodyProps, "context" | "saving" | "checking" | "onCancel">) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="submit" variant="default" size="default" disabled={saving} disabledReason={t("saving")}>
        {saving ? t("saving") : checking ? t("check-write") : t("save-changes")}
      </Button>
      <Button type="button" variant="outline" size="default" onClick={onCancel}>
        {t("cancel")}
      </Button>
    </div>
  );
}

interface EditFormProps {
  readonly context: UiComponentContext;
  readonly prefix: string;
  readonly id: string;
  readonly entity: Readonly<Record<string, unknown>>;
  readonly schema: ParsedEditSchema;
  readonly onSaved: () => void;
  readonly onCancel: () => void;
}

function updateError(error: unknown): string {
  return error instanceof Error ? error.message : t("update-failed");
}

function useEditSubmit({ context, prefix, id, entity, schema, onSaved }: EditFormProps) {
  const [draft, setDraft] = useState<Record<string, string>>(() => buildInitialDraft(schema, entity));
  const pending = useRef(false);
  const [uncertain, setUncertain] = useState<Record<string, unknown> | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (patch: Record<string, unknown>) => {
    const input = { requestId: crypto.randomUUID(), id, patch };
    const receipt = record(await context.invoke(`${prefix}.update`, input, context.signal));
    if (!receipt || !Object.hasOwn(receipt, "outcome") || receipt.outcome === "committed") onSaved();
    else {
      if (receipt.outcome !== "rolled_back") setUncertain(patch);
      setError(receipt.outcome === "rolled_back" ? t("write-rolled-back") : t("write-unknown"));
    }
  };
  const submit = async () => {
    if (pending.current) return;
    const patch = uncertain ?? buildPatch(schema, entity, draft);
    if (!Object.keys(patch).length) {
      setError(t("no-changes"));
      return;
    }
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      if (uncertain) {
        const check = await checkUpdate(context, prefix, id, entity, uncertain);
        if (check === "update-absent") setUncertain(null);
        setError(checkMessages[check]());
      } else await send(patch);
    } catch (err) {
      setError(uncertain ? t("write-check-failed") : updateError(err));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  return { draft, setDraft, saving, error, submit, checking: uncertain !== null };
}

function ObjectEditFormInner(props: EditFormProps): ReactElement {
  const state = useEditSubmit(props);
  const editable = props.schema.fields.filter((f) => !f.immutable);
  const Alert = props.context.component<UiAlertProps>("ui.alert");
  return (
    <div className="flex flex-col gap-3">
      {state.error ? <Alert variant="problem">{state.error}</Alert> : null}
      <EditFormBody
        context={props.context}
        prefix={props.prefix}
        fields={editable}
        draft={state.draft}
        saving={state.saving}
        onField={(name, next) => {
          state.setDraft((prev) => ({ ...prev, [name]: next }));
        }}
        checking={state.checking}
        onSubmit={(event) => {
          event.preventDefault();
          void state.submit();
        }}
        onCancel={props.onCancel}
      />
    </div>
  );
}

export function ObjectEditForm(props: EditFormProps): ReactElement {
  const Card = props.context.component("ui.card");
  return <Card title={t("edit-object")} content={<ObjectEditFormInner {...props} />} />;
}
