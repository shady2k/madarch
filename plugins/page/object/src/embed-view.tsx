import { messages } from "@madarch/contract-i18n";
import type { ReactElement } from "react";
import {
  resolveObjectBinding,
  catalogTypeLocation,
  DEFAULT_COLLECTION_VIEW,
  readNavigationViews,
  navigationViewLabel,
  type ViewSpec,
  targetHref,
  type ObjectRef,
  type RowsResult,
  type UiAlertProps,
  type UiBodyItem,
  type UiCollectionViewProps,
  type UiComponentContext,
} from "@madarch/contract-ui";
import { buildAllowed, findRoleOps, useEmbedData } from "./embed-view-data.ts";
import { dispatchIntent } from "./embed-view-intent.ts";
import { t } from "./messages.ts";

function EmbedFallbackLink(p: {
  readonly context: UiComponentContext;
  readonly item: Extract<UiBodyItem, { kind: "embed" }>;
}): ReactElement {
  const accessible = resolveObjectBinding(p.context.operations, p.item.ref.source.entityKind) !== undefined;
  if (!accessible) {
    const Alert = p.context.component<UiAlertProps>("ui.alert");
    return <Alert variant="problem">{t("embed-unavailable")}</Alert>;
  }
  const href = targetHref({
    kind: "object",
    ref: p.item.ref.source,
    ...(p.item.ref.view ? { view: p.item.ref.view.id } : {}),
  });
  const Card = p.context.component("ui.card");
  return (
    <div data-embed-id={p.item.id}>
      <Card
        content={
          <a href={href} className="text-small text-ink underline underline-offset-2">
            {p.item.ref.source.id}
          </a>
        }
      />
    </div>
  );
}

function resolveRowSetView(context: UiComponentContext) {
  return (
    context.dataRenderer?.<UiCollectionViewProps>("row-set", "1.0.0") ??
    context.component<UiCollectionViewProps>("ui.collection-view")
  );
}

function aboutTypeHref(
  context: UiComponentContext,
  item: Extract<UiBodyItem, { kind: "embed" }>,
  data: RowsResult,
): string | undefined {
  const kind = data.entityKind ?? item.ref.source.entityKind;
  const operation = item.navigationOperation ?? resolveObjectBinding(context.operations, kind)?.listOperation;
  return operation ? catalogTypeLocation(context.pages, operation)?.typeHref : undefined;
}

function LoadedRowsBody(p: {
  readonly context: UiComponentContext;
  readonly item: Extract<UiBodyItem, { kind: "embed" }>;
  readonly data: RowsResult;
  readonly state: ReturnType<typeof useEmbedData>;
  readonly list?: boolean | undefined;
  readonly viewsOpName?: string | undefined;
  readonly saveOpName?: string | undefined;
}): ReactElement {
  const View = resolveRowSetView(p.context);
  const { query, views, busy, limit } = p.state;
  const aboutHref = aboutTypeHref(p.context, p.item, p.data);
  const intentCtx = {
    context: p.context,
    source: p.item.ref.source,
    ...(p.saveOpName ? { saveOpName: p.saveOpName } : {}),
    ...(aboutHref ? { aboutHref } : {}),
    embed: p.state,
  };
  const viewProps: UiCollectionViewProps = {
    data: p.data,
    views: views.map((v) => ({ ref: v.ref, title: v.title })),
    ...(query.active ? { active: query.active } : {}),
    fields: p.data.fields ?? [],
    listPage: p.list === true,
    state: { search: query.search, offset: query.offset, limit, busy },
    allowed: buildAllowed(Boolean(p.viewsOpName), Boolean(p.saveOpName), Boolean(aboutHref)),
    onIntent: dispatchIntent.bind(undefined, intentCtx),
  };
  return (
    <div data-embed-id={p.item.id} className="flex min-w-0 flex-col gap-2">
      <View {...viewProps} />
    </div>
  );
}

function EmbedRowsView(p: {
  readonly context: UiComponentContext;
  readonly item: Extract<UiBodyItem, { kind: "embed" }>;
  readonly parentRef?: ObjectRef;
  readonly rowsOpName: string;
  readonly initialSettings?: ViewSpec | undefined;
  readonly list?: boolean | undefined;
  readonly viewsOpName?: string | undefined;
  readonly saveOpName?: string | undefined;
}): ReactElement {
  const target = p.context.activeTarget;
  const scope = target?.kind === "object" ? target.relationScope : undefined;
  const state = useEmbedData({
    context: p.context,
    source: p.item.ref.source,
    list: p.list,
    relationScope: p.item.id === "self-embed" ? scope : undefined,
    contextRef: p.parentRef,
    initialView: p.item.ref.view,
    rowsOpName: p.rowsOpName,
    initialSettings: p.initialSettings,
    viewsOpName: p.viewsOpName,
  });
  if (state.error) {
    const Alert = p.context.component<UiAlertProps>("ui.alert");
    return <Alert variant="problem">{state.error}</Alert>;
  }
  if (!state.data) return <p className="m-0 text-small text-muted">{t("loading")}</p>;
  return (
    <LoadedRowsBody
      context={p.context}
      item={p.item}
      data={state.data}
      state={state}
      list={p.list}
      viewsOpName={p.viewsOpName}
      saveOpName={p.saveOpName}
    />
  );
}

type EmbedItemProps = {
  readonly list?: boolean | undefined;
  readonly context: UiComponentContext;
  readonly item: Extract<UiBodyItem, { kind: "embed" }>;
  readonly parentRef?: ObjectRef;
};

function namedView(context: UiComponentContext, operation: string | undefined) {
  if (!operation) return undefined;
  const target = context.activeTarget;
  const key = target?.kind === "object" ? (target.view ?? DEFAULT_COLLECTION_VIEW) : DEFAULT_COLLECTION_VIEW;
  return readNavigationViews(context.pages)
    .get(operation)
    ?.find((candidate) => candidate.key === key);
}

function NamedViewPin({
  context,
  operation,
  view,
}: {
  readonly context: UiComponentContext;
  readonly operation: string | undefined;
  readonly view: ReturnType<typeof namedView>;
}): ReactElement | null {
  if (!operation || !view || !context.hasReactComponent?.("nav.sidebar.pin")) return null;
  const presentation = navigationViewLabel(context.pages, view.labelKey);
  const label = presentation ? messages(presentation.namespace, presentation.locales)(view.labelKey) : view.labelKey;
  const Pin = context.component("nav.sidebar.pin");
  return <Pin operation={operation} view={view.key} label={label} />;
}

export function EmbedItemView({ context, item, parentRef, list }: EmbedItemProps): ReactElement {
  const { rowsOp, viewsOp, saveOp } = findRoleOps(context, item.ref.source.entityKind);
  if (!rowsOp) return <EmbedFallbackLink context={context} item={item} />;
  const view = namedView(context, item.navigationOperation);
  return (
    <>
      <NamedViewPin context={context} operation={item.navigationOperation} view={view} />
      <EmbedRowsView
        context={context}
        item={item}
        rowsOpName={rowsOp.name}
        {...(list ? { list: true } : {})}
        initialSettings={view?.settings}
        {...(viewsOp ? { viewsOpName: viewsOp.name } : {})}
        {...(saveOp ? { saveOpName: saveOp.name } : {})}
        {...(item.id !== "self-embed" && parentRef ? { parentRef } : {})}
      />
    </>
  );
}
