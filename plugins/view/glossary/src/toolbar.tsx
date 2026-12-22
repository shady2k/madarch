import type { ReactElement, RefObject } from "react";
import type { UiButtonProps, UiChoiceMenuProps, UiComponentContext, UiInputProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export type GlossaryViewMode = "list" | "board";
const ABOUT_VIEW_OPTION = "__about__";

const VIEW_OPTS = () => [
  { value: "list", label: t("view-list") },
  { value: "board", label: t("view-board") },
  { value: ABOUT_VIEW_OPTION, label: t("about-view") },
];

interface ToolbarProps {
  readonly context: UiComponentContext;
  readonly view: GlossaryViewMode;
  readonly onView: (value: GlossaryViewMode) => void;
  readonly onAbout: () => void;
  readonly query: string;
  readonly onQuery: (value: string) => void;
  readonly filtersOpen: boolean;
  readonly onToggleFilters: () => void;
  readonly toolbarRef?: RefObject<HTMLDivElement | null>;
}

export function GlossaryToolbar(p: ToolbarProps): ReactElement {
  const ChoiceMenu = p.context.component<UiChoiceMenuProps>("ui.choice-menu");
  const Input = p.context.component<UiInputProps>("ui.input");
  const Button = p.context.component<UiButtonProps>("ui.button");
  const onQueryChange = (e: { target: { value: string } }) => {
    p.onQuery(e.target.value);
  };
  const onViewChange = (value: string) => {
    if (value === ABOUT_VIEW_OPTION) p.onAbout();
    else if (value === "list" || value === "board") p.onView(value);
  };
  return (
    <div ref={p.toolbarRef} className="flex items-center gap-2 border-b border-line pb-3">
      <ChoiceMenu
        testId="glossary-view-menu"
        className="!w-auto shrink-0 min-[741px]:min-w-[104px]"
        label={t("view-mode")}
        value={p.view}
        options={VIEW_OPTS()}
        onChange={onViewChange}
      />
      <Input
        type="search"
        aria-label={t("search-placeholder")}
        placeholder={t("search-placeholder")}
        value={p.query}
        className="min-w-0 flex-1 min-[741px]:ml-auto min-[741px]:min-w-[140px] min-[741px]:max-w-[280px]"
        onChange={onQueryChange}
      />
      <Button variant="outline" size="sm" className="shrink-0" aria-pressed={p.filtersOpen} onClick={p.onToggleFilters}>
        {t("filters")}
      </Button>
    </div>
  );
}
