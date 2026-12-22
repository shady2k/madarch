import type { Dictionaries } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { invokeFormWrite, record, type UiAlertProps, type UiComponentContext } from "@madarch/contract-ui";
import { checkCreate } from "./check-create.ts";
import { CreateFormFields } from "./create-form-fields.tsx";
import { buildCreateInput, initialDraft, parseEntitySchema, type ParsedSchema } from "./schema-form.ts";

const checkMessages = {
  "create-absent": () => t("create-absent"),
  "create-present": () => t("create-present"),
  "create-unconfirmed": () => t("create-unconfirmed"),
};

const writeMessages = {
  rolled_back: () => t("write-rolled-back"),
  rejected: () => t("create-failed"),
  unknown: () => t("write-unknown"),
};

interface CreateFormProps {
  readonly context: UiComponentContext;
  readonly prefix: string;
  readonly owner?: string;
  readonly locales?: Dictionaries;
  readonly schemaOperation?: string;
  readonly label: string;
  readonly markdownFields: Readonly<Record<string, string>>;
  readonly onCreated: () => void;
  readonly onCancel: () => void;
}

function useLoadedSchema(
  context: UiComponentContext,
  prefix: string,
  md: Readonly<Record<string, string>>,
  schemaOperation?: string,
) {
  const [schema, setSchema] = useState<ParsedSchema | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void context
      .invoke(schemaOperation ?? `${prefix}.schema`, {}, context.signal)
      .then((res) => {
        const rawMulti = record(context.props?.table)?.multilineFields;
        const multiline = new Set(
          Array.isArray(rawMulti) ? rawMulti.filter((v): v is string => typeof v === "string") : [],
        );
        if (active) setSchema(parseEntitySchema(prefix, res, md, multiline));
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : t("schema-load-failed"));
      });
    return () => {
      active = false;
    };
  }, [context, prefix, md, schemaOperation]);
  return { schema, error };
}

function useCreateDraft(context: UiComponentContext, schema: ParsedSchema, onCreated: () => void) {
  const { prefix } = schema;
  const [draft, setDraft] = useState(() => initialDraft(schema));
  const pending = useRef(false);
  const attempt = useRef<Record<string, unknown> | null>(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const send = async (input: Record<string, unknown>) => {
    attempt.current = input;
    const outcome = await invokeFormWrite(() => context.invoke(`${prefix}.create`, input, context.signal));
    if (outcome !== "unknown") attempt.current = null;
    setChecking(outcome === "unknown");
    if (outcome === "committed") onCreated();
    else setSubmitError(writeMessages[outcome]());
  };
  const submit = async () => {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setSubmitError(null);
    try {
      if (checking && attempt.current) {
        const check = await checkCreate(context, schema, attempt.current);
        if (check === "create-absent") setChecking(false);
        setSubmitError(checkMessages[check]());
        return;
      }
      await send(attempt.current ?? buildCreateInput(schema, draft));
    } catch {
      setSubmitError(t("write-check-failed"));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  return { draft, setDraft, attempt, saving, submitError, submit, checking };
}

function ErrorBox({
  context,
  message,
}: {
  readonly context: UiComponentContext;
  readonly message: string;
}): ReactElement {
  const Alert = context.component<UiAlertProps>("ui.alert");
  return <Alert variant="problem">{message}</Alert>;
}

function CreateEntityFormInner(p: CreateFormProps & { readonly schema: ParsedSchema }): ReactElement {
  const state = useCreateDraft(p.context, p.schema, p.onCreated);
  return (
    <div className="flex flex-col gap-3">
      {state.submitError ? <ErrorBox context={p.context} message={state.submitError} /> : null}
      <CreateFormFields
        context={p.context}
        schema={p.schema}
        {...(p.owner ? { owner: p.owner } : {})}
        {...(p.locales ? { locales: p.locales } : {})}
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
        onCancel={p.onCancel}
      />
    </div>
  );
}

export function CreateEntityForm(props: CreateFormProps): ReactElement {
  const { schema, error: schemaError } = useLoadedSchema(props.context, props.prefix, props.markdownFields);
  const Card = props.context.component("ui.card");
  if (schemaError) return <ErrorBox context={props.context} message={schemaError} />;
  if (!schema) return <p className="m-0 text-small text-muted">{t("loading-form")}</p>;
  return (
    <Card
      title={t("create-label", { label: props.label })}
      content={<CreateEntityFormInner key={schema.prefix} {...props} schema={schema} />}
    />
  );
}
