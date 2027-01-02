import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import {
  record,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiDetailInspectorProps,
  type UiFieldLabelProps,
  type UiFormActionsProps,
  type UiFormLayoutProps,
  type UiFormProps,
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

import { createWriteEnvelope, usePendingWrite, usePendingWriteStore, type PendingWriteStore } from "./pending-write.ts";

type EditDraft = Readonly<Record<string, string>>;
export type PendingEditStore = PendingWriteStore<EditDraft>;

export function usePendingEditStore(): PendingEditStore {
  return usePendingWriteStore<EditDraft>();
}

async function readPatchFragments(
  ctx: UiComponentContext,
  id: string,
  patch: Readonly<Record<string, unknown>>,
): Promise<readonly unknown[]> {
  const reads = await Promise.all(
    Object.keys(patch).map((field) => ctx.invoke("graph.text", { id, field }, ctx.signal)),
  );
  return reads.flatMap((read) => {
    const list = record(read)?.fragments;
    return Array.isArray(list) ? (list as unknown[]) : [];
  });
}

export async function writeObjectPatch(
  ctx: UiComponentContext,
  type: string,
  id: string,
  expectedVersion: number,
  patch: ReturnType<typeof buildPatch>,
) {
  const write = await preparePatch(ctx, type, id, expectedVersion, patch);
  const envelope = createWriteEnvelope(write);
  return ctx.invoke(envelope.operation, envelope.body, ctx.signal);
}

async function preparePatch(
  ctx: UiComponentContext,
  type: string,
  id: string,
  expectedVersion: number,
  patch: ReturnType<typeof buildPatch>,
) {
  const fragments = await readPatchFragments(ctx, id, patch);
  return { type, action: "update" as const, input: { id, expectedVersion, patch }, fragments };
}

function editFailureMessage(outcome: string): string {
  return outcome === "conflict" || outcome === "rolled_back" ? t("update-conflict") : t("update-failed");
}

function useEditDraft(store: PendingEditStore, storeKey: string, loaded: LoadedObjectModel, schema: ParsedEditSchema) {
  const storedDraft = store.get(storeKey)?.draft;
  const originalRef = useRef(loaded.rawEntity);
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    storedDraft ? { ...storedDraft } : buildInitialDraft(schema, originalRef.current),
  );
  useEffect(() => {
    if (store.get(storeKey) || loaded.rawEntity === originalRef.current) return;
    originalRef.current = loaded.rawEntity;
    setDraft(buildInitialDraft(schema, loaded.rawEntity));
  }, [store, storeKey, loaded.rawEntity, loaded.model.revision]);

  return { draft, setDraft, originalRef };
}

function submitNewEdit(
  p: {
    readonly ctx: UiComponentContext;
    readonly loaded: LoadedObjectModel;
    readonly schema: ParsedEditSchema;
    readonly original: Readonly<Record<string, unknown>>;
    readonly draft: EditDraft;
    readonly setError: (msg: string) => void;
  },
  submit: ReturnType<typeof usePendingWrite<EditDraft>>["submit"],
) {
  const patch = buildPatch(p.schema, p.original, p.draft);
  if (!Object.keys(patch).length) {
    p.setError(t("no-changes"));
    return;
  }
  const { prefix, model } = p.loaded;
  return submit({
    prepare: () => preparePatch(p.ctx, prefix, model.ref.id, model.revision, patch),
    draft: { ...p.draft },
  });
}

function useEditState(
  store: PendingEditStore,
  ctx: UiComponentContext,
  loaded: LoadedObjectModel,
  schema: ParsedEditSchema,
  onSaved: () => void,
  onNewIntent?: () => void,
) {
  const { prefix, model } = loaded;
  const storeKey = JSON.stringify(["update", prefix, model.ref.id]);
  const write = usePendingWrite(store, storeKey, ctx);
  const { draft, setDraft, originalRef } = useEditDraft(store, storeKey, loaded, schema);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const outcome = write.unknown
      ? await write.submit()
      : await submitNewEdit({ ctx, loaded, schema, original: originalRef.current, draft, setError }, write.submit);
    if (!outcome) return;
    setError(outcome === "unknown" || outcome === "committed" ? null : editFailureMessage(outcome));
    if (outcome === "committed") onSaved();
  };
  return {
    ...write,
    draft: write.pending?.draft ?? draft,
    setDraft,
    error,
    submit,
    resetPending: () => {
      write.discard();
      setError(null);
      onNewIntent?.();
    },
  };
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
  readonly locked?: boolean;
  readonly onNewIntent?: () => void;
  readonly onField: (name: string, next: string) => void;
  readonly onCancel: () => void;
}

