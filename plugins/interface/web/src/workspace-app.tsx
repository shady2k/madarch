import { translateNavPages, translateOperations, translatePage } from "./translate-operations.ts";
import { t } from "./messages.ts";
import { localization } from "@madarch/contract-i18n";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactElement } from "react";
import type { OperationDescriptor } from "@madarch/contract-operations";
import { route, type UiComponentContext, type UiShellProps } from "@madarch/contract-ui";
import type { ComposeEnv, PageEntry } from "./compose.ts";
import { createDescriptorsLoader, invoke } from "./operations-client.ts";
import { UiRuntimeContext } from "./react-registry.tsx";
import type { loadSlots } from "./slots.ts";
import { ActivePageView } from "./workspace-page.tsx";
import { buildRootContext } from "./workspace-node-hooks.ts";

type Slots = ReturnType<typeof loadSlots>;

interface RouteState {
  readonly loading: boolean;
  readonly route: readonly string[];
  readonly entry?: PageEntry;
  readonly error?: string;
  readonly env?: ComposeEnv;
}

function useWorkspaceOperations(reloadTick: number) {
  const [loadDescriptors] = useState(createDescriptorsLoader);
  const [state, setState] = useState<{
    readonly operations: readonly OperationDescriptor[];
    readonly loaded: boolean;
    readonly signal: AbortSignal;
    readonly error?: string;
  }>(() => ({ operations: [], loaded: false, signal: new AbortController().signal }));
  useEffect(() => {
    const controller = new AbortController();
    void loadDescriptors({ force: reloadTick > 0 })
      .then((operations) => {
        if (!controller.signal.aborted) setState({ operations, loaded: true, signal: controller.signal });
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setState({
            operations: [],
            loaded: false,
            signal: controller.signal,
            error: err instanceof Error ? err.message : t("failed"),
          });
        }
      });
    return () => {
      controller.abort();
    };
  }, [loadDescriptors, reloadTick]);
  return state;
}

const nextRouteState = (prev: RouteState, route: readonly string[], env: ComposeEnv, entry?: PageEntry): RouteState =>
  prev.route.join("/") === route.join("/") && prev.entry === entry && entry !== undefined
    ? { loading: false, route: prev.route, entry, env }
    : { loading: false, route, ...(entry ? { entry } : {}), env };

function useActiveRoute(
  slots: Slots,
  ops: ReturnType<typeof useWorkspaceOperations>,
  currentRoute: readonly string[],
  pages: NonNullable<UiComponentContext["pages"]>,
  reload: () => void,
): RouteState {
  const [pageState, setPageState] = useState<RouteState>({ loading: true, route: currentRoute });
  const routeKey = currentRoute.join("/");
  useEffect(() => {
    if (ops.error) {
      setPageState({ loading: false, route: currentRoute, error: ops.error });
      return;
    }
    if (!ops.loaded) return;
    const ctrl = new AbortController();
    const extra = { route: currentRoute, pages, reload };
    const env = slots.envFor(ops.operations, invoke, ctrl.signal, extra);
    setPageState((p) => (p.route.join("/") === routeKey && p.entry ? p : { loading: true, route: currentRoute, env }));
    void slots.resolveRouteEntry(currentRoute, ops.operations, invoke, ctrl.signal, extra).then(
      (entry) => {
        if (!ctrl.signal.aborted) setPageState((p) => nextRouteState(p, currentRoute, env, entry));
      },
      (err: unknown) => {
        if (!ctrl.signal.aborted) {
          setPageState({
            loading: false,
            route: currentRoute,
            error: err instanceof Error ? err.message : t("loading-failed"),
            env,
          });
        }
      },
    );
    return () => {
      ctrl.abort();
    };
  }, [currentRoute, ops.error, ops.loaded, ops.operations, pages, reload, routeKey, slots]);
  return pageState;
}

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

function useHashRoute(): readonly string[] {
  const [currentRoute, setCurrentRoute] = useState<readonly string[]>(() => route());
  useEffect(() => {
    const onHash = () => {
      setCurrentRoute(route());
    };
    window.addEventListener("hashchange", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
    };
  }, []);
  return currentRoute;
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

export function WorkspaceApp({
  slots,
  rootComponentId,
  buildSha,
}: {
  readonly slots: Slots;
  readonly rootComponentId: string;
  readonly buildSha?: string;
}): ReactElement {
  const language = useWorkspaceLanguage();
  const currentRoute = useHashRoute();
  const [reloadTick, setReloadTick] = useState(0);
  const reload = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);
  const opsState = useLocalizedOperations(reloadTick, language);
  const pagesVersion = useSyncExternalStore(slots.subscribePages, slots.pagesVersion, slots.pagesVersion);
  const pages = useMemo(() => translateNavPages(slots.navPages), [slots, pagesVersion, language]);
  const pageState = useActiveRoute(slots, opsState, currentRoute, pages, reload);
  const activePage: UiShellProps["activePage"] = useMemo(() => {
    if (pageState.loading || !pageState.entry) return undefined;
    const { pageId, page } = pageState.entry;
    return { pageId, route: pageState.route, page: translatePage(pageId, page) };
  }, [pageState.entry, pageState.loading, pageState.route, language]);
  const rootCtx = buildRootContext(slots, rootComponentId, opsState, invoke, { route: currentRoute, pages, reload });
  const Root = slots.component<UiShellProps>(rootComponentId);
  return (
    <UiRuntimeContext.Provider value={rootCtx}>
      <Root route={currentRoute} {...(activePage ? { activePage } : {})} {...(buildSha ? { buildSha } : {})}>
        {renderPageContent(pageState, currentRoute)}
      </Root>
    </UiRuntimeContext.Provider>
  );
}

const emptySubscribe = () => () => {};
const defaultLanguage = () => "en";
