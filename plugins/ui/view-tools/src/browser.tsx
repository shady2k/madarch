import type { ReactElement } from "react";
import {
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiInputProps,
  type UiReactComponentProps,
  type UiViewToolsProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const COMMANDS = [
  { id: "filters", icon: "filter", labelKey: "filters" },
  { id: "sort", icon: "arrow-up-down", labelKey: "sort" },
  { id: "columns", icon: "columns-3", labelKey: "columns" },
  { id: "view", icon: "layout-grid", labelKey: "view" },
] as const;

const isCommandActive = (raw: UiViewToolsProps, id: (typeof COMMANDS)[number]["id"]): boolean =>
  raw.activePanel === id || (id === "filters" && raw.hasFilters === true) || (id === "sort" && raw.hasSort === true);

function ToolButtons({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiViewToolsProps;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
      {COMMANDS.map((cmd) => (
        <Button
          key={cmd.id}
          type="button"
          variant={isCommandActive(raw, cmd.id) ? "default" : "outline"}
          size="sm"
          aria-pressed={raw.activePanel === cmd.id}
          data-testid={`view-tool-${cmd.id}`}
          onClick={() => {
            raw.onTogglePanel(cmd.id);
          }}
        >
          <Icon name={cmd.icon} size={14} className="shrink-0" />
          <span>{t(cmd.labelKey)}</span>
        </Button>
      ))}
    </div>
  );
}

export default function ViewToolsComponent({
  context,
  props,
}: UiReactComponentProps<UiViewToolsProps>): ReactElement {
  const raw = (props ?? context.props) as UiViewToolsProps;
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <div
      className="ui-view-tools flex min-w-0 flex-wrap items-center justify-between gap-2"
      data-testid="view-tools"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Input
          type="search"
          aria-label={t("search-placeholder")}
          placeholder={t("search-placeholder")}
          value={raw.search}
          className="w-full min-w-[140px] max-w-[320px]"
          data-testid="view-search-input"
          onChange={(e) => {
            raw.onSearch(e.target.value);
          }}
        />
        <span className="shrink-0 whitespace-nowrap text-meta text-muted" data-testid="view-count">
          {t("count", { shown: raw.shownCount, total: raw.totalCount })}
        </span>
      </div>
      <ToolButtons context={context} raw={raw} />
    </div>
  );
}