const DIALOG_FIELDS_CLASS = "-mx-1 -mt-1 min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pt-1 pb-3";

function EditActionsButtons(p: {
  readonly context: UiComponentContext;
  readonly busy: boolean;
  readonly submitLabel?: string | undefined;
  readonly onNewIntent?: (() => void) | undefined;
  readonly onCancel: () => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <>
      <Button type="submit" variant="default" size="default" disabled={p.busy}>
        {p.busy ? t("saving") : (p.submitLabel ?? t("save-changes"))}
      </Button>
      {p.onNewIntent ? (
        <Button type="button" variant="outline" size="default" disabled={p.busy} onClick={p.onNewIntent}>
          {t("new-intent")}
        </Button>
      ) : null}
      <Button type="button" variant="outline" size="default" onClick={p.onCancel}>
        {t("cancel")}
      </Button>
    </>
  );
}

export function EditFields(p: EditFieldsProps): ReactElement {
  const FieldLabel = p.context.component<UiFieldLabelProps>("ui.field-label");
  const Fields = p.context.component<UiFormLayoutProps>("ui.form-layout");
  const Actions = p.context.component<UiFormActionsProps>("ui.form-actions");
  const locked = Boolean(p.locked);
  const disabledReason = locked ? t("update-unknown") : null;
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
              disabled={p.busy || locked}
              disabledReason={disabledReason}
              onChange={(next) => {
                p.onField(field.name, next);
              }}
            />
          </FieldLabel>
        ))}
      </Fields>
      <Actions className={p.dialog ? "shrink-0 border-t border-line pt-3" : "shrink-0"}>
        <EditActionsButtons
          context={p.context}
          busy={p.busy}
          submitLabel={p.submitLabel}
          onNewIntent={p.onNewIntent}
          onCancel={p.onCancel}
        />
      </Actions>
    </>
  );
}

function EditFormAlerts(p: {
  readonly context: UiComponentContext;
  readonly unknown: boolean;
  readonly error: string | null;
}): ReactElement {
  const Alert = p.context.component<UiAlertProps>("ui.alert");
  return (
    <>
      {p.unknown ? <Alert variant="warning">{t("update-unknown")}</Alert> : null}
      {p.error ? <Alert variant="problem">{p.error}</Alert> : null}
    </>
  );
}

interface EditFormInnerProps {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly pendingEdits: PendingEditStore;
  readonly onCancel: () => void;
  readonly onSaved: () => void;
  readonly onNewIntent?: (() => void) | undefined;
  readonly dialog?: boolean;
}

function EditFormInner(p: EditFormInnerProps): ReactElement {
  const schema = parseEditSchema(p.loaded.rawSchema, p.loaded.binding.collection.fields);
  const editable = schema.fields.filter((f) => !f.immutable);
  const s = useEditState(p.pendingEdits, p.context, p.loaded, schema, p.onSaved, p.onNewIntent);
  const Form = p.context.component<UiFormProps>("ui.form");
  const onField = (name: string, next: string) => {
    if (!s.busy && !s.unknown) s.setDraft((prev) => ({ ...prev, [name]: next }));
  };
  const extra = s.unknown ? { submitLabel: t("retry-save"), onNewIntent: s.resetPending } : {};
  const cls = p.dialog ? "flex min-h-0 flex-1 flex-col gap-3" : "flex flex-col gap-3";
  return (
    <div className={cls}>
      <EditFormAlerts context={p.context} unknown={s.unknown} error={s.error} />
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
          locked={s.unknown}
          {...extra}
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
  readonly pendingEdits?: PendingEditStore | undefined;
  readonly onCancel: () => void;
  readonly onSaved: () => void;
  readonly onNewIntent?: () => void;
  readonly plain?: boolean;
  readonly dialog?: boolean;
}): ReactElement {
  const localStore = usePendingEditStore();
  const store = p.pendingEdits ?? localStore;
  const inner = (
    <EditFormInner
      context={p.context}
      loaded={p.loaded}
      pendingEdits={store}
      onCancel={p.onCancel}
      onSaved={p.onSaved}
      onNewIntent={p.onNewIntent}
      {...(p.dialog ? { dialog: true } : {})}
    />
  );
  if (p.plain) return inner;
  const Inspector = p.context.component<UiDetailInspectorProps>("ui.detail-inspector");
  return <Inspector title={t("edit-object")} items={[]} form={inner} />;
}
