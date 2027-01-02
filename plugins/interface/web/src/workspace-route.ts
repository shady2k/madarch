import { useEffect, useMemo, useState } from "react";
import type { UiActiveTab, UiComponentContext, UiTarget } from "@madarch/contract-ui";
import type { ComposeEnv, PageEntry } from "./compose.ts";
import { t } from "./messages.ts";
import { invoke } from "./operations-client.ts";
import { pageAllowed } from "./slot-routes.ts";
import type { loadSlots } from "./slots.ts";
import type { useWorkspaceOperations } from "./workspace-operations.ts";

type Slots = ReturnType<typeof loadSlots>;

export interface RouteState {
  readonly loading: boolean;
  readonly route: readonly string[];
  readonly entry?: PageEntry;
  readonly error?: string;
  readonly env?: ComposeEnv;
}

interface RouteExtra {
  readonly route: readonly string[];
  readonly activeTarget?: UiTarget | undefined;
  readonly tabState?: UiComponentContext["tabState"] | undefined;
  readonly setTabState?: UiComponentContext["setTabState"] | undefined;
  readonly navigation?: UiComponentContext["navigation"];
  readonly objectRouteAvailable?: boolean | undefined;
  readonly pages: NonNullable<UiComponentContext["pages"]>;
  readonly reload: () => void;
  readonly roles?: UiComponentContext["roles"] | undefined;
  readonly setPageTitle: UiComponentContext["setPageTitle"];
  readonly clearPageTitle: UiComponentContext["clearPageTitle"];
  readonly scroll?: UiComponentContext["scroll"] | undefined;
}

const nextRouteState = (prev: RouteState, route: readonly string[], env: ComposeEnv, entry?: PageEntry): RouteState =>
  prev.route.join("/") === route.join("/") && prev.entry === entry && entry !== undefined
    ? { loading: false, route: prev.route, entry, env }
    : { loading: false, route, ...(entry ? { entry } : {}), env };

const routeErr = (route: readonly string[], env: ComposeEnv, err: Error | undefined): RouteState => ({
  loading: false,
  route,
  error: err?.message ?? t("loading-failed"),
  env,
});

const refreshingAccess = (ops: ReturnType<typeof useWorkspaceOperations>) => !ops.current && !ops.error;
const blockedPage = (entry: PageEntry, ops: ReturnType<typeof useWorkspaceOperations>) =>
  Boolean(entry.page.requiresAll?.length) && (!ops.current || !pageAllowed(entry, ops.operations));

function visibleRoute(
  pageState: RouteState,
  slots: Slots,
  ops: ReturnType<typeof useWorkspaceOperations>,
  currentRoute: readonly string[],
): RouteState {
  const entry = pageState.entry;
  if (entry && !slots.pages.has(entry.pageId)) return { loading: false, route: currentRoute };
  if (entry && blockedPage(entry, ops)) return { loading: refreshingAccess(ops), route: currentRoute };
  if (entry && pageState.env && !ops.current) {
    return { ...pageState, env: { ...pageState.env, discoveryCurrent: false } };
  }
  return pageState;
}

function useRouteExtra(base: RouteExtra, discoveryCurrent: boolean) {
  return useMemo(() => ({ ...base, discoveryCurrent, invalidateDiscovery: base.reload }), [base, discoveryCurrent]);
}

function usePageEnv(pageState: RouteState, routeKey: string, activeTab: UiActiveTab | undefined) {
  // Tab labels can change while the same route is still loading data.
  return useMemo(() => {
    if (!pageState.env || pageState.route.join("/") !== routeKey || !activeTab) return pageState.env;
    return { ...pageState.env, activeTab };
  }, [pageState.env, pageState.route, routeKey, activeTab]);
}

export function useActiveRoute(
  slots: Slots,
  ops: ReturnType<typeof useWorkspaceOperations>,
  base: RouteExtra,
  malformed: boolean,
  activeTab: UiActiveTab | undefined,
  pagesVersion: number,
): RouteState {
  const { route: currentRoute } = base;
  const [pageState, setPageState] = useState<RouteState>({ loading: true, route: currentRoute });
  const routeKey = currentRoute.join("/");
  const extra = useRouteExtra(base, ops.current);
  useEffect(() => {
    if (malformed) {
      setPageState({ loading: false, route: currentRoute });
      return;
    }
    if (ops.error) {
      setPageState({ loading: false, route: currentRoute, error: ops.error });
      return;
    }
    if (!ops.loaded) return;
    const ctrl = new AbortController();
    const env = slots.envFor(ops.operations, invoke, ctrl.signal);
    setPageState((p) => (p.route.join("/") === routeKey && p.entry ? p : { loading: true, route: currentRoute, env }));
    void slots.resolveRouteEntry(currentRoute, ops.operations, invoke, ctrl.signal).then(
      (entry) => {
        if (!ctrl.signal.aborted) setPageState((p) => nextRouteState(p, currentRoute, env, entry));
      },
      (err: unknown) => {
        if (!ctrl.signal.aborted) setPageState(routeErr(currentRoute, env, err instanceof Error ? err : undefined));
      },
    );
    return ctrl.abort.bind(ctrl);
  }, [currentRoute, malformed, ops.error, ops.loaded, ops.operations, pagesVersion, routeKey, slots]);
  const env = usePageEnv(pageState, routeKey, activeTab);
  return visibleRoute(env ? { ...pageState, env: { ...env, ...extra } } : pageState, slots, ops, currentRoute);
}
