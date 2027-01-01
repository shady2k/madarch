import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  createRequestId,
  invokeFormWrite,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiFieldLabelProps,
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

interface PendingEditEnvelope {
  readonly operation: string;
  readonly idempotencyKey: string;
  readonly body: Readonly<{
    readonly id: string;
    readonly expectedVersion: number;
    readonly patch: Readonly<Record<string, unknown>>;
    readonly requestId: string;
  }>;
}

function freezePatch(patch: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    out[key] = Array.isArray(value) ? Object.freeze([...(value as readonly unknown[])]) : value;
  }
  return Object.freeze(out);
}

function createEditEnvelope(loaded: LoadedObjectModel, patch: Readonly<Record<string, unknown>>): PendingEditEnvelope {
  const idempotencyKey = createRequestId();
  return Object.freeze({
    operation: `${loaded.prefix}.update`,
    idempotencyKey,
    body: Object.freeze({
      id: loaded.model.ref.id,
      expectedVersion: loaded.model.revision,
      patch: freezePatch(patch),
      requestId: idempotencyKey,
    }),
  });
}

function sendEditEnvelope(ctx: UiComponentContext, envelope: PendingEditEnvelope) {
  return invokeFormWrite(() => ctx.invoke(envelope.operation, envelope.body, ctx.signal));
}

function nextPendingEnvelope(
  loaded: LoadedObjectModel,
  schema: ParsedEditSchema,
  original: Readonly<Record<string, unknown>>,
  draft: Readonly<Record<string, string>>,
): PendingEditEnvelope | null {
  const patch = buildPatch(schema, original, draft);
  if (!Object.keys(patch).length) return null;
  return createEditEnvelope(loaded, patch);
}

interface StoredUnknownEdit {
  readonly envelope: PendingEditEnvelope;
  readonly draft: Readonly<Record<string, string>>;
}

const pendingUnknownStore = new Map<string, StoredUnknownEdit>();

function editStoreKey(loaded: LoadedObjectModel): string {
  return `${loaded.prefix}:${loaded.model.ref.id}`;
}

function editFailureMessage(outcome: string): string {
  return outcome === "rolled_back" ? t("update-conflict") : t("update-failed");
}

function usePendingEnvelope(loaded: LoadedObjectModel, schema: ParsedEditSchema) {
  const storeKey = editStoreKey(loaded);
  const stored = pendingUnknownStore.get(storeKey);
  const originalRef = useRef(loaded.rawEntity);
  const pendingRef = useRef<PendingEditEnvelope | null>(stored?.envelope ?? null);
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    stored ? { ...stored.draft } : buildInitialDraft(schema, originalRef.current),
  );
  const [pending, setPending] = useState<PendingEditEnvelope | null>(stored?.envelope ?? null);
  const [unknown, setUnknown] = useState(Boolean(stored));
  const set = (next: PendingEditEnvelope | null, isUnknown = false, nextDraft?: Readonly<Record<string, string>>) => {
    pendingRef.current = next;
    setPending(next);
    setUnknown(isUnknown);
    if (next && isUnknown) pendingUnknownStore.set(storeKey, { envelope: next, draft: { ...(nextDraft ?? draft) } });
    else pendingUnknownStore.delete(storeKey);
  };
  useEffect(() => {
    if (pendingRef.current || loaded.rawEntity === originalRef.current) return;
    originalRef.current = loaded.rawEntity;
    setDraft(buildInitialDraft(schema, loaded.rawEntity));
  }, [loaded.rawEntity, loaded.model.revision]);
  return { originalRef, ref: pendingRef, value: pending, unknown, draft, setDraft, set };
}

