import { useState, type ReactElement } from "react";
import type {
  UiButtonProps,
  UiComponentContext,
  UiIconProps,
  UiSearchProps,
  UiSpaceSwitcherProps,
} from "@madarch/contract-ui";
import type { ResolvedShellLabels } from "./labels.ts";

interface ShellHeaderProps {
  readonly context: UiComponentContext;
  readonly labels: ResolvedShellLabels;
  readonly spaces: readonly string[];
  readonly selectedSpace: string;
  readonly onSpaceChange: (space: string) => void;
  readonly collapsed: boolean;
  readonly onToggleCollapse: () => void;
  readonly mobileOpen: boolean;
  readonly onOpenMobile: () => void;
}

function toggleColorTheme(): void {
  const root = document.documentElement;
  const dark =
    root.dataset.theme === "dark" || (!root.dataset.theme && window.matchMedia("(prefers-color-scheme: dark)").matches);
  root.dataset.theme = dark ? "light" : "dark";
}

function NavToggles({
  context,
  labels,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onOpenMobile,
}: ShellHeaderProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  const collapseLabel = collapsed ? labels.showSidebar : labels.hideSidebar;
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        className="shell-menu md:!hidden"
        aria-label={labels.openNavigation}
        aria-expanded={mobileOpen}
        aria-haspopup="dialog"
        data-testid="phone-menu"
        onClick={onOpenMobile}
      >
        <Icon name="menu" size={18} />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="btn-collapse"
        title={collapseLabel}
        aria-label={collapseLabel}
        aria-expanded={!collapsed}
        aria-controls="app-nav"
        onClick={onToggleCollapse}
      >
        <Icon name={collapsed ? "panel-left-open" : "panel-left-close"} size={16} />
      </Button>
    </>
  );
}

function ToolbarStart(props: ShellHeaderProps): ReactElement {
  const SpaceSwitcher = props.context.component<UiSpaceSwitcherProps>("ui.space-switcher");
  return (
    <div className="shell-toolbar-start">
      <a className="shell-brand" aria-label="madarch" href="#" data-testid="nav-brand">
        <strong>madarch</strong>
        <span aria-hidden="true">m·</span>
      </a>
      <NavToggles {...props} />
      <span className="shell-product-divider" aria-hidden="true">
        /
      </span>
      {props.spaces.length > 0 ? (
        <div className="shell-product-switcher min-w-0 max-w-[220px]">
          <SpaceSwitcher
            spaces={props.spaces}
            value={props.selectedSpace}
            onChange={props.onSpaceChange}
            label={props.labels.space}
            allLabel={props.labels.allSpaces}
          />
        </div>
      ) : null}
    </div>
  );
}

function ToolbarActions({
  context,
  labels,
}: {
  readonly context: UiComponentContext;
  readonly labels: ResolvedShellLabels;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <span className="shell-actions">
      <Button
        variant="ghost"
        size="icon-sm"
        title={labels.refresh}
        aria-label={labels.refresh}
        data-testid="reload"
        onClick={() => {
          context.reload?.();
        }}
      >
        <Icon name="refresh-cw" size={16} />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        title={labels.switchTheme}
        aria-label={labels.switchTheme}
        data-testid="theme-toggle"
        onClick={toggleColorTheme}
      >
        <Icon name="sun-moon" size={16} />
      </Button>
      <span className="shell-language-slot" data-slot="ui.language-switcher" />
    </span>
  );
}

function SearchBox({
  context,
  labels,
}: {
  readonly context: UiComponentContext;
  readonly labels: ResolvedShellLabels;
}): ReactElement {
  const [searchOpen, setSearchOpen] = useState(false);
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  const Search = context.component<UiSearchProps>("ui.search");
  return (
    <div className="shell-search" data-open={String(searchOpen)} data-testid="search-box">
      <Button
        variant="ghost"
        size="icon-sm"
        className="shell-search-toggle"
        aria-label={labels.search}
        aria-expanded={searchOpen}
        data-testid="search-toggle"
        onClick={() => {
          setSearchOpen((open) => !open);
        }}
      >
        <Icon name="search" size={16} />
      </Button>
      <div className={searchOpen ? "shell-field shell-field-open" : "shell-field"}>
        <Search
          shellSearch
          label={labels.search}
          placeholder={labels.searchPlaceholder}
          onNavigate={() => {
            setSearchOpen(false);
          }}
        />
      </div>
      <kbd className="shell-search-hint" aria-hidden="true">
        Ctrl K
      </kbd>
    </div>
  );
}

export function ShellHeader(props: ShellHeaderProps): ReactElement {
  return (
    <div className="shell-fixed z-30 shrink-0">
      <header className="shell-toolbar bg-chrome text-ink">
        <ToolbarStart {...props} />
        <SearchBox context={props.context} labels={props.labels} />
        <ToolbarActions context={props.context} labels={props.labels} />
      </header>
    </div>
  );
}
