import { useEffect, useState, type ReactElement } from "react";
import { lookupLabel } from "@madarch/contract-i18n";
import {
  createRequestId,
  invokeFormWrite,
  record,
  type UiAlertProps,
  type UiChoiceMenuOption,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiFieldLabelProps,
  type UiFormProps,
  type UiObjectBinding,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { EditFields } from "./object-edit.tsx";
import { buildCreateFields, parseEditSchema } from "./schema-edit.ts";

interface CreateProps {
  readonly context: UiComponentContext;
  readonly binding: UiObjectBinding;
  readonly operation: string;
  readonly onCancel: () => void;
  readonly onSaved: () => void;
}

interface OwnerState {
  readonly requiredType?: string;
  readonly label?: string;
  readonly options: readonly UiChoiceMenuOption[];
  readonly loading: boolean;
  readonly loadFailed: boolean;
}

function requiredOwnerFromSchema(rawSchema: unknown): string | undefined {
  const keyEdge = record(record(rawSchema)?.keyEdge);
  if (!keyEdge || keyEdge.optional === true) return undefined;
  return typeof keyEdge.target === "string" && keyEdge.target.trim() ? keyEdge.target.trim() : undefined;
}

const rawText = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const firstText = (values: readonly unknown[]): string => values.map(rawText).find(Boolean) ?? "";

function formatOwnerOption(row: Readonly<Record<string, unknown>>): UiChoiceMenuOption | undefined {
  const id = rawText(row.id);
  if (!id) return undefined;
  const code = firstText([row.shortId, row.identifier]);
  const title = firstText([row.title, row.name]);
  const parts = [...new Set([code, title].filter(Boolean))];
  return { value: id, label: parts.join(" · ") || id };
}

function readOwnerOptions(raw: unknown): readonly UiChoiceMenuOption[] {
  const items = record(raw)?.items;
  if (!Array.isArray(items)) return [];
  return items.flatMap((entry) => {
    const row = record(entry);
    const option = row ? formatOwnerOption(row) : undefined;
    return option ? [option] : [];
  });
}

function ownerDescriptor(context: UiComponentContext, ownerType: string | undefined) {
  if (!ownerType) return undefined;
  const op = context.operations.find((item) => item.owner === ownerType && item.collection);
  const label = op?.collection
    ? (lookupLabel(`entity.${op.owner}`, op.collection.locales, "title") ?? op.collection.label)
    : ownerType;
  return { op, label };
}

function useCreateSchema(p: CreateProps) {
  const { context, binding } = p;
  const { invoke, signal } = context;
  const [schema, setSchema] = useState<ReturnType<typeof parseEditSchema>>();
  const [schemaOwner, setSchemaOwner] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    const requestSignal = AbortSignal.any([signal, abort.signal]);
    void invoke(binding.schemaOperation, {}, requestSignal).then(
      (raw) => {
        if (requestSignal.aborted) return;
        setSchemaOwner(requiredOwnerFromSchema(raw));
        setSchema(parseEditSchema(raw, binding.collection.fields));
      },
      () => {
        if (!requestSignal.aborted) setFailed(true);
      },
    );
    return () => {
      abort.abort();
    };
  }, [binding.schemaOperation, binding.collection.fields, invoke, signal]);
  return { schema, requiredType: binding.collection.requiredOwner ?? schemaOwner, failed, setFailed };
}

function useOwnerOptions(context: UiComponentContext, opName: string | undefined) {
  const { invoke, signal } = context;
  const [state, setState] = useState<{
    readonly options: readonly UiChoiceMenuOption[];
    readonly loading: boolean;
    readonly loadFailed: boolean;
  }>({ options: [], loading: false, loadFailed: false });
  useEffect(() => {
    if (!opName) {
      setState({ options: [], loading: false, loadFailed: false });
      return;
    }
    const abort = new AbortController();
    const requestSignal = AbortSignal.any([signal, abort.signal]);
    setState({ options: [], loading: true, loadFailed: false });
    void invoke(opName, { limit: 200 }, requestSignal).then(
      (raw) => {
        if (!requestSignal.aborted) setState({ options: readOwnerOptions(raw), loading: false, loadFailed: false });
      },
      () => {
        if (!requestSignal.aborted) setState({ options: [], loading: false, loadFailed: true });
      },
    );
    return () => {
      abort.abort();
    };
  }, [opName, invoke, signal]);
  return state;
}

