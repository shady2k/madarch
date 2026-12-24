import { useCallback, type ReactElement, type ReactNode } from "react";
import type { UiComponentContext, UiSheetProps, UiShellProps, UiSidebarProps } from "@madarch/contract-ui";
import { OpenPageTabs } from "./page-tabs.tsx";
import type { ResolvedShellLabels } from "./labels.ts";

interface ShellBodyProps {
  readonly context: UiComponentContext;
  readonly labels: ResolvedShellLabels;
  readonly selectedSpace: string;
  readonly currentRoute?: readonly string[];
  readonly activeTab?: UiShellProps["activeTab"];
  readonly activePage?: UiShellProps["activePage"];
  readonly pageTitles?: UiShellProps["pageTitles"];
  readonly onSelectTab?: UiShellProps["onSelectTab"];
  readonly onCloseTab?: UiShellProps["onCloseTab"];
  readonly collapsed: boolean;
  readonly mobileOpen: boolean;
  readonly onMobileChange: (open: boolean) => void;
  readonly onScrollContainer?: UiShellProps["onScrollContainer"];
  readonly children?: unknown;
}

function resolveSidebarId(activePage: UiShellProps["activePage"], context: UiComponentContext): string {
  const custom = activePage?.page.nav?.sidebar;
  if (custom && (!context.hasReactComponent || context.hasReactComponent(custom))) return custom;
  return "nav.sidebar";
}

function DesktopNav({
  context,
  labels,
  selectedSpace,
  currentRoute,
  activePage,
  collapsed,
}: ShellBodyProps): ReactElement {
  const Sidebar = context.component<UiSidebarProps>(resolveSidebarId(activePage, context));
  return (
    <aside
      className="app-nav hidden w-[240px] wide:w-[260px] min-h-0 shrink-0 overflow-hidden bg-chrome md:flex"
      id="app-nav"
      aria-label={labels.documentNavigation}
      hidden={collapsed}
    >
      <div className="flex h-full min-h-0 w-full flex-col overflow-hidden px-[14px] wide:px-[18px]">
        <nav className="flex min-h-0 flex-1 flex-col overflow-hidden pb-4" aria-label={labels.pages}>
          <Sidebar
            selectedSpace={selectedSpace}
            {...(currentRoute ? { route: currentRoute } : {})}
            {...(activePage ? { activePage } : {})}
          />
        </nav>
      </div>
    </aside>
  );
}

function MobileNav({
  context,
  labels,
  selectedSpace,
  currentRoute,
  activePage,
  mobileOpen,
  onMobileChange,
}: ShellBodyProps): ReactElement {
  const Sheet = context.component<UiSheetProps>("ui.sheet");
  const Sidebar = context.component<UiSidebarProps>(resolveSidebarId(activePage, context));
  return (
    <Sheet
      open={mobileOpen}
      onOpenChange={onMobileChange}
      side="left"
      title={labels.navigation}
      closeLabel={labels.closeNavigation}
      className="sheet-body-fixed w-[260px] bg-chrome"
    >
      <nav aria-label={labels.mobileNavigation} className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
        <Sidebar
          selectedSpace={selectedSpace}
          {...(currentRoute ? { route: currentRoute } : {})}
          {...(activePage ? { activePage } : {})}
          onNavigate={() => {
            onMobileChange(false);
          }}
        />
      </nav>
    </Sheet>
  );
}

function useScrollRef(onScrollContainer: UiShellProps["onScrollContainer"]) {
  return useCallback(
    (el: HTMLDivElement | null) => {
      onScrollContainer?.(
        el
          ? {
              top: () => el.scrollTop,
              to: (top: number) => {
                el.scrollTop = top;
              },
            }
          : undefined,
      );
    },
    [onScrollContainer],
  );
}

function tabProps(props: ShellBodyProps) {
  return {
    context: props.context,
    route: props.currentRoute ?? [],
    ...(props.activeTab ? { activeTab: props.activeTab } : {}),
    ...(props.activePage ? { activePage: props.activePage } : {}),
    ...(props.pageTitles ? { pageTitles: props.pageTitles } : {}),
    ...(props.onSelectTab ? { onSelectTab: props.onSelectTab } : {}),
    ...(props.onCloseTab ? { onCloseTab: props.onCloseTab } : {}),
  };
}

export function ShellBody(props: ShellBodyProps): ReactElement {
  const routeScope = props.currentRoute?.slice(0, 2).join("/") || "home";
  const pageId = props.activePage?.pageId ?? "";
  const scrollRef = useScrollRef(props.onScrollContainer);
  return (
    <div className="shell-row relative flex min-h-0 flex-1 overflow-hidden">
      <DesktopNav {...props} />
      <MobileNav {...props} />
      <div className="shell-main flex min-h-0 min-w-0 flex-1 flex-col">
        <OpenPageTabs {...tabProps(props)} />
        <div ref={scrollRef} className="shell-scroll min-h-0 flex-1 overflow-y-auto">
          <div className="shell-document">
            <main id="workspace" aria-live="polite" data-page={pageId} data-route={routeScope}>
              {props.children as ReactNode}
            </main>
          </div>
        </div>
      </div>
    </div>
  );
}
