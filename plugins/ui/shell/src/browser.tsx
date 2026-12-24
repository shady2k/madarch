import { useEffect, useMemo, useState, type ReactElement } from "react";
import type { UiComponentContext, UiReactComponentProps, UiShellProps } from "@madarch/contract-ui";
import { ShellBody } from "./body.tsx";
import { ShellHeader } from "./header.tsx";
import { shellLabels } from "./labels.ts";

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

  const onToggleCollapse = () => {
    setCollapsed((v) => !v);
  };
  const onOpenMobile = () => {
    setMobileOpen(true);
  };
  return {
    spaces,
    selectedSpace,
    setSelectedSpace,
    collapsed,
    mobileOpen,
    setMobileOpen,
    onToggleCollapse,
    onOpenMobile,
  };
}

const BUILD_SHA_RE = /^[0-9a-f]{7,40}$/i;

function shortBuildSha(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  return trimmed && BUILD_SHA_RE.test(trimmed) ? trimmed.slice(0, 7).toLowerCase() : undefined;
}

function shellRouteProps(currentRoute: readonly string[] | undefined, raw: UiShellProps) {
  return {
    ...(currentRoute ? { currentRoute } : {}),
    ...(raw.activeTab ? { activeTab: raw.activeTab } : {}),
    ...(raw.activePage ? { activePage: raw.activePage } : {}),
    ...(raw.pageTitles ? { pageTitles: raw.pageTitles } : {}),
    ...(raw.onSelectTab ? { onSelectTab: raw.onSelectTab } : {}),
    ...(raw.onCloseTab ? { onCloseTab: raw.onCloseTab } : {}),
  };
}

function ToastSlot({ context }: { readonly context: UiComponentContext }): ReactElement | null {
  if (!context.hasReactComponent?.("ui.toast")) return null;
  const Toast = context.component("ui.toast");
  return <Toast />;
}

export default function ShellPlugin({ context, props }: UiReactComponentProps<UiShellProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiShellProps;
  const buildSha = shortBuildSha(raw.buildSha);
  const labels = shellLabels(raw.labels);
  const currentRoute = raw.route ?? context.route;
  const state = useShellState(context.operations, (currentRoute ?? []).join("/"));
  const shared = {
    context,
    labels,
    selectedSpace: state.selectedSpace,
    collapsed: state.collapsed,
    mobileOpen: state.mobileOpen,
  };
  return (
    <div
      className="shell flex h-dvh flex-col overflow-hidden bg-chrome text-ink [font-family:var(--font-sans)] text-body fixed inset-0"
      data-initially-collapsed={String(state.collapsed)}
      data-testid="ui-shell"
      {...(buildSha ? { "data-build-sha": buildSha } : {})}
    >
      <ShellHeader
        {...shared}
        buildSha={buildSha}
        spaces={state.spaces}
        onSpaceChange={state.setSelectedSpace}
        onToggleCollapse={state.onToggleCollapse}
        onOpenMobile={state.onOpenMobile}
      />
      <ShellBody
        {...shared}
        onMobileChange={state.setMobileOpen}
        {...(raw.onScrollContainer ? { onScrollContainer: raw.onScrollContainer } : {})}
        {...shellRouteProps(currentRoute, raw)}
      >
        {raw.children}
      </ShellBody>
      <ToastSlot context={context} />
    </div>
  );
}
