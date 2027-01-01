import { useEffect, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import {
  createRequestId,
  invokeFormWrite,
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

interface PendingEditEnvelope {
  readonly operation: "graph.write";
  readonly idempotencyKey: string;
  readonly body: Readonly<{
    readonly key: string;
    readonly writes: readonly Readonly<{
      readonly type: string;
      readonly action: "update";
      readonly input: Readonly<{
        readonly id: string;
        readonly expectedVersion: number;
        readonly patch: Readonly<Record<string, unknown>>;
      }>;
      readonly fragments: readonly unknown[];
    }>[];
  }>;
}

interface StoredPendingEdit {
  readonly envelope: PendingEditEnvelope;
  readonly draft: Readonly<Record<string, string>>;
  readonly status: "inflight" | "unknown";
}

export interface PendingEditStore {
  readonly get: (key: string) => StoredPendingEdit | undefined;
  readonly set: (key: string, next: StoredPendingEdit | null) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

function createPendingEditStore(): PendingEditStore {
  const map = new Map<string, StoredPendingEdit>();
  const listeners = new Set<() => void>();
  return {
    get: (key) => map.get(key),
    set: (key, next) => {
      if (next) map.set(key, next);
      else map.delete(key);
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function usePendingEditStore(): PendingEditStore {
  const ref = useRef<PendingEditStore | null>(null);
  ref.current ??= createPendingEditStore();
  return ref.current;
}

function freezePatch(patch: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    out[key] = Array.isArray(value) ? Object.freeze([...(value as readonly unknown[])]) : value;
  }
  return Object.freeze(out);
}

function freezeWriteBody(
  key: string,
  type: string,
  id: string,
  expectedVersion: number,
  patch: Readonly<Record<string, unknown>>,
  fragments: readonly unknown[],
): PendingEditEnvelope {
  return Object.freeze({
    operation: "graph.write",
    idempotencyKey: key,
    body: Object.freeze({
      key,
      writes: Object.freeze([
        Object.freeze({
          type,
          action: "update",
          input: Object.freeze({ id, expectedVersion, patch: freezePatch(patch) }),
          fragments: Object.freeze([...fragments]),
        }),
      ]),
    }),
  });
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
  const fragments = await readPatchFragments(ctx, id, patch);
  const envelope = freezeWriteBody(createRequestId(), type, id, expectedVersion, patch, fragments);
  return ctx.invoke(envelope.operation, envelope.body, ctx.signal);
}

function editStoreKey(loaded: LoadedObjectModel): string {
  return `${loaded.prefix}:${loaded.model.ref.id}`;
}

function editFailureMessage(outcome: string): string {
  return outcome === "conflict" || outcome === "rolled_back" ? t("update-conflict") : t("update-failed");
}

function usePendingEdit(store: PendingEditStore, loaded: LoadedObjectModel, schema: ParsedEditSchema) {
  const storeKey = editStoreKey(loaded);
  const stored = useSyncExternalStore(
    store.subscribe,
    () => store.get(storeKey),
    () => undefined,
  );
  const originalRef = useRef(loaded.rawEntity);
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    stored ? { ...stored.draft } : buildInitialDraft(schema, originalRef.current),
  );
  useEffect(() => {
    if (store.get(storeKey) || loaded.rawEntity === originalRef.current) return;
    originalRef.current = loaded.rawEntity;
    setDraft(buildInitialDraft(schema, loaded.rawEntity));
  }, [store, storeKey, loaded.rawEntity, loaded.model.revision]);
  return { storeKey, stored, originalRef, draft, setDraft };
}

async function executePendingWrite(
  store: PendingEditStore,
  ctx: UiComponentContext,
  storeKey: string,
  entry: StoredPendingEdit,
  onSaved: () => void,
  setError: (msg: string | null) => void,
) {
  store.set(storeKey, entry);
  setError(null);
  const outcome = await invokeFormWrite(() => ctx.invoke(entry.envelope.operation, entry.envelope.body, ctx.signal));
  if (outcome === "unknown") {
    store.set(storeKey, { ...entry, status: "unknown" });
    return;
  }
  store.set(storeKey, null);
  if (outcome === "committed") onSaved();
  else setError(editFailureMessage(outcome));
}

async function buildPendingEnvelope(
  ctx: UiComponentContext,
  loaded: LoadedObjectModel,
  patch: ReturnType<typeof buildPatch>,
): Promise<PendingEditEnvelope> {
  const fragments = await readPatchFragments(ctx, loaded.model.ref.id, patch);
  return freezeWriteBody(
    createRequestId(),
    loaded.prefix,
    loaded.model.ref.id,
    loaded.model.revision,
    patch,
    fragments,
  );
}

async function tryBuildPendingEnvelope(
  ctx: UiComponentContext,
  loaded: LoadedObjectModel,
  patch: ReturnType<typeof buildPatch>,
  setError: (msg: string | null) => void,
): Promise<PendingEditEnvelope | null> {
  try {
    return await buildPendingEnvelope(ctx, loaded, patch);
  } catch {
    setError(t("update-failed"));
    return null;
  }
}

async function submitPendingWrite(
  store: PendingEditStore,
  ctx: UiComponentContext,
  storeKey: string,
  loaded: LoadedObjectModel,
  schema: ParsedEditSchema,
  original: Readonly<Record<string, unknown>>,
  draft: Readonly<Record<string, string>>,
  onSaved: () => void,
  setError: (msg: string | null) => void,
) {
  const active = store.get(storeKey);
  if (active?.status === "inflight") return;
  if (active) {
    await executePendingWrite(store, ctx, storeKey, { ...active, status: "inflight" }, onSaved, setError);
    return;
  }
  const patch = buildPatch(schema, original, draft);
  if (!Object.keys(patch).length) {
    setError(t("no-changes"));
    return;
  }
  const envelope = await tryBuildPendingEnvelope(ctx, loaded, patch, setError);
  if (!envelope) return;
  await executePendingWrite(
    store,
    ctx,
    storeKey,
    { envelope, draft: { ...draft }, status: "inflight" },
    onSaved,
    setError,
  );
}

function useEditState(
  store: PendingEditStore,
  ctx: UiComponentContext,
  loaded: LoadedObjectModel,
  schema: ParsedEditSchema,
  onSaved: () => void,
  onNewIntent?: () => void,
) {
  const p = usePendingEdit(store, loaded, schema);
  const [error, setError] = useState<string | null>(null);
  const busy = p.stored?.status === "inflight";
  const unknown = p.stored?.status === "unknown";
  const resetPending = () => {
    if (store.get(p.storeKey)?.status === "inflight") return;
    store.set(p.storeKey, null);
    setError(null);
    onNewIntent?.();
  };
  const submit = () =>
    submitPendingWrite(store, ctx, p.storeKey, loaded, schema, p.originalRef.current, p.draft, onSaved, setError);
  return {
    draft: p.stored ? p.stored.draft : p.draft,
    setDraft: p.setDraft,
    busy,
    unknown,
    error,
    submit,
    resetPending,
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
