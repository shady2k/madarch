import { useId, useMemo, useState, type ReactElement } from "react";
import type { UiBadgeProps, UiButtonProps, UiComponentContext, UiInputProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { CatalogSource, PluginEntry } from "./model.ts";

const FILTER_CYCLE = ["all", "enabled", "disabled"] as const;
type PluginFilter = (typeof FILTER_CYCLE)[number];

function filterLabel(filter: PluginFilter): string {
  if (filter === "enabled") return t("filter-enabled");
  return filter === "disabled" ? t("filter-disabled") : t("filter-all");
}

function PluginRow({ context, plugin }: { readonly context: UiComponentContext; readonly plugin: PluginEntry }) {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-2.5 py-3">
      <span className="min-w-0 truncate text-[var(--fs-body)] font-medium text-ink">{plugin.label}</span>
      <Badge variant={plugin.enabled ? "code" : "outline"}>
        {plugin.enabled ? t("plugin-enabled") : t("plugin-disabled")}
      </Badge>
    </div>
  );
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
      <span className="whitespace-nowrap tabular-nums text-[var(--fs-small)] text-secondary">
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
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<PluginFilter>("all");
  const visible = useMemo(
    () => p.plugins.filter((item) => matchesPlugin(item, filter, query.trim().toLocaleLowerCase())),
    [p.plugins, query, filter],
  );
  const nextFilter = () => {
    setFilter(FILTER_CYCLE[(FILTER_CYCLE.indexOf(filter) + 1) % FILTER_CYCLE.length] ?? "all");
  };
  return (
    <section className="order-2 mt-7 min-w-0 max-[900px]:mt-2">
      <h2 className="m-0 text-[var(--fs-h2)] font-semibold text-ink [font-family:var(--font-serif)]">
        {t("entity-plugins")}
      </h2>
      <p className="mb-3 mt-1 text-[var(--fs-body)] text-secondary">{t("entity-plugins-desc")}</p>
      <PluginToolbar
        context={p.context}
        query={query}
        shown={visible.length}
        total={p.plugins.length}
        filter={filter}
        onQuery={setQuery}
        onCycle={nextFilter}
      />
      {!visible.length ? <p className="m-0 py-3 text-[var(--fs-small)] text-muted">{t("no-plugins")}</p> : null}
      <div className="flex flex-col">
        {visible.map((plugin) => (
          <PluginRow key={plugin.id} context={p.context} plugin={plugin} />
        ))}
      </div>
      <p className="mb-0 mt-3 text-[var(--fs-small)] text-secondary">{t("plugins-readonly-note")}</p>
    </section>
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
  const addReasonId = useId();
  return (
    <aside className="pref-side order-1 min-w-0 [overflow-wrap:anywhere] max-[900px]:py-4 min-[901px]:border-l min-[901px]:border-line min-[901px]:pl-7">
      <h2 className="m-0 text-[var(--fs-h2)] font-semibold text-ink [font-family:var(--font-serif)]">
        {t("catalogs")}
      </h2>
      <div className="border-b border-line py-3.5 max-[900px]:py-2">
        <div className="text-[var(--fs-body)] font-medium text-ink">{t("builtin-catalog")}</div>
        <p className="mb-0 mt-1 text-[var(--fs-small)] text-secondary">{t("builtin-catalog-desc")}</p>
      </div>
      {sources.map((source) => (
        <div key={source.id} className="border-b border-line py-3.5 max-[900px]:py-2">
          <div className="text-[var(--fs-body)] font-medium text-ink">{source.label}</div>
          <p className="mb-0 mt-1 text-[var(--fs-small)] text-secondary [font-family:var(--font-mono)]">{source.url}</p>
        </div>
      ))}
      <div className="mt-3 flex flex-col items-start gap-1.5 max-[900px]:mt-2">
        <Button variant="outline" size="sm" disabled aria-describedby={addReasonId}>
          {t("catalog-add")}
        </Button>
        <p id={addReasonId} className="m-0 text-[var(--fs-small)] text-secondary">
          {t("catalog-add-soon")}
        </p>
      </div>
    </aside>
  );
}
