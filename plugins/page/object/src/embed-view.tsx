import { messages } from "@madarch/contract-i18n";
import type { ReactElement, ReactNode } from "react";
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
  type UiIntent,
} from "@madarch/contract-ui";
import { buildAllowed, findRoleOps, useEmbedData } from "./embed-view-data.ts";
import { dispatchIntent } from "./embed-view-intent.ts";
import { ListTitleRegion, type ListTitleProps } from "./list-title.tsx";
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

interface LoadedRowsProps {
  readonly context: UiComponentContext;
  readonly item: Extract<UiBodyItem, { kind: "embed" }>;
  readonly data: RowsResult;
  readonly state: ReturnType<typeof useEmbedData>;
  readonly initialSettings?: ViewSpec | undefined;
  readonly initialTitle?: string | undefined;
  readonly listTitle?: ListTitleProps | undefined;
  readonly viewsOpName?: string | undefined;
  readonly saveOpName?: string | undefined;
}

function embedIntent(
  intent: Parameters<typeof dispatchIntent>[0],
  initialSettings: ViewSpec | undefined,
  event: UiIntent,
) {
  const source = intent.source;
  if (event.kind === "select-view" && event.ref.entityKind === source.entityKind && event.ref.id === source.id) {
    intent.embed.patch({ active: undefined, settings: initialSettings ?? {}, offset: 0 });
  } else dispatchIntent(intent, event);
}

function savedViewTitle(
  context: UiComponentContext,
  operation: string | undefined,
  title: string,
  isDefault: boolean,
  fallback: string,
): string {
  if (!isDefault) return title;
  const locales = context.operations.find((op) => op.name === operation)?.collection?.locales;
  if (!locales) return title;
  const matched = Object.values(locales).some((dict) => dict.title === title || dict.menu === title);
  return matched ? fallback : title;
}

function embedListOperation(p: LoadedRowsProps): string | undefined {
  const kind = p.data.entityKind ?? p.item.ref.source.entityKind;
  return (
    p.item.navigationOperation ?? p.data.operation ?? resolveObjectBinding(p.context.operations, kind)?.listOperation
  );
}

function defaultEmbedTitle(p: LoadedRowsProps): string {
  return p.initialTitle ?? p.listTitle?.model.title ?? t("default-view");
}

function embedViews(p: LoadedRowsProps): Pick<UiCollectionViewProps, "views" | "active"> {
  const { query, views } = p.state;
  const fallback = defaultEmbedTitle(p);
  const operation = embedListOperation(p);
  const items = views.map(({ ref, title, isDefault }) => ({
    ref,
    title: savedViewTitle(p.context, operation, title, isDefault, fallback),
    isDefault,
  }));
  if (!p.listTitle) return { views: items, ...(query.active ? { active: query.active } : {}) };
  const savedDefault = views.find((view) => view.isDefault && !p.initialSettings);
  if (!savedDefault) items.unshift({ ref: p.item.ref.source, title: fallback, isDefault: false });
  return { views: items, active: query.active ?? savedDefault?.ref ?? p.item.ref.source };
}

function embedViewProps(p: LoadedRowsProps): UiCollectionViewProps {
  const { query, busy, limit } = p.state;
  const aboutHref = p.listTitle ? undefined : aboutTypeHref(p.context, p.item, p.data);
  const intentCtx = {
    context: p.context,
    source: p.item.ref.source,
    ...(p.saveOpName ? { saveOpName: p.saveOpName } : {}),
    aboutHref,
    embed: p.state,
  };
  return {
    data: p.data,
    ...embedViews(p),
    fields: p.data.fields ?? [],
    state: { search: query.search, offset: query.offset, limit, busy },
    allowed: buildAllowed(Boolean(p.viewsOpName), Boolean(p.saveOpName), Boolean(aboutHref)),
    onIntent: embedIntent.bind(undefined, intentCtx, p.initialSettings),
  };
}

