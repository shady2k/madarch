import { t } from "./messages.ts";
import type { ReactElement } from "react";
import type { UiButtonProps, UiComponentContext, UiIconProps, UiSpaceSwitcherProps } from "@madarch/contract-ui";
import { SearchBox, ToolbarActions } from "./header-controls.tsx";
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
      <a className="shell-brand" aria-label={t("brand")} href="#" data-testid="nav-brand">
        <strong>{t("brand")}</strong>
        <span aria-hidden="true">{t("brand-mark")}</span>
      </a>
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
