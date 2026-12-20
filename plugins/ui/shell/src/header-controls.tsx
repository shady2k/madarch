import { t } from "./messages.ts";
import { useState, type ReactElement } from "react";
import type { UiButtonProps, UiComponentContext, UiIconProps, UiSearchProps } from "@madarch/contract-ui";
import type { ResolvedShellLabels } from "./labels.ts";

function toggleColorTheme(): void {
  const root = document.documentElement;
  const dark =
    root.dataset.theme === "dark" || (!root.dataset.theme && window.matchMedia("(prefers-color-scheme: dark)").matches);
  root.dataset.theme = dark ? "light" : "dark";
}

export function ToolbarActions({
  context,
  labels,
}: {
  readonly context: UiComponentContext;
  readonly labels: ResolvedShellLabels;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  const LanguageSwitcher = context.component("ui.language-switcher");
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
      <LanguageSwitcher />
    </span>
  );
}

export function SearchBox({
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
  const toggleSearch = () => {
    setSearchOpen((open) => !open);
  };
  const closeSearch = () => {
    setSearchOpen(false);
  };
  return (
    <div className="shell-search" data-open={String(searchOpen)} data-testid="search-box">
      <Button
        variant="ghost"
        size="icon-sm"
        className="shell-search-toggle"
        aria-label={labels.search}
        aria-expanded={searchOpen}
        data-testid="search-toggle"
        onClick={toggleSearch}
      >
        <Icon name="search" size={16} />
      </Button>
      <div className={searchOpen ? "shell-field shell-field-open" : "shell-field"}>
        <Search shellSearch label={labels.search} placeholder={labels.searchPlaceholder} onNavigate={closeSearch} />
      </div>
      <kbd className="shell-search-hint" aria-hidden="true">
        {t("search-shortcut")}
      </kbd>
    </div>
  );
}
