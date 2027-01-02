import type { ReactElement } from "react";
import {
  cn,
  staticCollection,
  type JsonValue,
  type ObjectRef,
  type UiCollectionProjectionField,
  type UiCollectionProjectionItem,
  type UiCollectionProjectionProps,
  type UiCollectionRowControls,
  type UiCollectionViewProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const str = (value: JsonValue | undefined): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

function resolveSource(raw: Pick<Partial<UiCollectionProjectionProps>, "source">): ObjectRef | undefined {
  const source = raw.source;
  const entityKind = str(source?.entityKind);
  const id = str(source?.id);
  return entityKind && id ? { entityKind, id } : undefined;
}

function resolveItems(raw: UiCollectionProjectionProps): readonly UiCollectionProjectionItem[] {
  return raw.items ?? raw.rows ?? [];
}

function resolveFields(raw: UiCollectionProjectionProps): readonly UiCollectionProjectionField[] {
  const fields = raw.fields;
  if (fields && fields.length > 0) return fields;
  return [{ key: "label", label: str(raw.title) ?? t("field-label") }];
}

function itemHref(
  item: UiCollectionProjectionItem,
  routes: Readonly<Record<string, string>> | undefined,
): string | undefined {
  const id = str(item.id);
  return str(item.href) ?? (id ? str(routes?.[id]) : undefined);
}

function rowFor(
  item: UiCollectionProjectionItem,
  index: number,
  routes: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, JsonValue>> {
  const id = str(item.id) ?? `${itemHref(item, routes) ?? str(item.label) ?? "item"}:${String(index)}`;
  const row: Record<string, JsonValue> = { ...(item.values ?? {}), id, label: str(item.label) ?? id };
  const href = itemHref(item, routes);
  if (href) row.href = href;
  const description = str(item.description);
  if (description) row.description = description;
  return row;
}

function controlsFor(
  row: Readonly<Record<string, JsonValue>>,
  item: UiCollectionProjectionItem | undefined,
  onSelect: UiCollectionProjectionProps["onSelect"],
): UiCollectionRowControls | undefined {
  const href = str(row.href);
  const description = str(row.description);
  if (!href && !onSelect) return undefined;
  return {
    ...(href ? { href } : {}),
    ...(description ? { subtitle: description } : {}),
    ...(onSelect && item
      ? {
          onOpen: () => {
            onSelect(item);
          },
        }
      : {}),
  };
}

interface ProjectionPair {
  readonly row: Readonly<Record<string, JsonValue>>;
  readonly item: UiCollectionProjectionItem;
}

function makeRowControls(
  pairs: readonly ProjectionPair[],
  raw: UiCollectionProjectionProps,
): (row: Readonly<Record<string, JsonValue>>) => UiCollectionRowControls | undefined {
  const byRow = new Map(pairs.map((pair) => [pair.row, pair.item] as const));
  return (row) => controlsFor(row, byRow.get(row), raw.onSelect);
}

function collectionFor(raw: UiCollectionProjectionProps, pairs: readonly ProjectionPair[]) {
  const source = resolveSource(raw);
  if (!source) return undefined;
  return staticCollection(
    source,
    pairs.map((pair) => pair.row),
    resolveFields(raw),
  );
}

function ProjectionBody({
  context,
  raw,
  pairs,
  collection,
}: {
  readonly context: UiReactComponentProps<UiCollectionProjectionProps>["context"];
  readonly raw: UiCollectionProjectionProps;
  readonly pairs: readonly ProjectionPair[];
  readonly collection: ReturnType<typeof collectionFor>;
}): ReactElement {
  if (!collection) return <p className="m-0 text-small text-muted">{t("missing-source")}</p>;
  const Collection = context.component<UiCollectionViewProps>("ui.collection-view");
  return (
    <Collection
      {...collection}
      rowControls={makeRowControls(pairs, raw)}
      {...(raw.empty ? { empty: raw.empty } : {})}
    />
  );
}

export default function CollectionProjectionPlugin({
  context,
  props,
}: UiReactComponentProps<UiCollectionProjectionProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiCollectionProjectionProps;
  const items = resolveItems(raw);
  const pairs = items.map((item, index) => ({ item, row: rowFor(item, index, raw.routes) }));
  const Header = context.component("ui.page-header");
  const testId = str(raw.testId) ?? str(raw["data-testid"]) ?? "collection-projection";
  return (
    <div data-testid={testId} className={cn("ui-collection-projection flex min-w-0 flex-col gap-4", raw.className)}>
      {raw.title ? <Header variant="section" title={raw.title} /> : null}
      <ProjectionBody context={context} raw={raw} pairs={pairs} collection={collectionFor(raw, pairs)} />
    </div>
  );
}
