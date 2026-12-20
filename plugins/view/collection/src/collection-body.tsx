import { useMemo, useState, type ReactElement } from "react";
import type { UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
import {
  buildFacets,
  buildTableProps,
  filterRows,
  readFilter,
  writeFilter,
  type FilterState,
  type ResolvedCollection,
} from "./use-collection.ts";
import { t } from "./messages.ts";

export function CollectionBody({
  rows,
  target,
  context,
}: {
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
      <CollectionMatches context={context} target={target} matches={matches} total={rows.length} onChange={onChange} />
    </div>
  );
}

function CollectionMatches({
  context,
  target,
  matches,
  total,
  onChange,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly matches: readonly Record<string, unknown>[];
  readonly total: number;
  readonly onChange: (next: FilterState) => void;
}): ReactElement {
  const Table = context.component("ui.table");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <>
      <p className="m-0 text-small text-muted tabular-nums" role="status">
        {t("shown-count", { shown: matches.length, total })}
      </p>
      {matches.length ? (
        <Table {...buildTableProps(target, matches)} />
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
