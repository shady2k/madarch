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

function useActiveRoute(
  slots: Slots,
  opsState: ReturnType<typeof useWorkspaceOperations>,
  currentRoute: readonly string[],
  pages: NonNullable<UiComponentContext["pages"]>,
  reload: () => void,
): RouteState {
  const [pageState, setPageState] = useState<RouteState>({ loading: true, route: currentRoute });
  useEffect(() => {
    if (opsState.error) {
      setPageState({ loading: false, route: currentRoute, error: opsState.error });
      return;
    }
    if (!opsState.loaded) return;
    const controller = new AbortController();
    const extra = { route: currentRoute, pages, reload };
    const env = slots.envFor(opsState.operations, invoke, controller.signal, extra);
    setPageState({ loading: true, route: currentRoute, env });
    void slots
      .resolveRouteEntry(currentRoute, opsState.operations, invoke, controller.signal, extra)
      .then((entry) => {
        if (!controller.signal.aborted) {
          setPageState({ loading: false, route: currentRoute, ...(entry ? { entry } : {}), env });
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const error = err instanceof Error ? err.message : t("loading-failed");
        setPageState({ loading: false, route: currentRoute, error, env });
      });
    return () => {
      controller.abort();
    };
  }, [currentRoute, opsState.error, opsState.loaded, opsState.operations, pages, reload, slots]);
  return pageState;
}

function renderPageContent(pageState: RouteState, currentRoute: readonly string[]): ReactElement {
  if (pageState.error) return <p role="alert">{pageState.error}</p>;
  if (pageState.loading) return <p>{t("loading")}</p>;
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
  const rawOperations = useWorkspaceOperations(reloadTick);
  return useMemo(
    () => ({
      ...rawOperations,
      operations: translateOperations(rawOperations.operations),
    }),
    [rawOperations, language],
  );
}

export function WorkspaceApp({
  slots,
  rootComponentId,
}: {
  readonly slots: Slots;
  readonly rootComponentId: string;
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
      <Root route={currentRoute} {...(activePage ? { activePage } : {})}>
        {renderPageContent(pageState, currentRoute)}
      </Root>
    </UiRuntimeContext.Provider>
  );
}

const emptySubscribe = () => () => {};
const defaultLanguage = () => "en";
