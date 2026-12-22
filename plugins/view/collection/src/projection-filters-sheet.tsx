import type { ReactElement } from "react";
import type { UiButtonProps, UiChoiceMenuProps, UiComponentContext, UiSheetProps } from "@madarch/contract-ui";
import { fieldLabel } from "./detail-data.ts";
import { t } from "./messages.ts";
import { restoreSheetFocus, type Projection } from "./projection-state.ts";
import { RelatedFilter } from "./related-filter.tsx";
import { AboutViewSheet, type AboutViewProps } from "./about-view-sheet.tsx";
import type { FilterState, ResolvedCollection } from "./use-collection.ts";

interface SheetSharedProps {
  readonly context: UiComponentContext;
  readonly projection: Projection;
  readonly filter: FilterState;
  readonly facets: readonly FacetGroup[];
  readonly onFilterChange: (next: FilterState) => void;
  readonly onReset: () => void;
  readonly onOpenAboutType?: () => void;
}
interface SheetProps extends SheetSharedProps {
  readonly target: ResolvedCollection;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onReturnFocus?: () => HTMLElement | null;
}
export interface AllSheetsProps extends SheetSharedProps {
  readonly filtersOpen: boolean;
  readonly aboutOpen: boolean;
  readonly onCloseFilters: () => void;
  readonly onCloseAbout: () => void;
  readonly onReturnFiltersFocus?: () => HTMLElement | null;
  readonly onReturnAboutFocus?: () => HTMLElement | null;
  readonly target: ResolvedCollection;
  readonly rows?: readonly Record<string, unknown>[] | null;
  readonly shown: number | null;
  readonly total: number | null;
}

export function ProjectionSheets(p: AllSheetsProps): ReactElement {
  const { context, target, projection, filter, shown, total, onReset } = p;
  const retF = p.onReturnFiltersFocus ? { onReturnFocus: p.onReturnFiltersFocus } : {};
  const retA = p.onReturnAboutFocus ? { onReturnFocus: p.onReturnAboutFocus } : {};
  const about: AboutViewProps = {
    open: p.aboutOpen,
    onClose: p.onCloseAbout,
    ...retA,
    context,
    target,
    projection,
    filter,
    ...(p.rows === undefined ? {} : { rows: p.rows }),
    shown,
    total,
    onResetFilter: onReset,
    ...(p.onOpenAboutType ? { onOpenAboutType: p.onOpenAboutType } : {}),
  };
  return (
    <>
      <MobileFiltersSheet {...p} target={target} open={p.filtersOpen} onClose={p.onCloseFilters} {...retF} />
      <AboutViewSheet {...about} />
    </>
  );
}

export interface FacetGroup {
  readonly id: string;
  readonly label: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
}

function hasConfigOptions(p: Projection): boolean {
  return p.caps.columns.length > 0 || p.caps.measures.length > 0 || Boolean(p.caps.relationKey);
}

const toOptions = (target: ResolvedCollection, fields: readonly { name: string }[]) =>
  fields.map(({ name }) => ({ value: name, label: fieldLabel(target, name) }));

function ProjectionOptions({
  context,
  target,
  projection: p,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly projection: Projection;
}): ReactElement {
  const Choice = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const cols = p.caps.columns;
  const measures = p.caps.measures;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {cols.length > 0 && (
        <Choice
          label={t("column-field")}
          testId="collection-group-by"
          value={p.column}
          options={toOptions(target, cols)}
          onChange={(v) => {
            p.change("column", v);
          }}
        />
      )}
      {measures.length > 0 && (
        <Choice
          label={t("area-measure")}
          value={p.measure}
          options={toOptions(target, measures)}
          onChange={(v) => {
            p.change("measure", v);
          }}
        />
      )}
      {p.caps.relationKey && <RelatedFilter key={p.related} context={context} projection={p} />}
    </div>
  );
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
      {hasConfigOptions(p.projection) ? (
        <ProjectionOptions context={p.context} target={p.target} projection={p.projection} />
      ) : null}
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

function MobileFiltersSheet(p: SheetProps): ReactElement {
  const Sheet = p.context.component<UiSheetProps>("ui.sheet");
  return (
    <Sheet
      open={p.open}
      side="right"
      variant="detail"
      title={t("filters-title")}
      closeLabel={t("close-filters")}
      showCloseLabel
      onCloseAutoFocus={(event) => {
        restoreSheetFocus(event, p.onReturnFocus);
      }}
      onOpenChange={(open) => {
        if (!open) p.onClose();
      }}
    >
      <FiltersSheetBody {...p} />
    </Sheet>
  );
}
