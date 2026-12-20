import { t } from "./messages.ts";
import { useMemo, useState, type ReactElement } from "react";
import type {
  UiAlertProps,
  UiButtonProps,
  UiComponentContext,
  UiPageHeaderProps,
  UiReactComponentProps,
} from "@madarch/contract-ui";
import { CollectionBody } from "./collection-body.tsx";
import { CreateEntityForm } from "./create-form.tsx";
import { resolveCollection, useCollectionRows, type ResolvedCollection } from "./use-collection.ts";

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
}: {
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
  return <CollectionBody rows={rows} target={target} context={context} />;
}

function createFormProps(context: UiComponentContext, target: ResolvedCollection) {
  return { context, prefix: target.prefix, label: target.metadata.label, markdownFields: target.metadata.fields ?? {} };
}

function CollectionPage({
  context,
  target,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
}): ReactElement {
  const [activeTab, setActiveTab] = useState("records");
  const [creating, setCreating] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const { rows, error } = useCollectionRows(context, target.operation, reloadTick);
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
  const header = { context, target, creating, activeTab, onSelect: setActiveTab, onToggle: toggle };
  const description = context.operations.find(({ name }) => name === target.operation)?.description;
  return (
    <div className="ui-collection-view flex flex-col gap-3">
      <CollectionHeader {...header} />
      {creating && target.canCreate ? (
        <CreateEntityForm {...createFormProps(context, target)} onCreated={onCreated} onCancel={close} />
      ) : null}
      {activeTab === "records" ? (
        <CollectionContent rows={rows} error={error} target={target} context={context} />
      ) : (
        <p className="text-small text-secondary">{description}</p>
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
  return <CollectionPage key={target.operation} context={context} target={target} />;
}
