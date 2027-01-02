import { eventOperationCodes, eventResultCodes } from "@madarch/contract-event-log";
import type { UiComponentContext, UiFieldLabelProps, UiInputProps } from "@madarch/contract-ui";
import { topicFacets, type EventCatalog } from "./event-row.tsx";
import type { EventFilters } from "./feed-types.ts";
import { operationLabel, resultLabel, t } from "./messages.ts";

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
      id: "operation",
      label: t("column-operation"),
      options: eventOperationCodes.map((value) => ({ value, label: operationLabel(value) })),
    },
    {
      id: "outcome",
      label: t("column-result"),
      options: eventResultCodes.map((value) => ({ value, label: resultLabel(value) })),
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

export const eventCategories = [
  ["changes", "category-changes"],
  ["runs", "category-runs"],
  ["errors", "category-errors"],
  ["technical", "category-technical"],
  ["all", "category-all"],
] as const;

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
  const category = feed.filters.category || "changes";
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="event-filters-panel">
      <FilterBar
        placeholder={t("search-placeholder")}
        facets={eventFacets(catalog)}
        query={feed.query}
        selected={feed.filters}
        onChange={({ query, facets }: { query: string; facets: EventFilters }) => {
          feed.setQuery(query);
          feed.setFilters({ ...facets, category });
        }}
      />
      <MetadataInputs ctx={ctx} filters={feed.filters} onChange={feed.setFilters} />
    </div>
  );
}
