import { searchProps } from "./search-props.ts";
import { t } from "./messages.ts";
import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  colorTheme,
  fillTarget,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiSearchProps,
} from "@madarch/contract-ui";
import type { ResolvedShellLabels } from "./labels.ts";

function toggleTheme(): void {
  colorTheme.toggle();
}

function useSavedTheme(): void {
  useEffect(() => {
    colorTheme.sync();
  }, []);
}

function RoleSwitcherSlot({ context }: { readonly context: UiComponentContext }): ReactElement | null {
  if (!context.hasReactComponent?.("ui.reader-role-switcher")) return null;
  const Switcher = context.component("ui.reader-role-switcher");
  return <Switcher />;
}

function UtilityActions({
  context,
  labels,
}: {
  readonly context: UiComponentContext;
  readonly labels: ResolvedShellLabels;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  useSavedTheme();
  return (
    <>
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
        onClick={toggleTheme}
      >
        <Icon name="sun-moon" size={16} />
      </Button>
    </>
  );
}

export function ToolbarActions({
  context,
  labels,
}: {
  readonly context: UiComponentContext;
  readonly labels: ResolvedShellLabels;
}): ReactElement {
  const LanguageSwitcher = context.component("ui.language-switcher");
  return (
    <span className="shell-actions">
      <FillAction context={context} />
      <UtilityActions context={context} labels={labels} />
      <RoleSwitcherSlot context={context} />
      <LanguageSwitcher />
    </span>
  );
}

function FillAction({ context }: { readonly context: UiComponentContext }): ReactElement | null {
  const href = fillTarget(context);
  if (!href) return null;
  const Icon = context.component<UiIconProps>("ui.icon");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button href={href} size="sm" aria-label={t("fill-action")} className="shell-action-compact">
      <Icon name="play" size={14} />
      <span className="shell-action-label">{t("fill-action")}</span>
    </Button>
  );
}

function useSearchShortcut() {
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const focusSearch = useRef(false);
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        focusSearch.current = true;
        setOpen(true);
        root.current?.querySelector("input")?.focus();
        return;
      }
      if (event.key === "Escape") setOpen(false);
    };
    const handlePointerDown = (event: PointerEvent) => {
      const container = root.current;
      if (container && event.target instanceof Node && !container.contains(event.target)) setOpen(false);
    };
    const handleNavigate = () => {
      setOpen(false);
    };
    window.addEventListener("keydown", handleKey);
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("hashchange", handleNavigate);
    window.addEventListener("popstate", handleNavigate);
    return () => {
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("hashchange", handleNavigate);
      window.removeEventListener("popstate", handleNavigate);
    };
  }, []);
  useEffect(() => {
    if (open && focusSearch.current) root.current?.querySelector("input")?.focus();
    focusSearch.current = false;
  }, [open]);
  return { root, open, setOpen };
}

interface SearchBoxProps {
  readonly context: UiComponentContext;
  readonly labels: ResolvedShellLabels;
}
export function SearchBox({ context, labels }: SearchBoxProps): ReactElement {
  const { root, open: searchOpen, setOpen: setSearchOpen } = useSearchShortcut();
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  const Search = context.component<UiSearchProps>("ui.search");

  return (
    <div ref={root} className="shell-search" data-open={String(searchOpen)} data-testid="search-box">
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
          {...searchProps(context)}
          shellSearch
          commandsOpen={searchOpen}
          label={labels.search}
          placeholder={labels.searchPlaceholder}
          onNavigate={() => {
            setSearchOpen(false);
          }}
        />
      </div>
      <kbd className="shell-search-hint" aria-hidden="true">
        {t("search-shortcut")}
      </kbd>
    </div>
  );
}
