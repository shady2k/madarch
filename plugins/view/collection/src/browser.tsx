import { t } from "./messages.ts";
import { useMemo, useState, type ReactElement } from "react";
import type {
  UiAlertProps,
  UiButtonProps,
  UiComponentContext,
  UiComponentNode,
  UiPageHeaderProps,
  UiReactComponentProps,
} from "@madarch/contract-ui";
import { CreateEntityForm } from "./create-form.tsx";
import { FilterSlot, SlotHost } from "./slot-host.tsx";
import {
  buildFacets,
  buildTableNode,
  filterRows,
  resolveCollection,
  useCollectionRows,
  type FilterState,
  type ResolvedCollection,
} from "./use-collection.ts";

function CollectionBody({
  rows,
  target,
  context,
}: {
  readonly rows: readonly Record<string, unknown>[];
  readonly target: ResolvedCollection;
  readonly context: UiComponentContext;
}): ReactElement {
  const [filter, setFilter] = useState<FilterState>({ query: "", facets: {} });
  const facets = useMemo(() => buildFacets(rows, target), [rows, target]);
  const filterNode = useMemo<UiComponentNode>(
    () => ({
      componentId: "ui.filter-bar",
      instanceId: `collection-filter-${target.operation}`,
      props: { placeholder: t("filter-records"), facets },
    }),
    [target.operation, facets],
  );
  const matches = useMemo(() => filterRows(rows, filter), [rows, filter]);
  const tableNode = useMemo(() => buildTableNode(target, matches), [matches, target]);
  return (
    <div className="flex flex-col gap-2">
      <FilterSlot context={context} node={filterNode} onChange={setFilter} />
      <SlotHost context={context} node={tableNode} />
    </div>
  );
}

function headerNodes(target: ResolvedCollection): readonly [UiComponentNode, UiComponentNode] {
  return [
    {
      componentId: "ui.breadcrumb",
      instanceId: `collection-crumb-${target.operation}`,
      props: {
        items: [{ label: t("home"), href: "#" }, { label: target.metadata.space }, { label: target.metadata.label }],
      },
    },
    {
      componentId: "ui.tabs",
      instanceId: `collection-tabs-${target.metadata.space}`,
      props: { space: target.metadata.space, activeId: target.operation, label: target.metadata.space },
    },
  ];
}

function CollectionHeader({
  context,
  target,
  creating,
  onToggle,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly creating: boolean;
  readonly onToggle: () => void;
}): ReactElement {
  const [crumbNode, tabsNode] = useMemo(() => headerNodes(target), [target]);
  const Button = context.component<UiButtonProps>("ui.button");
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const actions = target.canCreate ? (
    <Button type="button" variant="default" size="default" onClick={onToggle}>
      {creating ? t("hide-form") : t("create")}
    </Button>
  ) : undefined;
  return (
    <PageHeader
      title={target.metadata.label}
      breadcrumbs={<SlotHost context={context} node={crumbNode} />}
      actions={actions}
    >
      <SlotHost context={context} node={tabsNode} />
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

function CollectionPage({
  context,
  target,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
}): ReactElement {
  const [creating, setCreating] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const { rows, error } = useCollectionRows(context, target.operation, reloadTick);
  const close = () => {
    setCreating(false);
  };
  return (
    <div className="ui-collection-view flex flex-col gap-3">
      <CollectionHeader
        context={context}
        target={target}
        creating={creating}
        onToggle={() => {
          setCreating((v) => !v);
        }}
      />
      {creating && target.canCreate ? (
        <CreateEntityForm
          context={context}
          prefix={target.prefix}
          label={target.metadata.label}
          markdownFields={target.metadata.fields ?? {}}
          onCreated={() => {
            close();
            setReloadTick((n) => n + 1);
          }}
          onCancel={close}
        />
      ) : null}
      <CollectionContent rows={rows} error={error} target={target} context={context} />
    </div>
  );
}

export default function CollectionView({ context }: UiReactComponentProps): ReactElement {
  const target = useMemo(() => resolveCollection(context), [context]);
  if (!target) {
    const Alert = context.component<UiAlertProps>("ui.alert");
    return <Alert variant="problem">{t("this-collection-is-unavailable")}</Alert>;
  }
  return <CollectionPage context={context} target={target} />;
}
