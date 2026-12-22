import { enumLabel } from "@madarch/contract-i18n";
import { recordTabs, t } from "./messages.ts";
import { useMemo, useState, type ReactElement } from "react";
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
  const status =
    typeof loaded.entity.status === "string"
      ? enumLabel(target.prefix, target.metadata.locales, loaded.entity.status)
      : undefined;
  const outgoing = loaded.response[detail.outgoingField ?? "outgoing"];
  const incoming = loaded.response[detail.incomingField ?? "incoming"];
  return { skip, title, status, outgoing, incoming };
}
function ObjectBody(props: BodyProps): ReactElement {
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState("records");
  const Tabs = props.context.component("ui.tabs");
  const onClose = () => {
    setEditing(false);
  };
  const items = recordTabs();
  const meta = readViewMeta(props.target, props.detail, props.loaded);

  return (
    <div className="ui-object-page flex min-w-0 flex-col gap-3">
      <ObjectHeader
        context={props.context}
        operation={props.target.operation}
        label={props.target.metadata.label}
        title={meta.title}
        {...(meta.status ? { status: meta.status } : {})}
        canEdit={Boolean(props.target.canUpdate && props.schema)}
        editing={editing}
        onToggleEdit={() => {
          setTab("records");
          setEditing((v) => !v);
        }}
      >
        <Tabs label={props.target.metadata.label} activeId={tab} onSelect={setTab} items={items} />
      </ObjectHeader>
      {tab === "about" ? (
        <ObjectType context={props.context} operation={props.target.operation} label={props.target.metadata.label} />
      ) : (
        <ObjectRecords {...props} editing={editing} meta={meta} onClose={onClose} />
      )}
    </div>
  );
}

type DetailsProps = BodyProps & {
  readonly editing: boolean;
  readonly meta: ReturnType<typeof readViewMeta>;
  readonly onClose: () => void;
};

function EditPanel(p: DetailsProps): ReactElement | null {
  if (!p.editing || !p.schema) return null;
  return (
    <ObjectEditForm
      context={p.context}
      prefix={p.target.prefix}
      metadata={p.target.metadata}
      id={p.target.id}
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
  const [tab, setTab] = useState("work");
  const milestone = p.target.prefix === "milestone";
  const linkCount = new Set([...parseEdges(p.meta.incoming), ...parseEdges(p.meta.outgoing)].map(({ id }) => id)).size;
  const { context, revision, target, loaded, meta, schema, onChanged } = p;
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
      {milestone && <MilestoneTabs context={context} tab={tab} setTab={setTab} count={linkCount} />}
      {milestone && tab === "work" && (
        <MilestoneWork {...identity} criterion={loaded.entity.criterion} date={loaded.entity.target_date} />
      )}
      {(!milestone || tab === "details") && <ObjectDetails {...identity} {...fields} />}
      {(!milestone || tab === "relations") && <RelationsEditor {...relations} />}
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

function ObjectType({
  context,
  operation,
  label,
}: {
  context: UiComponentContext;
  operation: string;
  label: string;
}): ReactElement {
  const description = context.operations.find(({ name }) => name === operation)?.description;
  return (
    <section>
      {description && <p>{description}</p>}
      <a href={hashHref("collection", operation) + "?tab=about"}>{label}</a>
    </section>
  );
}
