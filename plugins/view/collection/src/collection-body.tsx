import { useMemo, useState, type ReactElement } from "react";
import type { UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
import {
  buildFacets,
  filterRows,
  readFilter,
  writeFilter,
  type FilterState,
  type ResolvedCollection,
} from "./use-collection.ts";
import { ProjectionView } from "./projection-views.tsx";
import type { Projection } from "./projection-state.ts";
import { t } from "./messages.ts";

export function CollectionBody({
  rows,
  target,
  context,
  projection,
}: {
  readonly projection: Projection;
  readonly rows: readonly Record<string, unknown>[];
  readonly target: ResolvedCollection;
  readonly context: UiComponentContext;
}): ReactElement {
  const [filter, setFilter] = useState<FilterState>(readFilter);
  const facets = useMemo(() => buildFacets(rows, target), [rows, target]);
  const FilterBar = context.component("ui.filter-bar");
  const onChange = (next: FilterState) => {
    setFilter(next);
    writeFilter(next);
  };
  const matches = useMemo(() => filterRows(rows, filter), [rows, filter]);
  return (
    <div className="flex flex-col gap-2">
      <FilterBar
        placeholder={t("filter-records")}
        facets={facets}
        query={filter.query}
        selected={filter.facets}
        onChange={onChange}
      />
      <CollectionMatches
        context={context}
        target={target}
        matches={matches}
        total={rows.length}
        projection={projection}
        onChange={onChange}
      />
    </div>
  );
}

function CollectionMatches({
  context,
  target,
  matches,
  total,
  onChange,
  projection,
}: {
  readonly projection: Projection;
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly matches: readonly Record<string, unknown>[];
  readonly total: number;
  readonly onChange: (next: FilterState) => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <>
      <p className="m-0 text-small text-muted tabular-nums" role="status">
        {t("shown-count", { shown: matches.length, total })}
      </p>
      {matches.length ? (
        <ProjectionView context={context} target={target} projection={projection} rows={matches} />
      ) : (
        <div className="rounded-md border border-line p-4">
          <p className="text-small">{t("no-matches")}</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              onChange({ query: "", facets: {} });
            }}
          >
            {t("reset-filter")}
          </Button>
        </div>
      )}
    </>
  );
}
