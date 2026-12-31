import { useRef, useState, type ReactElement, type ReactNode } from "react";
import {
  createRequestId,
  invokeFormWrite,
  record,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiDetailInspectorProps,
  type UiFieldLabelProps,
  type UiFormProps,
  type UiFormActionsProps,
  type UiFormLayoutProps,
  type UiObjectBinding,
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

export async function writeObjectPatch(
  ctx: UiComponentContext,
  type: string,
  id: string,
  expectedVersion: number,
  patch: ReturnType<typeof buildPatch>,
) {
  const reads = await Promise.all(
    Object.keys(patch).map((field) => ctx.invoke("graph.text", { id, field }, ctx.signal)),
  );
  const fragments = reads.flatMap((read) => {
    const list = record(read)?.fragments;
    return Array.isArray(list) ? (list as unknown[]) : [];
  });
  return ctx.invoke(
    "graph.write",
    { key: createRequestId(), writes: [{ type, action: "update", input: { id, expectedVersion, patch }, fragments }] },
    ctx.signal,
  );
}

function useEditState(
  ctx: UiComponentContext,
  loaded: LoadedObjectModel,
  schema: ParsedEditSchema,
  onSaved: () => void,
) {
  const { rawEntity: original, revision } = useRef({
    rawEntity: loaded.rawEntity,
    revision: loaded.model.revision,
  }).current;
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
    const outcome = await invokeFormWrite(() =>
      writeObjectPatch(ctx, loaded.prefix, loaded.model.ref.id, revision, patch),
    );
    setBusy(false);
    if (outcome === "committed") onSaved();
    else setError(outcome === "conflict" ? t("update-conflict") : t("update-failed"));
  };
  return { draft, setDraft, busy, error, submit };
}

interface EditFieldsProps {
  readonly context: UiComponentContext;
  readonly binding: UiObjectBinding;
  readonly submitLabel?: string;
  readonly dialog?: boolean;
  readonly leading?: ReactNode;
  readonly fields: readonly EditableField[];
  readonly draft: Readonly<Record<string, string>>;
  readonly busy: boolean;
  readonly onField: (name: string, next: string) => void;
  readonly onCancel: () => void;
}

const DIALOG_FIELDS_CLASS = "-mx-1 -mt-1 min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pt-1 pb-3";

export function EditFields(p: EditFieldsProps): ReactElement {
  const [FieldLabel, Button] = [
    p.context.component<UiFieldLabelProps>("ui.field-label"),
    p.context.component<UiButtonProps>("ui.button"),
  ];
  const Fields = p.context.component<UiFormLayoutProps>("ui.form-layout");
  const Actions = p.context.component<UiFormActionsProps>("ui.form-actions");
  return (
    <>
      <Fields {...(p.dialog ? { className: DIALOG_FIELDS_CLASS } : {})}>
        {p.leading}
        {p.fields.map((field) => (
          <FieldLabel key={field.name} stacked small emphasis>
            {fieldLabel(field.name, p.binding.owner, p.binding.collection.locales)}
            {field.required ? <span aria-hidden="true"> *</span> : null}
            <FieldInput
              context={p.context}
              field={field}
              binding={p.binding}
              value={p.draft[field.name] ?? ""}
              onChange={(next) => {
                p.onField(field.name, next);
              }}
            />
          </FieldLabel>
        ))}
      </Fields>
      <Actions className={p.dialog ? "shrink-0 border-t border-line pt-3" : "shrink-0"}>
        <Button type="submit" variant="default" size="default" disabled={p.busy}>
          {p.busy ? t("saving") : (p.submitLabel ?? t("save-changes"))}
        </Button>
        <Button type="button" variant="outline" size="default" onClick={p.onCancel}>
          {t("cancel")}
        </Button>
      </Actions>
    </>
  );
}

function EditFormInner(p: {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly onCancel: () => void;
  readonly onSaved: () => void;
  readonly dialog?: boolean;
}): ReactElement {
  const schema = parseEditSchema(p.loaded.rawSchema, p.loaded.binding.collection.fields);
  const editable = schema.fields.filter((f) => !f.immutable);
  const s = useEditState(p.context, p.loaded, schema, p.onSaved);
  const [Form, Alert] = [p.context.component<UiFormProps>("ui.form"), p.context.component<UiAlertProps>("ui.alert")];
  const onField = (name: string, next: string) => {
    if (!s.busy) s.setDraft((prev) => ({ ...prev, [name]: next }));
  };
  return (
    <div className={p.dialog ? "flex min-h-0 flex-1 flex-col gap-3" : "flex flex-col gap-3"}>
      {s.error ? <Alert variant="problem">{s.error}</Alert> : null}
      <Form
        {...(p.dialog ? { dialog: true } : {})}
        onSubmit={(e) => {
          e.preventDefault();
          if (!s.busy) void s.submit();
        }}
      >
        <EditFields
          context={p.context}
          binding={p.loaded.binding}
          {...(p.dialog ? { dialog: true } : {})}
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
  readonly plain?: boolean;
  readonly dialog?: boolean;
}): ReactElement {
  const inner = (
    <EditFormInner
      context={p.context}
      loaded={p.loaded}
      onCancel={p.onCancel}
      onSaved={p.onSaved}
      {...(p.dialog ? { dialog: true } : {})}
    />
  );
  if (p.plain) return inner;
  const Inspector = p.context.component<UiDetailInspectorProps>("ui.detail-inspector");
  return <Inspector title={t("edit-object")} items={[]} form={inner} />;
}
