import { enumLabel } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import { useMemo, useState, type ReactElement } from "react";
import { text, type UiAlertProps, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { ObjectStatements } from "./statements.tsx";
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
  readonly revision: number;
}

function readViewMeta(target: ResolvedObject, detail: Detail, loaded: LoadedObject) {
  const skip = detail.entityField ? [] : [detail.outgoingField, detail.incomingField];
  const title = text(detail.titleField ? (loaded.entity[detail.titleField] ?? target.id) : target.id);
  const status =
    typeof loaded.entity.status === "string"
      ? enumLabel(target.prefix, target.metadata.locales, loaded.entity.status)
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
    <div className="ui-object-page flex flex-col gap-3">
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
        status={meta.status}
        outgoing={meta.outgoing}
        incoming={meta.incoming}
      />
      <ObjectDetails {...props} editing={editing} meta={meta} onClose={close} />
      <ObjectStatements context={props.context} id={props.target.id} revision={props.revision} />
    </div>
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
  const { actors, participants, steps } = p.loaded.entity;
  const Sequence = p.context.component("ui.sequence-view");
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
      {steps != null && (participants ?? actors) != null && (
        <Sequence participants={participants ?? actors} steps={steps} />
      )}
      <ObjectFields
        context={p.context}
        entity={p.loaded.entity}
        skip={p.meta.skip}
        metadata={p.target.metadata}
        owner={p.target.prefix}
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
    const Alert = context.component<UiAlertProps>("ui.alert");
    return <Alert variant="problem">{error}</Alert>;
  }
  if (!target || !detail || !loaded) return <p className="m-0 text-small text-muted">{t("loading")}</p>;
  return (
    <ObjectBody
      context={context}
      target={target}
      detail={detail}
      loaded={loaded}
      schema={schema}
      revision={reloadTick}
      onChanged={() => {
        setReloadTick((n) => n + 1);
      }}
    />
  );
}
