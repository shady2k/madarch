import { useAllowedPages, useHashRoute, usePageTitles } from "./workspace-state.ts";
import { useWorkspaceOperations } from "./workspace-operations.ts";
import { translateOperations, translatePage } from "./translate-operations.ts";
import { t } from "./messages.ts";
import { localization } from "@madarch/contract-i18n";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactElement } from "react";
import type { UiComponentContext, UiShellProps } from "@madarch/contract-ui";
import type { ComposeEnv, PageEntry } from "./compose.ts";
import { invoke } from "./operations-client.ts";
import { UiRuntimeContext, type createVersionBus } from "./react-registry.tsx";
import type { loadSlots } from "./slots.ts";
import { pageAllowed } from "./slot-routes.ts";
import { ActivePageView } from "./workspace-page.tsx";
import { buildRootContext, useShellScroll } from "./workspace-node-hooks.ts";
type Slots = ReturnType<typeof loadSlots>;
interface RouteState {
  readonly loading: boolean;
  readonly route: readonly string[];
  readonly entry?: PageEntry;
  readonly error?: string;
  readonly env?: ComposeEnv;
}
const nextRouteState = (prev: RouteState, route: readonly string[], env: ComposeEnv, entry?: PageEntry): RouteState =>
  prev.route.join("/") === route.join("/") && prev.entry === entry && entry !== undefined
    ? { loading: false, route: prev.route, entry, env }
    : { loading: false, route, ...(entry ? { entry } : {}), env };
type RouteExtra = {
  readonly route: readonly string[];
  readonly pages: NonNullable<UiComponentContext["pages"]>;
  readonly reload: () => void;
  readonly setPageTitle: UiComponentContext["setPageTitle"];
  readonly scroll?: UiComponentContext["scroll"];
};
const routeErr = (route: readonly string[], env: ComposeEnv, err: unknown): RouteState => ({
  loading: false,
  route,
  error: err instanceof Error ? err.message : t("loading-failed"),
  env,
});
function useActiveRoute(slots: Slots, ops: ReturnType<typeof useWorkspaceOperations>, base: RouteExtra): RouteState {
  const { route: currentRoute, pages, reload, setPageTitle, scroll } = base;
  const [pageState, setPageState] = useState<RouteState>({ loading: true, route: currentRoute });
  const routeKey = currentRoute.join("/");
  const extra = useMemo(
    () => ({
      route: currentRoute,
      pages,
      reload,
      setPageTitle,
      scroll,
      discoveryCurrent: ops.current,
      invalidateDiscovery: reload,
    }),
    [currentRoute, pages, reload, setPageTitle, scroll, ops.current],
  );
  useEffect(() => {
    if (ops.error) {
      setPageState({ loading: false, route: currentRoute, error: ops.error });
      return;
    }
    if (!ops.loaded) return;
    const ctrl = new AbortController();
    const env = slots.envFor(ops.operations, invoke, ctrl.signal, extra);
    setPageState((p) => (p.route.join("/") === routeKey && p.entry ? p : { loading: true, route: currentRoute, env }));
    void slots.resolveRouteEntry(currentRoute, ops.operations, invoke, ctrl.signal, extra).then(
      (entry) => {
        if (!ctrl.signal.aborted) setPageState((p) => nextRouteState(p, currentRoute, env, entry));
      },
      (err: unknown) => {
        if (!ctrl.signal.aborted) setPageState(routeErr(currentRoute, env, err));
      },
    );
    return () => {
      ctrl.abort();
    };
  }, [currentRoute, extra, ops.error, ops.loaded, ops.operations, routeKey, slots]);
  return visibleRoute(pageState, slots, ops, currentRoute);
}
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

const refreshingAccess = (ops: ReturnType<typeof useWorkspaceOperations>) => !ops.current && !ops.error;
const blockedPage = (entry: PageEntry, ops: ReturnType<typeof useWorkspaceOperations>) =>
  Boolean(entry.page.requiresAll?.length) && (!ops.current || !pageAllowed(entry, ops.operations));

function renderPageContent(pageState: RouteState, currentRoute: readonly string[]): ReactElement {
  if (pageState.error) return <p role="alert">{pageState.error}</p>;
  if (pageState.loading && !pageState.entry) return <p>{t("loading")}</p>;
  if (pageState.entry && pageState.env) {
    return (
      <ActivePageView
        key={`${pageState.entry.pageId}:${currentRoute.join("/")}`}
        entry={pageState.entry}
        env={pageState.env}
      />
    );
  }
  return <p role="alert">{t("page-unavailable")}</p>;
}

function useWorkspaceLanguage(): string {
  const runtime = localization();
  const language = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.language ?? defaultLanguage);
  useEffect(() => {
    document.title = t("title");
  }, [language]);
  return language;
}
function useLocalizedOperations(reloadTick: number, language: string) {
  const raw = useWorkspaceOperations(reloadTick);
  return useMemo(() => ({ ...raw, operations: translateOperations(raw.operations) }), [raw, language]);
}

interface WorkspaceAppProps {
  readonly slots: Slots;
  readonly access?: ReturnType<typeof createVersionBus>;
  readonly rootComponentId: string;
  readonly buildSha?: string;
}

export function WorkspaceApp({ slots, access, rootComponentId, buildSha }: WorkspaceAppProps): ReactElement {
  const language = useWorkspaceLanguage();
  const currentRoute = useHashRoute();
  const [reloadTick, setReloadTick] = useState(0);
  const reload = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);
  const accessVersion = useSyncExternalStore(access?.subscribe ?? emptySubscribe, access?.version ?? zero, zero);
  const accessKey = reloadTick + accessVersion;
  const opsState = useLocalizedOperations(accessKey, language);
  const { pageTitles, setPageTitle } = usePageTitles(accessKey, opsState.current);
  const pagesVersion = useSyncExternalStore(slots.subscribePages, slots.pagesVersion, slots.pagesVersion);
  const pages = useAllowedPages(slots, opsState, pagesVersion, language);
  const { scroll, onScrollContainer } = useShellScroll();
  const extra = { route: currentRoute, pages, reload, setPageTitle, scroll, discoveryCurrent: opsState.current };
  const pageState = useActiveRoute(slots, opsState, extra);
  const activePage = useActivePage(pageState, language);
  const rootCtx = buildRootContext(slots, rootComponentId, opsState, invoke, extra);
  const Root = slots.component<UiShellProps>(rootComponentId);
  const rootProps = {
    route: currentRoute,
    pageTitles,
    onScrollContainer,
    ...(activePage ? { activePage } : {}),
    ...(buildSha ? { buildSha } : {}),
  };
  return (
    <UiRuntimeContext.Provider value={rootCtx}>
      <Root {...rootProps}>{renderPageContent(pageState, currentRoute)}</Root>
    </UiRuntimeContext.Provider>
  );
}

const emptySubscribe = () => () => {};
const zero = () => 0;
const defaultLanguage = () => "en";

function useActivePage(pageState: RouteState, language: string) {
  return useMemo<UiShellProps["activePage"]>(() => {
    if (pageState.loading || !pageState.entry) return undefined;
    const { pageId, page } = pageState.entry;
    return { pageId, route: pageState.route, page: translatePage(pageId, page) };
  }, [pageState.entry, pageState.loading, pageState.route, language]);
}
