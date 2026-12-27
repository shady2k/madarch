import { createElement, type ReactElement } from "react";
import {
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiInputProps,
  type UiReactComponentProps,
  type UiViewToolsProps,
  type UiViewToolPanel,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const buildCommands = (): readonly {
  readonly id: UiViewToolPanel;
  readonly icon: string;
  readonly label: string;
}[] => [
  { id: "filters", icon: "filter", label: t("filters") },
  { id: "sort", icon: "arrow-up-down", label: t("sort") },
  { id: "group", icon: "layers", label: t("group") },
  { id: "columns", icon: "columns-3", label: t("columns") },
  { id: "view", icon: "layout-grid", label: t("view") },
];

const isCommandActive = (raw: UiViewToolsProps, id: UiViewToolPanel): boolean =>
  raw.activePanel === id ||
  (id === "filters" && raw.hasFilters === true) ||
  (id === "sort" && raw.hasSort === true) ||
  (id === "group" && raw.hasGroup === true);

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
    <div className="flex max-w-full flex-wrap items-center gap-1.5">
      {buildCommands().map((cmd) => (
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
          <span>{cmd.label}</span>
        </Button>
      ))}
    </div>
  );
}

export default function ViewToolsComponent({ context, props }: UiReactComponentProps<UiViewToolsProps>): ReactElement {
  const raw = (props ?? context.props) as UiViewToolsProps;
  const Input = context.component<UiInputProps>("ui.input");
  const searchPlaceholder = raw.searchPlaceholder ?? t("search-placeholder");
  return createElement(
    "div",
    {
      className: "ui-view-tools flex min-w-0 flex-wrap items-center justify-between gap-2",
      "data-testid": "view-tools",
    },
    <div className="flex min-w-0 basis-full items-center sm:flex-1 sm:basis-[240px] gap-2">
      <Input
        type="search"
        aria-label={searchPlaceholder}
        placeholder={searchPlaceholder}
        value={raw.search}
        className="w-full min-w-0 max-w-[320px]"
        data-testid="view-search-input"
        onChange={(e) => {
          raw.onSearch(e.target.value);
        }}
      />
      <span className="shrink-0 whitespace-nowrap text-meta text-muted" data-testid="view-count">
        {t("count", { shown: raw.shownCount, total: raw.totalCount })}
      </span>
    </div>,
    <ToolButtons context={context} raw={raw} />,
  );
}
