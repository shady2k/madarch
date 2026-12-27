import { createElement, type ReactElement, type ReactNode } from "react";
import {
  type UiButtonProps,
  type UiComponentContext,
  type UiDropdownMenuProps,
  type UiIconProps,
  type UiInputProps,
  type UiReactComponentProps,
  type UiTabsProps,
  type UiViewToolsProps,
  type UiViewToolPanel,
  type ViewDisplayMode,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

interface ToolCommand {
  readonly id: UiViewToolPanel;
  readonly icon: string;
  readonly label: string;
}

const buildCommands = (includeView: boolean, display?: ViewDisplayMode): readonly ToolCommand[] => [
  { id: "filters", icon: "filter", label: t("filters") },
  { id: "sort", icon: "arrow-up-down", label: t("sort") },
  { id: "group", icon: "layers", label: t("group") },
  { id: "columns", icon: "columns-3", label: t(display === "board" ? "card-fields" : "columns") },
  ...(includeView ? [{ id: "view" as const, icon: "layout-grid", label: t("view") }] : []),
];

const isCommandActive = (raw: UiViewToolsProps, id: UiViewToolPanel): boolean =>
  raw.activePanel === id ||
  (id === "filters" && raw.hasFilters === true) ||
  (id === "sort" && raw.hasSort === true) ||
  (id === "group" && raw.hasGroup === true);

function FallbackDisplayTabs(p: {
  readonly context: UiComponentContext;
  readonly items: readonly { readonly id: string; readonly label: string; readonly active: boolean }[];
  readonly onSelect: (id: string) => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <div
      className="flex shrink-0 items-center gap-1"
      role="tablist"
      aria-label={t("display")}
      data-testid="view-display-switcher"
    >
      {p.items.map((item) => (
        <Button
          key={item.id}
          type="button"
          role="tab"
          variant={item.active ? "default" : "ghost"}
          size="sm"
          aria-selected={item.active}
          data-tab-id={item.id}
          data-testid={`view-display-${item.id}`}
          onClick={() => {
            p.onSelect(item.id);
          }}
        >
          {item.label}
        </Button>
      ))}
    </div>
  );
}

function DisplaySwitcher({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiViewToolsProps;
}): ReactElement | null {
  const onDisplayChange = raw.onDisplayChange;
  if (!onDisplayChange) return null;
  const active: ViewDisplayMode = raw.display === "board" ? "board" : "table";
  const items = [
    { id: "board", label: t("display-board"), active: active === "board" },
    { id: "table", label: t("display-list"), active: active === "table" },
  ];
  const onSelect = (id: string) => {
    onDisplayChange(id === "board" ? "board" : "table");
  };
  if (!context.hasReactComponent?.("ui.tabs")) {
    return <FallbackDisplayTabs context={context} items={items} onSelect={onSelect} />;
  }
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  return (
    <div className="shrink-0" data-testid="view-display-switcher">
      <Tabs items={items} activeId={active} label={t("display")} className="border-b-0" onSelect={onSelect} />
    </div>
  );
}

function ToolButtons({
  context,
  raw,
  commands,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiViewToolsProps;
  readonly commands: readonly ToolCommand[];
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <div className="hidden max-w-full flex-wrap items-center gap-1.5 md:flex">
      {commands.map((cmd) => (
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

const configureItems = (raw: UiViewToolsProps, commands: readonly ToolCommand[]) =>
  commands.map((cmd) => ({
    id: cmd.id,
    label: cmd.label,
    icon: cmd.icon,
    ...(isCommandActive(raw, cmd.id) ? { checked: true } : {}),
  }));

function MobileConfigureMenu(p: {
  readonly context: UiComponentContext;
  readonly raw: UiViewToolsProps;
  readonly commands: readonly ToolCommand[];
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const trigger = (
    <Button
      type="button"
      variant={p.raw.activePanel ? "default" : "outline"}
      size="sm"
      className="shrink-0 whitespace-nowrap"
      data-testid="view-tool-configure"
    >
      {t("configure")}
    </Button>
  );
  if (!p.context.hasReactComponent?.("ui.dropdown-menu")) return <div className="shrink-0 md:hidden">{trigger}</div>;
  const DropdownMenu = p.context.component<UiDropdownMenuProps>("ui.dropdown-menu");
  return (
    <div className="shrink-0 md:hidden">
      <DropdownMenu
        label={t("configure")}
        align="end"
        items={configureItems(p.raw, p.commands)}
        trigger={trigger}
        onSelect={(id) => {
          p.raw.onTogglePanel(id as UiViewToolPanel);
        }}
      />
    </div>
  );
}

function SearchAndCount(p: {
  readonly context: UiComponentContext;
  readonly raw: UiViewToolsProps;
  readonly commands: readonly ToolCommand[];
}): ReactElement {
  const Input = p.context.component<UiInputProps>("ui.input");
  const searchPlaceholder = p.raw.searchPlaceholder ?? t("search-placeholder");
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <Input
        type="search"
        aria-label={searchPlaceholder}
        placeholder={searchPlaceholder}
        value={p.raw.search}
        className="w-full min-w-0 md:max-w-[320px]"
        data-testid="view-search-input"
        onChange={(e) => {
          p.raw.onSearch(e.target.value);
        }}
      />
      <span className="shrink-0 whitespace-nowrap text-meta text-muted" data-testid="view-count">
        {p.raw.shownCount === p.raw.totalCount
          ? t("total", { count: p.raw.totalCount })
          : t("count", { shown: p.raw.shownCount, total: p.raw.totalCount })}
      </span>
      <MobileConfigureMenu context={p.context} raw={p.raw} commands={p.commands} />
    </div>
  );
}

export default function ViewToolsComponent({ context, props }: UiReactComponentProps<UiViewToolsProps>): ReactElement {
  const raw = (props ?? context.props) as UiViewToolsProps;
  const commands = buildCommands(!raw.onDisplayChange, raw.display);
  const actions = raw.actions ? (
    <div className="flex shrink-0 items-center gap-1.5 [&_button]:whitespace-nowrap">{raw.actions as ReactNode}</div>
  ) : null;
  const leading = raw.onDisplayChange || actions;
  return createElement(
    "div",
    {
      className: "ui-view-tools flex min-w-0 flex-wrap items-center justify-between gap-2 md:flex-nowrap",
      "data-testid": "view-tools",
    },
    leading ? (
      <div className="flex w-full min-w-0 items-center justify-between gap-2 md:w-auto md:justify-start">
        <DisplaySwitcher context={context} raw={raw} />
        {actions ? <div className="md:hidden">{actions}</div> : null}
      </div>
    ) : null,
    <SearchAndCount context={context} raw={raw} commands={commands} />,
    <ToolButtons context={context} raw={raw} commands={commands} />,
    actions ? <div className="hidden shrink-0 md:block">{actions}</div> : null,
  );
}
