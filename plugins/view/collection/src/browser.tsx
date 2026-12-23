import { useCollectionScroll, selectCollectionTab } from "./record-navigation.ts";
import { t } from "./messages.ts";
import { useMemo, useState, type ReactElement } from "react";
import type { UiAlertProps, UiComponentContext, UiReactComponentProps } from "@madarch/contract-ui";
import { CollectionBody } from "./collection-body.tsx";
import { CollectionAboutType, CollectionHeader } from "./collection-header.tsx";
import { CreateEntityForm } from "./create-form.tsx";
import {
  resolveCollection,
  useCollectionRows,
  useFilterController,
  type ResolvedCollection,
} from "./use-collection.ts";
import { ProjectionControls } from "./projection-controls.tsx";
import { urlParams, useProjection, type Projection } from "./projection-state.ts";

interface ContentProps {
  readonly projection: Projection;
  readonly rows: readonly Record<string, unknown>[] | null;
  readonly total?: number | null;
  readonly inlineFilters?: boolean;
  readonly state: ReturnType<typeof useFilterController>;
  readonly error: string | null;
  readonly target: ResolvedCollection;
  readonly context: UiComponentContext;
}

function CollectionContent(p: ContentProps): ReactElement {
  if (p.error) {
    const Alert = p.context.component<UiAlertProps>("ui.alert");
    return <Alert variant="problem">{p.error}</Alert>;
  }
  if (p.rows === null) return <p className="m-0 text-small text-muted">{t("loading")}</p>;
  if (!p.rows.length) return <p className="m-0 text-small text-muted">{t("this-collection-is-empty")}</p>;
  const { matches, filter, facets, onFilterChange } = p.state;
  return (
    <CollectionBody
      rows={p.rows}
      total={p.total ?? p.rows.length}
      {...(p.inlineFilters ? { inlineFilters: p.inlineFilters } : {})}
      {...{ matches, filter, facets, onFilterChange, target: p.target, context: p.context, projection: p.projection }}
    />
  );
}

interface RecordsProps {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly reloadTick: number;
  readonly onOpenAboutType: () => void;
  readonly onTotal: (total: number) => void;
}

function CollectionRecords({ context, target, reloadTick, onOpenAboutType, onTotal }: RecordsProps): ReactElement {
  const projection = useProjection(context, target.prefix, target.operation, target.metadata.schemaOperation);
  const op = projection.pending ? undefined : target.operation;
  const { rows, total, error } = useCollectionRows(
    context,
    op,
    reloadTick,
    projection.caps.relationKey,
    projection.related,
    projection.view !== "list",
    onTotal,
  );
  const state = useFilterController(rows, target, projection.caps.columns, context);
  useCollectionScroll(rows, context.scroll);
  const count = { shown: rows ? state.matches.length : null, total: rows ? (total ?? rows.length) : null };
  return (
    <>
      <ProjectionControls {...{ context, target, projection, rows, ...state, ...count, onOpenAboutType }} />
      <CollectionContent {...{ rows, total, state, error, target, context, projection }} />
    </>
  );
}

function createFormProps(context: UiComponentContext, target: ResolvedCollection) {
  return {
    context,
    prefix: target.prefix,
    ...(target.owner ? { owner: target.owner } : {}),
    ...(target.metadata.locales ? { locales: target.metadata.locales } : {}),
    ...(target.metadata.schemaOperation ? { schemaOperation: target.metadata.schemaOperation } : {}),
    label: target.metadata.label,
    markdownFields: target.metadata.fields ?? {},
  };
}

function CollectionTabBody(p: {
  readonly activeTab: string;
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly reloadTick: number;
  readonly onSelect: (tab: string) => void;
  readonly onTotal: (total: number) => void;
}): ReactElement {
  const about = () => {
    p.onSelect("about");
  };
  if (p.activeTab !== "records") {
    return <CollectionAboutType context={p.context} target={p.target} />;
  }
  return (
    <CollectionRecords
      context={p.context}
      target={p.target}
      reloadTick={p.reloadTick}
      onOpenAboutType={about}
      onTotal={p.onTotal}
    />
  );
}

function CollectionPage({
  context,
  target,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
}) {
  const [activeTab, setActiveTab] = useState(() => (urlParams().get("tab") === "about" ? "about" : "records"));
  const [creating, setCreating] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [total, setTotal] = useState<number | null>(null);
  const onSelect = selectCollectionTab(setActiveTab);
  const closeCreate = () => {
    setCreating(false);
  };
  const onCreated = () => {
    closeCreate();
    setReloadTick((tick) => tick + 1);
  };
  const toggleCreate = () => {
    setCreating((open) => !open);
  };
  const header = { context, target, total, creating, activeTab, onSelect, onToggle: toggleCreate };
  return (
    <div className="ui-collection-view flex min-w-0 flex-col gap-1.5 md:gap-3">
      <CollectionHeader {...header} />
      {creating && target.canCreate ? (
        <CreateEntityForm {...createFormProps(context, target)} onCreated={onCreated} onCancel={closeCreate} />
      ) : null}
      <CollectionTabBody {...{ activeTab, context, target, reloadTick, onSelect, onTotal: setTotal }} />
    </div>
  );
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
  const projection = useProjection(context, target.prefix, undefined, target.metadata.schemaOperation);
  const state = useFilterController(rows, target, projection.caps.columns, context);
  useCollectionScroll(rows, context.scroll);
  return (
    <CollectionContent
      {...{ context, target, rows, total: rows.length, inlineFilters: true, state, error: null, projection }}
    />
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
