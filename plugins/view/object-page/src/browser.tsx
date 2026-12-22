import { enumLabel } from "@madarch/contract-i18n";
import { recordTabs, t } from "./messages.ts";
import { useEffect, useMemo, useState, type ReactElement } from "react";
import { hashHref, type UiAlertProps, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { parseEdges, RelationsEditor } from "./relations-editor.tsx";
import type { ParsedEditSchema } from "./schema-edit.ts";
import { ObjectDetails, ObjectHeader, objectTitle, type Detail } from "./sections.tsx";
import { ObjectEditForm } from "./edit-form.tsx";
import { MilestoneTabs, MilestoneWork } from "./summary-card.tsx";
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
  const skip = [
    detail.titleField ?? "title",
    "status",
    ...(!detail.entityField ? [detail.outgoingField, detail.incomingField] : []),
  ];
  const title = objectTitle(loaded.entity, detail.titleField, target.metadata.label);
  const statusKey = typeof loaded.entity.status === "string" ? loaded.entity.status : undefined;
  const status = statusKey ? enumLabel(target.prefix, target.metadata.locales, statusKey) : undefined;
  const outgoing = loaded.response[detail.outgoingField ?? "outgoing"];
  const incoming = loaded.response[detail.incomingField ?? "incoming"];
  const linkCount = new Set([...parseEdges(incoming), ...parseEdges(outgoing)].map(({ id }) => id)).size;
  return { skip, title, statusKey, status, outgoing, incoming, linkCount };
}
function headerPropsOf(
  p: BodyProps,
  meta: ReturnType<typeof readViewMeta>,
  editing: boolean,
  onToggleEdit: () => void,
) {
  return {
    context: p.context,
    operation: p.target.operation,
    label: p.target.metadata.label,
    title: meta.title,
    ...(meta.status ? { status: meta.status } : {}),
    ...(meta.statusKey ? { statusKey: meta.statusKey } : {}),
    canEdit: Boolean(p.target.canUpdate && p.schema),
    editing,
    onToggleEdit,
  };
}
function ObjectBody(props: BodyProps): ReactElement {
  const milestone = props.target.prefix === "milestone";
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState(milestone ? "work" : "records");
  const Tabs = props.context.component("ui.tabs");
  const meta = readViewMeta(props.target, props.detail, props.loaded);
  const routeKey = hashHref("collection", props.target.operation, props.target.id);
  useEffect(() => {
    if (typeof window !== "undefined")
      window.dispatchEvent(new CustomEvent("madarch:page-title", { detail: { routeKey, title: meta.title } }));
  }, [routeKey, meta.title]);
  const onToggleEdit = () => {
    setTab(milestone ? "details" : "records");
    setEditing((v) => !v);
  };
  const headerProps = headerPropsOf(props, meta, editing, onToggleEdit);
  const tabs = milestone ? (
    <MilestoneTabs context={props.context} tab={tab} setTab={setTab} count={meta.linkCount} />
  ) : (
    <Tabs label={props.target.metadata.label} activeId={tab} onSelect={setTab} items={recordTabs()} />
  );
  return (
    <div className="ui-object-page flex min-w-0 flex-col gap-3">
      <ObjectHeader {...headerProps}>{tabs}</ObjectHeader>
      {!milestone && tab === "about" ? (
        <ObjectType context={props.context} operation={props.target.operation} label={props.target.metadata.label} />
      ) : (
        <ObjectRecords
          {...props}
          editing={editing}
          tab={tab}
          meta={meta}
          onClose={() => {
            setEditing(false);
          }}
        />
      )}
    </div>
  );
}
type DetailsProps = BodyProps & {
  readonly editing: boolean;
  readonly tab: string;
  readonly meta: ReturnType<typeof readViewMeta>;
  readonly onClose: () => void;
};
function EditPanel(p: DetailsProps): ReactElement | null {
  if (!p.editing || !p.schema) return null;
  return (
    <ObjectEditForm
      {...{ context: p.context, prefix: p.target.prefix, metadata: p.target.metadata, id: p.target.id }}
      entity={p.loaded.entity}
      schema={p.schema}
      onCancel={p.onClose}
      onSaved={() => {
        p.onClose();
        p.onChanged();
      }}
    />
  );
}
function ObjectRecords(p: DetailsProps): ReactElement {
  const milestone = p.target.prefix === "milestone";
  const { context, revision, target, loaded, meta, schema, onChanged, tab } = p;
  const identity = { context, revision, id: target.id };
  const fields = {
    entity: loaded.entity,
    metadata: target.metadata,
    owner: target.prefix,
    skip: meta.skip,
    schema,
  };
  const relations = {
    context,
    entityId: target.id,
    prefix: target.prefix,
    outgoing: meta.outgoing,
    incoming: meta.incoming,
    schema,
    onChanged,
  };
  return (
    <>
      <EditPanel {...p} />
      {milestone && tab === "work" && (
        <MilestoneWork
          {...identity}
          criteria={loaded.entity.criteria}
          criterion={loaded.entity.criterion}
          date={loaded.entity.target_date}
        />
      )}
      {(!milestone || tab === "details") && <ObjectDetails {...identity} {...fields} />}
      {(!milestone || tab === "relations") && <RelationsEditor {...relations} />}
    </>
  );
}

export default function ObjectPageView({ context }: UiReactComponentProps): ReactElement {
  const target = useMemo(() => resolveObject(context), [context]);
  const [revision, setRevision] = useState(0);
  const { detail, loaded, error } = useLoadedObject(context, target, revision);
  const schema = useObjectSchema(context, target);
  const Alert = context.component<UiAlertProps>("ui.alert");
  if (error) return <Alert variant="problem">{error}</Alert>;
  if (!target || !detail || !loaded) return <p className="m-0 text-small text-muted">{t("loading")}</p>;
  const bump = () => {
    setRevision((n) => n + 1);
  };
  return <ObjectBody {...{ context, target, detail, loaded, schema, revision, onChanged: bump }} />;
}
function ObjectType(p: { context: UiComponentContext; operation: string; label: string }): ReactElement {
  const desc = p.context.operations.find(({ name }) => name === p.operation)?.description;
  return (
    <section>
      {desc && <p>{desc}</p>}
      <a href={hashHref("collection", p.operation) + "?tab=about"}>{p.label}</a>
    </section>
  );
}
