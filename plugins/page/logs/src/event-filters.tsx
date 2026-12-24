import type { UiComponentContext, UiDisclosureProps, UiFieldLabelProps, UiInputProps } from "@madarch/contract-ui";
import { topicFacets, type EventCatalog } from "./event-row.tsx";
import type { EventFilters } from "./feed-data.ts";
import { t } from "./messages.ts";

const fields = [
  ["topic", "filter-topic"],
  ["entityType", "filter-entity-type"],
  ["entityId", "filter-entity-id"],
  ["actor", "column-author"],
  ["via", "column-via"],
  ["since", "filter-since"],
  ["until", "filter-until"],
] as const;

function eventFacets(catalog: EventCatalog) {
  return [
    {
      id: "category",
      label: t("filter-category"),
      options: [
        { value: "changes", label: t("category-changes") },
        { value: "errors", label: t("category-errors") },
        { value: "technical", label: t("category-technical") },
        { value: "all", label: t("category-all") },
      ],
    },
    {
      id: "outcome",
      label: t("column-result"),
      options: [
        { value: "success", label: t("result-success") },
        { value: "error", label: t("result-error") },
        { value: "in-progress", label: t("result-pending") },
      ],
    },
    ...topicFacets(catalog),
  ];
}

function MetadataInputs({
  ctx,
  filters,
  onChange,
}: {
  ctx: UiComponentContext;
  filters: EventFilters;
  onChange: (next: EventFilters) => void;
}) {
  const Input = ctx.component<UiInputProps>("ui.input");
  const FieldLabel = ctx.component<UiFieldLabelProps>("ui.field-label");
  return (
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
      {fields.map(([key, label]) => (
        <FieldLabel key={key} className="flex min-w-0 flex-col gap-1 text-small">
          {t(label)}
          <Input
            type={key === "since" || key === "until" ? "datetime-local" : "text"}
            value={filters[key] ?? ""}
            onChange={(event) => {
              onChange({ ...filters, [key]: event.target.value });
            }}
          />
        </FieldLabel>
      ))}
    </div>
  );
}

export function EventFiltersPanel({
  ctx,
  catalog,
  feed,
}: {
  ctx: UiComponentContext;
  catalog: EventCatalog;
  feed: {
    query: string;
    filters: EventFilters;
    setQuery: (query: string) => void;
    setFilters: (filters: EventFilters) => void;
  };
}) {
  const FilterBar = ctx.component("ui.filter-bar");
  const Disclosure = ctx.component<UiDisclosureProps>("ui.disclosure");
  return (
    <Disclosure label={t("filters")}>
      <FilterBar
        placeholder={t("search-placeholder")}
        facets={eventFacets(catalog)}
        query={feed.query}
        selected={feed.filters}
        onChange={({ query, facets }: { query: string; facets: EventFilters }) => {
          feed.setQuery(query);
          feed.setFilters({ ...facets, category: facets.category || "changes" });
        }}
      />
      <MetadataInputs ctx={ctx} filters={feed.filters} onChange={feed.setFilters} />
    </Disclosure>
  );
}
