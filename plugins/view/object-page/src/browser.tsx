import { type BodyProps, readViewMeta } from "./record-view-meta.ts";
import { recordTabs, t } from "./messages.ts";
import { useCallback, useMemo, useState, type ReactElement } from "react";
import { hashHref, type UiAlertProps, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { ObjectHeader } from "./sections.tsx";
import { cardExtensionView, useCardExtensions } from "./object-extensions.tsx";
import { ObjectRecords } from "./object-records.tsx";
import { resolveObject, useLoadedObject, useObjectSchema } from "./use-object.ts";

function useRecordTabs() {
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState("records");
  const onToggleEdit = () => {
    setTab("records");
    setEditing((value) => !value);
  };
  const onClose = () => {
    setEditing(false);
  };
  return { editing, tab, setTab, onToggleEdit, onClose };
}

function ObjectBody(props: BodyProps): ReactElement {
  const { editing, tab, setTab, onToggleEdit, onClose } = useRecordTabs();
  const { context, target } = props;
  const { entries, card } = useCardExtensions(props);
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
        extensionActions={entries
          .filter((e) => e.extension.kind === "action")
          .map((e) => cardExtensionView(context, card, e))}
        onToggleEdit={onToggleEdit}
      >
        <RecordTabs context={context} label={target.metadata.label} activeId={tab} onSelect={setTab} />
      </ObjectHeader>
      {tab === "about" ? (
        <ObjectType context={props.context} operation={props.target.operation} label={props.target.metadata.label} />
      ) : (
        <ObjectRecords {...props} editing={editing} meta={meta} onClose={onClose} entries={entries} card={card} />
      )}
    </div>
  );
}

export default function ObjectPageView({ context }: UiReactComponentProps): ReactElement {
  const target = useMemo(() => resolveObject(context), [context]);
  const [reloadTick, setReloadTick] = useState(0);
  const { detail, loaded, error } = useLoadedObject(context, target, reloadTick);
  const schema = useObjectSchema(context, target);
  const onChanged = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);
  if (error) {
    const Alert = context.component<UiAlertProps>("ui.alert");
    return <Alert variant="problem">{error}</Alert>;
  }
  if (!target || !detail || !loaded) return <p className="m-0 text-small text-muted">{t("loading")}</p>;
  return (
    <ObjectBody
      key={`${target.operation}:${target.id}`}
      context={context}
      target={target}
      detail={detail}
      loaded={loaded}
      schema={schema}
      revision={reloadTick}
      onChanged={onChanged}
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

function RecordTabs({
  context,
  ...props
}: {
  context: UiComponentContext;
  label: string;
  activeId: string;
  onSelect: (id: string) => void;
}) {
  const Tabs = context.component("ui.tabs");
  return <Tabs {...props} items={recordTabs()} />;
}
