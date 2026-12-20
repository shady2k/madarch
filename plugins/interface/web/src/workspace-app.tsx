import { translateOperations } from "./translate-operations.ts";
import { t } from "./messages.ts";
import { localization } from "@madarch/contract-i18n";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactElement } from "react";
import type { OperationDescriptor } from "@madarch/contract-operations";
import { route, type UiComponentContext, type UiShellProps } from "@madarch/contract-ui";
import type { ComposeEnv, PageEntry } from "./compose.ts";
import { describe, invoke } from "./operations-client.ts";
import { UiRuntimeContext } from "./react-registry.tsx";
import type { loadSlots } from "./slots.ts";
import { ActivePageView } from "./workspace-page.tsx";

type Slots = ReturnType<typeof loadSlots>;

interface RouteState {
  readonly loading: boolean;
  readonly entry?: PageEntry;
  readonly error?: string;
  readonly env?: ComposeEnv;
}

function useWorkspaceOperations(reloadTick: number) {
  const [state, setState] = useState<{
    readonly operations: readonly OperationDescriptor[];
    readonly loaded: boolean;
    readonly signal: AbortSignal;
    readonly error?: string;
  }>(() => ({ operations: [], loaded: false, signal: new AbortController().signal }));
  useEffect(() => {
    const controller = new AbortController();
    void describe()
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
  }, [reloadTick]);
  return state;
}

function useActiveRoute(
  slots: Slots,
  opsState: ReturnType<typeof useWorkspaceOperations>,
  currentRoute: readonly string[],
  reload: () => void,
): RouteState {
  const [pageState, setPageState] = useState<RouteState>({ loading: true });
  useEffect(() => {
    if (opsState.error) {
      setPageState({ loading: false, error: opsState.error });
      return;
    }
    if (!opsState.loaded) return;
    const controller = new AbortController();
    const env = slots.envFor(opsState.operations, invoke, controller.signal, { route: currentRoute, reload });
    setPageState({ loading: true, env });
    void slots
      .resolveRouteEntry(currentRoute, opsState.operations, invoke, controller.signal, { route: currentRoute, reload })
      .then((entry) => {
        if (!controller.signal.aborted) setPageState({ loading: false, ...(entry ? { entry } : {}), env });
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setPageState({ loading: false, error: err instanceof Error ? err.message : t("loading-failed"), env });
        }
      });
    return () => {
      controller.abort();
    };
  }, [currentRoute, opsState.error, opsState.loaded, opsState.operations, reload, slots]);
  return pageState;
}

function renderPageContent(pageState: RouteState, currentRoute: readonly string[]): ReactElement {
  if (pageState.error) return <p role="alert">{pageState.error}</p>;
  if (pageState.loading) return <p>{t("loading")}</p>;
  if (pageState.entry && pageState.env) {
    return (
      <ActivePageView
        key={`${pageState.entry.page.id}:${currentRoute.join("/")}`}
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
  const pageState = useActiveRoute(slots, opsState, currentRoute, reload);
  const rootSignal = opsState.signal;
  const rootCtx: UiComponentContext = {
    instanceId: "root",
    componentId: rootComponentId,
    operations: opsState.operations,
    invoke,
    signal: rootSignal,
    renderBlock: slots.renderBlock,
    renderComponent: (node, sig) =>
      slots.renderComponent(node, opsState.operations, invoke, sig ?? rootSignal, { route: currentRoute, reload }),
    component: slots.component,
    route: currentRoute,
    reload,
  };
  const Root = slots.component<UiShellProps>(rootComponentId);
  return (
    <UiRuntimeContext.Provider value={rootCtx}>
      <Root route={currentRoute}>{renderPageContent(pageState, currentRoute)}</Root>
    </UiRuntimeContext.Provider>
  );
}

const emptySubscribe = () => () => {};
const defaultLanguage = () => "en";
