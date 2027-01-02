import { isJsonValue } from "@madarch/contract-object";
import { graphOperation } from "@madarch/contract-graph/operations";
import { useEffect, useState, type ReactElement } from "react";
import { lookupLabel } from "@madarch/contract-i18n";
import {
  jsonObject,
  type JsonObject,
  type UiAlertProps,
  type UiButtonProps,
  type UiChoiceMenuOption,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiFieldLabelProps,
  type UiFormProps,
  type UiInputProps,
  type UiObjectBinding,
  type UiPageLoadingProps,
  type UiRecordPickerProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { EditFields } from "./object-edit.tsx";
import { usePendingWrite, usePendingWriteStore, type PendingWriteStore } from "./pending-write.ts";
import { PAGE_SIZE, useTargetOptions } from "./relation-add.tsx";
import { buildCreateFields, parseCreateSchema } from "./schema-edit.ts";

interface CreateDraft {
  readonly fields: Readonly<Record<string, string>>;
  readonly ownerId: string;
}

export type PendingCreateStore = PendingWriteStore<CreateDraft>;

interface CreateProps {
  readonly context: UiComponentContext;
  readonly binding: UiObjectBinding;
  readonly operation: string;
  readonly pendingCreates?: PendingCreateStore;
  readonly onCancel: () => void;
  readonly onSaved: () => void;
}

interface OwnerState {
  readonly requiredType?: string;
  readonly label?: string;
  readonly options: readonly UiChoiceMenuOption[];
  readonly total: number;
  readonly loading: boolean;
  readonly loadFailed: boolean;
  readonly available: boolean;
  readonly searchable: boolean;
  readonly query: string;
  readonly offset: number;
  readonly onQueryChange: (next: string) => void;
  readonly onPageChange: (next: number) => void;
}

function requiredOwnerFromSchema(rawSchema: JsonObject): string | undefined {
  const keyEdge = jsonObject(rawSchema.keyEdge);
  if (!keyEdge || keyEdge.optional === true) return undefined;
  return typeof keyEdge.target === "string" && keyEdge.target.trim() ? keyEdge.target.trim() : undefined;
}

function ownerDescriptor(context: UiComponentContext, ownerType: string | undefined) {
  if (!ownerType) return undefined;
  const op = context.operations.find(
    (item) => (item.entityType === ownerType || item.owner === ownerType) && item.collection,
  );
  const label = op?.collection
    ? (lookupLabel(`entity.${op.owner}`, op.collection.locales, "title") ?? op.collection.label)
    : ownerType;
  return { prefix: op?.entityType ?? op?.name.replace(/\.list$/, ""), label };
}

function useCreateSchema(p: CreateProps) {
  const { context, binding } = p;
  const { invoke, signal } = context;
  const type = binding.entityType ?? p.operation.replace(/\.create$/, "");
  const [schema, setSchema] = useState<ReturnType<typeof parseCreateSchema>>();
  const [schemaOwner, setSchemaOwner] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    const requestSignal = AbortSignal.any([signal, abort.signal]);
    void graphOperation.types.call({ invoke: (name, input) => invoke(name, input, requestSignal) }, { type }).then(
      (raw) => {
        if (requestSignal.aborted) return;
        const schema = "schema" in raw ? raw.schema : undefined;
        const metadata = isJsonValue(schema) ? jsonObject(schema) : undefined;
        if (!metadata) {
          setFailed(true);
          return;
        }
        setSchemaOwner(requiredOwnerFromSchema(metadata));
        setSchema(parseCreateSchema(metadata, binding.collection.fields));
      },
      () => {
        if (!requestSignal.aborted) setFailed(true);
      },
    );
    return () => {
      abort.abort();
    };
  }, [type, binding.collection.fields, invoke, signal]);
  return { schema, requiredType: binding.collection.requiredOwner ?? schemaOwner, failed, setFailed };
}

