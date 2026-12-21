import type { ReactElement } from "react";
import type { UiButtonProps, UiChoiceMenuProps, UiComponentContext, UiInputProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

const VIEW_OPTS = () => [
  { value: "list", label: t("view-list") },
  { value: "board", label: t("view-board") },
];

export function GlossaryToolbar(p: {
  readonly context: UiComponentContext;
  readonly view: string;
  readonly onView: (value: string) => void;
  readonly query: string;
  readonly onQuery: (value: string) => void;
  readonly filtersOpen: boolean;
  readonly onToggleFilters: () => void;
}): ReactElement {
  const ChoiceMenu = p.context.component<UiChoiceMenuProps>("ui.choice-menu");
  const Input = p.context.component<UiInputProps>("ui.input");
  const Button = p.context.component<UiButtonProps>("ui.button");
  const onChange = (e: { target: { value: string } }) => {
    p.onQuery(e.target.value);
  };
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-line pb-3">
      <ChoiceMenu
        className="!w-auto min-w-[104px] shrink-0"
        label={t("view-mode")}
        value={p.view}
        options={VIEW_OPTS()}
        onChange={p.onView}
      />
      <Input
        type="search"
        aria-label={t("search-placeholder")}
        placeholder={t("search-placeholder")}
        value={p.query}
        className="min-w-[140px] flex-1 min-[741px]:ml-auto min-[741px]:max-w-[280px]"
        onChange={onChange}
      />
      <Button variant="outline" size="sm" className="shrink-0" aria-pressed={p.filtersOpen} onClick={p.onToggleFilters}>
        {t("filters")}
      </Button>
    </div>
  );
}
