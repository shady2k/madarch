import { useCollectionScroll, selectCollectionTab } from "./record-navigation.ts";
import { t } from "./messages.ts";
import { useMemo, useState, type ReactElement } from "react";
import {
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { CollectionBody } from "./collection-body.tsx";
import { CreateEntityForm } from "./create-form.tsx";
import { resolveCollection, useCollectionRows, type ResolvedCollection } from "./use-collection.ts";

import { ProjectionControls } from "./projection-controls.tsx";
import { urlParams, useProjection, type Projection } from "./projection-state.ts";

function CollectionHeader({
  context,
  target,
  creating,
  onToggle,
  activeTab,
  onSelect,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly creating: boolean;
  readonly onToggle: () => void;
  readonly activeTab: string;
  readonly onSelect: (tab: string) => void;
}): ReactElement {
  const Breadcrumb = context.component("ui.breadcrumb");
  const Tabs = context.component("ui.tabs");
  const Button = context.component<UiButtonProps>("ui.button");
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const actions = target.canCreate && (
    <Button type="button" onClick={onToggle}>
      {creating ? t("hide-form") : t("create")}
    </Button>
  );
  const crumbs = [{ label: t("home"), href: "#" }, { label: target.metadata.space }, { label: target.metadata.label }];
  const items = [
    { id: "records", label: t("records-tab") },
    { id: "about", label: t("about-tab") },
  ];
  return (
    <PageHeader title={target.metadata.label} breadcrumbs={<Breadcrumb items={crumbs} />} actions={actions}>
      <Tabs items={items} activeId={activeTab} label={target.metadata.label} onSelect={onSelect} />
    </PageHeader>
  );
}

function CollectionContent({
  rows,
  error,
  target,
  context,
  projection,
}: {
  readonly projection: Projection;
  readonly rows: readonly Record<string, unknown>[] | null;
  readonly error: string | null;
  readonly target: ResolvedCollection;
  readonly context: UiComponentContext;
}): ReactElement {
  if (error) {
    const Alert = context.component<UiAlertProps>("ui.alert");
    return <Alert variant="problem">{error}</Alert>;
  }
  if (rows === null) return <p className="m-0 text-small text-muted">{t("loading")}</p>;
  if (!rows.length) return <p className="m-0 text-small text-muted">{t("this-collection-is-empty")}</p>;
  return <CollectionBody rows={rows} target={target} context={context} projection={projection} />;
}

function createFormProps(context: UiComponentContext, target: ResolvedCollection) {
  return { context, prefix: target.prefix, label: target.metadata.label, markdownFields: target.metadata.fields ?? {} };
}

function CollectionRecords({
  context,
  target,
  reloadTick,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly reloadTick: number;
}): ReactElement {
  const projection = useProjection(context, target.prefix);
  const all = projection.view !== "list";
  const { rows, error } = useCollectionRows(
    context,
    projection.pending ? undefined : target.operation,
    reloadTick,
    projection.caps.relationKey,
    projection.related,
    all,
  );
  useCollectionScroll(rows);
  return (
    <>
      <ProjectionControls context={context} projection={projection} />
      <CollectionContent rows={rows} error={error} target={target} context={context} projection={projection} />
    </>
  );
}

function CollectionPage({
  context,
  target,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
}): ReactElement {
  const [activeTab, setActiveTab] = useState(() => (urlParams().get("tab") === "about" ? "about" : "records"));
  const [creating, setCreating] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const toggle = () => {
    setCreating((open) => !open);
  };
  const close = () => {
    setCreating(false);
  };
  const onCreated = () => {
    close();
    setReloadTick((tick) => tick + 1);
  };
  const onSelect = selectCollectionTab(setActiveTab);
  const header = { context, target, creating, activeTab, onSelect, onToggle: toggle };
  return (
    <div className="ui-collection-view flex flex-col gap-3">
      <CollectionHeader {...header} />
      {creating && target.canCreate ? (
        <CreateEntityForm {...createFormProps(context, target)} onCreated={onCreated} onCancel={close} />
      ) : null}
      {activeTab === "records" ? (
        <CollectionRecords context={context} target={target} reloadTick={reloadTick} />
      ) : (
        <p className="text-small text-secondary">
          {context.operations.find(({ name }) => name === target.operation)?.description}
        </p>
      )}
    </div>
  );
}

export default function CollectionView({ context }: UiReactComponentProps): ReactElement {
  const target = useMemo(() => resolveCollection(context), [context]);
  if (!target) {
    const Alert = context.component<UiAlertProps>("ui.alert");
    return <Alert variant="problem">{t("this-collection-is-unavailable")}</Alert>;
  }
  const rows = context.props?.rows;
  if (Array.isArray(rows)) return <EmbeddedRecords context={context} target={target} rows={rows} />;
  return <CollectionPage key={target.operation} context={context} target={target} />;
}

function EmbeddedRecords({
  context,
  target,
  rows,
}: {
  context: UiComponentContext;
  target: ResolvedCollection;
  rows: readonly Record<string, unknown>[];
}): ReactElement {
  const projection = useProjection(context, target.prefix);
  useCollectionScroll(rows);
  return <CollectionContent context={context} target={target} rows={rows} error={null} projection={projection} />;
}
