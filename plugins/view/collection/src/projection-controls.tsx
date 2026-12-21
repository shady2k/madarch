import { useState, type ReactElement } from "react";
import type {
  UiButtonProps,
  UiChoiceMenuProps,
  UiComponentContext,
  UiIconProps,
  UiInputProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { hasConfigOptions, ProjectionOptions, ProjectionSheets, type FacetGroup } from "./projection-filters-sheet.tsx";
import type { Projection } from "./projection-state.ts";
import type { FilterState, ResolvedCollection } from "./use-collection.ts";

const ABOUT_VIEW_OPTION = "__about__";

interface Props {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly projection: Projection;
  readonly filter: FilterState;
  readonly facets: readonly FacetGroup[];
  readonly shown: number | null;
  readonly total: number | null;
  readonly onFilterChange: (next: FilterState) => void;
  readonly onOpenAboutType?: () => void;
}

const viewLabels = () => ({ list: t("list"), board: t("board"), tree: t("tree"), treemap: t("treemap") });
const activeFilterCount = (filter: FilterState, related: string) =>
  Object.values(filter.facets).filter(Boolean).length + (related ? 1 : 0);
const viewMenuOptions = (p: Projection) => {
  const labels = viewLabels();
  return [
    ...p.views.map((id) => ({ value: id, label: labels[id] })),
    { value: ABOUT_VIEW_OPTION, label: t("about-view") },
  ];
};

function ViewMenu(p: {
  readonly context: UiComponentContext;
  readonly projection: Projection;
  readonly testId: string;
  readonly className: string;
  readonly onAbout: () => void;
}): ReactElement {
  const ChoiceMenu = p.context.component<UiChoiceMenuProps>("ui.choice-menu");
  return (
    <ChoiceMenu
      label={t("views")}
      value={p.projection.view}
      options={viewMenuOptions(p.projection)}
      className={p.className}
      testId={p.testId}
      onChange={(next) => {
        if (next === ABOUT_VIEW_OPTION) p.onAbout();
        else if (next) p.projection.change("view", next);
      }}
    />
  );
}

function MobileToolbar(
  p: Props & { readonly onOpenFilters: () => void; readonly onOpenAbout: () => void },
): ReactElement {
  const Input = p.context.component<UiInputProps>("ui.input");
  const Button = p.context.component<UiButtonProps>("ui.button");
  const Icon = p.context.component<UiIconProps>("ui.icon");
  const count = activeFilterCount(p.filter, p.projection.related);
  return (
    <div className="flex min-w-0 items-center gap-1.5 md:hidden" data-testid="collection-mobile-toolbar">
      <Input
        type="search"
        aria-label={t("filter-records")}
        placeholder={t("filter-records")}
        value={p.filter.query}
        className="h-8 min-w-0 flex-1"
        onChange={(e) => {
          p.onFilterChange({ query: e.target.value, facets: p.filter.facets });
        }}
      />
      <Button
        variant={count > 0 ? "default" : "outline"}
        size="sm"
        className="h-8 shrink-0 gap-1 px-2"
        aria-label={count > 0 ? `${t("filters-button")} (${String(count)})` : t("filters-button")}
        data-testid="mobile-filters-trigger"
        onClick={p.onOpenFilters}
      >
        <Icon name="settings" size={14} decorative />
        {count > 0 ? <span className="tabular-nums">{count}</span> : null}
      </Button>
      <ViewMenu
        context={p.context}
        projection={p.projection}
        testId="view-menu-mobile"
        className="h-8 !w-auto min-w-[78px] max-w-[116px] shrink-0 px-2"
        onAbout={p.onOpenAbout}
      />
    </div>
  );
}

function DesktopToolbar(
  p: Props & { readonly configOpen: boolean; readonly onToggleConfig: () => void; readonly onOpenAbout: () => void },
): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const hasOpts = hasConfigOptions(p.projection);
  return (
    <div className="hidden flex-col gap-2 md:flex">
      <div className="flex flex-wrap items-center gap-2">
        <ViewMenu
          context={p.context}
          projection={p.projection}
          testId="view-menu"
          className="!w-auto min-w-[120px] max-w-[200px]"
          onAbout={p.onOpenAbout}
        />
        {hasOpts ? (
          <Button variant="outline" aria-expanded={p.configOpen} onClick={p.onToggleConfig}>
            {t("configure")}
          </Button>
        ) : null}
        {p.shown !== null && p.total !== null ? (
          <span className="ml-auto text-small text-muted tabular-nums" role="status">
            {t("shown-count", { shown: p.shown, total: p.total })}
          </span>
        ) : null}
      </div>
      {p.configOpen && hasOpts ? <ProjectionOptions context={p.context} projection={p.projection} /> : null}
    </div>
  );
}

export function ProjectionControls(p: Props): ReactElement {
  const [configOpen, setConfigOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const onReset = () => {
    p.onFilterChange({ query: "", facets: {} });
    if (p.projection.related) p.projection.change("related", "");
  };
  const showFilters = () => {
    setFiltersOpen(true);
  };
  const showAbout = () => {
    setAboutOpen(true);
  };
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <MobileToolbar {...p} onOpenFilters={showFilters} onOpenAbout={showAbout} />
      <DesktopToolbar
        {...p}
        configOpen={configOpen}
        onToggleConfig={() => {
          setConfigOpen(!configOpen);
        }}
        onOpenAbout={showAbout}
      />
      <ProjectionSheets
        {...p}
        filtersOpen={filtersOpen}
        aboutOpen={aboutOpen}
        onCloseFilters={() => {
          setFiltersOpen(false);
        }}
        onCloseAbout={() => {
          setAboutOpen(false);
        }}
        onReset={onReset}
      />
    </div>
  );
}