function LoadedRowsBody(p: LoadedRowsProps): ReactElement {
  const View = resolveRowSetView(p.context);
  const props = embedViewProps(p);
  const renderView = (createAction?: ReactNode, onAbout?: () => void) => (
    <div data-embed-id={p.item.id} className="flex min-w-0 flex-col gap-2">
      <View
        {...props}
        viewActions={createAction}
        allowed={onAbout ? [...props.allowed, "about"] : props.allowed}
        onIntent={(event) => {
          if (event.kind === "about" && onAbout) onAbout();
          else props.onIntent(event);
        }}
      />
    </div>
  );
  return p.listTitle ? (
    <ListTitleRegion
      {...p.listTitle}
      total={p.data.total}
      viewTitle={props.views.find(({ ref }) => ref.id === props.active?.id)?.title}
      renderBody={renderView}
      onCreated={p.state.reload}
    />
  ) : (
    renderView()
  );
}

function RowsStatus({ context, error }: Pick<LoadedRowsProps, "context"> & { readonly error: string | null }) {
  if (!error) return <p className="m-0 text-small text-muted">{t("loading")}</p>;
  const Alert = context.component<UiAlertProps>("ui.alert");
  return <Alert variant="problem">{error}</Alert>;
}

function EmbedRowsView(
  p: Omit<LoadedRowsProps, "state" | "data"> & {
    readonly parentRef?: ObjectRef;
    readonly rowsOpName: string;
  },
): ReactElement {
  const target = p.context.activeTarget;
  const scope = target?.kind === "object" ? target.relationScope : undefined;
  const state = useEmbedData({
    context: p.context,
    source: p.item.ref.source,
    list: Boolean(p.listTitle),
    relationScope: p.item.id === "self-embed" ? scope : undefined,
    contextRef: p.parentRef,
    initialView: p.item.ref.view,
    rowsOpName: p.rowsOpName,
    initialSettings: p.initialSettings,
    viewsOpName: p.viewsOpName,
  });
  if (!state.data || state.error) {
    const renderStatus = () => <RowsStatus context={p.context} error={state.error} />;
    return p.listTitle ? <ListTitleRegion {...p.listTitle} renderBody={renderStatus} /> : renderStatus();
  }
  return <LoadedRowsBody {...p} data={state.data} state={state} />;
}

type EmbedItemProps = {
  readonly listTitle?: ListTitleProps | undefined;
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

function namedViewTitle(context: UiComponentContext, view: ReturnType<typeof namedView>) {
  if (!view) return undefined;
  const presentation = navigationViewLabel(context.pages, view.labelKey);
  return presentation ? messages(presentation.namespace, presentation.locales)(view.labelKey) : view.labelKey;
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
  const label = namedViewTitle(context, view);
  const Pin = context.component("nav.sidebar.pin");
  return <Pin operation={operation} view={view.key} label={label} />;
}

export function EmbedItemView({ context, item, parentRef, listTitle }: EmbedItemProps): ReactElement {
  const { rowsOp, viewsOp, saveOp } = findRoleOps(context, item.ref.source.entityKind);
  if (!rowsOp) {
    const renderFallback = () => <EmbedFallbackLink context={context} item={item} />;
    return listTitle ? <ListTitleRegion {...listTitle} renderBody={renderFallback} /> : renderFallback();
  }
  const view = namedView(context, item.navigationOperation);
  return (
    <>
      <NamedViewPin context={context} operation={item.navigationOperation} view={view} />
      <EmbedRowsView
        context={context}
        item={item}
        rowsOpName={rowsOp.name}
        listTitle={listTitle}
        initialTitle={namedViewTitle(context, view)}
        initialSettings={view?.settings}
        viewsOpName={viewsOp?.name}
        saveOpName={saveOp?.name}
        {...(item.id !== "self-embed" && parentRef ? { parentRef } : {})}
      />
    </>
  );
}
