import { useState, type ReactElement } from "react";
import type {
  UiButtonProps,
  UiComponentContext,
  UiIconProps,
  UiSearchProps,
  UiSpaceSwitcherProps,
} from "@madarch/contract-ui";

interface ShellHeaderProps {
  readonly context: UiComponentContext;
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
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onOpenMobile,
}: ShellHeaderProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  const collapseLabel = collapsed ? "Show sidebar" : "Hide sidebar";
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        className="shell-menu md:!hidden"
        aria-label="Open navigation"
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
            label="Space"
            allLabel="All spaces"
          />
        </div>
      ) : null}
    </div>
  );
}

function ToolbarActions({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <span className="shell-actions">
      <Button
        variant="ghost"
        size="icon-sm"
        title="Refresh"
        aria-label="Refresh"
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
        title="Switch color theme"
        aria-label="Switch color theme"
        data-testid="theme-toggle"
        onClick={toggleColorTheme}
      >
        <Icon name="sun-moon" size={16} />
      </Button>
      <span className="shell-language-slot" data-slot="ui.language-switcher" />
    </span>
  );
}

export function ShellHeader(props: ShellHeaderProps): ReactElement {
  const [searchOpen, setSearchOpen] = useState(false);
  const Button = props.context.component<UiButtonProps>("ui.button");
  const Icon = props.context.component<UiIconProps>("ui.icon");
  const Search = props.context.component<UiSearchProps>("ui.search");
  return (
    <div className="shell-fixed z-30 shrink-0">
      <header className="shell-toolbar bg-chrome text-ink">
        <ToolbarStart {...props} />
        <div className="shell-search" data-open={String(searchOpen)} data-testid="search-box">
          <Button
            variant="ghost"
            size="icon-sm"
            className="shell-search-toggle"
            aria-label="Search"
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
              onNavigate={() => {
                setSearchOpen(false);
              }}
            />
          </div>
          <kbd className="shell-search-hint" aria-hidden="true">
            Ctrl K
          </kbd>
        </div>
        <ToolbarActions context={props.context} />
      </header>
    </div>
  );
}
