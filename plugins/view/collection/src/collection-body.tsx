import { useRef, useState, type ReactElement } from "react";
import type { UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
import type { FilterState, ResolvedCollection } from "./use-collection.ts";
import { RecordDetailSheet, type RecordSelection } from "./detail-sheet.tsx";
import type { FacetGroup } from "./projection-filters-sheet.tsx";
import { ProjectionView } from "./projection-views.tsx";
import type { Projection } from "./projection-state.ts";
import { t } from "./messages.ts";

function useInspectState() {
  const [selection, setSelection] = useState<RecordSelection | null>(null);
  const savedScroll = useRef<number | null>(null);
  const onInspect = (next: RecordSelection) => {
    savedScroll.current = document.querySelector(".shell-scroll")?.scrollTop ?? null;
    setSelection(next);
  };
  const onClose = () => {
    setSelection(null);
    if (savedScroll.current !== null) {
      document.querySelector(".shell-scroll")?.scrollTo({ top: savedScroll.current });
      savedScroll.current = null;
    }
  };
  return { selection, onInspect, onClose };
}

interface BodyProps {
  readonly projection: Projection;
  readonly rows: readonly Record<string, unknown>[];
  readonly total?: number;
  readonly inlineFilters?: boolean;
  readonly matches: readonly Record<string, unknown>[];
  readonly filter: FilterState;
  readonly facets: readonly FacetGroup[];
  readonly onFilterChange: (next: FilterState) => void;
  readonly target: ResolvedCollection;
  readonly context: UiComponentContext;
}

export function CollectionBody({
  rows,
  total,
  inlineFilters,
  matches,
  filter,
  facets,
  onFilterChange,
  target,
  context,
  projection,
}: BodyProps): ReactElement {
  const { selection, onInspect, onClose } = useInspectState();
  return (
    <div className="flex min-w-0 flex-col gap-1.5 md:gap-2">
      {inlineFilters ? <EmbeddedFilterBar {...{ context, facets, filter, onFilterChange }} /> : null}
      <CollectionMatches
        context={context}
        target={target}
        matches={matches}
        total={total ?? rows.length}
        projection={projection}
        onChange={onFilterChange}
        onInspect={onInspect}
      />
      <RecordDetailSheet
        context={context}
        target={target}
        selection={selection}
        dateFields={projection.caps.dateFields}
        onClose={onClose}
      />
    </div>
  );
}

function EmbeddedFilterBar({
  context,
  facets,
  filter,
  onFilterChange,
}: Pick<BodyProps, "context" | "facets" | "filter" | "onFilterChange">): ReactElement {
  const FilterBar = context.component("ui.filter-bar");
  return (
    <FilterBar
      placeholder={t("filter-records")}
      facets={facets}
      query={filter.query}
      selected={filter.facets}
      onChange={onFilterChange}
    />
  );
}

function EmptyMatches({
  context,
  onReset,
}: {
  readonly context: UiComponentContext;
  readonly onReset: () => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Card = context.component("ui.card");
  return (
    <Card
      className="shadow-none"
      content={
        <>
          <p className="m-0 text-small">{t("no-matches")}</p>
          <Button variant="outline" size="sm" fit onClick={onReset}>
            {t("reset-filter")}
          </Button>
        </>
      }
    />
  );
}

interface MatchesProps {
  readonly projection: Projection;
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly matches: readonly Record<string, unknown>[];
  readonly total: number;
  readonly onChange: (next: FilterState) => void;
  readonly onInspect: (selection: RecordSelection) => void;
}

function CollectionMatches({
  context,
  target,
  matches,
  total,
  onChange,
  onInspect,
  projection,
}: MatchesProps): ReactElement {
  return (
    <>
      <p className="!m-0 text-meta leading-none text-muted tabular-nums md:hidden" role="status">
        {t("shown-count", { shown: matches.length, total })}
      </p>
      {matches.length ? (
        <ProjectionView
          context={context}
          target={target}
          projection={projection}
          rows={matches}
          onInspect={onInspect}
        />
      ) : (
        <EmptyMatches
          context={context}
          onReset={() => {
            onChange({ query: "", facets: {} });
          }}
        />
      )}
    </>
  );
}
