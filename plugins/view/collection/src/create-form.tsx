import { t } from "./messages.ts";
import { useEffect, useMemo, useState, type ReactElement, type SyntheticEvent } from "react";
import type { UiComponentContext, UiComponentNode } from "@madarch/contract-ui";
import {
  Alert,
  AlertDescription,
  Button,
  FieldLabel,
  Form,
  InlineGroup,
  Paragraph,
  Stack,
} from "@madarch/ui-primitives";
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
        if (active) setError(err instanceof Error ? err.message : "Failed to load schema.");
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
  const handleSubmit = (event: SyntheticEvent) => {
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
        setSubmitError(err instanceof Error ? err.message : "Failed to create record.");
      });
  };
  return { draft, setDraft, saving, submitError, handleSubmit };
}

interface FieldsProps {
  readonly schema: ParsedSchema;
  readonly draft: Readonly<Record<string, string>>;
  readonly saving: boolean;
  readonly onField: (name: string, next: string) => void;
  readonly onSubmit: (event: SyntheticEvent) => void;
  readonly onCancel: () => void;
}

function CreateFormFields({ schema, draft, saving, onField, onSubmit, onCancel }: FieldsProps): ReactElement {
  return (
    <Form onSubmit={onSubmit}>
      <Stack gap={3}>
        {schema.fields.map((field) => (
          <FieldLabel key={field.name} stacked small emphasis>
            {field.required ? `${field.name} *` : field.name}
            <FieldControl
              field={field}
              value={draft[field.name] ?? ""}
              onChange={(next) => {
                onField(field.name, next);
              }}
            />
          </FieldLabel>
        ))}
        <InlineGroup gap={2}>
          <Button type="submit" variant="default" size="default" disabled={saving} disabledReason={t("saving")}>
            {saving ? t("saving") : t("save")}
          </Button>
          <Button type="button" variant="outline" size="default" onClick={onCancel}>
            {t("cancel")}
          </Button>
        </InlineGroup>
      </Stack>
    </Form>
  );
}

function ErrorBox({ message }: { readonly message: string }): ReactElement {
  return (
    <Alert variant="problem">
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}

function CreateEntityFormInner(p: CreateFormProps & { readonly schema: ParsedSchema }): ReactElement {
  const state = useCreateDraft(p.context, p.prefix, p.schema, p.onCreated);
  return (
    <Stack gap={3}>
      {state.submitError ? <ErrorBox message={state.submitError} /> : null}
      <CreateFormFields
        schema={p.schema}
        draft={state.draft}
        saving={state.saving}
        onField={(name, next) => {
          state.setDraft((prev) => ({ ...prev, [name]: next }));
        }}
        onSubmit={state.handleSubmit}
        onCancel={p.onCancel}
      />
    </Stack>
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
  if (schemaError) return <ErrorBox message={schemaError} />;
  if (!node) return <Paragraph className="text-small text-muted">{t("loading-form")}</Paragraph>;
  return <SlotHost context={props.context} node={node} />;
}
