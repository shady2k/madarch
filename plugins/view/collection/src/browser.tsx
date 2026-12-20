import { t } from "./messages.ts";
import { useMemo, useState, type ReactElement } from "react";
import type { UiComponentContext, UiComponentNode, UiReactComponentProps } from "@madarch/contract-ui";
import {
  Alert,
  AlertDescription,
  Button,
  InlineGroup,
  PageHeader,
  PageTitle,
  Paragraph,
  Stack,
} from "@madarch/ui-primitives";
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
  const facets = useMemo(() => buildFacets(rows), [rows]);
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
    <Stack gap={2}>
      <FilterSlot context={context} node={filterNode} onChange={setFilter} />
      <SlotHost context={context} node={tableNode} />
    </Stack>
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
  return (
    <PageHeader>
      <SlotHost context={context} node={crumbNode} />
      <InlineGroup gap={3} className="items-center justify-between">
        <PageTitle>{target.metadata.label}</PageTitle>
        {target.canCreate ? (
          <Button type="button" variant="default" size="default" onClick={onToggle}>
            {creating ? t("hide-form") : t("create")}
          </Button>
        ) : null}
      </InlineGroup>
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
    return (
      <Alert variant="problem">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }
  if (rows === null) return <Paragraph className="text-small text-muted">{t("loading")}</Paragraph>;
  if (!rows.length) return <Paragraph className="text-small text-muted">{t("this-collection-is-empty")}</Paragraph>;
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
    <Stack gap={3} className="ui-collection-view">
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
    </Stack>
  );
}

export default function CollectionView({ context }: UiReactComponentProps): ReactElement {
  const target = useMemo(() => resolveCollection(context), [context]);
  if (!target) {
    return (
      <Alert variant="problem">
        <AlertDescription>{t("this-collection-is-unavailable")}</AlertDescription>
      </Alert>
    );
  }
  return <CollectionPage context={context} target={target} />;
}
