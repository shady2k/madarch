import { t } from "./messages.ts";
import { useMemo, useState, type ReactElement, type SyntheticEvent } from "react";
import type { UiComponentContext, UiComponentNode } from "@madarch/contract-ui";
import { Alert, AlertDescription, Button, FieldLabel, Form, InlineGroup, Stack } from "@madarch/ui-primitives";
import { EditControl } from "./edit-control.tsx";
import { SlotHost } from "./slot-host.tsx";
import { buildInitialDraft, buildPatch, type EditableField, type ParsedEditSchema } from "./schema-edit.ts";

interface EditBodyProps {
  readonly fields: readonly EditableField[];
  readonly draft: Readonly<Record<string, string>>;
  readonly saving: boolean;
  readonly onField: (name: string, next: string) => void;
  readonly onSubmit: (event: SyntheticEvent) => void;
  readonly onCancel: () => void;
}

function EditFormBody({ fields, draft, saving, onField, onSubmit, onCancel }: EditBodyProps): ReactElement {
  return (
    <Form onSubmit={onSubmit}>
      <Stack gap={3}>
        {fields.map((field) => (
          <FieldLabel key={field.name} stacked small emphasis>
            {field.name}
            <EditControl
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
            {saving ? t("saving") : t("save-changes")}
          </Button>
          <Button type="button" variant="outline" size="default" onClick={onCancel}>
            {t("cancel")}
          </Button>
        </InlineGroup>
      </Stack>
    </Form>
  );
}

interface EditFormProps {
  readonly context: UiComponentContext;
  readonly prefix: string;
  readonly id: string;
  readonly entity: Readonly<Record<string, unknown>>;
  readonly schema: ParsedEditSchema;
  readonly onSaved: () => void;
  readonly onCancel: () => void;
}

function useEditSubmit({ context, prefix, id, entity, schema, onSaved, onCancel }: EditFormProps) {
  const [draft, setDraft] = useState<Record<string, string>>(() => buildInitialDraft(schema, entity));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handleSubmit = (event: SyntheticEvent) => {
    event.preventDefault();
    const patch = buildPatch(schema, entity, draft);
    if (!Object.keys(patch).length) {
      onCancel();
      return;
    }
    setSaving(true);
    setError(null);
    void context
      .invoke(`${prefix}.update`, { requestId: crypto.randomUUID(), id, patch }, context.signal)
      .then(() => {
        setSaving(false);
        onSaved();
      })
      .catch((err: unknown) => {
        setSaving(false);
        setError(err instanceof Error ? err.message : "Failed to update record.");
      });
  };
  return { draft, setDraft, saving, error, handleSubmit };
}

function ObjectEditFormInner(props: EditFormProps): ReactElement {
  const state = useEditSubmit(props);
  const editable = props.schema.fields.filter((f) => !f.immutable);
  return (
    <Stack gap={3}>
      {state.error ? (
        <Alert variant="problem">
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      ) : null}
      <EditFormBody
        fields={editable}
        draft={state.draft}
        saving={state.saving}
        onField={(name, next) => {
          state.setDraft((prev) => ({ ...prev, [name]: next }));
        }}
        onSubmit={state.handleSubmit}
        onCancel={props.onCancel}
      />
    </Stack>
  );
}

export function ObjectEditForm(props: EditFormProps): ReactElement {
  const node = useMemo<UiComponentNode>(
    () => ({
      componentId: "ui.card",
      instanceId: `object-edit-${props.id}`,
      props: { title: t("edit-object"), content: <ObjectEditFormInner {...props} /> },
    }),
    [props],
  );
  return <SlotHost context={props.context} node={node} />;
}
