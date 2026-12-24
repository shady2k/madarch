import { useState, type ReactElement } from "react";
import {
  resolveObjectBinding,
  targetHref,
  type ObjectRef,
  type RowFieldMeta,
  type RowsResult,
  type UiAlertProps,
  type UiBodyItem,
  type UiCollectionViewProps,
  type UiComponentContext,
} from "@madarch/contract-ui";
import { buildAllowed, findRoleOps, initialSearchFromHash, useEmbedData } from "./embed-view-data.ts";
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

function AboutBanner(p: {
  readonly context: UiComponentContext;
  readonly source: ObjectRef;
  readonly fields: readonly RowFieldMeta[];
  readonly show: boolean;
}): ReactElement | null {
  if (!p.show) return null;
  const Card = p.context.component("ui.card");
  const DefinitionList = p.context.component("ui.definition-list");
  const items = p.fields.map((f) => ({ id: f.key, label: f.label, value: f.format }));
  return (
    <div data-testid="embed-about">
      <Card
        title={`${t("about-type")} · ${p.source.entityKind}/${p.source.id}`}
        content={
          items.length ? (
            <DefinitionList items={items} />
          ) : (
            <p className="m-0 text-meta text-muted">{p.source.entityKind}</p>
          )
        }
      />
    </div>
  );
}

function LoadedRowsBody(p: {
  readonly context: UiComponentContext;
  readonly item: Extract<UiBodyItem, { kind: "embed" }>;
  readonly data: RowsResult;
  readonly state: ReturnType<typeof useEmbedData>;
  readonly viewsOpName?: string;
  readonly saveOpName?: string;
}): ReactElement {
  const [showAbout, setShowAbout] = useState(false);
  const View = resolveRowSetView(p.context);
  const { query, views, busy, limit } = p.state;
  const toggleAbout = () => {
    setShowAbout((v) => !v);
  };
  const intentCtx = {
    context: p.context,
    source: p.item.ref.source,
    ...(p.saveOpName ? { saveOpName: p.saveOpName } : {}),
    embed: p.state,
    toggleAbout,
  };
  const viewProps: UiCollectionViewProps = {
    data: p.data,
    views: views.map((v) => ({ ref: v.ref, title: v.title })),
    ...(query.active ? { active: query.active } : {}),
    fields: p.data.fields ?? [],
    state: { search: query.search, offset: query.offset, limit, busy },
    allowed: buildAllowed(Boolean(p.viewsOpName), Boolean(p.saveOpName)),
    onIntent: (event) => {
      dispatchIntent(event, intentCtx);
    },
  };
  return (
    <div data-embed-id={p.item.id} className="flex min-w-0 flex-col gap-2">
      <View {...viewProps} />
      <AboutBanner context={p.context} source={p.item.ref.source} fields={p.data.fields ?? []} show={showAbout} />
    </div>
  );
}

function EmbedRowsView(p: {
  readonly context: UiComponentContext;
  readonly item: Extract<UiBodyItem, { kind: "embed" }>;
  readonly parentRef?: ObjectRef;
  readonly rowsOpName: string;
  readonly viewsOpName?: string;
  readonly saveOpName?: string;
}): ReactElement {
  const state = useEmbedData({
    context: p.context,
    source: p.item.ref.source,
    ...(p.item.id === "self-embed" ? { initialSearch: initialSearchFromHash() } : {}),
    ...(p.parentRef ? { contextRef: p.parentRef } : {}),
    ...(p.item.ref.view ? { initialView: p.item.ref.view } : {}),
    rowsOpName: p.rowsOpName,
    ...(p.viewsOpName ? { viewsOpName: p.viewsOpName } : {}),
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
      {...(p.viewsOpName ? { viewsOpName: p.viewsOpName } : {})}
      {...(p.saveOpName ? { saveOpName: p.saveOpName } : {})}
    />
  );
}

export function EmbedItemView(p: {
  readonly context: UiComponentContext;
  readonly item: Extract<UiBodyItem, { kind: "embed" }>;
  readonly parentRef?: ObjectRef;
}): ReactElement {
  const { rowsOp, viewsOp, saveOp } = findRoleOps(p.context, p.item.ref.source.entityKind);
  if (!rowsOp) return <EmbedFallbackLink context={p.context} item={p.item} />;
  return (
    <EmbedRowsView
      context={p.context}
      item={p.item}
      rowsOpName={rowsOp.name}
      {...(viewsOp ? { viewsOpName: viewsOp.name } : {})}
      {...(saveOp ? { saveOpName: saveOp.name } : {})}
      {...(p.item.id !== "self-embed" && p.parentRef ? { parentRef: p.parentRef } : {})}
    />
  );
}
