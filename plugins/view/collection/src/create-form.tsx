import { t } from "./messages.ts";
import { useEffect, useMemo, useState, type ReactElement } from "react";
import type {
  UiAlertProps,
  UiButtonProps,
  UiComponentContext,
  UiComponentNode,
  UiFieldLabelProps,
  UiFormProps,
} from "@madarch/contract-ui";
import { FieldControl } from "./field-control.tsx";
import { SlotHost } from "./slot-host.tsx";
import { buildCreateInput, initialDraft, parseEntitySchema, type ParsedSchema } from "./schema-form.ts";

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
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  useEffect(() => {
    if (schema) setDraft(initialDraft(schema));
  }, [schema]);
  const handleSubmit = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    if (!schema || saving) return;
    setSaving(true);
    setSubmitError(null);
    void context
      .invoke(`${prefix}.create`, buildCreateInput(schema, draft), context.signal)
      .then(() => {
        setSaving(false);
        onCreated();
      })
      .catch((err: unknown) => {
        setSaving(false);
        setSubmitError(err instanceof Error ? err.message : t("create-failed"));
      });
  };
  return { draft, setDraft, saving, submitError, handleSubmit };
}

interface FieldsProps {
  readonly context: UiComponentContext;
  readonly schema: ParsedSchema;
  readonly draft: Readonly<Record<string, string>>;
  readonly saving: boolean;
  readonly onField: (name: string, next: string) => void;
  readonly onSubmit: (event: { preventDefault: () => void }) => void;
  readonly onCancel: () => void;
}

function CreateFormFields({ context, schema, draft, saving, onField, onSubmit, onCancel }: FieldsProps): ReactElement {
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
            {saving ? t("saving") : t("save")}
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
        onSubmit={state.handleSubmit}
        onCancel={p.onCancel}
      />
    </div>
  );
}

export function CreateEntityForm(props: CreateFormProps): ReactElement {
  const { schema, error: schemaError } = useLoadedSchema(props.context, props.prefix, props.markdownFields);
  const node = useMemo<UiComponentNode | null>(
    () =>
      schema
        ? {
            componentId: "ui.card",
            instanceId: `collection-create-${props.prefix}`,
            props: {
              title: t("create-label", { label: props.label }),
              content: <CreateEntityFormInner {...props} schema={schema} />,
            },
          }
        : null,
    [props, schema],
  );
  if (schemaError) return <ErrorBox context={props.context} message={schemaError} />;
  if (!node) return <p className="m-0 text-small text-muted">{t("loading-form")}</p>;
  return <SlotHost context={props.context} node={node} />;
}
