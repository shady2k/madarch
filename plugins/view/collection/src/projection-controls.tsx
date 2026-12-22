import { useRef, useState, type ReactElement, type RefObject } from "react";
import type { UiButtonProps, UiChoiceMenuProps, UiIconProps, UiInputProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import {
  hasConfigOptions,
  ProjectionOptions,
  ProjectionSheets,
  type AllSheetsProps,
} from "./projection-filters-sheet.tsx";
import {
  ABOUT_VIEW_OPTION,
  activeFilterCount,
  filterAriaLabel,
  viewMenuOptions,
  visibleViewTrigger,
} from "./projection-state.ts";

type Panel = "none" | "filters" | "about";
type Props = Omit<
  AllSheetsProps,
  | "filtersOpen"
  | "aboutOpen"
  | "onCloseFilters"
  | "onCloseAbout"
  | "onReturnFiltersFocus"
  | "onReturnAboutFocus"
  | "onReset"
>;
type ViewMenuArgs = Pick<Props, "context" | "projection"> & {
  readonly testId: string;
  readonly className: string;
  readonly onAbout: () => void;
};
function ViewMenu({ context, projection, testId, className, onAbout }: ViewMenuArgs): ReactElement {
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const onChange = (next: string) => {
    if (next === ABOUT_VIEW_OPTION) onAbout();
    else if (next) projection.change("view", next);
  };
  return (
    <ChoiceMenu
      label={t("views")}
      value={projection.view}
      options={viewMenuOptions(projection)}
      className={className}
      testId={testId}
      onChange={onChange}
    />
  );
}

type MobileArgs = Props & {
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly setPanel: (n: Panel) => void;
};
function FiltersBtn({ context, filter, projection, triggerRef, setPanel }: MobileArgs): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  const count = activeFilterCount(filter.facets, projection.related);
  const aria = filterAriaLabel(t("filters-button"), count);
  const open = () => {
    setPanel("filters");
  };
  return (
    <Button
      ref={triggerRef}
      variant={count > 0 ? "default" : "outline"}
      size="sm"
      className="h-8 shrink-0 gap-1 px-2"
      aria-label={aria}
      data-testid="mobile-filters-trigger"
      onClick={open}
    >
      <Icon name="settings" size={14} decorative />
      {count > 0 ? <span className="tabular-nums">{count}</span> : null}
    </Button>
  );
}
function MobileToolbar(p: MobileArgs): ReactElement {
  const Input = p.context.component<UiInputProps>("ui.input");
  const onChange = (e: { readonly target: { readonly value: string } }) => {
    p.onFilterChange({ query: e.target.value, facets: p.filter.facets });
  };
  const onAbout = () => {
    p.setPanel("about");
  };
  return (
    <div className="flex min-w-0 items-center gap-1.5 md:hidden" data-testid="collection-mobile-toolbar">
      <Input
        type="search"
        aria-label={t("filter-records")}
        placeholder={t("filter-records")}
        value={p.filter.query}
        className="h-8 min-w-0 flex-1"
        onChange={onChange}
      />
      <FiltersBtn {...p} />
      <ViewMenu
        context={p.context}
        projection={p.projection}
        testId="view-menu-mobile"
        className="h-8 !w-auto min-w-[78px] max-w-[116px] shrink-0 px-2"
        onAbout={onAbout}
      />
    </div>
  );
}

type DesktopArgs = Props & {
  readonly configOpen: boolean;
  readonly onToggleConfig: () => void;
  readonly onAbout: () => void;
};
function DesktopToolbar(p: DesktopArgs): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const hasOpts = hasConfigOptions(p.projection);
  const count = p.shown !== null && p.total !== null ? t("shown-count", { shown: p.shown, total: p.total }) : null;
  return (
    <div className="hidden flex-col gap-2 md:flex">
      <div className="flex flex-wrap items-center gap-2">
        <ViewMenu
          context={p.context}
          projection={p.projection}
          testId="view-menu"
          className="!w-auto min-w-[120px] max-w-[200px]"
          onAbout={p.onAbout}
        />
        {hasOpts ? (
          <Button variant="outline" aria-expanded={p.configOpen} onClick={p.onToggleConfig}>
            {t("configure")}
          </Button>
        ) : null}
        {count ? (
          <span className="ml-auto text-small text-muted tabular-nums" role="status">
            {count}
          </span>
        ) : null}
      </div>
      {p.configOpen && hasOpts ? <ProjectionOptions context={p.context} projection={p.projection} /> : null}
    </div>
  );
}

export function ProjectionControls(p: Props): ReactElement {
  const [configOpen, setConfigOpen] = useState(false);
  const [panel, setPanel] = useState<Panel>("none");
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const close = () => {
    setPanel("none");
  };
  const onReset = () => {
    p.onFilterChange({ query: "", facets: {} });
    if (p.projection.related) p.projection.change("related", "");
  };
  const toggle = () => {
    setConfigOpen(!configOpen);
  };
  const about = () => {
    setPanel("about");
  };
  const retF = () => triggerRef.current;
  const retA = () => visibleViewTrigger(controlsRef.current);
  return (
    <div ref={controlsRef} className="flex min-w-0 flex-col gap-2">
      <MobileToolbar {...p} triggerRef={triggerRef} setPanel={setPanel} />
      <DesktopToolbar {...p} configOpen={configOpen} onToggleConfig={toggle} onAbout={about} />
      <ProjectionSheets
        {...p}
        filtersOpen={panel === "filters"}
        aboutOpen={panel === "about"}
        onReturnFiltersFocus={retF}
        onReturnAboutFocus={retA}
        onCloseFilters={close}
        onCloseAbout={close}
        onReset={onReset}
      />
    </div>
  );
}
