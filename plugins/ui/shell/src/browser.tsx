import { useEffect, useMemo, useState, type ReactElement } from "react";
import type { UiComponentContext, UiReactComponentProps, UiShellProps } from "@madarch/contract-ui";
import { ShellBody } from "./body.tsx";
import { ShellHeader } from "./header.tsx";

function uniqueSpaces(operations: UiComponentContext["operations"]): string[] {
  const set = new Set<string>();
  for (const op of operations) {
    if (op.collection?.space) set.add(op.collection.space);
  }
  return [...set];
}

function useShellState(operations: UiComponentContext["operations"], routeKey: string) {
  const spaces = useMemo(() => uniqueSpaces(operations), [operations]);
  const [selectedSpace, setSelectedSpace] = useState("");
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    if (selectedSpace && !spaces.includes(selectedSpace)) setSelectedSpace("");
  }, [selectedSpace, spaces]);

  useEffect(() => {
    setMobileOpen(false);
  }, [routeKey]);

  return { spaces, selectedSpace, setSelectedSpace, collapsed, setCollapsed, mobileOpen, setMobileOpen };
}

export default function ShellPlugin({ context, props }: UiReactComponentProps<UiShellProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiShellProps;
  const currentRoute = raw.route ?? context.route;
  const state = useShellState(context.operations, (currentRoute ?? []).join("/"));
  const routeProp = currentRoute ? { currentRoute } : {};
  const toggleCollapse = () => {
    state.setCollapsed((v) => !v);
  };
  const openMobile = () => {
    state.setMobileOpen(true);
  };
  return (
    <div
      className="shell flex h-dvh flex-col overflow-hidden bg-chrome text-ink [font-family:var(--font-sans)] text-body fixed inset-0"
      data-initially-collapsed={String(state.collapsed)}
      data-testid="ui-shell"
    >
      <ShellHeader
        context={context}
        spaces={state.spaces}
        selectedSpace={state.selectedSpace}
        onSpaceChange={state.setSelectedSpace}
        collapsed={state.collapsed}
        onToggleCollapse={toggleCollapse}
        mobileOpen={state.mobileOpen}
        onOpenMobile={openMobile}
      />
      <ShellBody
        context={context}
        selectedSpace={state.selectedSpace}
        collapsed={state.collapsed}
        mobileOpen={state.mobileOpen}
        onMobileChange={state.setMobileOpen}
        {...routeProp}
      >
        {raw.children}
      </ShellBody>
    </div>
  );
}