function useEditState(
  ctx: UiComponentContext,
  loaded: LoadedObjectModel,
  schema: ParsedEditSchema,
  onSaved: () => void,
  onNewIntent?: () => void,
) {
  const busyRef = useRef(false);
  const p = usePendingEnvelope(loaded, schema);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resetPending = () => {
    if (busyRef.current) return;
    p.set(null, false);
    setError(null);
    onNewIntent?.();
  };
  const submit = async () => {
    if (busyRef.current) return;
    const envelope = p.ref.current ?? nextPendingEnvelope(loaded, schema, p.originalRef.current, p.draft);
    if (!envelope) {
      setError(t("no-changes"));
      return;
    }
    p.set(envelope, p.unknown, p.draft);
    busyRef.current = true;
    setBusy(true);
    setError(null);
    const outcome = await sendEditEnvelope(ctx, envelope);
    busyRef.current = false;
    setBusy(false);
    if (outcome === "unknown") p.set(envelope, true, p.draft);
    else p.set(null, false);
    if (outcome === "committed") onSaved();
    else if (outcome !== "unknown") setError(editFailureMessage(outcome));
  };
  return { draft: p.draft, setDraft: p.setDraft, busy, unknown: p.unknown, error, submit, resetPending };
}

interface EditFieldsProps {
  readonly context: UiComponentContext;
  readonly binding: UiObjectBinding;
  readonly submitLabel?: string;
  readonly fields: readonly EditableField[];
  readonly draft: Readonly<Record<string, string>>;
  readonly busy: boolean;
  readonly locked?: boolean;
  readonly onNewIntent?: () => void;
  readonly onField: (name: string, next: string) => void;
  readonly onCancel: () => void;
}

function EditActionsRow(p: {
  readonly context: UiComponentContext;
  readonly busy: boolean;
  readonly submitLabel?: string | undefined;
  readonly onNewIntent?: (() => void) | undefined;
  readonly onCancel: () => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap items-center gap-2">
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
    </div>
  );
}

export function EditFields(p: EditFieldsProps): ReactElement {
  const FieldLabel = p.context.component<UiFieldLabelProps>("ui.field-label");
  const locked = Boolean(p.locked);
  const disabledReason = locked ? t("update-unknown") : null;
  return (
    <div className="flex flex-col gap-3">
      {p.fields.map((field) => (
        <FieldLabel key={field.name} stacked small emphasis>
          {fieldLabel(field.name, p.binding.owner, p.binding.collection.locales)}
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
      <EditActionsRow
        context={p.context}
        busy={p.busy}
        submitLabel={p.submitLabel}
        onNewIntent={p.onNewIntent}
        onCancel={p.onCancel}
      />
    </div>
  );
}

function EditFormInner(p: {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly onCancel: () => void;
  readonly onSaved: () => void;
  readonly onNewIntent?: (() => void) | undefined;
}): ReactElement {
  const schema = parseEditSchema(p.loaded.rawSchema, p.loaded.binding.collection.fields);
  const editable = schema.fields.filter((f) => !f.immutable);
  const s = useEditState(p.context, p.loaded, schema, p.onSaved, p.onNewIntent);
  const [Form, Alert] = [p.context.component<UiFormProps>("ui.form"), p.context.component<UiAlertProps>("ui.alert")];
  const onField = (name: string, next: string) => {
    if (!s.busy && !s.unknown) s.setDraft((prev) => ({ ...prev, [name]: next }));
  };
  return (
    <div className="flex flex-col gap-3">
      {s.unknown ? <Alert variant="warning">{t("update-unknown")}</Alert> : null}
      {s.error ? <Alert variant="problem">{s.error}</Alert> : null}
      <Form
        onSubmit={(e) => {
          e.preventDefault();
          if (!s.busy) void s.submit();
        }}
      >
        <EditFields
          context={p.context}
          binding={p.loaded.binding}
          fields={editable}
          draft={s.draft}
          busy={s.busy}
          locked={s.unknown}
          {...(s.unknown ? { submitLabel: t("retry-save"), onNewIntent: s.resetPending } : {})}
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
  readonly onNewIntent?: () => void;
  readonly plain?: boolean;
}): ReactElement {
  const inner = (
    <EditFormInner
      context={p.context}
      loaded={p.loaded}
      onCancel={p.onCancel}
      onSaved={p.onSaved}
      onNewIntent={p.onNewIntent}
    />
  );
  if (p.plain) return inner;
  const Card = p.context.component("ui.card");
  return <Card title={t("edit-object")} content={inner} />;
}
