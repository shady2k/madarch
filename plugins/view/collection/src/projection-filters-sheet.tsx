import type { ReactElement } from "react";
import type { UiButtonProps, UiChoiceMenuProps, UiComponentContext, UiSheetProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { Projection } from "./projection-state.ts";
import { RelatedFilter } from "./related-filter.tsx";
import { AboutViewSheet, type AboutViewProps } from "./about-view-sheet.tsx";
import type { FilterState, ResolvedCollection } from "./use-collection.ts";

function filtersSheetProps(p: AllSheetsProps): SheetProps {
  return {
    open: p.filtersOpen,
    context: p.context,
    projection: p.projection,
    filter: p.filter,
    facets: p.facets,
    onFilterChange: p.onFilterChange,
    onClose: p.onCloseFilters,
    onReset: p.onReset,
    ...(p.onOpenAboutType ? { onOpenAboutType: p.onOpenAboutType } : {}),
  };
}

interface AllSheetsProps {
  readonly filtersOpen: boolean;
  readonly aboutOpen: boolean;
  readonly onCloseFilters: () => void;
  readonly onCloseAbout: () => void;
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly projection: Projection;
  readonly filter: FilterState;
  readonly facets: readonly FacetGroup[];
  readonly shown: number | null;
  readonly total: number | null;
  readonly onFilterChange: (next: FilterState) => void;
  readonly onReset: () => void;
  readonly onOpenAboutType?: () => void;
}

export function ProjectionSheets(p: AllSheetsProps): ReactElement {
  const { context, target, projection, filter, shown, total, onReset } = p;
  const about: AboutViewProps = {
    open: p.aboutOpen,
    onClose: p.onCloseAbout,
    context,
    target,
    projection,
    filter,
    shown,
    total,
    onResetFilter: onReset,
  };
  return (
    <>
      <MobileFiltersSheet {...filtersSheetProps(p)} />
      <AboutViewSheet {...about} />
    </>
  );
}

export interface FacetGroup {
  readonly id: string;
  readonly label: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
}

export function hasConfigOptions(p: Projection): boolean {
  return p.caps.columns.length > 0 || p.caps.measures.length > 0 || Boolean(p.caps.relationKey);
}

const fieldChoiceLabels = () => ({
  status: t("status"),
  priority: t("priority"),
  lines: t("lines"),
  bytes: t("bytes"),
});
const toOptions = (fields: readonly { name: string }[], labels: Record<string, string>) =>
  fields.map(({ name }) => ({ value: name, label: labels[name] ?? name }));

export function ProjectionOptions({
  context,
  projection: p,
}: {
  readonly context: UiComponentContext;
  readonly projection: Projection;
}): ReactElement {
  const Choice = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const labels = fieldChoiceLabels();
  const cols = p.caps.columns;
  const measures = p.caps.measures;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {cols.length > 0 && (
        <Choice
          label={t("column-field")}
          value={p.column}
          options={toOptions(cols, labels)}
          onChange={(v) => {
            p.change("column", v);
          }}
        />
      )}
      {measures.length > 0 && (
        <Choice
          label={t("area-measure")}
          value={p.measure}
          options={toOptions(measures, labels)}
          onChange={(v) => {
            p.change("measure", v);
          }}
        />
      )}
      {p.caps.relationKey && <RelatedFilter key={p.related} context={context} projection={p} />}
    </div>
  );
}

interface SheetProps {
  readonly open: boolean;
  readonly context: UiComponentContext;
  readonly projection: Projection;
  readonly filter: FilterState;
  readonly facets: readonly FacetGroup[];
  readonly onFilterChange: (next: FilterState) => void;
  readonly onClose: () => void;
  readonly onReset: () => void;
  readonly onOpenAboutType?: () => void;
}

function FiltersSheetBody(p: SheetProps): ReactElement {
  const FilterBar = p.context.component("ui.filter-bar");
  const Button = p.context.component<UiButtonProps>("ui.button");
  const openAbout = () => {
    p.onClose();
    p.onOpenAboutType?.();
  };
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <FilterBar
        placeholder={t("filter-records")}
        facets={p.facets}
        query={p.filter.query}
        selected={p.filter.facets}
        onChange={p.onFilterChange}
      />
      {hasConfigOptions(p.projection) ? <ProjectionOptions context={p.context} projection={p.projection} /> : null}
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        {p.onOpenAboutType ? (
          <Button variant="outline" size="sm" onClick={openAbout}>
            {t("about-tab")}
          </Button>
        ) : null}
        <Button variant="outline" size="sm" onClick={p.onReset}>
          {t("reset-filter")}
        </Button>
      </div>
    </div>
  );
}

function MobileFiltersSheet(p: SheetProps): ReactElement | null {
  if (!p.open) return null;
  const Sheet = p.context.component<UiSheetProps>("ui.sheet");
  return (
    <Sheet
      open
      side="right"
      variant="detail"
      title={t("filters-title")}
      closeLabel={t("close-filters")}
      showCloseLabel
      onOpenChange={(open) => {
        if (!open) p.onClose();
      }}
    >
      <FiltersSheetBody {...p} />
    </Sheet>
  );
}
