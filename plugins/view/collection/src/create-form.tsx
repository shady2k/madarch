import { t } from "./messages.ts";
import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  writeOutcome,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiFieldLabelProps,
  type UiFormProps,
} from "@madarch/contract-ui";
import { checkCreate } from "./check-create.ts";
import { FieldControl } from "./field-control.tsx";
import { buildCreateInput, initialDraft, parseEntitySchema, type ParsedSchema } from "./schema-form.ts";

const checkMessages = {
  "create-absent": () => t("create-absent"),
  "create-present": () => t("create-present"),
  "create-unconfirmed": () => t("create-unconfirmed"),
};

interface CreateFormProps {
  readonly context: UiComponentContext;
  readonly prefix: string;
  readonly label: string;
  readonly markdownFields: Readonly<Record<string, string>>;
  readonly onCreated: () => void;
  readonly onCancel: () => void;
}

function useLoadedSchema(context: UiComponentContext, prefix: string, md: Readonly<Record<string, string>>) {
  const [schema, setSchema] = useState<ParsedSchema | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void context
      .invoke(`${prefix}.schema`, {}, context.signal)
      .then((res) => {
        if (active) setSchema(parseEntitySchema(prefix, res, md));
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : t("schema-load-failed"));
      });
    return () => {
      active = false;
    };
  }, [context, prefix, md]);
  return { schema, error };
}

function useCreateDraft(
  context: UiComponentContext,
  prefix: string,
  schema: ParsedSchema | null,
  onCreated: () => void,
) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const pending = useRef(false);
  const [uncertain, setUncertain] = useState<Record<string, unknown> | null>(null);
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  useEffect(() => {
    if (schema) setDraft(initialDraft(schema));
  }, [schema]);
  const send = async (input: Record<string, unknown>) => {
    const outcome = writeOutcome(await context.invoke(`${prefix}.create`, input, context.signal));
    if (outcome === "committed") {
      onCreated();
      return;
    }
    if (outcome === "unknown") setUncertain(input);
    setSubmitError(outcome === "unknown" ? t("write-unknown") : t("write-rolled-back"));
  };
  const reportError = (err: unknown) =>
    setSubmitError(uncertain ? t("write-check-failed") : err instanceof Error ? err.message : t("create-failed"));
  const submit = async () => {
    if (!schema || pending.current) return;
    pending.current = true;
    setSaving(true);
    try {
      if (uncertain) {
        const check = await checkCreate(context, prefix, uncertain);
        if (check === "create-absent") setUncertain(null);
        setSubmitError(checkMessages[check]());
        return;
      }
      await send(buildCreateInput(schema, draft));
    } catch (err) {
      reportError(err);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  return { draft, setDraft, saving, submitError, submit, checking: uncertain !== null };
}

interface FieldsProps {
  readonly context: UiComponentContext;
  readonly schema: ParsedSchema;
  readonly draft: Readonly<Record<string, string>>;
  readonly saving: boolean;
  readonly checking: boolean;
  readonly onField: (name: string, next: string) => void;
  readonly onSubmit: (event: { preventDefault: () => void }) => void;
  readonly onCancel: () => void;
}

function CreateFormFields({
  context,
  schema,
  draft,
  saving,
  checking,
  onField,
  onSubmit,
  onCancel,
}: FieldsProps): ReactElement {
  const Form = context.component<UiFormProps>("ui.form");
  const FieldLabel = context.component<UiFieldLabelProps>("ui.field-label");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Form onSubmit={onSubmit}>
      <div className="flex flex-col gap-3">
        {schema.fields.map((field) => (
          <FieldLabel key={field.name} stacked small emphasis>
            {field.required ? `${field.name} *` : field.name}
            <FieldControl
              context={context}
              prefix={schema.prefix}
              field={field}
              value={draft[field.name] ?? ""}
              onChange={(next) => {
                onField(field.name, next);
              }}
            />
          </FieldLabel>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="default" size="default" disabled={saving} disabledReason={t("saving")}>
            {saving ? t("saving") : checking ? t("check-write") : t("save")}
          </Button>
          <Button type="button" variant="outline" size="default" onClick={onCancel}>
            {t("cancel")}
          </Button>
        </div>
      </div>
    </Form>
  );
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
  const state = useCreateDraft(p.context, p.prefix, p.schema, p.onCreated);
  return (
    <div className="flex flex-col gap-3">
      {state.submitError ? <ErrorBox context={p.context} message={state.submitError} /> : null}
      <CreateFormFields
        context={p.context}
        schema={p.schema}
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
      content={<CreateEntityFormInner {...props} schema={schema} />}
    />
  );
}
