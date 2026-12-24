import { useId, useMemo, useState, type ReactElement } from "react";
import type {
  UiButtonProps,
  UiCollectionViewProps,
  UiComponentContext,
  UiInputProps,
  UiPageHeaderProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { CatalogSource, PluginEntry } from "./model.ts";
const FILTER_CYCLE = ["all", "enabled", "disabled"] as const;
type PluginFilter = (typeof FILTER_CYCLE)[number];
const nextPluginFilter = (filter: PluginFilter): PluginFilter =>
  FILTER_CYCLE[(FILTER_CYCLE.indexOf(filter) + 1) % FILTER_CYCLE.length] ?? "all";
function filterLabel(filter: PluginFilter): string {
  if (filter === "enabled") return t("filter-enabled");
  return filter === "disabled" ? t("filter-disabled") : t("filter-all");
}
function PluginToolbar({
  context,
  query,
  shown,
  total,
  filter,
  onQuery,
  onCycle,
}: {
  readonly context: UiComponentContext;
  readonly query: string;
  readonly shown: number;
  readonly total: number;
  readonly filter: PluginFilter;
  readonly onQuery: (value: string) => void;
  readonly onCycle: () => void;
}): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="mb-2 flex items-center gap-2.5">
      <Input
        type="search"
        aria-label={t("plugin-search")}
        placeholder={t("plugin-search")}
        value={query}
        className="min-w-0 flex-1"
        onChange={(e) => {
          onQuery(e.target.value);
        }}
      />
      <span className="whitespace-nowrap tabular-nums text-small text-secondary">
        {t("plugin-count", { shown, total })}
      </span>
      <Button variant="outline" size="sm" onClick={onCycle}>
        {filterLabel(filter)}
      </Button>
    </div>
  );
}
function matchesPlugin(item: PluginEntry, filter: PluginFilter, q: string): boolean {
  if (filter === "enabled" && !item.enabled) return false;
  if (filter === "disabled" && item.enabled) return false;
  return !q || item.label.toLocaleLowerCase().includes(q) || item.id.toLocaleLowerCase().includes(q);
}
export function EntityPluginsSection(p: {
  readonly context: UiComponentContext;
  readonly plugins: readonly PluginEntry[];
}): ReactElement {
  const PageHeader = p.context.component<UiPageHeaderProps>("ui.page-header");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<PluginFilter>("all");
  const visible = useMemo(
    () => p.plugins.filter((item) => matchesPlugin(item, filter, query.trim().toLocaleLowerCase())),
    [p.plugins, query, filter],
  );
  return (
    <section className="mt-7 min-w-0">
      <PageHeader
        variant="section"
        title={t("entity-plugins")}
        description={t("entity-plugins-desc")}
        className="mb-3"
      />
      <PluginToolbar
        context={p.context}
        query={query}
        shown={visible.length}
        total={p.plugins.length}
        filter={filter}
        onQuery={setQuery}
        onCycle={() => {
          setFilter(nextPluginFilter(filter));
        }}
      />
      {!visible.length ? (
        <p className="m-0 py-3 text-small text-muted">{t("no-plugins")}</p>
      ) : (
        <PluginsTable context={p.context} items={visible} query={query} />
      )}
      <p className="mb-0 mt-3 text-small text-secondary">{t("plugins-readonly-note")}</p>
    </section>
  );
}
function pluginsRowsData(items: readonly PluginEntry[]) {
  const rows = items.map((plugin) => ({
    id: plugin.id,
    label: plugin.label,
    status: plugin.enabled ? t("plugin-enabled") : t("plugin-disabled"),
  }));
  return {
    format: "row-set" as const,
    version: "1.0.0" as const,
    source: { entityKind: "plugins", id: "plugins" },
    entityKind: "plugin",
    idField: "id",
    titleField: "label",
    total: rows.length,
    offset: 0,
    limit: rows.length || 1,
    rows,
    view: { display: "table" as const, density: "normal" as const, columns: ["label", "status"] },
  };
}
function PluginsTable({
  context,
  items,
  query,
}: {
  readonly context: UiComponentContext;
  readonly items: readonly PluginEntry[];
  readonly query: string;
}): ReactElement {
  const CollectionView = context.component<UiCollectionViewProps>("ui.collection-view");
  const statusVariants = {
    [t("plugin-enabled").toLowerCase()]: "code",
    [t("plugin-disabled").toLowerCase()]: "outline",
  };
  return (
    <CollectionView
      data={pluginsRowsData(items)}
      views={[]}
      fields={[
        { key: "label", label: t("entity-plugins"), format: "text", sortable: false },
        { key: "status", label: "", format: "text", sortable: false },
      ]}
      state={{ search: query, offset: 0, limit: items.length || 1, busy: false }}
      allowed={[]}
      onIntent={() => {}}
      badgeColumns={["status"]}
      statusVariants={statusVariants}
      compact
      hideChrome
    />
  );
}
export function CatalogsAside({
  context,
  sources,
}: {
  readonly context: UiComponentContext;
  readonly sources: readonly CatalogSource[];
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const addReasonId = useId();
  return (
    <aside className="pref-side mt-7 min-w-0 [overflow-wrap:anywhere]">
      <PageHeader variant="section" title={t("catalogs")} />
      <div className="border-b border-line py-3.5 max-[900px]:py-2">
        <div className="text-body font-medium text-ink">{t("builtin-catalog")}</div>
        <p className="mb-0 mt-1 text-small text-secondary">{t("builtin-catalog-desc")}</p>
      </div>
      {sources.map((source) => (
        <div key={source.id} className="border-b border-line py-3.5 max-[900px]:py-2">
          <div className="text-body font-medium text-ink">{source.label}</div>
          <p className="mb-0 mt-1 text-small text-secondary [font-family:var(--font-mono)]">{source.url}</p>
        </div>
      ))}
      <div className="mt-3 flex flex-col items-start gap-1.5 max-[900px]:mt-2">
        <Button variant="outline" size="sm" disabled aria-describedby={addReasonId}>
          {t("catalog-add")}
        </Button>
        <p id={addReasonId} className="m-0 text-small text-secondary">
          {t("catalog-add-soon")}
        </p>
      </div>
    </aside>
  );
}
