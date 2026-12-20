import { enumLabel } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import { useMemo, useState, type ReactElement } from "react";
import { text, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { Alert, AlertDescription, Paragraph, Stack } from "@madarch/ui-primitives";
import { ObjectEditForm } from "./edit-form.tsx";
import { RelationsEditor } from "./relations-editor.tsx";
import type { ParsedEditSchema } from "./schema-edit.ts";
import { ObjectFields, ObjectHeader, ObjectProvenance, type Detail } from "./sections.tsx";
import { EntityOverviewCard } from "./summary-card.tsx";
import {
  resolveObject,
  useLoadedObject,
  useObjectSchema,
  type LoadedObject,
  type ResolvedObject,
} from "./use-object.ts";

interface BodyProps {
  readonly context: UiComponentContext;
  readonly target: ResolvedObject;
  readonly detail: Detail;
  readonly loaded: LoadedObject;
  readonly schema: ParsedEditSchema | null;
  readonly onChanged: () => void;
}

function readViewMeta(target: ResolvedObject, detail: Detail, loaded: LoadedObject) {
  const skip = detail.entityField ? [] : [detail.outgoingField, detail.incomingField];
  const title = text(detail.titleField ? (loaded.entity[detail.titleField] ?? target.id) : target.id);
  const status =
    typeof loaded.entity.status === "string"
      ? enumLabel(target.operation.split(".")[0] ?? "", target.metadata.locales, loaded.entity.status)
      : undefined;
  const outgoing = detail.outgoingField ? loaded.response[detail.outgoingField] : undefined;
  const incoming = detail.incomingField ? loaded.response[detail.incomingField] : undefined;
  return { skip, title, status, outgoing, incoming };
}

function EditPanel({
  editing,
  schema,
  context,
  target,
  entity,
  onSaved,
  onCancel,
}: {
  readonly editing: boolean;
  readonly schema: ParsedEditSchema | null;
  readonly context: UiComponentContext;
  readonly target: ResolvedObject;
  readonly entity: Readonly<Record<string, unknown>>;
  readonly onSaved: () => void;
  readonly onCancel: () => void;
}): ReactElement | null {
  if (!editing || !schema) return null;
  return (
    <ObjectEditForm
      context={context}
      prefix={target.prefix}
      id={target.id}
      entity={entity}
      schema={schema}
      onSaved={onSaved}
      onCancel={onCancel}
    />
  );
}

function ObjectBody(props: BodyProps): ReactElement {
  const [editing, setEditing] = useState(false);
  const meta = readViewMeta(props.target, props.detail, props.loaded);
  const close = () => {
    setEditing(false);
  };
  return (
    <Stack gap={3} className="ui-object-page">
      <ObjectHeader
        context={props.context}
        operation={props.target.operation}
        label={props.target.metadata.label}
        title={meta.title}
        {...(meta.status ? { status: meta.status } : {})}
        canEdit={Boolean(props.target.canUpdate && props.schema)}
        editing={editing}
        onToggleEdit={() => {
          setEditing((v) => !v);
        }}
      />
      <ObjectProvenance context={props.context} entity={props.loaded.entity} />
      <EntityOverviewCard
        context={props.context}
        entity={props.loaded.entity}
        outgoing={meta.outgoing}
        incoming={meta.incoming}
      />
      <ObjectDetails {...props} editing={editing} meta={meta} onClose={close} />
    </Stack>
  );
}

type DetailsProps = BodyProps & {
  readonly editing: boolean;
  readonly meta: ReturnType<typeof readViewMeta>;
  readonly onClose: () => void;
};

function ObjectDetails(p: DetailsProps): ReactElement {
  const onSaved = () => {
    p.onClose();
    p.onChanged();
  };
  return (
    <>
      <EditPanel
        editing={p.editing}
        schema={p.schema}
        context={p.context}
        target={p.target}
        entity={p.loaded.entity}
        onSaved={onSaved}
        onCancel={p.onClose}
      />
      <ObjectFields
        context={p.context}
        entity={p.loaded.entity}
        skip={p.meta.skip}
        formats={p.target.metadata.fields ?? {}}
      />
      <RelationsEditor
        context={p.context}
        prefix={p.target.prefix}
        entityId={p.target.id}
        outgoing={p.meta.outgoing}
        incoming={p.meta.incoming}
        schema={p.schema}
        onChanged={p.onChanged}
      />
    </>
  );
}

export default function ObjectPageView({ context }: UiReactComponentProps): ReactElement {
  const target = useMemo(() => resolveObject(context), [context]);
  const [reloadTick, setReloadTick] = useState(0);
  const { detail, loaded, error } = useLoadedObject(context, target, reloadTick);
  const schema = useObjectSchema(context, target);
  if (error) {
    return (
      <Alert variant="problem">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }
  if (!target || !detail || !loaded) return <Paragraph className="text-small text-muted">{t("loading")}</Paragraph>;
  return (
    <ObjectBody
      context={context}
      target={target}
      detail={detail}
      loaded={loaded}
      schema={schema}
      onChanged={() => {
        setReloadTick((n) => n + 1);
      }}
    />
  );
}
