import { displayLabel, t } from "./messages.ts";
import { useRef, useState, type ReactElement } from "react";
import {
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiFieldLabelProps,
  type UiFormProps,
} from "@madarch/contract-ui";
import { checkUpdate, prepareUpdate, sendUpdate, type UpdateInput } from "./check-update.ts";
import type { CollectionPresentation } from "./sections.tsx";
import { EditControl } from "./edit-control.tsx";
import { buildInitialDraft, buildPatch, type EditableField, type ParsedEditSchema } from "./schema-edit.ts";

const checkMessages = {
  "update-absent": () => t("update-absent"),
  "update-present": () => t("update-present"),
  "update-conflict": () => t("update-conflict"),
};
const writeMessages = {
  conflict: () => t("update-conflict"),
  rolled_back: () => t("write-rolled-back"),
  rejected: () => t("update-failed"),
  unknown: () => t("write-unknown"),
};
interface EditBodyProps {
  readonly prefix: string;
  readonly owner?: string;
  readonly metadata: CollectionPresentation;
  readonly context: UiComponentContext;
  readonly fields: readonly EditableField[];
  readonly draft: Readonly<Record<string, string>>;
  readonly saving: boolean;
  readonly checking: boolean;
  readonly onField: (name: string, next: string) => void;
  readonly onSubmit: (event: { preventDefault: () => void }) => void;
  readonly onCancel: () => void;
}
function EditFormBody(p: EditBodyProps): ReactElement {
  const { context, prefix, owner, metadata, fields, draft, saving, checking, onField, onSubmit, onCancel } = p;
  const Form = context.component<UiFormProps>("ui.form");
  const FieldLabel = context.component<UiFieldLabelProps>("ui.field-label");
  return (
    <Form onSubmit={onSubmit}>
      <div className="flex flex-col gap-3">
        {fields.map((field) => (
          <FieldLabel key={field.name} stacked small emphasis>
            {displayLabel(field.name, { owner: owner ?? prefix, metadata })}
            <EditControl
              context={context}
              prefix={owner ?? prefix}
              field={field}
              metadata={metadata}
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
  readonly owner?: string;
  readonly metadata: CollectionPresentation;
  readonly id: string;
  readonly entity: Readonly<Record<string, unknown>>;
  readonly schema: ParsedEditSchema;
  readonly onSaved: () => void;
  readonly onCancel: () => void;
}

function useEditSubmit({ context, prefix, id, entity, schema, onSaved }: EditFormProps) {
  const original = useRef(entity).current;
  const [draft, setDraft] = useState(() => buildInitialDraft(schema, original));
  const pending = useRef(false);
  const attempt = useRef<UpdateInput | null>(null);
  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState<{ saving: boolean; error: string | null }>({ saving: false, error: null });
  const send = async (patch: Record<string, unknown>) => {
    const input = (attempt.current ??= prepareUpdate(prefix, id, original.version, patch));
    const outcome = input ? await sendUpdate(context, prefix, input) : "conflict";
    setChecking(outcome === "unknown");
    attempt.current = outcome === "unknown" ? input : null;
    if (outcome === "committed") onSaved();
    else setStatus({ saving: false, error: writeMessages[outcome]() });
  };
  const submit = async () => {
    if (pending.current) return;
    const patch = attempt.current?.patch ?? buildPatch(schema, original, draft);
    if (!Object.keys(patch).length) {
      setStatus({ saving: false, error: t("no-changes") });
      return;
    }
    pending.current = true;
    setStatus({ saving: true, error: null });
    try {
      if (checking) {
        const check = await checkUpdate(context, prefix, id, original, patch);
        if (check === "update-absent") setChecking(false);
        setStatus({ saving: false, error: checkMessages[check]() });
      } else await send(patch);
    } catch {
      setStatus({ saving: false, error: t("write-check-failed") });
    } finally {
      pending.current = false;
      setStatus((state) => (state.saving ? { ...state, saving: false } : state));
    }
  };
  return { draft, setDraft, attempt, ...status, submit, checking };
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
        {...(props.owner ? { owner: props.owner } : {})}
        metadata={props.metadata}
        fields={editable}
        draft={state.draft}
        saving={state.saving}
        onField={(name, next) => {
          if (state.checking || state.saving) return;
          state.attempt.current = null;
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