function useRequiredOwner(
  context: UiComponentContext,
  requiredType: string | undefined,
  onResetSelection: () => void,
): OwnerState {
  const desc = ownerDescriptor(context, requiredType);
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const prefixes = desc?.prefix ? [desc.prefix] : [];
  const targets = useTargetOptions(context, prefixes, "", query, offset);
  const onQueryChange = (next: string) => {
    setQuery(next);
    setOffset(0);
    onResetSelection();
  };
  const onPageChange = (next: number) => {
    setOffset(next);
    onResetSelection();
  };
  return {
    ...(requiredType ? { requiredType } : {}),
    ...(desc?.label ? { label: desc.label } : {}),
    options: targets.options,
    total: targets.total,
    loading: targets.loading,
    loadFailed: targets.loadFailed,
    available: targets.available,
    searchable: targets.searchable,
    query,
    offset,
    onQueryChange,
    onPageChange,
  };
}

function ownerFieldError(owner: OwnerState, ownerLabel: string, message: string | undefined) {
  if (message) return { id: "create-owner-error", message };
  if (owner.loadFailed) return { id: "create-owner-error", message: t("owner-load-failed", { owner: ownerLabel }) };
  return undefined;
}

function ownerEmptyText(owner: OwnerState, ownerLabel: string): string {
  if (owner.loadFailed) return t("unavailable");
  if (!owner.query.trim()) return t("owner-empty", { owner: ownerLabel });
  return t("owner-select", { owner: ownerLabel });
}

function ownerDisabledReason(owner: OwnerState, ownerLabel: string): string | null {
  if (owner.loading) return t("loading");
  if (!owner.loadFailed && owner.options.length === 0 && !owner.query.trim()) {
    return t("owner-empty", { owner: ownerLabel });
  }
  return null;
}

function OwnerFallbackPager(p: {
  readonly context: UiComponentContext;
  readonly owner: OwnerState;
}): ReactElement | null {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const hasPrev = p.owner.offset > 0;
  const hasNext = p.owner.offset + PAGE_SIZE < p.owner.total;
  if (!hasPrev && !hasNext) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={p.owner.loading || !hasPrev}
        onClick={() => {
          p.owner.onPageChange(Math.max(0, p.owner.offset - PAGE_SIZE));
        }}
      >
        {t("page-prev")}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={p.owner.loading || !hasNext}
        onClick={() => {
          p.owner.onPageChange(p.owner.offset + PAGE_SIZE);
        }}
      >
        {t("page-next")}
      </Button>
    </div>
  );
}

