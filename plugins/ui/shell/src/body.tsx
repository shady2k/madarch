import type { ReactElement, ReactNode } from "react";
import type { UiComponentContext, UiSidebarProps } from "@madarch/contract-ui";
import { Sheet, SheetContent } from "@madarch/ui-primitives";

interface ShellBodyProps {
  readonly context: UiComponentContext;
  readonly selectedSpace: string;
  readonly currentRoute?: readonly string[];
  readonly collapsed: boolean;
  readonly mobileOpen: boolean;
  readonly onMobileChange: (open: boolean) => void;
  readonly children?: unknown;
}

function DesktopNav({ context, selectedSpace, currentRoute, collapsed }: ShellBodyProps): ReactElement {
  const Sidebar = context.component<UiSidebarProps>("nav.sidebar");
  return (
    <aside
      className="app-nav hidden w-[240px] wide:w-[260px] shrink-0 bg-chrome md:flex"
      id="app-nav"
      aria-label="Document navigation"
      hidden={collapsed}
    >
      <div className="flex min-h-0 h-full w-full flex-col px-[14px] wide:px-[18px]">
        <nav className="min-h-0 flex-1 overflow-y-auto pb-4 pr-2 [scrollbar-gutter:stable]" aria-label="Pages">
          <Sidebar selectedSpace={selectedSpace} {...(currentRoute ? { route: currentRoute } : {})} />
        </nav>
      </div>
    </aside>
  );
}

function MobileNav({ context, selectedSpace, currentRoute, mobileOpen, onMobileChange }: ShellBodyProps): ReactElement {
  const Sidebar = context.component<UiSidebarProps>("nav.sidebar");
  return (
    <Sheet open={mobileOpen} onOpenChange={onMobileChange}>
      <SheetContent side="left" title="Navigation" className="w-[260px] bg-chrome">
        <nav aria-label="Mobile navigation" className="overflow-y-auto">
          <Sidebar
            selectedSpace={selectedSpace}
            {...(currentRoute ? { route: currentRoute } : {})}
            onNavigate={() => {
              onMobileChange(false);
            }}
          />
        </nav>
      </SheetContent>
    </Sheet>
  );
}

export function ShellBody(props: ShellBodyProps): ReactElement {
  return (
    <div className="shell-row relative flex min-h-0 flex-1 overflow-hidden">
      <DesktopNav {...props} />
      <MobileNav {...props} />
      <div className="shell-scroll flex-1 overflow-y-auto">
        <div className="shell-document">
          <main id="workspace" aria-live="polite">
            {props.children as ReactNode}
          </main>
        </div>
      </div>
    </div>
  );
}
