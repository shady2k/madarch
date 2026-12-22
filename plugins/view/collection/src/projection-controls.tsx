import { useRef, useState, type ReactElement, type RefObject } from "react";
import type { UiButtonProps, UiChoiceMenuProps, UiIconProps, UiInputProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { ProjectionSheets, type AllSheetsProps } from "./projection-filters-sheet.tsx";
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
  readonly onAbout: () => void;
};
function ViewMenu({ context, projection, onAbout }: ViewMenuArgs): ReactElement {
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
      className="h-8 !w-auto max-w-[150px] shrink-0 px-2"
      testId="view-menu"
      // About view opens a modal sheet, which owns the outside-pointer lock.
      modal={false}
      onChange={onChange}
    />
  );
}

type ToolbarProps = Props & {
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly setPanel: (n: Panel) => void;
};
function FiltersBtn({ context, filter, projection, triggerRef, setPanel }: ToolbarProps): ReactElement {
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
      {t("filters-button")}
      {count > 0 ? <span className="tabular-nums">{count}</span> : null}
    </Button>
  );
}
function CollectionToolbar(p: ToolbarProps): ReactElement {
  const Input = p.context.component<UiInputProps>("ui.input");
  const onChange = (e: { readonly target: { readonly value: string } }) => {
    p.onFilterChange({ query: e.target.value, facets: p.filter.facets });
  };
  const onAbout = () => {
    p.setPanel("about");
  };
  return (
    <div className="flex min-w-0 items-center gap-1.5" data-testid="collection-toolbar">
      <ViewMenu context={p.context} projection={p.projection} onAbout={onAbout} />
      <Input
        type="search"
        aria-label={t("find-record")}
        placeholder={t("find-record")}
        value={p.filter.query}
        className="h-8 min-w-0 flex-1"
        onChange={onChange}
      />
      <FiltersBtn {...p} />
    </div>
  );
}

export function ProjectionControls(p: Props): ReactElement {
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
  const retF = () => triggerRef.current;
  const retA = () => visibleViewTrigger(controlsRef.current);
  return (
    <div ref={controlsRef} className="flex min-w-0 flex-col gap-2">
      <CollectionToolbar {...p} triggerRef={triggerRef} setPanel={setPanel} />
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