function useRequiredOwner(context: UiComponentContext, requiredType: string | undefined): OwnerState {
  const desc = ownerDescriptor(context, requiredType);
  const loaded = useOwnerOptions(context, desc?.op?.name);
  return {
    ...(requiredType ? { requiredType } : {}),
    ...(desc?.label ? { label: desc.label } : {}),
    ...loaded,
  };
}

function ownerFieldError(owner: OwnerState, ownerLabel: string, message: string | undefined) {
  if (message) return { id: "create-owner-error", message };
  if (owner.loadFailed) return { id: "create-owner-error", message: t("owner-load-failed", { owner: ownerLabel }) };
  return undefined;
}

function ownerDisabledReason(owner: OwnerState, ownerLabel: string): string | null {
  if (owner.loading) return t("loading");
  if (!owner.loadFailed && owner.options.length === 0) return t("owner-empty", { owner: ownerLabel });
  return null;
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
  const Choice = p.context.component<UiChoiceMenuProps>("ui.choice-menu");
  const ownerLabel = p.owner.label ?? p.owner.requiredType;
  const error = ownerFieldError(p.owner, ownerLabel, p.error);
  return (
    <FieldLabel stacked small emphasis {...(error ? { error } : {})}>
      <span>
        {ownerLabel} <span aria-hidden="true">*</span>
      </span>
      <Choice
        label={t("owner-select", { owner: ownerLabel })}
        value={p.value}
        options={p.owner.options}
        disabledReason={ownerDisabledReason(p.owner, ownerLabel)}
        testId="create-owner-select"
        aria-required="true"
        onChange={p.onChange}
      />
    </FieldLabel>
  );
}

function useCreateRecord(p: CreateProps) {
  const { context } = p;
  const { invoke, signal } = context;
  const { schema, requiredType, failed, setFailed } = useCreateSchema(p);
  const owner = useRequiredOwner(context, requiredType);
  const [ownerId, setOwnerId] = useState("");
  const [ownerError, setOwnerError] = useState<string>();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!schema || busy) return;
    if (owner.requiredType && !ownerId) {
      setOwnerError(t("owner-required", { owner: owner.label ?? owner.requiredType }));
      return;
    }
    setOwnerError(undefined);
    setBusy(true);
    setFailed(false);
    const input = {
      ...buildCreateFields(schema, draft),
      ...(owner.requiredType ? { ownerId } : {}),
      requestId: createRequestId(),
    };
    const result = await invokeFormWrite(() => invoke(p.operation, input, signal));
    setBusy(false);
    if (result === "committed") p.onSaved();
    else setFailed(true);
  };
  return { schema, owner, ownerId, setOwnerId, ownerError, setOwnerError, draft, busy, failed, submit, setDraft };
}

function CreateRecordBody(p: CreateProps & { readonly state: ReturnType<typeof useCreateRecord> }): ReactElement {
  const { state } = p;
  const Form = p.context.component<UiFormProps>("ui.form");
  const leading = (
    <RequiredOwnerField
      context={p.context}
      owner={state.owner}
      value={state.ownerId}
      error={state.ownerError}
      onChange={(next) => {
        state.setOwnerId(next);
        if (next) state.setOwnerError(undefined);
      }}
    />
  );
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
        leading={leading}
        fields={state.schema?.fields ?? []}
        draft={state.draft}
        busy={state.busy}
        onField={(key, value) => {
          state.setDraft((previous) => ({ ...previous, [key]: value }));
        }}
        submitLabel={t("create")}
        onCancel={p.onCancel}
      />
    </Form>
  );
}

export function CreateRecordForm(p: CreateProps): ReactElement {
  const state = useCreateRecord(p);
  const Alert = p.context.component<UiAlertProps>("ui.alert");
  return (
    <>
      {state.failed ? <Alert variant="problem">{t("create-failed")}</Alert> : null}
      {state.schema ? <CreateRecordBody {...p} state={state} /> : !state.failed ? t("loading") : null}
    </>
  );
}