function OwnerChoiceFallback(p: {
  readonly context: UiComponentContext;
  readonly owner: OwnerState;
  readonly ownerLabel: string;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const Choice = p.context.component<UiChoiceMenuProps>("ui.choice-menu");
  const Input = p.context.component<UiInputProps>("ui.input");
  const placeholder: UiChoiceMenuOption = { value: "", label: t("owner-select", { owner: p.ownerLabel }) };
  const options = p.owner.options.some((opt) => opt.value === "") ? p.owner.options : [placeholder, ...p.owner.options];
  return (
    <div className="flex flex-col gap-2">
      {p.owner.searchable ? (
        <Input
          type="search"
          value={p.owner.query}
          aria-label={t("owner-select", { owner: p.ownerLabel })}
          placeholder={t("target-search")}
          data-testid="create-owner-search"
          onChange={(event) => {
            p.owner.onQueryChange(event.target.value);
          }}
        />
      ) : null}
      <Choice
        label={t("owner-select", { owner: p.ownerLabel })}
        value={p.value}
        options={options}
        disabledReason={ownerDisabledReason(p.owner, p.ownerLabel)}
        testId="create-owner-select"
        aria-required="true"
        onChange={p.onChange}
      />
      <OwnerFallbackPager context={p.context} owner={p.owner} />
    </div>
  );
}

function OwnerPickerControl(p: {
  readonly context: UiComponentContext;
  readonly owner: OwnerState;
  readonly ownerLabel: string;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const Picker = p.context.component<UiRecordPickerProps>("ui.record-picker");
  const items = p.owner.options.map((option) => ({ id: option.value, label: option.label }));
  return (
    <Picker
      items={items}
      selectedId={p.value}
      query={p.owner.query}
      onQueryChange={p.owner.onQueryChange}
      onSelect={p.onChange}
      loading={p.owner.loading}
      emptyText={ownerEmptyText(p.owner, p.ownerLabel)}
      searchLabel={t("owner-select", { owner: p.ownerLabel })}
      searchPlaceholder={p.owner.searchable ? t("target-search") : t("owner-select", { owner: p.ownerLabel })}
      total={p.owner.total}
      prevLabel={t("page-prev")}
      nextLabel={t("page-next")}
      page={{
        offset: p.owner.offset,
        limit: PAGE_SIZE,
        total: p.owner.total,
        loading: p.owner.loading,
        onPage: p.owner.onPageChange,
      }}
      testId="create-owner-select"
    />
  );
}

function RequiredOwnerField(p: {
  readonly context: UiComponentContext;
  readonly owner: OwnerState;
  readonly value: string;
  readonly error?: string | undefined;
  readonly onChange: (next: string) => void;
}): ReactElement | null {
  if (!p.owner.requiredType) return null;
  const FieldLabel = p.context.component<UiFieldLabelProps>("ui.field-label");
  const ownerLabel = p.owner.label ?? p.owner.requiredType;
  const error = ownerFieldError(p.owner, ownerLabel, p.error);
  const hasPicker = p.context.hasReactComponent?.("ui.record-picker") === true;
  return (
    <FieldLabel stacked small emphasis {...(error ? { error } : {})}>
      <span>
        {ownerLabel} <span aria-hidden="true">*</span>
      </span>
      {hasPicker ? (
        <OwnerPickerControl
          context={p.context}
          owner={p.owner}
          ownerLabel={ownerLabel}
          value={p.value}
          onChange={p.onChange}
        />
      ) : (
        <OwnerChoiceFallback
          context={p.context}
          owner={p.owner}
          ownerLabel={ownerLabel}
          value={p.value}
          onChange={p.onChange}
        />
      )}
    </FieldLabel>
  );
}

function isSingleUnfilteredOwner(owner: OwnerState): boolean {
  if (!owner.requiredType || owner.loading || owner.loadFailed) return false;
  if (owner.offset !== 0 || owner.query.trim()) return false;
  return owner.total === 1 && owner.options.length === 1;
}

function useAutoSelectSingleOwner(
  owner: OwnerState,
  ownerId: string,
  setOwnerId: (next: string) => void,
  setOwnerError: (next: string | undefined) => void,
): void {
  useEffect(() => {
    if (!ownerId && isSingleUnfilteredOwner(owner)) {
      setOwnerId(owner.options[0]?.value ?? "");
      setOwnerError(undefined);
    }
  }, [owner, ownerId, setOwnerId, setOwnerError]);
}

async function submitCreate(
  p: {
    readonly operation: string;
    readonly schema: ReturnType<typeof parseCreateSchema> | undefined;
    readonly owner: OwnerState;
    readonly ownerId: string;
    readonly draft: Readonly<Record<string, string>>;
    readonly setOwnerError: (msg: string | undefined) => void;
    readonly setFailed: (failed: boolean) => void;
    readonly onSaved: () => void;
  },
  write: ReturnType<typeof usePendingWrite<CreateDraft>>,
) {
  if (write.busy) return;
  const outcome = write.unknown ? await write.submit() : await submitNewCreate(p, write.submit);
  if (!outcome) return;
  p.setFailed(outcome !== "committed" && outcome !== "unknown");
  if (outcome === "committed") p.onSaved();
}

function submitNewCreate(
  { schema, owner, ownerId, draft, operation, setOwnerError }: Parameters<typeof submitCreate>[0],
  submit: ReturnType<typeof usePendingWrite<CreateDraft>>["submit"],
) {
  if (!schema) return;
  if (owner.requiredType && !ownerId) {
    setOwnerError(t("owner-required", { owner: owner.label ?? owner.requiredType }));
    return;
  }
  setOwnerError(undefined);
  return submit({
    draft: { fields: { ...draft }, ownerId },
    prepare: () => ({
      type: operation.replace(/\.create$/, ""),
      action: "create",
      input: { ...buildCreateFields(schema, draft), ...(owner.requiredType ? { ownerId } : {}) },
    }),
  });
}

function useCreateRecord(p: CreateProps) {
  const { context } = p;
  const { schema, requiredType, failed, setFailed } = useCreateSchema(p);
  const local = usePendingWriteStore<CreateDraft>();
  const write = usePendingWrite(p.pendingCreates ?? local, p.operation, context);
  const [ownerId, setOwnerId] = useState(write.pending?.draft.ownerId ?? "");
  const [ownerError, setOwnerError] = useState<string>();
  const owner = useRequiredOwner(context, requiredType, () => {
    setOwnerId("");
  });
  useAutoSelectSingleOwner(owner, ownerId, setOwnerId, setOwnerError);
  const [draft, setDraft] = useState<Record<string, string>>(() => ({ ...write.pending?.draft.fields }));
  return {
    schema,
    owner,
    ownerId: write.pending?.draft.ownerId ?? ownerId,
    setOwnerId,
    ownerError,
    setOwnerError,
    draft: write.pending?.draft.fields ?? draft,
    busy: write.busy,
    unknown: write.unknown,
    failed,
    submit: () => submitCreate({ ...p, schema, owner, ownerId, draft, setOwnerError, setFailed }, write),
    setDraft,
  };
}

function createOwnerField({ context, state }: CreateProps & { readonly state: ReturnType<typeof useCreateRecord> }) {
  if (!state.owner.requiredType) return null;
  return (
    <div inert={state.busy || state.unknown}>
      <RequiredOwnerField
        context={context}
        owner={state.owner}
        value={state.ownerId}
        error={state.ownerError}
        onChange={(next) => {
          state.setOwnerId(next);
          if (next) state.setOwnerError(undefined);
        }}
      />
    </div>
  );
}

function CreateRecordBody(p: CreateProps & { readonly state: ReturnType<typeof useCreateRecord> }): ReactElement {
  const { state } = p;
  const Form = p.context.component<UiFormProps>("ui.form");
  return (
    <Form
      dialog
      onSubmit={(event) => {
        event.preventDefault();
        void state.submit();
      }}
    >
      <EditFields
        dialog
        context={p.context}
        binding={p.binding}
        leading={createOwnerField(p)}
        fields={state.schema?.fields ?? []}
        draft={state.draft}
        busy={state.busy}
        locked={state.unknown}
        onField={(key, value) => {
          state.setDraft((previous) => ({ ...previous, [key]: value }));
        }}
        submitLabel={state.unknown ? t("retry-save") : t("create")}
        onCancel={p.onCancel}
      />
    </Form>
  );
}

export function CreateRecordForm(p: CreateProps): ReactElement {
  const state = useCreateRecord(p);
  const Alert = p.context.component<UiAlertProps>("ui.alert");
  const PageLoading = p.context.component<UiPageLoadingProps>("ui.page-loading");
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <>
      {state.unknown ? <Alert variant="warning">{t("update-unknown")}</Alert> : null}
      {state.failed && !state.unknown ? <Alert variant="problem">{t("create-failed")}</Alert> : null}
      {state.schema ? (
        <CreateRecordBody {...p} state={state} />
      ) : state.unknown ? (
        <Button
          type="button"
          onClick={() => {
            void state.submit();
          }}
        >
          {t("retry-save")}
        </Button>
      ) : !state.failed ? (
        <div className="relative min-h-2">
          <PageLoading label={t("loading")} variant="strip" />
        </div>
      ) : null}
    </>
  );
}
