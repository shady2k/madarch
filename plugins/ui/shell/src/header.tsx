import { useEffect, useState, type ReactElement } from "react";
import {
  record,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiSpaceSwitcherProps,
} from "@madarch/contract-ui";
import { SearchBox, ToolbarActions } from "./header-controls.tsx";
import type { ResolvedShellLabels } from "./labels.ts";
import { t } from "./messages.ts";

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

const SHA_RE = /^[0-9a-f]{7,}$/i;

function extractShortSha(value: unknown): string | undefined {
  const items = record(value)?.items;
  const first = Array.isArray(items) ? record(items[0]) : undefined;
  const raw = typeof first?.tree_snapshot === "string" ? first.tree_snapshot.trim() : "";
  return SHA_RE.test(raw) ? raw.slice(0, 7) : undefined;
}

function useBuildShortSha(context: UiComponentContext): string | undefined {
  const hasRepo = context.operations.some(({ name }) => name === "repository.list");
  const [sha, setSha] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!hasRepo) return;
    let active = true;
    void context
      .invoke("repository.list", { limit: 1 }, context.signal)
      .then((res) => {
        if (active && !context.signal.aborted) setSha(extractShortSha(res));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [hasRepo, context.invoke, context.signal]);
  return hasRepo ? sha : undefined;
}

function BrandMark({ context }: { readonly context: UiComponentContext }): ReactElement {
  const shortSha = useBuildShortSha(context);
  const desktopVersion = shortSha ? t("version-sha", { sha: shortSha }) : t("version");
  return (
    <a
      className="shell-brand flex flex-col justify-center leading-none"
      aria-label={t("brand")}
      href="#"
      data-testid="nav-brand"
    >
      <strong className="leading-[1.1]">{t("brand")}</strong>
      <span aria-hidden="true" className="leading-[1.1]">
        {t("brand-mark")}
      </span>
      <small
        className="mt-0.5 hidden font-mono text-[10px] font-normal leading-none tracking-normal text-muted tabular-nums min-[700px]:block"
        data-testid="nav-brand-version-desktop"
      >
        {desktopVersion}
      </small>
      <small
        className="mt-0.5 block font-mono text-[10px] font-normal leading-none tracking-normal text-muted tabular-nums min-[700px]:hidden"
        data-testid="nav-brand-version-mobile"
      >
        {t("version")}
      </small>
    </a>
  );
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
      <BrandMark context={props.context} />
      <NavToggles {...props} />
      {props.spaces.length > 0 ? (
        <>
          <span className="shell-product-divider hidden md:inline" aria-hidden="true">
            /
          </span>
          <div className="shell-product-switcher min-w-0 flex-1 max-w-[260px]">
            <SpaceSwitcher
              spaces={props.spaces}
              value={props.selectedSpace}
              onChange={props.onSpaceChange}
              label={props.labels.space}
              allLabel={props.labels.allSpaces}
            />
          </div>
        </>
      ) : null}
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
