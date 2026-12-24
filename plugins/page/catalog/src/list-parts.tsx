import type { ReactElement } from "react";
import type {
  JsonValue,
  UiCollectionRowControls,
  UiCollectionViewProps,
  UiComponentContext,
  UiInputProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { entryHref, formatAreaCounts, type CatalogEntry } from "./model.ts";
import type { CatalogState } from "./state.ts";

function catalogRowControls(
  byId: Map<string, CatalogEntry>,
  onInspect: (entry: CatalogEntry, trigger: HTMLElement | null) => void,
): (row: Readonly<Record<string, JsonValue>>) => UiCollectionRowControls | undefined {
  return (row) => {
    const entry = byId.get(typeof row.id === "string" ? row.id : "");
    if (!entry) return undefined;
    return {
      testId: `catalog-row-${entry.prefix}`,
      href: entryHref(entry),
      subtitle: entry.about,
      ...(entry.count === undefined ? {} : { cellLinks: { count: entryHref(entry) } }),
      actions: [
        {
          id: "about",
          label: t("about-type"),
          ariaLabel: t("about-type-label", { name: entry.label }),
          variant: "ghost",
          onClick: (trigger) => {
            onInspect(entry, trigger);
          },
        },
      ],
    };
  };
}

function catalogRowsData(items: readonly CatalogEntry[]) {
  const rows = items.map((entry) => ({
    id: entry.listOp,
    label: entry.label,
    count: entry.count === undefined ? "" : t("record-count", { count: entry.count }),
  }));
  return {
    format: "row-set" as const,
    version: "1.0.0" as const,
    source: { entityKind: "catalog", id: "entries" },
    entityKind: "catalog-entry",
    idField: "id",
    titleField: "label",
    total: rows.length,
    offset: 0,
    limit: rows.length || 1,
    rows,
    view: { display: "table" as const, density: "normal" as const, columns: ["label", "count"] },
  };
}

export function SectionEntries({
  context,
  items,
  onInspect,
}: {
  readonly context: UiComponentContext;
  readonly items: readonly CatalogEntry[];
  readonly onInspect: (entry: CatalogEntry, trigger: HTMLElement | null) => void;
}): ReactElement {
  const CollectionView = context.component<UiCollectionViewProps>("ui.collection-view");
  const byId = new Map(items.map((entry) => [entry.listOp, entry]));
  return (
    <CollectionView
      data={catalogRowsData(items)}
      views={[]}
      fields={[
        { key: "label", label: t("title"), format: "text", sortable: false },
        { key: "count", label: "", format: "text", sortable: false },
      ]}
      state={{ search: "", offset: 0, limit: items.length || 1, busy: false }}
      allowed={[]}
      onIntent={() => {}}
      rowControls={catalogRowControls(byId, onInspect)}
      compact
      hideChrome
    />
  );
}

export function CatalogToolbar({
  context,
  state,
}: {
  readonly context: UiComponentContext;
  readonly state: CatalogState;
}): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  const searchChange = (event: { target: { value: string } }) => {
    state.setQuery(event.target.value);
  };
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5">
      <Input
        type="search"
        aria-label={t("search-placeholder")}
        placeholder={t("search-placeholder")}
        value={state.query}
        className="w-full min-w-0 min-[741px]:max-w-[460px] min-[741px]:flex-1"
        onChange={searchChange}
      />
      <span
        className="justify-self-end whitespace-nowrap tabular-nums text-small text-secondary"
        data-testid="catalog-summary"
      >
        {formatAreaCounts(state.visible)}
      </span>
    </div>
  );
}
