import type { ReactElement } from "react";
import type { UiButtonProps, UiComponentContext, UiIconProps, UiSpaceSwitcherProps } from "@madarch/contract-ui";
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
  readonly buildSha?: string;
}

const BUILD_SHA_RE = /^[0-9a-f]{7,40}$/i;

function shortBuildSha(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  return trimmed && BUILD_SHA_RE.test(trimmed) ? trimmed.slice(0, 7).toLowerCase() : undefined;
}

function BrandMark({ buildSha }: { readonly buildSha?: string }): ReactElement {
  const version = t("version");
  const sha = shortBuildSha(buildSha);
  const desktopVersion = sha ? `${version} · ${sha}` : version;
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
        {version}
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
      <BrandMark {...(props.buildSha ? { buildSha: props.buildSha } : {})} />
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
