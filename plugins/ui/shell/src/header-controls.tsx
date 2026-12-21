import { t } from "./messages.ts";
import { useEffect, useRef, useState, type ReactElement } from "react";
import type { UiButtonProps, UiComponentContext, UiIconProps, UiSearchProps } from "@madarch/contract-ui";
import type { ResolvedShellLabels } from "./labels.ts";

const THEME_KEY = "madarch.color-theme";

function toggleColorTheme(): void {
  const root = document.documentElement;
  const dark =
    root.dataset.theme === "dark" || (!root.dataset.theme && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const next = dark ? "light" : "dark";
  root.dataset.theme = next;
  localStorage.setItem(THEME_KEY, next);
}

function useSavedTheme(): void {
  useEffect(() => {
    const theme = localStorage.getItem(THEME_KEY);
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  }, []);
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
  useSavedTheme();
  return (
    <span className="shell-actions">
      <FillAction context={context} />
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

function FillAction({ context }: { readonly context: UiComponentContext }): ReactElement | null {
  const Icon = context.component<UiIconProps>("ui.icon");
  if (!context.operations.some(({ name }) => name === "automation.run.start")) return null;
  return (
    <a
      href="#automations"
      className="inline-flex h-7 items-center gap-1 rounded px-2 bg-[var(--action-bg)] text-[var(--action-ink)] no-underline"
      aria-label={t("fill-action")}
    >
      <Icon name="play" size={14} />
      <span className="hidden sm:inline">{t("fill-action")}</span>
    </a>
  );
}

function useSearchShortcut() {
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const focusSearch = useRef(false);
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      focusSearch.current = true;
      setOpen(true);
      root.current?.querySelector("input")?.focus();
    };
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("keydown", handleKey);
    };
  }, []);
  useEffect(() => {
    if (open && focusSearch.current) root.current?.querySelector("input")?.focus();
    focusSearch.current = false;
  }, [open]);
  return { root, open, setOpen };
}

export function SearchBox({
  context,
  labels,
}: {
  readonly context: UiComponentContext;
  readonly labels: ResolvedShellLabels;
}): ReactElement {
  const { root, open: searchOpen, setOpen: setSearchOpen } = useSearchShortcut();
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
    <div ref={root} className="shell-search" data-open={String(searchOpen)} data-testid="search-box">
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
